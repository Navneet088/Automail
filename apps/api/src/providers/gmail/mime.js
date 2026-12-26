import MailComposer from 'nodemailer/lib/mail-composer/index.js';

/** Build a base64url-encoded RFC 2822 MIME message for Gmail API. */
export function buildRawMime({ from, to = [], cc = [], bcc = [], subject, html, text, attachments = [], inReplyTo, references, headers = {} }) {
  const mail = {
    from,
    to,
    cc: cc.length ? cc : undefined,
    bcc: bcc.length ? bcc : undefined,
    subject,
    html: html || undefined,
    text: text || undefined,
    inReplyTo: inReplyTo || undefined,
    references: references || undefined,
    headers,
    attachments: attachments.map((a) => ({
      filename: a.filename,
      content: a.content,
      contentType: a.mimeType || 'application/octet-stream',
    })),
  };
  return new Promise((resolve, reject) => {
    try {
      new MailComposer(mail).compile().build((err, message) => {
        if (err) return reject(err);
        return resolve(Buffer.from(message).toString('base64url'));
      });
    } catch (err) {
      reject(err);
    }
  });
}

export function parseAddressHeader(value = '') {
  if (!value) return [];
  const results = [];
  const regex = /([^,;"<>]*?)\s*<([^>]+)>|([^\s,;<>]+@[^\s,;<>]+)/g;
  let match;
  while ((match = regex.exec(value)) !== null) {
    const name = (match[1] || '').trim().replace(/^["']|["']$/g, '');
    const addr = (match[2] || match[3] || '').trim().toLowerCase();
    if (addr.includes('@')) results.push({ name: name || null, email: addr });
  }
  return results;
}

export function parseSingleAddress(value = '') {
  const list = parseAddressHeader(value);
  return list[0] || { name: null, email: value.trim().toLowerCase() };
}
