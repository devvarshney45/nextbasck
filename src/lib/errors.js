'use strict';

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const E = {
  badRequest: (message, code = 'BAD_REQUEST', details) => new AppError(400, code, message, details),
  unauthorized: (message = 'Not authorised', code = 'UNAUTHORIZED') => new AppError(401, code, message),
  forbidden: (message = 'Forbidden', code = 'FORBIDDEN', details) => new AppError(403, code, message, details),
  notFound: (message = 'Not found', code = 'NOT_FOUND') => new AppError(404, code, message),
  conflict: (message, code = 'CONFLICT', details) => new AppError(409, code, message, details),
  gone: (message, code = 'GONE') => new AppError(410, code, message),
  unprocessable: (message, code = 'UNPROCESSABLE', details) => new AppError(422, code, message, details),
  tooMany: (message, code = 'RATE_LIMITED', details) => new AppError(429, code, message, details),
  unavailable: (message, code = 'UNAVAILABLE') => new AppError(503, code, message),
};

module.exports = { AppError, E };
