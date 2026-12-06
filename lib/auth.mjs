import crypto from 'node:crypto';
import { json, readBody } from './proxy-http.mjs';

const COOKIE_NAME = 'agy_auth';
const MAX_FAILS = 10;
const FAIL_WINDOW_MS = 5 * 60 * 1000;
const LOCK_MS = 60 * 1000;

export function hashPasscode(passcode) {
  const raw = String(passcode || '');
  if (!raw) return '';
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(raw, salt, 32).toString('hex');
  return `scrypt:v1:${salt}:${derived}`;
}

export function verifyStoredPasscodeHash(passcode, stored) {
  const raw = String(passcode || '');
  const spec = String(stored || '').trim();
  if (!raw || !spec.startsWith('scrypt:v1:')) return false;
  const parts = spec.split(':');
  if (parts.length !== 4) return false;
  const salt = parts[2];
  const expectedHex = parts[3];
  if (!salt || !expectedHex) return false;
  try {
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = crypto.scryptSync(raw, salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function timingSafeStringEqual(a, b) {
  const bufA = crypto.createHash('sha256').update(String(a || '')).digest();
  const bufB = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(header) {
  const map = new Map();
  const raw = String(header || '');
  if (!raw) return map;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try { map.set(k, decodeURIComponent(v)); } catch { map.set(k, v); }
    }
  }
  return map;
}

function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https' || Boolean(req.socket?.encrypted);
}

function getClientKey(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req.socket?.remoteAddress || 'unknown');
}

