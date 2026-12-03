import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { httpServerHandler } from 'cloudflare:node';
import { env } from 'cloudflare:workers';
import { NestFactory } from '@nestjs/core';
import { INestApplication } from '@nestjs/common';
import { WorkerModule } from './worker.module.js';
import {
  errorDetails,
  logEvent,
  nestLogger,
  withTraceId,
} from './backend-logger.js';
import express from 'express';
import { FEEDBACK_BODY_LIMIT } from './feedback/feedback-screenshots.service.js';
import { FeedbackScreenshotCleanupService } from './feedback/feedback-screenshot-cleanup.service.js';
import { PrismaService } from './database/prisma.service.js';
import { RecurringSchedulerService } from './recurring-transactions/recurring-scheduler.service.js';
import { PostingRepository } from './transactions/posting.repository.js';
import {
  INTERNAL_TRACE_HEADER,
  TRACE_HEADER,
  requestLogging,
} from './request-logging.js';

const handler = httpServerHandler({ port: 3000 });
let application: Promise<INestApplication> | undefined;

function feedbackToken(bindings: Env): string | null {
  return 'GITHUB_FEEDBACK_TOKEN' in bindings &&
    typeof bindings.GITHUB_FEEDBACK_TOKEN === 'string'
    ? bindings.GITHUB_FEEDBACK_TOKEN
    : null;
}

function initialize(): Promise<INestApplication> {
  application ??= NestFactory.create(
    WorkerModule.register(
      env.DB,
      env.INFRASTRUCTURE_PROBE_ENABLED === 'true',
      'OPENAI_API_KEY' in env && typeof env.OPENAI_API_KEY === 'string'
        ? env.OPENAI_API_KEY
        : null,
      {
        provider:
          'CATEGORY_DECISION_PROVIDER' in env
            ? typeof env.CATEGORY_DECISION_PROVIDER === 'string'
              ? env.CATEGORY_DECISION_PROVIDER
              : ''
            : null,
        openaiKey:
          'OPENAI_API_KEY' in env && typeof env.OPENAI_API_KEY === 'string'
            ? env.OPENAI_API_KEY
            : null,
        geminiKey:
          'GEMINI_API_KEY' in env && typeof env.GEMINI_API_KEY === 'string'
            ? env.GEMINI_API_KEY
            : null,
        openaiMinProbability:
          'CATEGORY_DECISION_OPENAI_MIN_PROBABILITY' in env
            ? typeof env.CATEGORY_DECISION_OPENAI_MIN_PROBABILITY === 'string'
              ? env.CATEGORY_DECISION_OPENAI_MIN_PROBABILITY
              : ''
            : null,
        geminiMinProbability:
          'CATEGORY_DECISION_GEMINI_MIN_PROBABILITY' in env
            ? typeof env.CATEGORY_DECISION_GEMINI_MIN_PROBABILITY === 'string'
              ? env.CATEGORY_DECISION_GEMINI_MIN_PROBABILITY
              : ''
            : null,
      },
      feedbackToken(env),
    ),
    {
      logger: nestLogger,
      abortOnError: false,
    },
  )
    .then(async (app) => {
      app.use(requestLogging(true));
      app.use(
        '/api/v1',
        (
          _req: unknown,
          res: { setHeader(name: string, value: string): void },
          next: () => void,
        ) => {
          res.setHeader('Cache-Control', 'no-store');
          next();
        },
      );
      const extractionParser = express.json({ limit: '1500kb' });
      const feedbackParser = express.json({ limit: FEEDBACK_BODY_LIMIT });
      app.use(
        '/api/v1/feedback',
        (
          req: express.Request,
          res: express.Response,
          next: express.NextFunction,
        ) =>
          req.method === 'POST' && req.path === '/'
            ? feedbackParser(req, res, next)
            : next(),
      );
      // A wrapper avoids Nest mistaking this route-local parser for its global parser.
      app.use(
        [
          '/api/v1/households/:householdId/imports/extract',
          '/api/v1/households/:householdId/imports/preview',
        ],
        (
          req: express.Request,
          res: express.Response,
          next: express.NextFunction,
        ) => extractionParser(req, res, next),
      );
      await app.listen(3000);
      return app;
    })
    .catch((error: unknown) => {
      application = undefined;
      throw error;
    });
  return application;
}

export default {
  scheduled(controller, bindings) {
    if (controller.cron !== '0 3 * * *' && controller.cron !== '0 * * * *')
      return;

    return withTraceId(randomUUID(), async () => {
      const prisma = new PrismaService(bindings.DB);
      try {
        if (controller.cron === '0 3 * * *') {
          const cleanup = new FeedbackScreenshotCleanupService(
            prisma,
            feedbackToken(bindings),
          );
          await cleanup.run(controller.scheduledTime);
        } else {
          const posting = new PostingRepository(bindings.DB, prisma);
          const scheduler = new RecurringSchedulerService(
            bindings.DB,
            prisma,
            posting,
          );
          await scheduler.run(controller.scheduledTime);
        }
      } finally {
        await prisma.$disconnect();
      }
    });
  },
  fetch(request, bindings, context) {
    const traceId = randomUUID();
    return withTraceId(traceId, async () => {
      try {
        // Initialize in the first request context, never perform I/O at module load.
        await initialize();
        if (!handler.fetch) throw new Error('Node HTTP handler is unavailable');
        const headers = new Headers(request.headers);
        headers.set(INTERNAL_TRACE_HEADER, traceId);
        headers.set('x-internal-request-origin', new URL(request.url).origin);
        headers.set(
          'x-internal-client-ip',
          request.headers.get('cf-connecting-ip') || 'unknown',
        );
        return await handler.fetch(
          new Request(request, { headers }) as typeof request,
          bindings,
          context,
        );
      } catch (error) {
        const errorMessage = 'Worker could not process the HTTP request';
        logEvent('error', 'worker.request.failed', errorMessage, {
          errorMessage,
          status: 503,
          method: request.method,
          ...errorDetails(error),
        });
        return Response.json(
          { status: 'error' },
          { status: 503, headers: { [TRACE_HEADER]: traceId } },
        );
      }
    });
  },
} satisfies ExportedHandler<Env>;
