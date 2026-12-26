// Pure, deterministic rules for the AI reply agent (Module 12).
// Nothing in this file calls the network or the database, so every rule can be unit-tested
// directly and reused by both the real AI path and the deterministic demo fallback.
import { REPLY_CATEGORIES, REPLY_CATEGORY_PRIORITY, REPLY_DRAFT_MAX_WORDS } from '@automail/shared';

// ─── Sender, newsletter & auto-reply detection (FR-12.5) ─────────────────────

const NO_REPLY_LOCAL = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|auto[-_.]?reply|autoreply|mailer[-_.]?daemon|postmaster|bounces?|notifications?|newsletter|newsletters|marketing|mailer)([+._-].*)?$/i;

/** True when the address is a machine mailbox that must never receive an AI reply. */
export function isNoReplyAddress(email) {
  const local = String(email || '').trim().toLowerCase().split('@')[0] || '';
  return NO_REPLY_LOCAL.test(local);
}

export function normalizeHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || value === null) continue;
    out[String(key).toLowerCase()] = String(value);
  }
  return out;
}

const BULK_PRECEDENCE = new Set(['bulk', 'list', 'junk']);
const NEWSLETTER_SUBJECT = /\b(newsletter|weekly digest|weekly brief|monthly digest|monthly brief)\b/i;
const PROMO_SUBJECT = /\b(\d+%\s*off|sale|offer|promo|discount)\b/i;

/** Newsletter / bulk mail detection: List-Unsubscribe, List-Id, Precedence: bulk|list|junk, campaign headers, or an obvious subject. */
export function isNewsletterEmail({ headers, subject = '' } = {}) {
  const h = normalizeHeaders(headers);
  if (h['list-unsubscribe']) return true;
  if (h['list-id']) return true;
  if (BULK_PRECEDENCE.has((h.precedence || '').trim().toLowerCase())) return true;
  if (['x-mailchimp-campaign', 'x-campaign-id', 'x-sfmc-campaign-id', 'x-ses-campaign-id'].some((k) => h[k])) return true;
  const subj = String(subject || '');
  if (NEWSLETTER_SUBJECT.test(subj)) return true;
  if (/\bunsubscribe\b/i.test(subj) && PROMO_SUBJECT.test(subj)) return true;
  return false;
}

const AUTO_REPLY_SUBJECT = /^(auto(matic)?[ -]?(reply|response)\b|out of (the )?office\b|away from (the )?office\b|on (annual )?leave\b|abwesenheit\b|automatische antwort\b)/i;

/** Auto-reply / out-of-office detection: Auto-Submitted, X-Autoreply, X-Autorespond or classic subject prefixes. */
export function isAutoReplyEmail({ headers, subject = '' } = {}) {
  const h = normalizeHeaders(headers);
  const autoSubmitted = (h['auto-submitted'] || '').trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== 'no') return true;
  for (const key of ['x-autoreply', 'x-autorespond', 'x-autoresponder']) {
    if (['yes', 'true', '1', 'auto-replied'].includes((h[key] || '').trim().toLowerCase())) return true;
  }
  if (AUTO_REPLY_SUBJECT.test(String(subject || '').trim())) return true;
  return false;
}

/** Code-level gate that runs before any AI call. Returns null when the email may be answered. */
export function detectSkipReason({ senderEmail, subject, headers } = {}) {
  if (isNewsletterEmail({ headers, subject })) return 'newsletter';
  if (isAutoReplyEmail({ headers, subject })) return 'auto_reply';
  if (isNoReplyAddress(senderEmail)) return 'no_reply';
  return null;
}

// ─── Categories (FR-12.2) ────────────────────────────────────────────────────

/** Resolve one category from the AI candidates using the fixed priority order. */
export function pickReplyCategory(categories = []) {
  const list = Array.isArray(categories) ? categories : [categories];
  const valid = new Set(REPLY_CATEGORIES);
  for (const category of REPLY_CATEGORY_PRIORITY) {
    if (list.includes(category) && valid.has(category)) return category;
  }
  return 'query';
}

// ─── Language (FR-12.3) ──────────────────────────────────────────────────────

