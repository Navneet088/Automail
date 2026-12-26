import { escapeHtml, stripHtml, textToHtml } from '../../utils/html.js';

function cap(s) {
  const t = String(s || '').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

function stripEnd(s) {
  return String(s || '').trim().replace(/[.!?]+$/, '');
}

function topicFrom(text, max = 7) {
  const cleaned = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/^(write|draft|compose|send)?\s*(an?\s+)?(email|message|reply|note)?\s*(to\s+[^,.:;]+?)?\s*(about|regarding|asking for|to ask for|to|that|saying|on)\s+/i, '')
    .trim();
  const words = stripEnd(cleaned).split(' ').filter(Boolean).slice(0, max);
  return words.join(' ') || 'Quick note';
}

function sentenceCase(s) {
  const t = stripEnd(s);
  return t ? cap(t) + '.' : '';
}

function intentToParagraphs(prompt) {
  let text = String(prompt || '').trim().replace(/\s+/g, ' ');
  if (/^(write|draft|compose|send)\b/i.test(text)) {
    const lower = text.toLowerCase();
    const idx = lower.search(/\b(about|regarding|asking for|to ask for|to say that|saying that|that|to)\b/);
    let rest = idx >= 0
      ? text.slice(idx).replace(/^\w+(\s+\w+)?\s+/i, '')
      : text
        .replace(/^(write|draft|compose|send)\s+(an?\s+)?/i, '')
        .replace(/\s+(email|message|note|reply)\s*$/i, '');
    rest = rest.trim();
    // Never re-enter the command branch: strip a repeated leading verb and continue with the topic.
    if (rest && rest.toLowerCase() !== lower) {
      text = rest.replace(/^(write|draft|compose|send)\s+/i, '');
    }
  }
  const lower = text.toLowerCase();
  let core;
  let m;
  if ((m = text.match(/^(follow(?:ing)?\s+up|check(?:ing)?\s+in)\s+(on|about|with)?\s*(.*)$/i))) {
    core = `I wanted to follow up on ${stripEnd(m[3] || 'our previous conversation')}.`;
  } else if ((m = text.match(/^(ask(?:ing)?\s+for|request(?:ing)?)\s+(.*)$/i))) {
    core = `I'd like to ask for ${stripEnd(m[2])}.`;
  } else if ((m = text.match(/^thank(?:s|ing)?\s*(?:you\s*)?(for|so much for)?\s*(.*)$/i))) {
    core = `Thank you${m[1] ? ' ' + m[1].toLowerCase() : ''} ${stripEnd(m[2] || 'your time and support')}.`;
  } else if ((m = text.match(/^(apolog(?:y|ize|ise)|say sorry)\s*(for|about|to)?\s*(.*)$/i))) {
    core = `I sincerely apologize for ${stripEnd(m[3] || 'any inconvenience this may have caused')}.`;
  } else if ((m = text.match(/^(tell|let)\s+.+?\s+(that|about)\s+(.*)$/i))) {
    core = `I wanted to let you know that ${stripEnd(m[3])}.`;
  } else if ((m = text.match(/^(invite|inviting)\s+(.+?)\s+(to|for)\s+(.*)$/i))) {
    core = `I'd love to invite you to ${stripEnd(m[3])}.`;
  } else if ((m = text.match(/^(confirm|confirming)\s+(.*)$/i))) {
    core = `I'm writing to confirm ${stripEnd(m[2])}.`;
  } else if ((m = text.match(/^(schedule|set up|arrange|book)\s+(.*)$/i))) {
    core = `I'd like to schedule ${stripEnd(m[2])}.`;
  } else if ((m = text.match(/^(decline|say no to|turn down)\s+(.*)$/i))) {
    core = `Thank you for thinking of me. Unfortunately, I'm unable to accept ${stripEnd(m[2])}.`;
  } else {
    core = sentenceCase(text);
  }
  return [core];
}

const TONE_SIGNOFF = {
  professional: ['Best regards,', '[Your name]'],
  friendly: ['Cheers,', '[Your name]'],
  concise: ['Best,', '[Your name]'],
  formal: ['Kind regards,', '[Your name]'],
  warm: ['Warmly,', '[Your name]'],
  persuasive: ['Looking forward to hearing from you.', '', 'Best regards,', '[Your name]'],
  apologetic: ['Thank you for your understanding.', '', 'Sincerely,', '[Your name]'],
  confident: ['Looking forward to making this happen.', '', 'Best,', '[Your name]'],
};