export function createAuthService({ settings, saveSettings, log }) {
  const failedAttempts = new Map();

  function isAuthEnabled() {
    if (process.env.AGY_AUTH_DISABLED === '1') return false;
    return Boolean(String(process.env.AGY_ACCESS_PASSCODE || '').trim() || String(settings.authPasscodeHash || '').trim());
  }

  function ensureSigningSecret() {
    let sec = String(settings.authSecret || '').trim();
    if (!sec || sec.length < 32) {
      sec = crypto.randomBytes(32).toString('hex');
      settings.authSecret = sec;
      try { saveSettings(); } catch { /* ignore */ }
    }
    return sec;
  }

  function signToken(expMs) {
    const payload = Buffer.from(JSON.stringify({
      v: 1,
      exp: expMs,
      n: crypto.randomBytes(8).toString('hex'),
    }), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', ensureSigningSecret()).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  function verifyToken(token) {
    const raw = String(token || '').trim();
    const dot = raw.indexOf('.');
    if (dot <= 0) return false;
    const payload = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    if (!payload || !sig) return false;
    try {
      const expected = crypto.createHmac('sha256', ensureSigningSecret()).update(payload).digest('base64url');
      const bufA = Buffer.from(sig, 'utf8');
      const bufB = Buffer.from(expected, 'utf8');
      if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) return false;
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return Number(data?.exp || 0) > Date.now();
    } catch {
      return false;
    }
  }

  function checkPasscode(candidate) {
    const envCode = String(process.env.AGY_ACCESS_PASSCODE || '').trim();
    if (envCode) return timingSafeStringEqual(String(candidate || ''), envCode);
    return verifyStoredPasscodeHash(candidate, settings.authPasscodeHash);
  }

  function verifyAuthRequest(req) {
    const required = isAuthEnabled();
    if (!required) return { required: false, authenticated: true };
    const cookies = parseCookies(req.headers.cookie);
    const tok = cookies.get(COOKIE_NAME);
    return { required: true, authenticated: verifyToken(tok) };
  }

  function buildAuthCookie(req, remember = true) {
    const maxAgeSec = remember ? 30 * 24 * 3600 : 0;
    const expMs = Date.now() + (remember ? maxAgeSec * 1000 : 12 * 3600 * 1000);
    const tok = signToken(expMs);
    const parts = [
      `${COOKIE_NAME}=${encodeURIComponent(tok)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
    ];
    if (maxAgeSec > 0) parts.push(`Max-Age=${maxAgeSec}`);
    if (isSecureRequest(req)) parts.push('Secure');
    return parts.join('; ');
  }

  function clearAuthCookie(req) {
    const parts = [
      `${COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (isSecureRequest(req)) parts.push('Secure');
    return parts.join('; ');
  }

  async function handleAuthRoute(req, res, url, p) {
    if (p === '/api/auth/status' && req.method === 'GET') {
      const st = verifyAuthRequest(req);
      return json(res, 200, {
        ok: true,
        authRequired: st.required,
        authenticated: st.authenticated,
        envManaged: Boolean(String(process.env.AGY_ACCESS_PASSCODE || '').trim()),
      });
    }

    if (p === '/api/auth/login' && req.method === 'POST') {
      if (!isAuthEnabled()) {
        return json(res, 200, { ok: true, authRequired: false, authenticated: true });
      }
      const key = getClientKey(req);
      const now = Date.now();
      const rec = failedAttempts.get(key) || { count: 0, firstAt: now, lockedUntil: 0 };
      if (rec.lockedUntil > now) {
        const waitSec = Math.ceil((rec.lockedUntil - now) / 1000);
        return json(res, 429, { ok: false, error: `失败次数过多，请 ${waitSec} 秒后重试` });
      }
      const body = await readBody(req);
      const passcode = String(body?.passcode || '');
      const remember = body?.remember !== false;
      if (!checkPasscode(passcode)) {
        if (now - rec.firstAt > FAIL_WINDOW_MS) {
          rec.count = 1;
          rec.firstAt = now;
        } else {
          rec.count += 1;
        }
        if (rec.count >= MAX_FAILS) {
          rec.lockedUntil = now + LOCK_MS;
        }
        failedAttempts.set(key, rec);
        log('[auth] failed login attempt from', key);
        return json(res, 401, { ok: false, error: '访问口令错误，请重试' });
      }
      failedAttempts.delete(key);
      res.setHeader('Set-Cookie', buildAuthCookie(req, remember));
      log('[auth] login ok from', key);
      return json(res, 200, { ok: true, authRequired: true, authenticated: true });
    }

    if (p === '/api/auth/logout' && req.method === 'POST') {
      res.setHeader('Set-Cookie', clearAuthCookie(req));
      return json(res, 200, { ok: true, authRequired: isAuthEnabled(), authenticated: !isAuthEnabled() });
    }

    if (p === '/api/auth/passcode' && req.method === 'POST') {
      const st = verifyAuthRequest(req);
      if (st.required && !st.authenticated) {
        return json(res, 401, { ok: false, error: '请先登录工作台', authRequired: true });
      }
      if (String(process.env.AGY_ACCESS_PASSCODE || '').trim()) {
        return json(res, 400, { ok: false, error: '当前由环境变量 AGY_ACCESS_PASSCODE 托管，请在环境配置中修改' });
      }
      const body = await readBody(req);
      const cur = String(body?.currentPasscode || '');
      const next = String(body?.newPasscode || '').trim();
      if (settings.authPasscodeHash && !verifyStoredPasscodeHash(cur, settings.authPasscodeHash)) {
        return json(res, 400, { ok: false, error: '当前访问口令不正确' });
      }
      if (next && next.length < 4) {
        return json(res, 400, { ok: false, error: '新口令至少需要 4 个字符' });
      }
      settings.authPasscodeHash = next ? hashPasscode(next) : '';
      saveSettings();
      if (settings.authPasscodeHash) {
        res.setHeader('Set-Cookie', buildAuthCookie(req, true));
      } else {
        res.setHeader('Set-Cookie', clearAuthCookie(req));
      }
      return json(res, 200, { ok: true, authEnabled: isAuthEnabled() });
    }

    return false;
  }

  return {
    isAuthEnabled,
    verifyAuthRequest,
    handleAuthRoute,
  };
}