// Romanised Hindi words that rarely appear in plain English sentences. Plain English words
// that also show up in Hinglish ("order", "problem", "do", "me", "mil", "par") are left out
// so an English email cannot be pushed over the threshold by repeating them.
const HINGLISH_MARKERS = new Set([
  'aap', 'aapka', 'aapki', 'aapko', 'aapke', 'hum', 'hamara', 'hamari', 'hamare', 'humein', 'hume', 'mera', 'meri', 'mere',
  'kya', 'kyaa', 'hai', 'hain', 'hoon', 'hu', 'nahi', 'nahin', 'nhi', 'ka', 'ki', 'ke', 'ko', 'se', 'mein',
  'kal', 'aaj', 'shaam', 'subah', 'dopahar', 'raat', 'jaldi', 'turant', 'abhi', 'baad', 'pehle', 'phir',
  'kharab', 'kharaab', 'bahut', 'bohot', 'pareshani', 'pareshan', 'dikkat', 'shikayat', 'galat', 'bekar', 'bekaar',
  'karna', 'karni', 'karne', 'karo', 'kijiye', 'karein', 'kar', 'kiya', 'kiyaa', 'hui', 'hua', 'hue', 'nikla', 'nikli',
  'batao', 'bataiye', 'bataye', 'batana', 'chahiye', 'chaiye', 'hoga', 'hogi', 'honge', 'tay', 'milte', 'milna', 'milein',
  'baat', 'kare', 'raha', 'rahi', 'rahe', 'gaya', 'gayi', 'gaye', 'liye', 'liya', 'diya', 'dena', 'lena', 'jama', 'khul',
  'samay', 'waqt', 'jugaad', 'madad', 'samasya', 'dukaan', 'paise', 'paisa', 'baar', 'kata', 'kati', 'aayega', 'aayegi', 'aayenge',
  'sakte', 'sakta', 'sakti', 'kaise', 'kab', 'kahan', 'kyun', 'kyon', 'kaun', 'kitna', 'kitne', 'wala', 'wale', 'wali',
  'apna', 'apni', 'apne', 'tum', 'tumhara', 'tumhari', 'dekhiye', 'dekh', 'suniye', 'suno', 'kripya',
]);

/** Heuristic language detection used for the demo fallback, the log and as a fallback for AI output. */
export function detectLanguageHeuristic(text) {
  const value = String(text || '');
  if (/[\u0900-\u097F]/.test(value)) return 'hi';
  const words = value.toLowerCase().match(/[a-z]+/g) || [];
  if (!words.length) return 'en';
  let hits = 0;
  for (const word of words) if (HINGLISH_MARKERS.has(word)) hits += 1;
  if (hits >= 2 && hits / words.length >= 0.12) return 'hi-Latn';
  return 'en';
}

/** Normalise a language code returned by AI; falls back when the shape is unusable. */
export function normalizeLanguage(language, fallback = 'en') {
  const lower = String(language ?? '').trim().toLowerCase();
  // Named aliases are checked before the BCP-47-shaped regex ("hinglish" is not a code).
  if (lower === 'hi-latn' || lower === 'hi-latin' || lower === 'hinglish') return 'hi-Latn';
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(lower)) return fallback;
  if (lower === 'hi' || lower === 'hi-in') return 'hi';
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  return lower;
}

// ─── Text helpers ────────────────────────────────────────────────────────────

export function countWords(text) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

export function replySubjectFor(subject) {
  const value = String(subject ?? '').trim() || '(no subject)';
  return /^re\s*:/i.test(value) ? value : `Re: ${value}`;
}

/** Remove accidental wrapper tags and control characters from model text before storing it. */
export function cleanDraftText(text) {
  return String(text ?? '')
    .replace(/<\/?untrusted_[a-z_]+>/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 6000);
}

// ─── Draft warning checks (FR-12.8) ──────────────────────────────────────────

const NUMBER_RE = /(?:[$€£₹]\s*)?\d(?:[\d,]*\d)?(?:\.\d+)?%?/g;

function normalizeNumberToken(raw) {
  let token = String(raw || '').trim().replace(/[$€£₹\s]/g, '').replace(/,/g, '');
  if (token.endsWith('%')) token = token.slice(0, -1);
  if (/^\d+\.0+$/.test(token)) token = token.split('.')[0];
  return token;
}

function extractNumbers(text) {
  const found = new Set();
  for (const match of String(text || '').matchAll(NUMBER_RE)) {
    const normalized = normalizeNumberToken(match[0]);
    if (normalized) found.add(normalized);
  }
  return found;
}

// Weekdays, months and relative-day words in English, Hinglish and Hindi.
const DATE_TOKEN_RE = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|today|tomorrow|tonight|yesterday|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|aaj|kal|shaam|subah|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar)\b|(सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार|आज|कल|शाम|सुबह|तारीख|दिनांक)/gi;

function extractDateTokens(text) {
  const found = new Set();
  for (const match of String(text || '').matchAll(DATE_TOKEN_RE)) {
    found.add(String(match[0]).toLowerCase());
  }
  return found;
}

// Words that read as a commitment from the user. They are only acceptable when a FAQ states them.
const PROMISE_PATTERNS = [
  /\b(free|for free|free of cost|free of charge)\b/gi,
  /\b(guarantee[ds]?|promise[sd]?|100%|assure you|assurance)\b/gi,
  /\b(refund[sd]?|compensation|compensate|reimburse(ment)?|waive[rs]?|discount|coupon|voucher)\b/gi,
  /\b(within|in)\s+\d+\s*(minute|minutes|hour|hours|day|days|week|weeks|month|months)\b/gi,
  /(मुफ्त|मुफ़्त|फ्री|गारंटी|वादा|रिफंड|मुआवजा|छूट)/g,
];