const TONE_OPENERS = {
  friendly: 'I hope you’re having a great week!',
  warm: 'I hope you’re doing well — I’ve been thinking about our conversation.',
  formal: 'I hope this message finds you well.',
  concise: '',
  persuasive: 'I’m reaching out because I believe this is worth a few minutes of your time.',
  apologetic: 'I hope you’re doing well, and thank you for your patience.',
  confident: 'I’m reaching out with a clear next step that I think will move us forward.',
  professional: 'I hope you’re doing well.',
};

export function demoCompose({ prompt, tone = 'professional', recipientName, subjectHint, length = 'medium' }) {
  const lower = String(prompt || '').toLowerCase();
  let subject = subjectHint;
  if (!subject) {
    if (/follow.?up/.test(lower)) subject = `Following up: ${topicFrom(prompt, 5)}`;
    else if (/meeting|call|chat|schedule|available|availability/.test(lower)) subject = 'Time for a quick chat?';
    else if (/thank/.test(lower)) subject = 'Thank you';
    else if (/interview/.test(lower)) subject = 'Interview availability';
    else if (/application|role|job|intern/.test(lower)) subject = 'Application — next steps';
    else if (/invoice|payment|billing/.test(lower)) subject = 'Invoice and payment';
    else if (/apolog/.test(lower)) subject = 'My sincere apologies';
    else subject = cap(topicFrom(prompt, 6));
  }
  const greetingName = recipientName ? String(recipientName).trim().split(/\s+/)[0] : 'there';
  const paragraphs = [];
  const opener = TONE_OPENERS[tone] ?? TONE_OPENERS.professional;
  if (opener && length !== 'short') paragraphs.push(opener);
  paragraphs.push(...intentToParagraphs(prompt));
  if (/meeting|call|chat|schedule|available|availability/.test(lower)) {
    paragraphs.push('Would you have 20–30 minutes this week for a quick conversation? I’m happy to work around your schedule — just let me know what time suits you best.');
  } else if (/application|role|job|intern|interview/.test(lower)) {
    paragraphs.push('I’ve attached my latest résumé and would be glad to share any additional details you need. Thank you for your time and consideration.');
  } else if (/invoice|payment|billing/.test(lower)) {
    paragraphs.push('Please let me know if you need any supporting documents or a purchase order reference to process this.');
  } else if (length === 'long') {
    paragraphs.push('I’ve shared the key details above and am happy to provide more context or discuss any questions you may have. Please let me know if there’s anything else that would be helpful before we move forward.');
  } else if (tone !== 'concise') {
    paragraphs.push('Please let me know if you need any additional details — I’m happy to help.');
  }
  const [sign1, sign2] = TONE_SIGNOFF[tone] || TONE_SIGNOFF.professional;
  const text = [`Hi ${greetingName},`, '', ...paragraphs.flatMap((p) => [p, '']), sign1, sign2].join('\n');
  const html = `<p>Hi ${escapeHtml(greetingName)},</p>` +
    paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('') +
    `<p>${escapeHtml(sign1)}${sign1.endsWith(',') ? '<br />' : ''}${sign1.endsWith(',') ? escapeHtml(sign2) : `<br /><br />${escapeHtml(sign2)}`}</p>`;
  return {
    subject,
    bodyText: text,
    bodyHtml: html,
    summary: `A ${tone} email about ${topicFrom(prompt, 8).toLowerCase()}.`,
    suggestedFollowUp: 'Follow up in 3 business days if you have not heard back.',
  };
}

