import { badRequest } from '../utils/errors.js';

/**
 * Validate and coerce request input with a Zod schema.
 * Express 5's req.query is a getter, so parsed values live in req.valid[source].
 */
export function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const input = source === 'body' ? req.body ?? {} : source === 'query' ? req.query : req.params;
    const result = schema.safeParse(input);
    if (!result.success) {
      const issues = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      return next(badRequest('Please check the highlighted fields', 'VALIDATION_ERROR', issues));
    }
    req.valid = req.valid || {};
    req.valid[source] = result.data;
    if (source === 'body') req.body = result.data;
    return next();
  };
}
