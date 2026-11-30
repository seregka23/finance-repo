import { randomUUID } from 'node:crypto';
import type { RequestHandler, Response } from 'express';

export const TRACE_HEADER = 'X-Trace-Id';
export const INTERNAL_TRACE_HEADER = 'x-internal-trace-id';

export function traceIdFromResponse(response: Response): string | undefined {
  const value = response.getHeader(TRACE_HEADER);
  return typeof value === 'string' ? value : undefined;
}

export function logBackendError(
  event: string,
  traceId: string | undefined,
  status: number,
  exception: unknown,
  code?: string,
): void {
  console.error({
    event,
    traceId,
    status,
    code,
    errorType:
      exception instanceof Error
        ? exception.constructor.name
        : typeof exception,
  });
}

export function requestLogging(fromWorker = false): RequestHandler {
  return (request, response, next) => {
    // The Worker overwrites the internal header before forwarding requests.
    const traceId =
      (fromWorker ? request.get(INTERNAL_TRACE_HEADER) : undefined) ??
      randomUUID();
    const startedAt = performance.now();
    response.setHeader(TRACE_HEADER, traceId);
    response.once('close', () => {
      const completed = response.writableFinished;
      const status = completed ? response.statusCode : undefined;
      const route: { path?: unknown } | undefined = request.route;
      const entry = {
        event: completed ? 'http.request.completed' : 'http.request.aborted',
        traceId,
        method: request.method,
        route: typeof route?.path === 'string' ? route.path : undefined,
        status,
        durationMs: Math.round(performance.now() - startedAt),
      };
      if (status !== undefined && status >= 500) {
        console.error(entry);
      } else if (!completed || (status !== undefined && status >= 400)) {
        console.warn(entry);
      } else {
        console.info(entry);
      }
    });
    next();
  };
}
