export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const notFound = (what = 'resource') => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const forbidden = (message = 'not allowed', code = 'FORBIDDEN') => new AppError(403, code, message);
export const unauthorized = (message = 'authentication required', code = 'UNAUTHENTICATED') => new AppError(401, code, message);
