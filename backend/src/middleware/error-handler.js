const { log, logError } = require('../logger');

/**
 * Enhanced error handler middleware with:
 * - Request ID tracking for debugging
 * - Proper HTTP status codes based on error type
 * - Structured JSON error responses
 * - Detailed logging
 */
const DEBUG_ENVIRONMENTS = new Set(['development', 'test']);

function errorHandler(err, req, res, _next) {
  if (err.code === 'SENDING_PAUSED') {
    return res.status(503).json({ error: 'Sending is paused on this instance', code: 'SENDING_PAUSED' });
  }
  // Generate request ID if not present (for correlation)
  const requestId = req.id || req.headers['x-request-id'] || generateRequestId();

  // Determine status code based on error type
  let statusCode = 500;
  let errorCode = 'INTERNAL_ERROR';
  let message = 'Internal Server Error';
  let details;

  // Handle different error types
  if (err.name === 'ValidationError') {
    statusCode = 400;
    errorCode = err.code || 'VALIDATION_ERROR';
    message = err.message || 'Validation failed';
    details = err.details || err.errors;
  } else if (err.name === 'UnauthorizedError' || err.statusCode === 401) {
    statusCode = 401;
    errorCode = err.code || 'UNAUTHORIZED';
    message = err.message || 'Unauthorized';
  } else if (err.name === 'ForbiddenError' || err.statusCode === 403) {
    statusCode = 403;
    errorCode = err.code || 'FORBIDDEN';
    message = err.message || 'Forbidden';
  } else if (err.name === 'NotFoundError' || err.statusCode === 404) {
    statusCode = 404;
    errorCode = 'NOT_FOUND';
    message = err.message || 'Resource not found';
  } else if (err.name === 'ConflictError' || err.statusCode === 409) {
    statusCode = 409;
    errorCode = 'CONFLICT';
    message = err.message || 'Resource conflict';
    details = err.details || undefined;
  } else if (err.name === 'RateLimitError' || err.statusCode === 429) {
    statusCode = 429;
    errorCode = err.code || 'RATE_LIMIT_EXCEEDED';
    message = err.message || 'Too many requests';
  } else if (err.statusCode >= 400 && err.statusCode < 600) {
    // Use error's status code if it's a valid HTTP status
    statusCode = err.statusCode;
    errorCode = err.code || 'HTTP_ERROR';
    message = err.message || 'Request failed';
  } else if (err.message) {
    message = err.message;
  }

  // Log error with context
  logError(err, {
    requestId,
    path: req.path,
    method: req.method,
    statusCode,
    errorCode,
    query: req.query,
    body: req.method !== 'GET' ? sanitizeBody(req.body, req.path) : undefined,
    userAgent: req.headers['user-agent'],
    ip: req.ip || req.connection.remoteAddress,
    // ClickHouse's own reason (out of memory, bad query): for our log only, never the caller.
    ...(err.name === 'ClickHouseError' && err.body ? { reason: String(err.body).slice(0, 500) } : {}),
  });

  // Build error response
  const errorResponse = {
    error: message,
    code: errorCode,
    requestId,
    timestamp: new Date().toISOString(),
  };

  // Stack traces are opt-in: production runs without NODE_ENV set, so the old
  // `!== 'production'` check sent server paths to every API caller there.
  if (DEBUG_ENVIRONMENTS.has(process.env.NODE_ENV)) {
    errorResponse.details = details;
    errorResponse.stack = err.stack;
    errorResponse.path = req.path;
  } else if (details) {
    // Include details even in production for validation errors
    errorResponse.details = details;
  }

  // Send JSON response
  res.status(statusCode).json(errorResponse);
}

/**
 * Generate a unique request ID
 */
function generateRequestId() {
  return `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * Sanitize request body to remove sensitive data before logging
 */
function sanitizeBody(body, path = '') {
  if (!body || typeof body !== 'object') {
    return body;
  }

  const sanitized = { ...body };
  const sensitiveFields = ['password', 'passphrase', 'backupPassphrase', 'secret', 'token', 'mfaToken', 'apiKey', 'api_key', 'authorization', 'setupCode', 'setup_code'];

  for (const field of sensitiveFields) {
    if (field in sanitized) {
      sanitized[field] = '[REDACTED]';
    }
  }

  if (String(path).includes('/auth/mfa') && 'code' in sanitized) sanitized.code = '[REDACTED]';

  return sanitized;
}

module.exports = errorHandler;
module.exports.sanitizeBody = sanitizeBody;
