import { AsyncLocalStorage } from 'node:async_hooks';
import type { LoggerService } from '@nestjs/common';

type Level = 'debug' | 'info' | 'warn' | 'error';
type Fields = Record<string, string | number | boolean | undefined>;

const traceContext = new AsyncLocalStorage<string>();

export function withTraceId<T>(traceId: string, callback: () => T): T {
  return traceContext.run(traceId, callback);
}

export function logEvent(
  level: Level,
  event: string,
  message: string,
  fields: Fields = {},
): void {
  const { traceId = traceContext.getStore(), ...attributes } = fields;
  console[level]({
    ...attributes,
    level,
    event,
    message,
    timestamp: new Date().toISOString(),
    traceId,
  });
}

export function errorDetails(error: unknown): Fields {
  if (!(error instanceof Error)) return { errorType: typeof error };

  // Parser and database errors can contain request data or query arguments.
  // Keep just the exception type and a source location from the actual frames.
  const location = error.stack?.match(
    /^[ \t]+at [^\r\n]*?((?:backend\/)?(?:src|dist)\/[\w./-]+\.[cm]?[jt]s:\d+:\d+|worker\.js:\d+:\d+)\)?$/m,
  );
  return {
    errorType:
      error instanceof DOMException ? error.name : error.constructor.name,
    errorLocation: location?.[1],
  };
}

function logNest(level: Level, message: unknown, context?: unknown): void {
  // Nest's base filter also reports unknown errors. Our HTTP filter supplies
  // the request context and safe diagnostics for that same exception.
  if (context === 'ExceptionsHandler') return;
  const fields = {
    context:
      typeof context === 'string' && /^[\w.-]+$/.test(context)
        ? context
        : undefined,
  };
  if (typeof message === 'string') {
    logEvent(level, 'nest.log', message, fields);
  } else {
    const description =
      message instanceof Error ? message.constructor.name : 'NestJS event';
    logEvent(level, 'nest.log', description, {
      ...fields,
      ...errorDetails(message),
    });
  }
}

export const nestLogger: LoggerService = {
  log: (message: unknown, ...params: unknown[]) =>
    logNest('info', message, params.at(-1)),
  error: (message: unknown, ...params: unknown[]) =>
    logNest('error', message, params.at(-1)),
  warn: (message: unknown, ...params: unknown[]) =>
    logNest('warn', message, params.at(-1)),
  debug: (message: unknown, ...params: unknown[]) =>
    logNest('debug', message, params.at(-1)),
  verbose: (message: unknown, ...params: unknown[]) =>
    logNest('debug', message, params.at(-1)),
  fatal: (message: unknown, ...params: unknown[]) =>
    logNest('error', message, params.at(-1)),
};
