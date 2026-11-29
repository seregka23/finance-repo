import 'reflect-metadata';
import { httpServerHandler } from 'cloudflare:node';
import { NestFactory } from '@nestjs/core';
import { INestApplication } from '@nestjs/common';
import { WorkerModule } from './worker.module.js';
import express from 'express';
import type { Database } from './database/database.types.js';
import type { DatabasePrismaClient } from './database/prisma-client.js';

type CommonBindings = Pick<
  Env,
  'APP_ENVIRONMENT' | 'INFRASTRUCTURE_PROBE_ENABLED'
>;

export function createWorker<
  Bindings extends CommonBindings,
  Source extends Database,
>(
  database: (bindings: Bindings) => Source,
  prisma: (database: Source) => DatabasePrismaClient,
  withRequest?: (
    bindings: Bindings,
    context: ExecutionContext,
    handle: () => Promise<Response>,
  ) => Promise<Response>,
): ExportedHandler<Bindings> {
  const handler = httpServerHandler({ port: 3000 });
  let application: Promise<INestApplication> | undefined;

  function initialize(env: Bindings): Promise<INestApplication> {
    const db = database(env);
    application ??= NestFactory.create(
      WorkerModule.register(
        db,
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
        'GITHUB_FEEDBACK_TOKEN' in env &&
          typeof env.GITHUB_FEEDBACK_TOKEN === 'string'
          ? env.GITHUB_FEEDBACK_TOKEN
          : null,
        prisma(db),
      ),
      {
        logger: ['error', 'warn'],
        abortOnError: false,
      },
    )
      .then(async (app) => {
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

  return {
    async fetch(request, bindings, context) {
      const handle = async () => {
        // Initialize in the first request context, never perform I/O at module load.
        await initialize(bindings);
        if (!handler.fetch) throw new Error('Node HTTP handler is unavailable');
        const headers = new Headers(request.headers);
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
      };
      try {
        return await (withRequest
          ? withRequest(bindings, context, handle)
          : handle());
      } catch {
        return Response.json({ status: 'error' }, { status: 503 });
      }
    },
  };
}
