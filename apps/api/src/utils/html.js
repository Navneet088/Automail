import sanitizeHtml from 'sanitize-html';

const ALLOWED_TAGS = [
  'p', 'br', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'blockquote',
  'ul', 'ol', 'li', 'a', 'h1', 'h2', 'h3', 'h4', 'hr', 'pre', 'code', 'table',
  'thead', 'tbody', 'tr', 'td', 'th',
];

const SANITIZE_OPTIONS = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: {
    a: ['href', 'name', 'target', 'rel'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesAppliedToAttributes: ['href'],
  allowProtocolRelative: false,
  transformTags: {
    a: (tagName, attribs) => ({
      tagName: 'a',
      attribs: {
        ...attribs,
        target: '_blank',
        rel: 'noopener noreferrer nofollow',
      },
    }),
  },
};

const MERGE_HREF_RE = /(<a\b[^>]*?\bhref\s*=\s*)(["'])(\{\{\s*[a-zA-Z0-9_.]+\s*\}\})\2/gi;

export function sanitizeEmailHtml(html) {
  if (!html) return '';
  // Preserve {{merge_field}} placeholders inside anchor hrefs: the sanitizer would strip them as an
  // unknown URL scheme. They are swapped for inert tokens, sanitised, then restored. Real URLs (and
  // anything unsafe such as javascript:) are still filtered, and rendered output is re-sanitised.
  const placeholders = [];
  const withTokens = String(html).replace(MERGE_HREF_RE, (full, prefix, quote, placeholder) => {
    const token = `automail-merge-href-${placeholders.length}`;
    placeholders.push([token, placeholder]);
    return `${prefix}${quote}${token}${quote}`;
  });
  let clean = sanitizeHtml(withTokens, SANITIZE_OPTIONS).trim();
  for (const [token, placeholder] of placeholders) {
    clean = clean.replace(`href="${token}"`, `href="${placeholder}"`);
  }
  return clean;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BLOCK_TAGS_RE = /<\/?(?:p|div|section|article|header|footer|h[1-6]|ul|ol|li|blockquote|pre|table|thead|tbody|tfoot|tr|hr|br)\b[^>]*>/gi;

export function stripHtml(html) {
  if (!html) return '';
  // Turn block boundaries into line breaks before tags are stripped so paragraphs stay readable.
  const spaced = String(html).replace(BLOCK_TAGS_RE, '\n');
  return sanitizeHtml(spaced, { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Convert plain text into safe, simple HTML paragraphs. */
export function textToHtml(text) {
  const blocks = String(text ?? '').split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  return blocks
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br />')}</p>`)
    .join('\n');
}

export function htmlToTextSafe(html) {
  return stripHtml(html);
}
