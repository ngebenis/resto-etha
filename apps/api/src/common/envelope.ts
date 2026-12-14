import { ArgumentsHost, CallHandler, Catch, ExceptionFilter, ExecutionContext, HttpException, Injectable, Logger, NestInterceptor, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { map, Observable } from 'rxjs';

export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request & { requestId?: string }, res: Response, next: NextFunction) {
    const incoming = req.header('x-request-id');
    req.requestId = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('x-request-id', req.requestId);
    next();
  }
}

@Injectable()
export class EnvelopeInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest();
    return next.handle().pipe(map((data) => ({ success: true, data: data ?? null, meta: { requestId: req.requestId } })));
  }
}

const PG_MAP: Record<string, [number, string, string]> = {
  '23505': [409, 'CONFLICT', 'Data duplikat atau bentrok'],
  '23503': [409, 'REFERENCE_ERROR', 'Data terkait tidak valid atau masih dipakai'],
  '23514': [400, 'CONSTRAINT_VIOLATION', 'Data melanggar aturan validasi'],
  '23502': [400, 'CONSTRAINT_VIOLATION', 'Field wajib tidak boleh kosong'],
  '22P02': [400, 'VALIDATION_ERROR', 'Format data tidak valid'],
};

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { requestId?: string }>();
    const res = ctx.getResponse<Response>();
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'Terjadi kesalahan pada server';
    let details: unknown[] = [];

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse() as string | { code?: string; message?: string | string[]; details?: unknown[] };
      if (typeof body === 'object' && body.code) {
        code = body.code;
        message = String(body.message);
        details = body.details ?? [];
      } else if (typeof body === 'object' && Array.isArray(body.message)) {
        code = 'VALIDATION_ERROR';
        message = 'Input tidak valid';
        details = body.message;
      } else {
        code = status === 404 ? 'NOT_FOUND' : status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR';
        message = typeof body === 'string' ? body : String(body.message ?? exception.message);
      }
    } else if (exception && typeof exception === 'object' && 'code' in exception && PG_MAP[(exception as { code: string }).code]) {
      [status, code, message] = PG_MAP[(exception as { code: string }).code];
      this.log.warn(`pg ${(exception as { code: string }).code}: ${(exception as unknown as Error).message} [${req.requestId}]`);
    } else {
      this.log.error(`Unhandled [${req.requestId}] ${(exception as Error)?.stack ?? exception}`);
    }
    res.status(status).json({ success: false, error: { code, message, details }, meta: { requestId: req.requestId } });
  }
}
