import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const mocks = vi.hoisted(() => {
  const state = { handlers: [] };
  return {
    state,
    api: { post: vi.fn(), get: vi.fn() },
    getAccessToken: vi.fn(),
    setAccessToken: vi.fn(),
    refreshSession: vi.fn(),
    onSessionExpired: vi.fn((handler) => { state.handlers.push(handler); }),
    queryClear: vi.fn(),
  };
});

vi.mock('@/lib/api.js', () => ({
  api: mocks.api,
  getAccessToken: mocks.getAccessToken,
  setAccessToken: mocks.setAccessToken,
  refreshSession: mocks.refreshSession,
  onSessionExpired: mocks.onSessionExpired,
}));
vi.mock('@/lib/query-client.js', () => ({ queryClient: { clear: mocks.queryClear } }));

/** Fresh module instance per test so the one-time `initialized` flag and store state start clean. */
async function loadStore() {
  vi.resetModules();
  return import('./auth.js');
}

const user = { id: 'u1', name: 'Ava Chen', email: 'ava@example.com', role: 'user' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.handlers.length = 0;
});

describe('auth store bootstrap', () => {
  it('restores an authenticated session from the refresh cookie exactly once', async () => {
    mocks.refreshSession.mockResolvedValue({ accessToken: 'restored-token', user });
    const auth = await loadStore();
    const { result } = renderHook(() => auth.useAuth());
    expect(result.current.status).toBe('loading');
    expect(result.current.user).toBeNull();

    let state;
    await act(async () => {
      state = await auth.bootstrapAuth();
    });
    expect(state).toEqual({ user, status: 'authenticated' });
    expect(result.current.status).toBe('authenticated');
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.user).toEqual(user);
    expect(mocks.queryClear).toHaveBeenCalledTimes(1);
    expect(mocks.setAccessToken).not.toHaveBeenCalled();

    await auth.bootstrapAuth();
    expect(mocks.refreshSession).toHaveBeenCalledTimes(1);
    expect(mocks.queryClear).toHaveBeenCalledTimes(1);
  });

  it('marks the session unauthenticated when no refresh session exists', async () => {
    mocks.refreshSession.mockResolvedValue(null);
    const auth = await loadStore();
    const state = await auth.bootstrapAuth();
    expect(state).toEqual({ user: null, status: 'unauthenticated' });
    expect(mocks.setAccessToken).toHaveBeenCalledWith(null);
    expect(mocks.queryClear).not.toHaveBeenCalled();
  });

  it('marks the session unauthenticated when bootstrap fails and does not retry on later calls', async () => {
    mocks.refreshSession.mockRejectedValue(new Error('network down'));
    const auth = await loadStore();
    const state = await auth.bootstrapAuth();
    expect(state).toEqual({ user: null, status: 'unauthenticated' });
    await auth.bootstrapAuth();
    expect(mocks.refreshSession).toHaveBeenCalledTimes(1);
  });

  it('registers a session-expired handler on load that clears user state and cache', async () => {
    const auth = await loadStore();
    expect(mocks.onSessionExpired).toHaveBeenCalledTimes(1);
    expect(mocks.state.handlers).toHaveLength(1);

    mocks.api.post.mockResolvedValueOnce({ data: { accessToken: 'tok', user } });
    const { result } = renderHook(() => auth.useAuth());
    await act(async () => {
      await auth.loginRequest({ email: user.email, password: 'Password1' });
    });
    expect(result.current.isAuthenticated).toBe(true);

    act(() => {
      mocks.state.handlers[0]();
    });
    expect(result.current.status).toBe('unauthenticated');
    expect(result.current.user).toBeNull();
    expect(mocks.queryClear).toHaveBeenCalledTimes(2);
  });
});

