import { google } from 'googleapis';
import { env, gmailOAuthConfigured } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError, badRequest } from '../../utils/errors.js';
import { randomToken, sha256Base64Url } from '../../utils/crypto.js';

export const GMAIL_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.send',
];

export function createOAuthClient() {
  if (!gmailOAuthConfigured()) {
    throw badRequest(
      'Gmail OAuth is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to the server .env file.',
      'GMAIL_NOT_CONFIGURED',
    );
  }
  return new google.auth.OAuth2(env.googleClientId, env.googleClientSecret, env.googleRedirectUri);
}

/** PKCE pair for one authorization attempt: code_challenge = BASE64URL(SHA256(code_verifier)). */
export function createPkcePair() {
  const codeVerifier = randomToken(48);
  const codeChallenge = sha256Base64Url(codeVerifier);
  return { codeVerifier, codeChallenge };
}

export function buildAuthorizationUrl(userId) {
  const client = createOAuthClient();
  const state = randomToken(32);
  const { codeVerifier, codeChallenge } = createPkcePair();
  const url = client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: GMAIL_SCOPES,
    state,
    code_challenge_method: 'S256',
    code_challenge: codeChallenge,
    include_granted_scopes: true,
  });
  return { url, state, codeVerifier };
}

export function createAuthorizedClient(refreshToken) {
  const client = createOAuthClient();
  client.setCredentials({ refresh_token: refreshToken });
  return client;
}

export async function exchangeCode(code, codeVerifier) {
  const client = createOAuthClient();
  try {
    const { tokens } = await client.getToken({ code, codeVerifier, redirect_uri: env.googleRedirectUri });
    return tokens;
  } catch (err) {
    const data = err?.response?.data || {};
    logger.warn(
      {
        err: String(err?.message || '').slice(0, 200),
        googleError: data.error || undefined,
        googleErrorDescription: data.error_description ? String(data.error_description).slice(0, 200) : undefined,
      },
      'Google OAuth code exchange failed',
    );
    throw new AppError(400, 'GMAIL_OAUTH_EXCHANGE_FAILED', 'Google rejected the authorization code. Please try connecting again.');
  }
}

export async function fetchGoogleUser(tokens) {
  const client = createOAuthClient();
  client.setCredentials(tokens);
  try {
    const oauth2 = google.oauth2({ version: 'v2', auth: client });
    const { data } = await oauth2.userinfo.get();
    return {
      id: data.id,
      email: String(data.email || '').toLowerCase(),
      name: data.name || null,
      picture: data.picture || null,
      verifiedEmail: Boolean(data.verified_email),
    };
  } catch {
    throw new AppError(400, 'GMAIL_PROFILE_FAILED', 'Unable to read the Google account profile. Check OAuth scopes and try again.');
  }
}

export async function revokeGoogleToken(refreshToken) {
  if (!refreshToken) return { revoked: true };
  try {
    const client = createOAuthClient();
    await client.revokeToken(refreshToken);
    return { revoked: true };
  } catch {
    // Token may already be invalid/revoked at Google; treat as disconnected.
    return { revoked: false };
  }
}