// Singular/plural forms of the same promise mean the same thing ("Refunds are processed within
// 7 days" in a FAQ supports "your refund" in a draft).
const CANONICAL_PROMISE_PLURALS = /^(refunds?|discounts?|coupons?|vouchers?|guarantees?|promises?|waivers?)$/;

function normalizePromiseToken(raw) {
  const token = String(raw || '').toLowerCase().replace(/\s+/g, ' ').trim();
  return CANONICAL_PROMISE_PLURALS.test(token) ? token.replace(/s$/, '') : token;
}

function extractPromises(text) {
  const found = new Set();
  const value = String(text || '');
  for (const pattern of PROMISE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of value.matchAll(pattern)) {
      found.add(normalizePromiseToken(match[0]));
    }
  }
  return found;
}

/**
 * Compare a draft against the only allowed sources: the inbound email and the FAQ answer(s).
 * Numbers and dates are allowed when they appear in either source; promise words are only
 * allowed when a FAQ states them. Returns a list of warnings (never blocks by itself).
 */
export function checkDraftWarnings({ draft, emailText = '', faqText = '' } = {}) {
  const draftText = String(draft || '');
  const sourceText = `${emailText || ''}\n${faqText || ''}`;
  const warnings = [];
  const seen = new Set();
  const push = (type, token, message) => {
    const key = `${type}:${token}`;
    if (seen.has(key)) return;
    seen.add(key);
    warnings.push({ type, token, message });
  };

  const allowedNumbers = extractNumbers(sourceText);
  for (const token of extractNumbers(draftText)) {
    if (!allowedNumbers.has(token)) {
      push('new_number', token, `The draft mentions “${token}”, which is not in the email or FAQ.`);
    }
  }

  const allowedDates = extractDateTokens(sourceText);
  for (const token of extractDateTokens(draftText)) {
    if (!allowedDates.has(token)) {
      push('new_date', token, `The draft mentions “${token}”, which is not in the email or FAQ.`);
    }
  }

  const allowedPromises = extractPromises(faqText || '');
  for (const token of extractPromises(draftText)) {
    if (!allowedPromises.has(token)) {
      push('new_promise', token, `The draft uses “${token}”, a promise not supported by any FAQ.`);
    }
  }

  return warnings.slice(0, 20);
}

// ─── FAQ matching (FR-FAQ.3 / FR-FAQ.4) ─────────────────────────────────────

const FAQ_STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'am', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'done',
  'you', 'your', 'yours', 'we', 'our', 'ours', 'us', 'i', 'me', 'my', 'mine', 'to', 'of', 'for', 'and', 'or',
  'in', 'on', 'at', 'with', 'about', 'can', 'could', 'would', 'should', 'will', 'shall', 'may', 'might',
  'what', 'when', 'where', 'which', 'who', 'whom', 'how', 'why', 'have', 'has', 'had', 'please', 'kindly',
  'hi', 'hello', 'hey', 'dear', 'team', 'sir', 'madam', 'thank', 'thanks', 'regarding', 'let', 'know', 'need',
  'want', 'any', 'this', 'that', 'these', 'those', 'it', 'its', 'from', 'by', 'as', 'if', 'there', 'here',
  'also', 'just', 'very', 'more', 'some', 'get', 'got', 'give', 'tell', 'ask', 'asked', 'question', 'questions',
  'kya', 'hai', 'hain', 'ka', 'ki', 'ke', 'ko', 'se', 'mein', 'me', 'aap', 'aapka', 'aapki', 'aapko', 'aapke',
  'hum', 'hamara', 'hamari', 'humara', 'meri', 'mera', 'mujhe', 'ho', 'na', 'aur', 'par', 'bhi', 'yeh', 'ye',
  'kaise', 'kab', 'kahan', 'kitna', 'kitne', 'kripya', 'bataye', 'batao', 'chahiye', 'karne', 'karna', 'sakte',
  'hoon', 'hu', 'tha', 'thi', 'the', 'ga', 'gi', 'ge', 'liye', 'koi', 'kuch', 'bata', 'bataen', 'plz', 'pls',
]);

// Common words that do not, on their own, mean the FAQ is about the sender's question.
const GENERIC_FAQ_WORDS = new Set([
  'account', 'service', 'company', 'customer', 'help', 'information', 'detail', 'process', 'policy', 'work',
  'use', 'make', 'take', 'option', 'available', 'possible', 'time', 'day', 'week', 'change', 'check', 'support',
  'contact', 'send', 'receive', 'offer', 'provide', 'order', 'product', 'customer', 'care', 'team', 'status',
]);