describe('auth store actions', () => {
  it('loginRequest posts credentials without auth headers or refresh retries and stores the session', async () => {
    const auth = await loadStore();
    mocks.api.post.mockResolvedValueOnce({ data: { accessToken: 'login-token', user } });
    const { result } = renderHook(() => auth.useAuth());

    let returned;
    await act(async () => {
      returned = await auth.loginRequest({ email: user.email, password: 'Password1' });
    });
    expect(mocks.api.post).toHaveBeenCalledWith(
      '/auth/login',
      { email: user.email, password: 'Password1' },
      { skipAuth: true, skipRefresh: true },
    );
    expect(mocks.setAccessToken).toHaveBeenCalledWith('login-token');
    expect(mocks.queryClear).toHaveBeenCalledTimes(1);
    expect(returned).toEqual({ accessToken: 'login-token', user });
    expect(result.current.status).toBe('authenticated');
    expect(result.current.user).toEqual(user);
  });

  it('registerRequest stores the new account session the same way', async () => {
    const auth = await loadStore();
    mocks.api.post.mockResolvedValueOnce({ data: { accessToken: 'register-token', user: { ...user, id: 'u2' } } });
    const payload = { name: 'New User', email: 'new@example.com', password: 'Password1' };

    const data = await auth.registerRequest(payload);
    expect(mocks.api.post).toHaveBeenCalledWith('/auth/register', payload, { skipAuth: true, skipRefresh: true });
    expect(mocks.setAccessToken).toHaveBeenCalledWith('register-token');
    expect(data.user.id).toBe('u2');
  });

  it('logoutRequest clears local state and cache even if the API call fails', async () => {
    const auth = await loadStore();
    mocks.api.post.mockResolvedValueOnce({ data: { accessToken: 'tok', user } });
    await auth.loginRequest({ email: user.email, password: 'Password1' });
    mocks.api.post.mockRejectedValueOnce(new Error('offline'));
    mocks.queryClear.mockClear();

    const { result } = renderHook(() => auth.useAuth());
    await act(async () => {
      await auth.logoutRequest();
    });
    expect(mocks.api.post).toHaveBeenLastCalledWith('/auth/logout', {});
    expect(mocks.setAccessToken).toHaveBeenLastCalledWith(null);
    expect(mocks.queryClear).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('unauthenticated');
    expect(result.current.user).toBeNull();
  });

  it('setCurrentUser replaces the user, ignores null and patchCurrentUser merges fields', async () => {
    const auth = await loadStore();
    mocks.api.post.mockResolvedValueOnce({ data: { accessToken: 'tok', user } });
    const { result } = renderHook(() => auth.useAuth());
    await act(async () => {
      await auth.loginRequest({ email: user.email, password: 'Password1' });
    });

    act(() => auth.patchCurrentUser({ name: 'Ava Patel', timezone: 'Asia/Kolkata' }));
    expect(result.current.user).toEqual({ ...user, name: 'Ava Patel', timezone: 'Asia/Kolkata' });

    act(() => auth.patchCurrentUser({ preferences: { notifications: { scheduler: false } } }));
    expect(result.current.user.name).toBe('Ava Patel');
    expect(result.current.user.preferences).toEqual({ notifications: { scheduler: false } });

    act(() => auth.setCurrentUser(null));
    expect(result.current.user.id).toBe('u1');

    act(() => auth.setCurrentUser({ id: 'u9', name: 'Replacement' }));
    expect(result.current.user).toEqual({ id: 'u9', name: 'Replacement' });
  });

  it('reloadCurrentUser only fetches with a live access token and tolerates failures', async () => {
    const auth = await loadStore();
    mocks.getAccessToken.mockReturnValue(null);
    expect(await auth.reloadCurrentUser()).toBeNull();
    expect(mocks.api.get).not.toHaveBeenCalled();

    mocks.getAccessToken.mockReturnValue('tok');
    mocks.api.get.mockResolvedValueOnce({ data: { user: { ...user, emailVerified: true } } });
    const refreshed = await auth.reloadCurrentUser();
    expect(mocks.api.get).toHaveBeenCalledWith('/auth/me');
    expect(refreshed.emailVerified).toBe(true);

    mocks.api.get.mockRejectedValueOnce(new Error('expired'));
    expect(await auth.reloadCurrentUser()).toBeNull();
  });

  it('useAuth exposes bound action helpers alongside the state snapshot', async () => {
    const auth = await loadStore();
    const { result } = renderHook(() => auth.useAuth());
    expect(result.current.login).toBe(auth.loginRequest);
    expect(result.current.register).toBe(auth.registerRequest);
    expect(result.current.logout).toBe(auth.logoutRequest);
    expect(result.current.setCurrentUser).toBe(auth.setCurrentUser);
    expect(result.current.patchCurrentUser).toBe(auth.patchCurrentUser);
    expect(result.current.reloadCurrentUser).toBe(auth.reloadCurrentUser);
  });
});
