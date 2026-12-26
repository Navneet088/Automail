import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { format, formatDistanceToNow, isToday, isYesterday, isThisYear, parseISO, isValid } from 'date-fns';

export function cn(...inputs) {
  return twMerge(clsx(inputs));
}

export function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return isValid(value) ? value : null;
  if (typeof value === 'number') {
    const d = new Date(value);
    return isValid(d) ? d : null;
  }
  const d = parseISO(String(value));
  if (isValid(d)) return d;
  const fallback = new Date(value);
  return isValid(fallback) ? fallback : null;
}

export function formatDateTime(value, pattern = 'MMM d, yyyy · h:mm a') {
  const d = toDate(value);
  return d ? format(d, pattern) : '—';
}

export function formatDate(value, pattern = 'MMM d, yyyy') {
  const d = toDate(value);
  return d ? format(d, pattern) : '—';
}

export function formatTime(value) {
  const d = toDate(value);
  return d ? format(d, 'h:mm a') : '—';
}

/** Compact inbox-style date: time today, "Yesterday", "MMM d", or date with year. */
export function formatListDate(value) {
  const d = toDate(value);
  if (!d) return '—';
  if (isToday(d)) return format(d, 'h:mm a');
  if (isYesterday(d)) return 'Yesterday';
  if (isThisYear(d)) return format(d, 'MMM d');
  return format(d, 'MMM d, yyyy');
}

export function timeAgo(value) {
  const d = toDate(value);
  if (!d) return '—';
  return formatDistanceToNow(d, { addSuffix: true });
}

export function formatNumber(value) {
  const n = Number(value) || 0;
  return n.toLocaleString('en-US');
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let size = n / 1024;
  let i = 0;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i += 1;
  }
  return `${size >= 10 ? Math.round(size) : size.toFixed(1)} ${units[i]}`;
}

export function formatDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1000) return `${Math.round(n)}ms`;
  if (n < 60_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}s`;
  const mins = Math.floor(n / 60_000);
  if (mins < 60) return `${mins}m ${Math.round((n % 60_000) / 1000)}s`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export function formatDelay(minutes) {
  const m = Number(minutes) || 0;
  if (m === 0) return 'Immediately';
  if (m < 60) return `${m} min`;
  if (m < 1440) {
    const h = m / 60;
    return `${Number.isInteger(h) ? h : h.toFixed(1)} hour${h === 1 ? '' : 's'}`;
  }
  const d = m / 1440;
  if (Number.isInteger(d)) return `${d} day${d === 1 ? '' : 's'}`;
  if (m % 1440 === 0) return `${d} days`;
  return `${Math.floor(m / 1440)}d ${Math.round((m % 1440) / 60)}h`;
}

export function initials(name, fallback = '?') {
  const parts = String(name || '')
    .replace(/[^\p{L}\p{N}\s._-]/gu, ' ')
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (!parts.length) return fallback.toUpperCase();
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

const AVATAR_PALETTES = [
  'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300',
  'bg-violet-500/15 text-violet-600 dark:text-violet-300',
  'bg-sky-500/15 text-sky-600 dark:text-sky-300',
  'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
  'bg-amber-500/20 text-amber-700 dark:text-amber-300',
  'bg-rose-500/15 text-rose-600 dark:text-rose-300',
  'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300',
  'bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-300',
];

export function avatarColor(seed = '') {
  let hash = 0;
  const s = String(seed || '');
  for (let i = 0; i < s.length; i += 1) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTES[hash % AVATAR_PALETTES.length];
}

export function getErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  if (!err) return fallback;
  if (typeof err === 'string') return err;
  if (Array.isArray(err.details) && err.details.length) {
    // Zod-style client errors could arrive as details; prefer a readable first message.
    const first = err.details[0];
    if (first?.message) return first.message;
  }
  return err.message || fallback;
}

/** Parse a comma / semicolon / newline separated list of email addresses. */
export function parseEmailList(input) {
  return [
    ...new Set(
      String(input || '')
        .split(/[\s,;]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

export function pluralize(count, singular, plural) {
  return `${formatNumber(count)} ${Number(count) === 1 ? singular : plural || `${singular}s`}`;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** datetime-local value for a Date, in the browser's local timezone. */
export function toDateTimeLocal(date) {
  const d = date instanceof Date ? date : toDate(date) || new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Format a Date as a short relative "in 2 days" / "2 days ago" label. */
export function relativeFromNow(value) {
  const d = toDate(value);
  if (!d) return '—';
  return formatDistanceToNow(d, { addSuffix: true });
}

export function titleCase(value = '') {
  return String(value)
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function truncate(text, length = 120) {
  const s = String(text || '');
  if (s.length <= length) return s;
  return `${s.slice(0, Math.max(0, length - 1)).trimEnd()}…`;
}

export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

/** Format a date in a specific IANA timezone (falls back to the browser's local time). */
export function formatInTimezone(value, timeZone, pattern = 'MMM d, yyyy · h:mm a') {
  const d = toDate(value);
  if (!d) return '—';
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone,
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(d);
    } catch {
      /* fall through to local formatting */
    }
  }
  return format(d, pattern);
}

export const COMMON_TIMEZONES = [
  'UTC',
  'Asia/Kolkata',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Madrid',
  'Africa/Lagos',
  'Africa/Johannesburg',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'America/Sao_Paulo',
  'Australia/Sydney',
  'Pacific/Auckland',
];

export function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function timezoneLabel(tz) {
  return String(tz || 'UTC').replaceAll('_', ' ');
}

/** Plain text preview from HTML (browser-safe, uses DOMParser instead of executing scripts). */
export function htmlToText(html) {
  const s = String(html || '');
  if (!s) return '';
  if (typeof DOMParser === 'undefined') return s.replace(/<[^>]+>/g, ' ');
  try {
    const doc = new DOMParser().parseFromString(s, 'text/html');
    return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
  } catch {
    return s.replace(/<[^>]+>/g, ' ');
  }
}

/** Minutes from midnight → "22:00" for <input type="time">. */
export function minutesToTimeInput(minutes) {
  if (minutes === null || minutes === undefined) return '';
  const m = Number(minutes);
  if (!Number.isFinite(m)) return '';
  const h = Math.floor(m / 60) % 24;
  const mm = m % 60;
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** "22:00" → minutes from midnight (or null). */
export function timeInputToMinutes(value) {
  if (!value) return null;
  const [h, m] = String(value).split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

/** Convert an ISO instant into a `datetime-local` value representing wall-clock time in a timezone. */
export function toZonedDateTimeLocal(value, timeZone) {
  const d = toDate(value);
  if (!d) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d);
    const get = (type) => parts.find((p) => p.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
  } catch {
    return toDateTimeLocal(d);
  }
}

/** Local datetime-local value for "tomorrow at 09:00" — used as the default schedule suggestion. */
export function tomorrowMorningLocal() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return toDateTimeLocal(d);
}

export function greetingForNow(date = new Date()) {
  const h = date.getHours();
  if (h < 5) return 'Good evening';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

export function newIdempotencyKey(prefix = 'web') {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return `${prefix}-${crypto.randomUUID()}`;
  } catch {
    /* ignore */
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export const ALLOWED_ATTACHMENT_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/zip',
];
