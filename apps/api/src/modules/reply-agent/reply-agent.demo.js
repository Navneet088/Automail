// Deterministic local fallback for the AI reply agent (Module 12).
// Used when no GROQ_API_KEY is configured and AI_DEMO_FALLBACK is enabled outside production,
// so the whole classify → alert → draft → approve flow can be exercised locally and in tests.
import { countWords, detectLanguageHeuristic, matchFaq } from './reply-agent.rules.js';

// ─── Classification ──────────────────────────────────────────────────────────

const SPAM_STRONG = [
  /\b(congratulations|you(?:'ve| have)? (?:won|been selected)|winner|lottery|jackpot|prize|claim your (?:prize|reward|voucher|gift)|free gift|risk[- ]free)\b/i,
  /\b\d{1,2}%\s*off\b/i,
  /\b(promo code|use code|discount code|coupon code)\b/i,
  /\b(offer ends|limited time (?:offer|deal)|exclusive (?:offer|deal|discount)|act now|buy now|order now|last chance|flash sale|mega sale)\b/i,
  /\b(unsubscribe|view (?:this email )?in (?:your )?browser|newsletter|weekly digest|weekly brief|monthly digest|monthly brief|marketing email)\b/i,
  /\b(earn money|work from home|get rich|bitcoin|crypto giveaway|claim now|click here to claim)\b/i,
  /(लॉटरी|इनाम जीत|मुफ्त उपहार|फ्री गिफ्ट|पुरस्कार जीत)/,
];

const SPAM_WEAK = /\b(coupon|discount|sale|promo|deal|voucher|offer)\b/gi;

function spamScore(text) {
  let score = 0;
  for (const pattern of SPAM_STRONG) if (pattern.test(text)) score += pattern.source.includes('%') ? 2 : 3;
  score += Math.min(2, (text.match(SPAM_WEAK) || []).length);
  return score;
}

const URGENT_PATTERNS = [
  /\b(website|site|server|app|application|service|platform|system|checkout|payment gateway)\s+(?:is|are|has been|went|keeps? going)\s+(?:down|offline|not working|unreachable|crashing|failing)\b/i,
  /\b(outage|server down|website down|site down|system down|emergency)\b/i,
  /\b(form|link|page|checkout|portal|website|site)\b[^.!?\n]{0,25}\b(broken|not working|failing|giving (?:an )?error|blocked)\b/i,
  /\b(deadline|cut[- ]?off|submission|interview|exam|payment|invoice|form)\b[^.!?\n]{0,40}\b(today|tonight|right now|within the (?:next )?\d+ (?:hour|hours|minute|minutes)|in \d+ (?:hour|hours|minutes))\b/i,
  /\b(today|tonight)(?:'s| is| was)?\b[^.!?\n]{0,30}\b(deadline|cut[- ]?off)\b/i,
  /\b(need|needs|required|must)\b[^.!?\n]{0,30}\b(today|tonight|right now|immediately|asap|as soon as possible)\b/i,
  /\b(urgent(?:ly)?|asap|immediately|right away)\b[^.!?\n]{0,50}\b(fix|fixed|resolve|resolved|help|reply|response|action|attention|issue|problem|matter|delivery|refund|order|payment)\b/i,
  /\b(fix|resolve|help|reply|respond|action|handle|sort)\b[^.!?\n]{0,30}\b(urgent(?:ly)?|asap|immediately|right away|right now)\b/i,
  /(तुरंत|आज ही|अभी|इमरजेंसी|आपातकाल|डेडलाइन आज|आज रात|वेबसाइट बंद|साइट बंद|सर्वर डाउन)/,
  /\b(website|site|server|app|account|payment|form|link)\b[^.!?\n]{0,30}\b(kaam nahi kar raha|kaam nahi kar rahi|band hai|down hai|open nahi ho raha)\b/i,
  /\b(deadline|last date)\s+(?:aaj|today)\b/i,
  /\b(aaj|abhi|turant|foran)\b[^.!?\n]{0,25}\b(chahiye|fix|karo|kijiye|madad|help|submit|bhejo)\b/i,
  /\b(bahut|bohot)\s+urgent\b/i,
];

const COMPLAINT_PATTERNS = [
  /\b(complaint|complain(?:ed|ing|t)?|damaged|defective|faulty|wrong (?:order|item|product|size|address)|double[- ]charged|charged twice|overcharged|poor service|rude|unacceptable|terrible|worst|no one (?:replied|responded|answered)|nobody (?:replied|responded|answered)|not received|never received|missing (?:item|order|package)|leaking|fraud|cheating|scam(?:med)?)\b/i,
  /\b(want|need|demand|expect|request(?:ing)?)\b[^.!?\n]{0,30}\b(refund|compensation|replacement)\b/i,
  /\brefund my (?:money|order|payment|amount)\b/i,
  /\b(cancel|return) my (?:order|purchase|subscription)\b/i,
  /\bi (?:have )?still (?:not|n't) (?:received|got)\b/i,
  /(शिकायत|खराब|ख़राब|गलत सामान|रिफंड चाहिए|पैसे वापस|धोखा|परेशान|नाराज़|जवाब नहीं|दो बार पैसे|टूटा हुआ|वापसी चाहिए)/,
  /\b(shikayat|kharaab|kharab|galat (?:saman|order|item|product)|pareshan|pareshaan|dhokha|jawab nahi|jawaab nahi|paise do baar|do baar (?:paise|charge)|refund chahiye|paise wapas|service (?:bahut )?(?:kharab|bekar|bekaar))\b/i,
];

const MEETING_PATTERNS = [
  /\b(meeting|video call|phone call|call|interview|invitation|invite you|schedule|reschedule|availability|available|appointment|slot|calendar|zoom|google meet|quick chat|catch[- ]?up|renewal call|briefing call|first-round conversation)\b/i,
  /(मीटिंग|कॉल|इंटरव्यू|अपॉइंटमेंट|समय देना|मिलना|बातचीत|शेड्यूल)/,
  /\b(meeting|call|interview|appointment|milte|milna|samay de|schedule|reschedule|baatcheet)\b/i,
];

function summarizeEmail(subject, body) {
  const clean = String(body || '').replace(/\s+/g, ' ').trim() || String(subject || '').trim();
  if (!clean) return 'No content';
  const firstSentence = clean.split(/(?<=[.!?।])\s+/)[0] || clean;
  const summary = firstSentence.slice(0, 180).trim();
  return summary.length < clean.length && !/[.!?।]$/.test(summary) ? `${summary}…` : summary;
}

/** Deterministic triage used by the demo AI fallback. */
export function demoClassifyReply({ subject = '', body = '' } = {}) {
  const text = `${subject}\n${body}`;
  const categories = [];
  // A single strong spam signal (lottery/prize, "offer ends", "use code", list-style unsubscribe)
  // is enough; weaker words like "discount" or "deal" only add to the score.
  if (spamScore(text) >= 3) categories.push('spam');
  if (URGENT_PATTERNS.some((p) => p.test(text))) categories.push('urgent');
  if (COMPLAINT_PATTERNS.some((p) => p.test(text))) categories.push('complaint');
  if (MEETING_PATTERNS.some((p) => p.test(text))) categories.push('meeting');
  if (!categories.includes('spam') && !categories.includes('urgent') && !categories.includes('complaint') && !categories.includes('meeting')) {
    categories.push('query');
  }
  const language = detectLanguageHeuristic(text);
  const spam = categories.includes('spam');
  return {
    categories,
    language,
    summary: summarizeEmail(subject, body),
    needsReply: !spam,
  };
}

// ─── Drafting ────────────────────────────────────────────────────────────────

const SIGNOFF = {
  en: 'Best regards,\n[Your name]',
  hi: 'सादर,\n[आपका नाम]',
  'hi-Latn': 'Dhanyavaad,\n[Your name]',
};

const GREETING = {
  en: (name) => (name ? `Hi ${name},` : 'Hi there,'),
  hi: (name) => (name ? `नमस्ते ${name},` : 'नमस्ते,'),
  'hi-Latn': (name) => (name ? `Namaste ${name},` : 'Namaste,'),
};

const LEAD_INS = {
  query: {
    en: 'Thanks for reaching out. ',
    hi: 'संपर्क करने के लिए धन्यवाद। ',
    'hi-Latn': 'Sampark karne ke liye dhanyavaad. ',
  },
  meeting: {
    en: 'Thank you for reaching out. ',
    hi: 'आपके संदेश के लिए धन्यवाद। ',
    'hi-Latn': 'Aapke message ke liye dhanyavaad. ',
  },
  complaint: {
    en: 'Thanks for reaching out, and I am sorry for the trouble you have had. ',
    hi: 'संपर्क करने के लिए धन्यवाद, और आपको हुई परेशानी के लिए मुझे खेद है। ',
    'hi-Latn': 'Sampark karne ke liye dhanyavaad, aur aapko hui pareshani ke liye mujhe khed hai. ',
  },
  urgent: {
    en: 'Thank you for flagging this. I understand this is urgent and I am treating it as a priority. ',
    hi: 'इसकी जानकारी देने के लिए धन्यवाद। मैं समझता हूँ कि यह तत्काल ध्यान देने वाली बात है और मैं इसे प्राथमिकता पर ले रहा हूँ। ',
    'hi-Latn': 'Is baat ko batane ke liye dhanyavaad. Main samajhta hoon ki yeh urgent hai aur main ise priority par le raha hoon. ',
  },
};

// Holding replies used when no FAQ answers the sender's question. They never invent facts,
// numbers, dates or promises — they say the sender will be told once things are confirmed.
const HOLDING = {
  query: {
    en: 'I want to make sure I give you the right information, so I will check this and confirm with you shortly.',
    hi: 'मैं आपको सही जानकारी देना चाहता हूँ, इसलिए मैं इसकी जाँच करके जल्द ही आपको पुष्टि करके बताऊँगा।',
    'hi-Latn': 'Main aapko sahi jaankari dena chahta hoon, isliye main ise check karke jaldi aapko confirm karunga.',
  },
  meeting: {
    en: 'I would be glad to connect. I will check my availability and confirm the proposed slot with you shortly. If another time works better, please share it.',
    hi: 'मुझे आपसे जुड़कर खुशी होगी। मैं अपनी उपलब्धता देखकर आपके सुझाए समय की पुष्टि जल्द ही कर दूँगा। अगर कोई और समय आपके लिए बेहतर हो, तो कृपया बताइए।',
    'hi-Latn': 'Mujhe aapse judkar khushi hogi. Main apni availability dekhkar aapke suggested time ki pushti jaldi kar dunga. Agar koi aur samay aapke liye behtar ho, to kripya batayein.',
  },
  complaint: {
    en: 'I have noted the issue you described and our team is looking into it now. I will follow up with you as soon as I have an update.',
    hi: 'आपने जिस समस्या का ज़िक्र किया है, वह मैंने दर्ज कर ली है और हमारी टीम इसकी जाँच कर रही है। जैसे ही मुझे कोई जानकारी मिलेगी, मैं आपसे संपर्क करूँगा।',
    'hi-Latn': 'Aapne jo samasya batayi hai, wo maine note kar li hai aur hamari team uski jaanch kar rahi hai. Jaise hi mujhe koi update milega, main aapse sampark karunga.',
  },
  urgent: {
    en: 'I have alerted the team and we are looking into it right away. I will get back to you as soon as I have an update.',
    hi: 'मैंने टीम को सूचित कर दिया है और हम इसे तुरंत देख रहे हैं। जैसे ही कोई अपडेट मिलेगा, मैं आपको बताऊँगा।',
    'hi-Latn': 'Maine team ko bata diya hai aur hum ise turant dekh rahe hain. Jaise hi koi update milega, main aapko batata hoon.',
  },
};

function langKey(language) {
  return language === 'hi' || language === 'hi-Latn' ? language : 'en';
}

function firstNameFrom(senderName) {
  const first = String(senderName || '').trim().split(/\s+/)[0] || '';
  return first.replace(/[^\p{L}\p{N}.'-]/gu, '').slice(0, 40);
}

function trimAnswer(answer, maxWords) {
  const words = String(answer || '').trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  if (words.length <= maxWords) return words.join(' ');
  return `${words.slice(0, maxWords).join(' ')}…`;
}

/** Deterministic FAQ-grounded drafting used by the demo AI fallback. */
export function demoDraftReply({ email = {}, category = 'query', language = 'en', faqs = [], feedback = '' } = {}) {
  const lang = langKey(language);
  const cat = ['query', 'meeting', 'complaint', 'urgent'].includes(category) ? category : 'query';
  const firstName = firstNameFrom(email.senderName);
  const greeting = (GREETING[lang] || GREETING.en)(firstName);
  const emailText = `${email.subject || ''}\n${email.body || ''}`;
  const faq = matchFaq(emailText, faqs);
  const compact = Boolean(feedback);

  let paragraph;
  let faqId = null;
  let reasoning;
  if (faq) {
    faqId = faq.id;
    const answer = trimAnswer(faq.answer, compact ? 30 : 55);
    paragraph = `${LEAD_INS[cat][lang]}${answer}`;
    reasoning = `Matched FAQ "${faq.question}" and based the reply on its answer.`;
  } else {
    paragraph = HOLDING[cat][lang];
    reasoning = 'No FAQ matched; wrote a holding reply that promises a confirmed answer later without inventing facts.';
  }
  const bodyText = `${greeting}\n\n${paragraph}\n\n${SIGNOFF[lang] || SIGNOFF.en}`;
  return {
    bodyText,
    faqId,
    reasoning,
    wordCount: countWords(bodyText),
  };
}