export function demoRewrite({ text, tone = 'professional', instruction, preserveMeaning = true }) {
  let out = String(text || '').trim();
  const changes = [];
  if (tone === 'concise') {
    const before = out;
    out = out
      .replace(/\b(just|really|actually|very|basically|simply)\s+/gi, '')
      .replace(/\bI wanted to (reach out to|let you know that)\b/gi, 'I’m reaching out to')
      .replace(/\bwould like to\b/gi, 'want to')
      .replace(/\s{2,}/g, ' ')
      .replace(/([.!?])\s+/g, '$1 ');
    if (out !== before) changes.push('Removed filler words and tightened phrasing');
  } else if (tone === 'formal') {
    const before = out;
    out = out
      .replace(/\bcan't\b/gi, 'cannot').replace(/\bwon't\b/gi, 'will not').replace(/\bdon't\b/gi, 'do not')
      .replace(/\bit's\b/gi, 'it is').replace(/\bI'm\b/g, 'I am').replace(/\bwe're\b/gi, 'we are')
      .replace(/\bHey\b/g, 'Dear').replace(/\bThanks\b/g, 'Thank you').replace(/\bASAP\b/gi, 'at your earliest convenience')
      .replace(/\bget back to me\b/gi, 'respond at your earliest convenience');
    if (out !== before) changes.push('Expanded contractions and used formal vocabulary');
  } else if (tone === 'friendly' || tone === 'warm') {
    const before = out;
    out = out
      .replace(/^Dear\b/gm, 'Hi').replace(/\bI am writing to\b/gi, 'I just wanted to')
      .replace(/\bPlease\b/g, 'Could you please').replace(/\bThank you\b/gi, 'Thanks so much');
    if (out !== before) changes.push('Warmed the greeting and softened requests');
  } else if (tone === 'apologetic') {
    if (!/apolog|sorry/i.test(out)) {
      out = `I’m truly sorry for any inconvenience this may have caused. ${out}`;
      changes.push('Added a sincere apology up front');
    }
  } else if (tone === 'confident' || tone === 'persuasive') {
    const before = out;
    out = out.replace(/\bI think\b/gi, 'I’m confident that').replace(/\bmaybe\b/gi, '').replace(/\bjust checking\b/gi, 'following up');
    if (out !== before) changes.push('Replaced hedging language with direct phrasing');
  }
  if (!changes.length) changes.push('Polished clarity and punctuation while preserving your voice');
  if (instruction) changes.push(`Applied instruction: ${instruction}`);
  // Normalize spacing around punctuation
  out = out.replace(/\s+([,.!?;:])/g, '$1').replace(/[ \t]+\n/g, '\n').trim();
  if (preserveMeaning) changes.push('Preserved original facts, names, and commitments');
  return {
    rewrittenText: out,
    changes,
    alternativeVersion: tone === 'concise'
      ? out.replace(/\. /g, '. ').replace(/\bPlease let me know if\b/g, 'Let me know if')
      : null,
  };
}

function splitSentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9“"'])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);
}

export function demoSummarize({ text, maxPoints = 4 }) {
  const clean = String(text || '').trim();
  const sentences = splitSentences(clean);
  const scored = sentences.map((s, i) => {
    let score = 0;
    const lower = s.toLowerCase();
    for (const kw of ['please', 'confirm', 'deadline', 'due', 'by ', 'invoice', 'payment', 'interview', 'schedule', 'request', 'need', 'must', 'action', 'available', 'attach', 'send', 'review']) {
      if (lower.includes(kw)) score += 2;
    }
    if (/\b(tomorrow|today|this week|friday|monday|january|february|march|april|may|june|july|august|september|october|november|december|\d{1,2}(:\d{2})?\s?(am|pm))/i.test(s)) score += 2;
    if (i === 0) score += 0.5;
    return { s, score, i };
  });
  const keyPoints = scored.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, maxPoints).map((x) => x.s);
  const actionItems = [];
  for (const s of sentences) {
    const lower = s.toLowerCase();
    if (/\b(please|could you|can you|need to|needs to|must|confirm|send|share|review|reply|respond|let me know|available|schedule)\b/.test(lower)) {
      const due = s.match(/\b(by\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|the end of[^,.]+|next week|[A-Z][a-z]+ \d{1,2})|(?:on|before)\s+(?:monday|tuesday|wednesday|thursday|friday|tomorrow|[A-Z][a-z]+ \d{1,2}))/i);
      actionItems.push({ task: s.slice(0, 180), dueDate: due ? due[0] : null, owner: /\b(please|could you|can you|let me know|send|share)\b/i.test(s) ? 'recipient' : 'me' });
      if (actionItems.length >= 5) break;
    }
  }
  const pos = (clean.match(/\b(thanks|thank you|great|glad|excited|happy|impressed|love|wonderful|congratulations)\b/gi) || []).length;
  const neg = (clean.match(/\b(sorry|issue|problem|delay|urgent|unfortunately|failed|error|disappointed|overdue)\b/gi) || []).length;
  const sentiment = pos && neg ? 'mixed' : pos > neg ? 'positive' : neg > pos ? 'negative' : 'neutral';
  const first = sentences[0] || cap(stripEnd(clean).slice(0, 180)) + '.';
  return {
    summary: sentences.length > 1 ? `${first} ${sentences[sentences.length - 1]}`.slice(0, 420) : first,
    keyPoints: keyPoints.length ? keyPoints : [first],
    actionItems,
    sentiment,
  };
}

