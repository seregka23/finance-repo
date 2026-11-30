import { Controller, Get, HttpException } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { ApiErrorFilter } from './auth/api-error.filter.js';
import { logEvent, nestLogger } from './backend-logger.js';
import { INTERNAL_TRACE_HEADER, requestLogging } from './request-logging.js';

@Controller('api/v1/log-test')
class LogTestController {
  @Get('success/:id')
  async success() {
    await Promise.resolve();
    logEvent('info', 'test.operation', 'Test operation');
    return { ok: true };
  }

  @Get('failure/:id')
  async failure() {
    await Promise.resolve();
    throw new HttpException(
      {
        error: { code: 'EXTERNAL_FAILURE', message: 'External service failed' },
      },
      502,
    );
  }

  @Get('unexpected')
  unexpected() {
    throw new Error('private exception data');
  }
}

it('correlates concurrent HTTP and service events and logs safe error details', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const testingModule = await Test.createTestingModule({
    controllers: [LogTestController],
  })
    .setLogger(nestLogger)
    .compile();
  const app = testingModule.createNestApplication();
  app.use(requestLogging());
  app.useGlobalFilters(new ApiErrorFilter(app.get(HttpAdapterHost)));
  await app.init();
  try {
    const server = request(app.getHttpServer());
    const [success, failure, unexpected] = await Promise.all([
      server
        .get('/api/v1/log-test/success/private-id?secret=private-query')
        .set(INTERNAL_TRACE_HEADER, 'forged')
        .expect(200),
      server.get('/api/v1/log-test/failure/private-id').expect(502),
      server.get('/api/v1/log-test/unexpected').expect(500),
    ]);
    const successTrace = success.get('X-Trace-Id');
    const failureTrace = failure.get('X-Trace-Id');
    expect(
      new Set([successTrace, failureTrace, unexpected.get('X-Trace-Id')]).size,
    ).toBe(3);
    expect(successTrace).toMatch(/^[0-9a-f-]{36}$/);
    const entries = [...info.mock.calls, ...error.mock.calls].map(
      ([log]) => log,
    );
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: 'nest.log' }),
        expect.objectContaining({
          event: 'http.request.started',
          traceId: successTrace,
          method: 'GET',
        }),
        expect.objectContaining({
          event: 'test.operation',
          traceId: successTrace,
        }),
        expect.objectContaining({
          event: 'http.request.completed',
          traceId: successTrace,
          route: '/api/v1/log-test/success/:id',
          status: 200,
        }),
        expect.objectContaining({
          event: 'http.request.failed',
          traceId: failureTrace,
          errorMessage: 'External service failed',
          code: 'EXTERNAL_FAILURE',
          status: 502,
        }),
        expect.objectContaining({
          event: 'http.request.failed',
          traceId: unexpected.get('X-Trace-Id'),
          errorType: 'Error',
          status: 500,
        }),
      ]),
    );
    expect(JSON.stringify(entries)).not.toMatch(
      /private-id|private-query|private exception data|forged/,
    );
  } finally {
    await app.close();
    info.mockRestore();
    error.mockRestore();
  }
});
