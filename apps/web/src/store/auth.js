import { useSyncExternalStore } from 'react';
import { api, getAccessToken, setAccessToken, refreshSession, onSessionExpired } from '@/lib/api.js';
import { queryClient } from '@/lib/query-client.js';

// Lightweight external store for auth state. The access token lives only in memory
// (inside lib/api.js); the refresh token stays in an HttpOnly cookie.
let state = { user: null, status: 'loading' }; // loading | authenticated | unauthenticated
const listeners = new Set();

function emit() {
  for (const listener of listeners) listener();
}

function setState(next) {
  state = { ...state, ...next };
  emit();
}

let initialized = false;

export async function bootstrapAuth() {
  if (initialized) return state;
  initialized = true;
  try {
    const data = await refreshSession();
    if (data?.accessToken && data?.user) {
      queryClient.clear();
      setState({ user: data.user, status: 'authenticated' });
    } else {
      setAccessToken(null);
      setState({ user: null, status: 'unauthenticated' });
    }
  } catch {
    setState({ user: null, status: 'unauthenticated' });
  }
  return state;
}

onSessionExpired(() => {
  queryClient.clear();
  setState({ user: null, status: 'unauthenticated' });
});

export async function loginRequest({ email, password }) {
  const res = await api.post('/auth/login', { email, password }, { skipAuth: true, skipRefresh: true });
  const data = res.data;
  queryClient.clear();
  setAccessToken(data.accessToken);
  setState({ user: data.user, status: 'authenticated' });
  return data;
}

export async function registerRequest({ name, email, password }) {
  const res = await api.post('/auth/register', { name, email, password }, { skipAuth: true, skipRefresh: true });
  const data = res.data;
  queryClient.clear();
  setAccessToken(data.accessToken);
  setState({ user: data.user, status: 'authenticated' });
  return data;
}

export async function logoutRequest() {
  try {
    await api.post('/auth/logout', {});
  } catch {
    // Even if the server session was already gone, clear local state.
  }
  queryClient.clear();
  setAccessToken(null);
  setState({ user: null, status: 'unauthenticated' });
}

export function setCurrentUser(user) {
  if (!user) return;
  setState({ user });
}

export function patchCurrentUser(patch) {
  if (!state.user) return;
  setState({ user: { ...state.user, ...patch } });
}

/** Refresh the user profile from /auth/me (e.g. after email verification). */
export async function reloadCurrentUser() {
  if (!getAccessToken()) return null;
  try {
    const res = await api.get('/auth/me');
    setCurrentUser(res.data.user);
    return res.data.user;
  } catch {
    return null;
  }
}

export function useAuth() {
  const snapshot = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => state,
  );
  return {
    ...snapshot,
    isAuthenticated: snapshot.status === 'authenticated',
    login: loginRequest,
    register: registerRequest,
    logout: logoutRequest,
    setCurrentUser,
    patchCurrentUser,
    reloadCurrentUser,
  };
}
