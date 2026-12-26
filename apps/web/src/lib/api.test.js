import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  API_BASE, ApiError, api, apiRequest, setAccessToken, getAccessToken, refreshSession, onSessionExpired,
} from './api.js';

function jsonRes(status, body, headers = {}) {
  const text = body === undefined ? '' : JSON.stringify(body);
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    text: vi.fn(async () => text),
    blob: vi.fn(async () => new Blob([text], { type: 'application/json' })),
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
  };
}

const envelope = (data, extra = {}) => ({ success: true, message: 'OK', data, meta: { requestId: 'req-1', ...extra } });

describe('apiRequest', () => {
  beforeEach(() => {
    setAccessToken(null);
    onSessionExpired(null);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('defaults to the /api/v1 base and returns the parsed envelope', async () => {
    expect(API_BASE).toBe('/api/v1');
    fetch.mockResolvedValueOnce(jsonRes(200, envelope({ contacts: [] })));

    const res = await api.get('/contacts');
    expect(res).toEqual(envelope({ contacts: [] }));
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/v1/contacts');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('include');
    expect(init.body).toBeUndefined();
    expect(init.headers.Authorization).toBeUndefined();
  });

  it('attaches the bearer token, JSON content type and serialised body', async () => {
    setAccessToken('secret-token');
    fetch.mockResolvedValueOnce(jsonRes(201, envelope({ contact: { id: 'c1' } }, { requestId: 'r2' })));

    const res = await api.post('/contacts', { email: 'ava@example.com', name: 'Ava' });
    expect(res.data.contact.id).toBe('c1');
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/v1/contacts');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer secret-token');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ email: 'ava@example.com', name: 'Ava' });
  });

  it('serialises query strings, skipping empty values and repeating arrays', async () => {
    fetch.mockResolvedValueOnce(jsonRes(200, envelope([])));
    await api.get('/contacts', {
      query: { search: 'ava smith', tag: ['vip', 'lead'], page: 2, limit: 20, empty: '', nil: null, undef: undefined },
    });
    expect(fetch.mock.calls[0][0]).toBe('/api/v1/contacts?search=ava+smith&tag=vip&tag=lead&page=2&limit=20');

    fetch.mockResolvedValueOnce(jsonRes(200, envelope([])));
    await api.get('/contacts', { query: { search: '' } });
    expect(fetch.mock.calls[1][0]).toBe('/api/v1/contacts');
  });

  it('supports put, patch and delete verbs', async () => {
    fetch.mockImplementation(async () => jsonRes(200, envelope({ ok: true })));
    await api.put('/contacts/1', { name: 'A' });
    await api.patch('/contacts/1', { name: 'B' });
    await api.delete('/contacts/1');
    const calls = fetch.mock.calls.map(([url, init]) => [url, init.method, init.body]);
    expect(calls).toEqual([
      ['/api/v1/contacts/1', 'PUT', JSON.stringify({ name: 'A' })],
      ['/api/v1/contacts/1', 'PATCH', JSON.stringify({ name: 'B' })],
      ['/api/v1/contacts/1', 'DELETE', undefined],
    ]);
  });

  it('skipAuth omits the token and formData bypasses JSON encoding', async () => {
    setAccessToken('secret-token');
    fetch.mockResolvedValueOnce(jsonRes(200, envelope({ user: {} })));
    await api.post('/auth/login', { email: 'a@b.co', password: 'x' }, { skipAuth: true, skipRefresh: true });
    expect(fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();

    const form = new FormData();
    form.append('file', new Blob(['hello']), 'hello.txt');
    fetch.mockResolvedValueOnce(jsonRes(200, envelope({ uploaded: true })));
    await api.post('/files', undefined, { formData: form });
    const init = fetch.mock.calls[1][1];
    expect(init.body).toBe(form);
    expect(init.headers['Content-Type']).toBeUndefined();
  });

  it('maps API error envelopes into ApiError with status, code, details and request id', async () => {
    fetch.mockResolvedValueOnce(jsonRes(400, {
      success: false,
      message: 'Please check the highlighted fields',
      error: { code: 'VALIDATION_ERROR', details: [{ path: 'email', message: 'Enter a valid email address' }] },
      meta: { requestId: 'req-err-1' },
    }, { 'x-request-id': 'req-err-1' }));

    const error = await api.post('/contacts', { email: 'nope' }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ApiError');
    expect(error.message).toBe('Please check the highlighted fields');
    expect(error.status).toBe(400);
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.details).toEqual([{ path: 'email', message: 'Enter a valid email address' }]);
    expect(error.requestId).toBe('req-err-1');
  });

  it('falls back to header request ids and friendly messages for non-JSON failures', async () => {
    fetch.mockResolvedValueOnce(jsonRes(503, undefined, { 'X-Request-Id': 'edge-123' }));
    const unavailable = await api.get('/health').catch((e) => e);
    expect(unavailable).toBeInstanceOf(ApiError);
    expect(unavailable.status).toBe(503);
    expect(unavailable.code).toBe('HTTP_503');
    expect(unavailable.message).toBe('The server had a problem. Please try again.');
    expect(unavailable.requestId).toBe('edge-123');

    fetch.mockResolvedValueOnce(jsonRes(200, undefined));
    const wrapped = await api.get('/legacy');
    expect(wrapped).toEqual({ success: true, message: 'OK', data: '', meta: { requestId: null } });
  });

  it('uses a 404 fallback message when the error body has no message', async () => {
    fetch.mockResolvedValueOnce(jsonRes(404, { success: false }));
    const error = await api.get('/missing').catch((e) => e);
    expect(error.code).toBe('HTTP_404');
    expect(error.message).toBe('Request failed');
  });

  it('turns network failures into NETWORK_ERROR ApiErrors, but lets aborts through', async () => {
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(api.get('/contacts')).rejects.toMatchObject({ name: 'ApiError', status: 0, code: 'NETWORK_ERROR' });

    const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    fetch.mockRejectedValueOnce(abort);
    await expect(api.get('/contacts', { signal: { aborted: true } })).rejects.toBe(abort);
  });

  it('raw requests return the Response on success and throw ApiError on failure', async () => {
    const okRes = jsonRes(200, { raw: true });
    fetch.mockResolvedValueOnce(okRes);
    const res = await apiRequest('/users/me/export', { raw: true });
    expect(res).toBe(okRes);

    fetch.mockResolvedValueOnce(jsonRes(403, { success: false, message: 'Administrator access is required', error: { code: 'ADMIN_REQUIRED' }, meta: { requestId: 'r9' } }));
    await expect(apiRequest('/admin/users', { raw: true })).rejects.toMatchObject({ status: 403, code: 'ADMIN_REQUIRED', requestId: 'r9' });
  });
});

