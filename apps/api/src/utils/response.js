export function success(res, data = null, options = {}) {
  const { message = 'Request completed', status = 200, meta = {} } = options;
  return res.status(status).json({
    success: true,
    message,
    data,
    meta: { requestId: res.req?.id, ...meta },
  });
}

export function paginated(res, items, pagination, options = {}) {
  return success(res, items, {
    ...options,
    meta: { ...(options.meta || {}), pagination },
  });
}
