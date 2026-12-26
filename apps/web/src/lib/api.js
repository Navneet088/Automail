// Lightweight fetch wrapper for the AutoMail API.
// - Access token lives only in memory (never localStorage) and is attached as a Bearer header.
// - The refresh token is an HttpOnly cookie; on a 401 the wrapper refreshes once and retries.
// - All API errors are normalised into ApiError with code / details / status.

export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '');

let accessToken = null;
let refreshPromise = null;
let sessionExpiredHandler = null;

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'REQUEST_FAILED', details = null, requestId = null } = {}) {
    super(message || 'Request failed');
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

export function setAccessToken(token) {
  accessToken = token || null;
}
export function getAccessToken() {
  return accessToken;
}
export function onSessionExpired(handler) {
  sessionExpiredHandler = handler;
}

function buildUrl(path, query) {
  const base = path.startsWith('http') ? path : `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return base;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) value.forEach((v) => params.append(key, String(v)));
    else params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

async function parseResponse(res) {
  const text = await res.text();
  if (!text) return { json: null, text: '' };
  try {
    return { json: JSON.parse(text), text };
  } catch {
    return { json: null, text };
  }
}

function toError(res, json, text) {
  const err = json?.error || {};
  return new ApiError(json?.message || (res.status >= 500 ? 'The server had a problem. Please try again.' : 'Request failed'), {
    status: res.status,
    code: err.code || (res.status === 0 ? 'NETWORK_ERROR' : `HTTP_${res.status}`),
    details: err.details ?? null,
    requestId: json?.meta?.requestId || res.headers.get('x-request-id'),
  });
}

async function doRefresh() {
  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const { json } = await parseResponse(res);
    if (!res.ok || !json?.success) return null;
    accessToken = json.data.accessToken;
    return json.data;
  } catch {
    return null;
  }
}

/** Single-flight refresh: concurrent 401s share one refresh request (rotating tokens stay valid). */
export function refreshSession() {
  if (!refreshPromise) {
    refreshPromise = doRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

/**
 * Core request. Returns the full envelope { success, message, data, meta }.
 */
export async function apiRequest(path, options = {}) {
  const {
    method = 'GET',
    body,
    query,
    signal,
    headers = {},
    skipAuth = false,
    skipRefresh = false,
    retried = false,
    raw = false,
    formData,
  } = options;

  const url = buildUrl(path, query);
  const finalHeaders = { Accept: 'application/json', ...headers };
  if (body !== undefined && !formData) finalHeaders['Content-Type'] = 'application/json';
  if (!skipAuth && accessToken) finalHeaders.Authorization = `Bearer ${accessToken}`;

  let res;
  try {
    res = await fetch(url, {
      method,
      headers: finalHeaders,
      credentials: 'include',
      signal,
      body: formData || (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError('Cannot reach the AutoMail API. Is the server running?', { status: 0, code: 'NETWORK_ERROR' });
  }

  if (raw) {
    if (!res.ok) {
      const { json, text } = await parseResponse(res);
      throw toError(res, json, text);
    }
    return res;
  }

  const { json, text } = await parseResponse(res);

  if (res.status === 401 && !skipAuth && !skipRefresh && !retried) {
    const code = json?.error?.code;
    // Only try to recover from expired/missing access tokens; never retry failed logins.
    if (['TOKEN_EXPIRED', 'UNAUTHORIZED', 'INVALID_TOKEN'].includes(code) || code === undefined) {
      const refreshed = await refreshSession();
      if (refreshed) {
        return apiRequest(path, { ...options, retried: true });
      }
      accessToken = null;
      if (sessionExpiredHandler) sessionExpiredHandler();
    }
  }

  if (!res.ok || json?.success === false) {
    throw toError(res, json, text);
  }

  if (json === null) {
    // Non-JSON success (should be rare); wrap it so callers can rely on the envelope shape.
    return { success: true, message: 'OK', data: text, meta: { requestId: res.headers.get('x-request-id') } };
  }
  return json;
}

export const api = {
  get: (path, options) => apiRequest(path, { ...options, method: 'GET' }),
  post: (path, body, options) => apiRequest(path, { ...options, method: 'POST', body }),
  put: (path, body, options) => apiRequest(path, { ...options, method: 'PUT', body }),
  patch: (path, body, options) => apiRequest(path, { ...options, method: 'PATCH', body }),
  delete: (path, options) => apiRequest(path, { ...options, method: 'DELETE' }),
};

/** Download an authenticated file (CSV export, attachment) through a blob URL. */
export async function downloadFile(path, { filename, query } = {}) {
  const res = await apiRequest(path, { raw: true, query });
  const blob = await res.blob();
  let name = filename;
  if (!name) {
    const cd = res.headers.get('content-disposition') || '';
    const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    const plain = /filename="?([^";]+)"?/i.exec(cd);
    name = star ? decodeURIComponent(star[1]) : plain ? plain[1] : 'download';
  }
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
  return name;
}