describe('session refresh', () => {
  beforeEach(() => {
    setAccessToken(null);
    onSessionExpired(null);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shares a single refresh request between concurrent 401 responses and retries both calls', async () => {
    let refreshCalls = 0;
    fetch.mockImplementation(async (url, init) => {
      if (url === '/api/v1/auth/refresh') {
        refreshCalls += 1;
        expect(init.method).toBe('POST');
        expect(init.credentials).toBe('include');
        return jsonRes(200, { success: true, data: { accessToken: 'fresh-token', user: { id: 'u1' } } });
      }
      if (init.headers.Authorization === 'Bearer fresh-token') {
        return jsonRes(200, envelope({ path: url }));
      }
      return jsonRes(401, { success: false, message: 'Token expired', error: { code: 'TOKEN_EXPIRED' }, meta: { requestId: 'r-exp' } });
    });

    setAccessToken('stale-token');
    const [contacts, templates] = await Promise.all([api.get('/contacts'), api.get('/templates')]);

    expect(contacts.data.path).toBe('/api/v1/contacts');
    expect(templates.data.path).toBe('/api/v1/templates');
    expect(refreshCalls).toBe(1);
    expect(getAccessToken()).toBe('fresh-token');
    expect(fetch).toHaveBeenCalledTimes(5); // 2 failed calls + 1 refresh + 2 retries
  });

  it('returns the same promise for overlapping refreshSession callers', async () => {
    let resolveRefresh;
    fetch.mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));

    const p1 = refreshSession();
    const p2 = refreshSession();
    expect(p1).toBe(p2);
    resolveRefresh(jsonRes(200, { success: true, data: { accessToken: 'rotated-token', user: { id: 'u1' } } }));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.accessToken).toBe('rotated-token');
    expect(r2).toBe(r1);
    expect(getAccessToken()).toBe('rotated-token');
    expect(fetch).toHaveBeenCalledTimes(1);

    // A later refresh starts a fresh request rather than reusing the settled promise.
    fetch.mockResolvedValueOnce(jsonRes(200, { success: true, data: { accessToken: 'next-token', user: { id: 'u1' } } }));
    const again = await refreshSession();
    expect(again.accessToken).toBe('next-token');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('clears the token and notifies the session-expired handler when refresh fails', async () => {
    const expired = vi.fn();
    onSessionExpired(expired);
    setAccessToken('stale-token');
    fetch.mockImplementation(async (url) => {
      if (url === '/api/v1/auth/refresh') {
        return jsonRes(401, { success: false, message: 'Session expired', error: { code: 'SESSION_EXPIRED' }, meta: { requestId: 'r' } });
      }
      return jsonRes(401, { success: false, message: 'Your session has expired. Please sign in again.', error: { code: 'TOKEN_EXPIRED' }, meta: { requestId: 'r' } });
    });

    const error = await api.get('/contacts').catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(401);
    expect(error.code).toBe('TOKEN_EXPIRED');
    expect(expired).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
  });

  it('does not refresh when the session was explicitly revoked', async () => {
    const expired = vi.fn();
    onSessionExpired(expired);
    setAccessToken('token');
    fetch.mockResolvedValueOnce(jsonRes(401, { success: false, message: 'Session is no longer valid. Please sign in again.', error: { code: 'SESSION_REVOKED' }, meta: { requestId: 'r' } }));

    await expect(api.get('/contacts')).rejects.toMatchObject({ status: 401, code: 'SESSION_REVOKED' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(expired).not.toHaveBeenCalled();
    expect(getAccessToken()).toBe('token');
  });

  it('never retries a request more than once or refreshes skipped requests', async () => {
    onSessionExpired(vi.fn());
    setAccessToken('token');
    fetch.mockImplementation(async (url) => {
      if (url === '/api/v1/auth/refresh') {
        return jsonRes(200, { success: true, data: { accessToken: 'fresh-token', user: { id: 'u1' } } });
      }
      return jsonRes(401, { success: false, message: 'Still unauthorized', error: { code: 'UNAUTHORIZED' }, meta: { requestId: 'r' } });
    });

    // Even with a "successful" refresh the retried request failing with 401 is surfaced, not looped.
    await expect(api.get('/contacts')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(fetch).toHaveBeenCalledTimes(3); // call + refresh + single retry

    fetch.mockClear();
    await expect(api.get('/contacts', { skipRefresh: true })).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
