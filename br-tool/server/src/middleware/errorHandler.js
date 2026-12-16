import { HttpError } from './httpError.js';

export function notFound(req, _res, next) {
  next(new HttpError(404, `Route not found: ${req.method} ${req.path}`));
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(config) {
  return (err, _req, res, _next) => {
    const isClientError = err instanceof HttpError || (err.status >= 400 && err.status < 500);
    const status = isClientError ? err.status : 500;
    if (status === 500) console.error(err);
    res.status(status).json({
      error: {
        message: status === 500 && config.nodeEnv === 'production' ? 'Internal Server Error' : err.message,
      },
    });
  };
}