export function demoReply({ context, tone = 'professional', instruction }) {
  const text = String(context || '');
  const lower = text.toLowerCase();
  const fromMatch = text.match(/From:\s*([^<\n]+)/i);
  const senderName = fromMatch ? fromMatch[1].trim().split(/\s+/)[0] : 'there';
  const paragraphs = [];
  const inst = String(instruction || '').toLowerCase();
  if (/\b(decline|can't|cannot|unable|no thanks|not available|reject)\b/.test(inst)) {
    paragraphs.push(`Thank you for reaching out. I appreciate you thinking of me, but I’m unable to take this on at the moment.`);
    paragraphs.push(`I hope we can stay in touch for future opportunities.`);
  } else if (/\b(accept|confirm|yes|agree|sounds good|approve)\b/.test(inst)) {
    paragraphs.push(`Thank you for the note — this sounds great to me.`);
    paragraphs.push(`I’m happy to confirm and move forward with the next steps.`);
  } else if (/interview|available|availability|schedule|meeting|call|chat/.test(lower)) {
    paragraphs.push(`Thank you for reaching out${senderName !== 'there' ? `, ${senderName}` : ''}. I’m very interested in continuing the conversation.`);
    paragraphs.push(`I’m available for a call this week — would Tuesday or Wednesday afternoon work on your side? I’m happy to adjust to your time zone.`);
  } else if (/invoice|payment|billing|due|receipt/.test(lower)) {
    paragraphs.push(`Thank you for sending this over. I’ve reviewed the invoice details and will make sure payment is processed according to the terms.`);
    paragraphs.push(`Please let me know if you need a purchase order or any additional information from my side.`);
  } else if (/application|role|intern|hiring|recruiter|position/.test(lower)) {
    paragraphs.push(`Thank you for your message and for considering my application. I remain very interested in the opportunity.`);
    paragraphs.push(`I’m happy to provide any additional materials or availability you need for the next steps.`);
  } else {
    paragraphs.push(`Thank you for your email${senderName !== 'there' ? `, ${senderName}` : ''}. I’ve reviewed the details you shared.`);
    paragraphs.push(instruction ? `To address your note: ${stripEnd(instruction)}. I’ll follow up with anything else you need shortly.` : `I’ll review this carefully and get back to you with a complete response by the end of the day.`);
  }
  const closures = {
    friendly: 'Thanks again!', warm: 'Warmly,', concise: 'Best,', formal: 'Kind regards,', apologetic: 'Sincerely,', confident: 'Best regards,', persuasive: 'Looking forward to your reply,', professional: 'Best regards,',
  };
  const close = closures[tone] || 'Best regards,';
  const bodyText = [`Hi ${senderName},`, '', ...paragraphs.flatMap((p) => [p, '']), close, '[Your name]'].join('\n');
  const bodyHtml = `<p>Hi ${escapeHtml(senderName)},</p>` + paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('') + `<p>${escapeHtml(close)}<br />[Your name]</p>`;
  return {
    subject: '',
    bodyText,
    bodyHtml,
    reasoning: 'Acknowledges the sender’s message, responds to the main request, and proposes a clear next step without over-committing.',
  };
}

export function demoClassify({ text }) {
  const clean = String(text || '');
  const lower = clean.toLowerCase();
  const rules = [
    ['promotion', /(sale|discount|% off|promo|voucher|coupon|newsletter|unsubscribe|limited time|offer ends|deal)/g],
    ['finance', /(invoice|payment|billing|receipt|refund|statement|balance due|subscription)/g],
    ['application', /(application|interview|resume|résumé|recruiter|hiring|internship|candidate|job offer|job application)/g],
    ['work', /(project|client|contract|meeting|deadline|proposal|deliverable|team|stakeholder|renewal)/g],
    ['personal', /(birthday|family|dinner|vacation|wedding|weekend|mom|dad|friend)/g],
  ];
  let category = 'other';
  let best = 0;
  for (const [cat, re] of rules) {
    const count = (lower.match(re) || []).length;
    if (count > best) { best = count; category = cat; }
  }
  const urgent = /\b(urgent|asap|immediately|today|within \d+ hours|expires today|action required)\b/.test(lower);
  const high = /\b(tomorrow|this week|deadline|invitation|interview|confirm|invoice|overdue|renewal|panel|by friday|by monday)\b/.test(lower);
  const priority = urgent ? 'urgent' : high ? 'high' : /newsletter|weekly|promo|unsubscribe|no-reply|noreply|offer ends/.test(lower) ? 'low' : 'normal';
  const priorityReason = urgent
    ? 'The message contains time-sensitive language requiring prompt attention.'
    : high
      ? 'It requests a response or decision within a near-term timeframe.'
      : priority === 'low'
        ? 'It appears to be informational or promotional and does not require immediate action.'
        : 'It is a regular message with no explicit deadline or urgent request.';
  const sentences = splitSentences(clean);
  const summary = (sentences[0] || cap(stripEnd(clean).slice(0, 180)) + '.').slice(0, 260);
  const actions = [];
  for (const s of sentences) {
    if (actions.length >= 4) break;
    if (/\b(please|could you|can you|confirm|send|share|review|let me know|reply|available|by (monday|tuesday|wednesday|thursday|friday|tomorrow))\b/i.test(s)) {
      const due = s.match(/\b(by\s+(?:monday|tuesday|wednesday|thursday|friday|tomorrow|the end of[^,.]+|[A-Z][a-z]+ \d{1,2}))/i);
      actions.push({ task: s.slice(0, 180), dueDate: due ? due[0] : null });
    }
  }
  if (priority === 'urgent') actions.unshift({ task: 'Review and respond to this time-sensitive email today', dueDate: 'today' });
  else if (priority === 'high' && !actions.length) actions.push({ task: 'Review and reply before the mentioned timeframe', dueDate: null });
  const labelPool = { work: ['work'], application: ['placement', 'career'], finance: ['finance'], personal: ['personal'], promotion: ['promotions'], other: ['inbox'] };
  return {
    category,
    priority,
    priorityReason,
    summary,
    actions: actions.slice(0, 5),
    labels: labelPool[category],
    confidence: Math.min(0.95, 0.55 + best * 0.12 + (priority !== 'normal' ? 0.08 : 0)),
  };
}

export function demoTranslate({ text, targetLanguage }) {
  const src = String(text || '').trim();
  const glossary = {
    spanish: { hello: 'Hola', thanks: 'Gracias', 'thank you': 'Gracias', meeting: 'reunión', email: 'correo', please: 'por favor', regards: 'Saludos' },
    french: { hello: 'Bonjour', thanks: 'Merci', 'thank you': 'Merci', meeting: 'réunion', email: 'e-mail', please: "s'il vous plaît", regards: 'Cordialement' },
    german: { hello: 'Hallo', thanks: 'Danke', 'thank you': 'Vielen Dank', meeting: 'Besprechung', email: 'E-Mail', please: 'bitte', regards: 'Mit freundlichen Grüßen' },
    hindi: { hello: 'नमस्ते', thanks: 'धन्यवाद', 'thank you': 'धन्यवाद', meeting: 'बैठक', email: 'ईमेल', please: 'कृपया', regards: 'सादर' },
  };
  const key = String(targetLanguage || '').toLowerCase();
  const dict = glossary[key];
  let translated = src;
  if (dict) {
    for (const [en, tr] of Object.entries(dict)) {
      translated = translated.replace(new RegExp(`\\b${en}\\b`, 'gi'), tr);
    }
  }
  return {
    translatedText: translated,
    sourceLanguage: 'auto-detected',
    targetLanguage,
    notes: 'Demo mode applied a basic glossary only. Add a Groq API key for full, fluent translation.',
  };
}

export function demoSubjects({ context, count = 5 }) {
  const topic = cap(topicFrom(context, 5));
  const lower = String(context || '').toLowerCase();
  let pool;
  if (/follow.?up/.test(lower)) pool = [`Following up: ${topic}`, `Quick check-in on ${topic}`, `Re: ${topic} — next steps`, `Circling back on ${topic}`, `Any update on ${topic}?`, `${topic}: a quick nudge`, `Where things stand with ${topic}`, `Checking in — ${topic}`];
  else if (/meeting|call|chat|schedule/.test(lower)) pool = [`Time for a quick chat?`, `Quick sync on ${topic}`, `15 minutes this week?`, `${topic} — scheduling a call`, `Following up on our ${topic} discussion`, `Could we find 20 minutes?`, `Next steps for ${topic}`, `A quick conversation about ${topic}`];
  else if (/invoice|payment|billing/.test(lower)) pool = [`Invoice for ${topic}`, `Payment reminder: ${topic}`, `${topic} — billing details`, `Your invoice is ready`, `Quick question about invoice ${topic}`, `Payment confirmation for ${topic}`, `${topic}: amount and due date`, `Invoice attached — ${topic}`];
  else if (/application|job|interview|role/.test(lower)) pool = [`Application for ${topic}`, `${topic} — next steps`, `Following up on ${topic}`, `Interview availability — ${topic}`, `Excited to apply for ${topic}`, `${topic}: my application`, `Quick follow-up on my application`, `Connecting about ${topic}`];
  else pool = [`${topic}`, `Quick update: ${topic}`, `Following up on ${topic}`, `Next steps for ${topic}`, `A quick note about ${topic}`, `${topic} — thoughts?`, `Checking in on ${topic}`, `Let’s connect about ${topic}`];
  return { subjects: pool.slice(0, count) };
}
