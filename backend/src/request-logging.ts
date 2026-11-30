import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { logEvent, withTraceId } from './backend-logger.js';

export const TRACE_HEADER = 'X-Trace-Id';
export const INTERNAL_TRACE_HEADER = 'x-internal-trace-id';

export function traceIdFromResponse(response: Response): string | undefined {
  const value = response.getHeader(TRACE_HEADER);
  return typeof value === 'string' ? value : undefined;
}

export function routeTemplate(request: Request): string | undefined {
  const route: { path?: unknown } | undefined = request.route;
  return typeof route?.path === 'string' ? route.path : undefined;
}

export function requestLogging(fromWorker = false): RequestHandler {
  return (request, response, next) => {
    // The Worker overwrites the internal header before forwarding requests.
    const traceId =
      (fromWorker ? request.get(INTERNAL_TRACE_HEADER) : undefined) ??
      randomUUID();
    const startedAt = performance.now();
    const method = request.method;
    response.setHeader(TRACE_HEADER, traceId);
    response.once('close', () => {
      const fields = {
        traceId,
        method,
        route: routeTemplate(request),
        durationMs: Math.round(performance.now() - startedAt),
      };
      if (!response.writableFinished) {
        logEvent(
          'warn',
          'http.request.aborted',
          'HTTP request aborted',
          fields,
        );
        return;
      }
      const status = response.statusCode;
      const severity =
        status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
      logEvent(severity, 'http.request.completed', `HTTP ${status}`, {
        ...fields,
        status,
      });
    });
    withTraceId(traceId, () => {
      logEvent('info', 'http.request.started', 'HTTP request started', {
        method,
      });
      next();
    });
  };
}
