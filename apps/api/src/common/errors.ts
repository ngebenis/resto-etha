import { HttpException, HttpStatus } from '@nestjs/common';

export class AppError extends HttpException {
  constructor(
    public readonly code: string,
    message: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
    public readonly details: unknown[] = [],
  ) {
    super({ code, message, details }, status);
  }
}
export const notFound = (what: string) => new AppError('NOT_FOUND', `${what} tidak ditemukan`, HttpStatus.NOT_FOUND);
export const conflict = (code: string, msg: string, details: unknown[] = []) => new AppError(code, msg, HttpStatus.CONFLICT, details);
export const badRequest = (code: string, msg: string) => new AppError(code, msg, HttpStatus.BAD_REQUEST);
export const forbidden = (msg = 'Tidak punya izin untuk aksi ini') => new AppError('FORBIDDEN', msg, HttpStatus.FORBIDDEN);
