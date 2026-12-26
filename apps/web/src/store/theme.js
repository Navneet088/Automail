import { create } from 'zustand';

const STORAGE_KEY = 'automail-theme';

function systemPrefersDark() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
}

function readStored() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return ['light', 'dark', 'system'].includes(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

function resolve(theme) {
  if (theme === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return theme;
}

function apply(resolved) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  document.documentElement.style.colorScheme = resolved;
}

const initialTheme = readStored();
apply(resolve(initialTheme));

let mediaBound = false;

export const useThemeStore = create((set, get) => ({
  theme: initialTheme,
  resolved: resolve(initialTheme),
  setTheme(theme) {
    const next = ['light', 'dark', 'system'].includes(theme) ? theme : 'system';
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* storage unavailable */
    }
    const resolved = resolve(next);
    apply(resolved);
    set({ theme: next, resolved });
  },
  toggleTheme() {
    get().setTheme(get().resolved === 'dark' ? 'light' : 'dark');
  },
  syncSystem() {
    const { theme } = get();
    if (theme !== 'system') return;
    const resolved = resolve('system');
    apply(resolved);
    set({ resolved });
  },
}));

if (typeof window !== 'undefined' && !mediaBound) {
  mediaBound = true;
  window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', () => {
    useThemeStore.getState().syncSystem();
  });
}
