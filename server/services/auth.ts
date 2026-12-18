import crypto from 'node:crypto';
import type { Request } from 'express';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export const OAUTH_STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'minutly_session';

interface PendingStateEntry {
  nonceHash: string;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __minutlyOauthPendingStates?: Map<string, PendingStateEntry>;
  __minutlyFallbackSessionSecret?: string;
};

const pendingStates = (globalStore.__minutlyOauthPendingStates ??= new Map());

function getSessionSecret(): string {
  const fromEnv = process.env['AUTH_SESSION_SECRET']?.trim();
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  if (!globalStore.__minutlyFallbackSessionSecret) {
    globalStore.__minutlyFallbackSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return globalStore.__minutlyFallbackSessionSecret;
}

export function getAppUrl(): string {
  const raw = process.env['APP_URL']?.trim() || process.env['FRONTEND_URL']?.trim();
  if (!raw || raw === 'MY_APP_URL') {
    return 'http://localhost:3000';
  }
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function isGoogleOAuthConfigured(): boolean {
  const cid = process.env['GOOGLE_CLIENT_ID']?.trim();
  const csec = process.env['GOOGLE_CLIENT_SECRET']?.trim();
  return Boolean(cid && csec);
}

export function getConfiguredOrigins(): Set<string> {
  const origins = new Set<string>([
    getExpectedOrigin(),
    'https://minutly.avenor.lk',
    'https://minutly.fly.dev',
  ]);
  const extraRaw = [
    process.env['FRONTEND_URL'],
    process.env['BACKEND_URL'],
    process.env['CORS_ORIGINS'],
  ]
    .filter(Boolean)
    .join(',');
  for (const part of extraRaw.split(',')) {
    const clean = part.trim().replace(/\/+$/, '');
    if (!clean) continue;
    try {
      origins.add(new URL(clean).origin);
    } catch {
      // ignore invalid origin strings
    }
  }
  return origins;
}

export function isAllowedCorsOrigin(originHeader?: string): boolean {
  if (!originHeader || typeof originHeader !== 'string') return false;
  const configured = getConfiguredOrigins();
  if (configured.has(originHeader)) return true;
  try {
    const parsed = new URL(originHeader);
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
      return true;
    }
    if (parsed.hostname.endsWith('.run.app') || parsed.hostname.endsWith('.vercel.app')) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function isAllowedRequestOrigin(req: Request): boolean {
  const originHeader = req.headers.origin;
  if (!originHeader || typeof originHeader !== 'string') {
    return false;
  }
  if (isAllowedCorsOrigin(originHeader)) return true;

  // Allow direct host or reverse-proxy forwarded-host matches
  const host = req.get('x-forwarded-host') || req.get('host');
  const proto =
    (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() ||
    req.protocol ||
    'http';
  if (
    host &&
    (originHeader === `${proto}://${host}` ||
      originHeader === `http://${host}` ||
      originHeader === `https://${host}`)
  ) {
    return true;
  }
  return false;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHmac('sha256', getSessionSecret()).update(rawToken, 'utf8').digest('hex');
}

export function generateRawSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function createShortLivedDirectToken(userId: string, ttlMs = 15 * 60 * 1000): string {
  const exp = Date.now() + ttlMs;
  const payload = Buffer.from(JSON.stringify({ uid: userId, exp }), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload, 'utf8')
    .digest('base64url');
  return `direct.${payload}.${sig}`;
}

export function verifyShortLivedDirectToken(token: string | undefined): string | null {
  if (!token || typeof token !== 'string' || !token.startsWith('direct.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payload, sig] = parts;
  if (!payload || !sig) return null;
  try {
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(payload, 'utf8')
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      exp?: number;
    };
    if (!decoded.uid || typeof decoded.exp !== 'number' || decoded.exp <= Date.now()) {
      return null;
    }
    return decoded.uid;
  } catch {
    return null;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexKey] = parts;
  if (!salt || !hexKey) return false;
  try {
    const expectedBuf = Buffer.from(hexKey, 'hex');
    const derived = await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(password, salt, 64, (err, key) => {
        if (err) reject(err);
        else resolve(key);
      });
    });
    return (
      expectedBuf.length === derived.length &&
      crypto.timingSafeEqual(expectedBuf, derived)
    );
  } catch {
    return false;
  }
}

export function createOAuthState(): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): boolean {
  if (!incomingState || !cookieNonce) return false;
  const entry = pendingStates.get(incomingState);
  if (!entry) return false;
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return false;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  return (
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf)
  );
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Google sign-in successful. This window will close automatically.'
    : 'Google sign-in failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Minutly Sign-In</title></head>
  <body style="font-family: system-ui, sans-serif; padding: 24px; color: #0F172A;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