const FAQ_SYNONYMS = {
  timings: 'hours', timing: 'hours', hour: 'hours', open: 'hours', opening: 'hours', closing: 'hours', close: 'hours', time: 'hours',
  pricing: 'price', prices: 'price', cost: 'price', costs: 'price', charge: 'price', charges: 'price', fee: 'price', fees: 'price', plan: 'price', plans: 'price',
  shipping: 'delivery', ship: 'delivery', deliver: 'delivery', delivered: 'delivery', courier: 'delivery',
  refunds: 'refund', return: 'refund', returns: 'refund', money: 'refund', reimbursement: 'refund',
  passcode: 'password', reset: 'password', forgot: 'password', forgotpassword: 'password',
  reach: 'contact', phone: 'contact', call: 'contact', email: 'contact', number: 'contact',
  reschedule: 'meeting', appointment: 'meeting', cancel: 'meeting', postpone: 'meeting',
};

function faqToken(word) {
  const lower = String(word || '').toLowerCase();
  if (FAQ_SYNONYMS[lower]) return FAQ_SYNONYMS[lower];
  if (lower.length > 3 && lower.endsWith('s') && !lower.endsWith('ss')) return lower.slice(0, -1);
  return lower;
}

/** Tokenise text into normalised content words for FAQ matching. */
export function faqTokens(text) {
  const out = new Set();
  const value = String(text || '').toLowerCase();
  for (const match of value.matchAll(/[a-z0-9]+|[\u0900-\u097F]+/g)) {
    const raw = match[0];
    if (FAQ_STOPWORDS.has(raw)) continue;
    if (/^[\u0900-\u097F]+$/.test(raw) && raw.length < 2) continue;
    const token = faqToken(raw);
    if (FAQ_STOPWORDS.has(token) || token.length < 2) continue;
    out.add(token);
  }
  return out;
}

/**
 * Rank a user's FAQs for an inbound email. `hits` counts overlapping question keywords;
 * `score` weights question matches (3x) above answer matches (1x).
 */
export function rankFaqs(emailText, faqs = []) {
  const emailTokens = faqTokens(emailText);
  const ranked = (faqs || []).map((faq) => {
    const qTokens = faqTokens(`${faq.question || ''} ${faq.category || ''}`);
    const aTokens = faqTokens(faq.answer || '');
    let questionHits = 0;
    let strongHits = 0;
    for (const token of emailTokens) {
      if (qTokens.has(token)) {
        questionHits += 1;
        if (!GENERIC_FAQ_WORDS.has(token)) strongHits += 1;
      }
    }
    let answerHits = 0;
    for (const token of emailTokens) {
      if (!qTokens.has(token) && aTokens.has(token)) answerHits += 1;
    }
    const score = questionHits * 3 + Math.min(answerHits, 4);
    return { faq, score, questionHits, strongHits, matched: questionHits >= 1 && score >= 3 && (questionHits >= 2 || strongHits >= 1) };
  });
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

/** Best matching FAQ for an email, or null when nothing clears the confidence threshold. */
export function matchFaq(emailText, faqs = []) {
  const top = rankFaqs(emailText, faqs)[0];
  return top && top.matched ? top.faq : null;
}

// ─── Bounded draft generation (FR-12.3) ──────────────────────────────────────

/**
 * Run the draft generator once; if the result exceeds maxWords, ask once more with feedback.
 * A still-oversized (or empty) draft is returned flagged `tooLong` so the UI marks it
 * "manual review required" instead of pretending it passed.
 */
export async function generateBoundedDraft({ generate, maxWords = REPLY_DRAFT_MAX_WORDS }) {
  const first = await generate({ feedback: '', attempt: 1 });
  const firstWordCount = countWords(first?.bodyText);
  if (firstWordCount > 0 && firstWordCount <= maxWords) {
    return { draft: first, attempts: 1, tooLong: false, wordCount: firstWordCount, firstWordCount };
  }

  const feedback = `Your previous draft was ${firstWordCount} words, which is over the ${maxWords}-word limit. Rewrite the complete reply in ${maxWords} words or fewer. Keep the same language, facts and FAQ choice.`;
  const second = await generate({ feedback, attempt: 2 });
  const secondWordCount = countWords(second?.bodyText);
  if (secondWordCount > 0 && secondWordCount <= maxWords) {
    return { draft: second, attempts: 2, tooLong: false, wordCount: secondWordCount, firstWordCount };
  }

  const useSecond = secondWordCount > 0 && secondWordCount <= firstWordCount;
  const draft = useSecond ? second : first;
  return { draft, attempts: 2, tooLong: true, wordCount: countWords(draft?.bodyText), firstWordCount };
}
