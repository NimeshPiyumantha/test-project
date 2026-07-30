import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import {
  ApiNoContent,
  ApiPaginated,
  ApiSuccess,
} from './api-response';

/**
 * Renders the three frozen envelope shapes. A controller value that is NOT one
 * of the marker classes is returned untouched — that is how the deliberately
 * un-enveloped routes (`/api/me`, `/health`) keep their raw bodies.
 */
@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res = context.switchToHttp().getResponse<Response>();

    return next.handle().pipe(
      map((value) => {
        if (value instanceof ApiNoContent) {
          res.status(204);
          return undefined; // empty body
        }

        if (value instanceof ApiPaginated) {
          const { docs, total, page, limit, summary } = value.input;
          res.status(200);
          return {
            success: true,
            ...(summary ? { summary } : {}),
            data: docs,
            pagination: {
              total,
              page,
              limit,
              totalPages: Math.ceil(total / limit),
            },
          };
        }

        if (value instanceof ApiSuccess) {
          res.status(value.statusCode);
          return {
            success: true,
            message: value.message,
            data: value.data,
          };
        }

        // Not a marker → raw passthrough (un-enveloped routes).
        return value;
      }),
    );
  }
}
