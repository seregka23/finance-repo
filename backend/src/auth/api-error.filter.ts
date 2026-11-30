import { STATUS_CODES } from 'node:http';
import {
  ArgumentsHost,
  Catch,
  HttpException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';
import { errorDetails, logEvent } from '../backend-logger.js';
import { routeTemplate, traceIdFromResponse } from '../request-logging.js';

@Catch()
@Injectable()
export class ApiErrorFilter extends BaseExceptionFilter {
  constructor(
    adapter: HttpAdapterHost,
    @Optional() private readonly formatApiV1Errors = true,
  ) {
    super(adapter.httpAdapter);
  }

  override catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const isApiV1 =
      this.formatApiV1Errors &&
      request.path.toLowerCase().startsWith('/api/v1/');
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : !isApiV1 && this.isHttpError(exception)
          ? exception.statusCode
          : 500;
    const original =
      exception instanceof HttpException ? exception.getResponse() : null;
    const error =
      original !== null && typeof original === 'object' && 'error' in original
        ? original.error
        : undefined;
    const known = error !== undefined && typeof error === 'object';
    const code =
      error && known && 'code' in error && typeof error.code === 'string'
        ? error.code
        : undefined;
    const errorMessage =
      code &&
      error &&
      known &&
      'message' in error &&
      typeof error.message === 'string'
        ? error.message
        : (STATUS_CODES[status] ?? 'Request could not be completed');

    logEvent(
      status >= 500 ? 'error' : 'warn',
      'http.request.failed',
      errorMessage,
      {
        traceId: traceIdFromResponse(response),
        method: request.method,
        route: routeTemplate(request),
        status,
        code,
        errorMessage,
        ...errorDetails(exception),
      },
    );

    if (!isApiV1) {
      super.catch(exception, host);
      return;
    }
    if (response.headersSent) {
      response.end();
      return;
    }
    const defaults: Record<number, { code: string; message: string }> = {
      400: { code: 'INVALID_INPUT', message: 'Invalid request body' },
      404: { code: 'NOT_FOUND', message: 'Resource not found' },
      413: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' },
    };
    // Parser and unexpected errors must not echo submitted tokens or internals.
    const payload = known
      ? original
      : {
          error: defaults[status] ?? {
            code: 'INTERNAL_ERROR',
            message: 'Request could not be completed',
          },
        };
    response.setHeader('Cache-Control', 'no-store');
    response.status(status).json(payload);
  }
}
