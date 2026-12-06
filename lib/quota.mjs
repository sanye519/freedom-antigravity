import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function createQuotaService({
  AGY_TOKEN_FILE,
  DEFAULT_SETTINGS,
  defaultAgyExe,
  detectAgyExeAvailable,
  detectGoogleAiEmail,
  formatAcpModels,
  log,
  normalizeGoogleAccounts,
  rawHttpOnce,
  readAgyKeyringToken,
  readAgyTokenFile,
  resolveModelMaxContext,
  saveSettings,
  settings,
}) {
  function resolveKimiBaseUrl(acc) {
    if (acc.region === 'global') return 'https://api.kimi.ai/coding/v1';
    if (acc.region === 'custom' && acc.baseUrl) return acc.baseUrl.replace(/\/+$/, '');
    return 'https://api.kimi.com/coding/v1';
  }

  function parseKimiUsageEntry(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const num = (v) => {
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const limit = num(entry.limit ?? entry.total ?? entry.quota ?? entry.max);
    const used = num(entry.used ?? entry.consumed ?? entry.usage);
    const remaining = num(entry.remaining ?? entry.left ?? entry.available);
    let ratio = num(entry.used_ratio ?? entry.usedRatio ?? entry.ratio);
    if (ratio === null && limit !== null && limit > 0) {
      if (used !== null) ratio = used / limit;
      else if (remaining !== null) ratio = (limit - remaining) / limit;
    }
    if (ratio === null && num(entry.usedPercent ?? entry.usagePercent ?? entry.pct) !== null) {
      ratio = num(entry.usedPercent ?? entry.usagePercent ?? entry.pct) / 100;
    }
    if (ratio === null) return null;
    const resetRaw = entry.reset_time ?? entry.resetTime ?? entry.resetAt ?? entry.reset_at ?? entry.expire_time ?? entry.expireTime ?? '';
    const resetAt = typeof resetRaw === 'string'
      ? resetRaw.trim()
      : (Number.isFinite(Number(resetRaw)) && Number(resetRaw) > 0
        ? new Date(Number(resetRaw) < 1e12 ? Number(resetRaw) * 1000 : Number(resetRaw)).toISOString()
        : '');
    return {
      usedRatio: Math.max(0, Math.min(1, ratio)),
      used: used !== null ? used : (limit !== null && remaining !== null ? Math.max(0, limit - remaining) : null),
      limit,
      remaining: remaining !== null ? remaining : (limit !== null && used !== null ? Math.max(0, limit - used) : null),
      unit: String(entry.unit || entry.Unit || '').trim() || '',
      resetAt,
    };
  }

  function parseKimiMembership(parsed) {
    if (!parsed || typeof parsed !== 'object') return null;
    const mem = parsed?.user?.membership || parsed?.membership || parsed?.subscription || parsed?.plan || {};
    const levelRaw = String(mem.level || mem.tier || mem.name || mem.plan || parsed?.membershipLevel || parsed?.plan || '').trim();
    const levelMap = {
      LEVEL_BASIC: 'Basic',
      LEVEL_INTERMEDIATE: 'Plus / Intermediate',
      LEVEL_ADVANCED: 'Pro / Advanced',
      LEVEL_PRO: 'Pro',
      LEVEL_MAX: 'Max',
      LEVEL_ULTRA: 'Ultra',
    };
    const level = levelMap[levelRaw.toUpperCase()] || levelRaw || '';
    const expRaw = mem.expiredAt ?? mem.expireAt ?? mem.expireTime ?? mem.expired_at ?? mem.expire_at
      ?? mem.expire_time ?? mem.validUntil ?? mem.valid_until ?? mem.endTime ?? mem.end_time
      ?? parsed?.user?.expiredAt ?? parsed?.user?.expireTime ?? parsed?.expiredAt ?? parsed?.expireTime ?? parsed?.validUntil ?? '';
    let expiresAt = '';
    if (typeof expRaw === 'string' && expRaw.trim()) expiresAt = expRaw.trim();
    else if (typeof expRaw === 'number' && Number.isFinite(expRaw) && expRaw > 0) {
      expiresAt = new Date(expRaw < 1e12 ? expRaw * 1000 : expRaw).toISOString();
    }
    const status = String(mem.status || mem.state || '').trim();
    if (!level && !expiresAt && !status) return null;
    return { level, expiresAt, status };
  }

  function parseKimiBoosterWallet(w) {
    if (!w || typeof w !== 'object') return null;
    const bal = w.balance;
    if (!bal || bal.type !== 'BOOSTER') return null;
    const rawAmt = Number(bal.amount);
    const rawLeft = Number(bal.amountLeft);
    if (!Number.isFinite(rawAmt) || rawAmt <= 0) return null;
    const toCents = (n) => {
      const c = n / 1e6;
      return c > 0 && c < 1 ? 1 : Math.round(c);
    };
    const limitObj = w.monthlyChargeLimit && Number.isFinite(Number(w.monthlyChargeLimit.priceInCents))
      ? { cents: Math.trunc(Number(w.monthlyChargeLimit.priceInCents)), currency: String(w.monthlyChargeLimit.currency || '') }
      : null;
    const usedObj = w.monthlyUsed && Number.isFinite(Number(w.monthlyUsed.priceInCents))
      ? { cents: Math.trunc(Number(w.monthlyUsed.priceInCents)), currency: String(w.monthlyUsed.currency || '') }
      : null;
    const expRaw = bal.expireTime ?? bal.expireAt ?? bal.expiredAt ?? bal.validUntil ?? w.expireTime ?? w.expireAt ?? '';
    let expiresAt = '';
    if (typeof expRaw === 'string' && expRaw.trim()) expiresAt = expRaw.trim();
    else if (typeof expRaw === 'number' && Number.isFinite(expRaw) && expRaw > 0) {
      expiresAt = new Date(expRaw < 1e12 ? expRaw * 1000 : expRaw).toISOString();
    }
    if (expiresAt) {
      const yr = new Date(expiresAt).getUTCFullYear();
      if (!Number.isFinite(yr) || yr >= 2090) expiresAt = '';
    }
    return {
      balanceCents: Number.isFinite(rawLeft) ? toCents(rawLeft) : 0,
      totalCents: toCents(rawAmt),
      expiresAt,
      monthlyChargeLimitEnabled: w.monthlyChargeLimitEnabled === true,
      monthlyChargeLimitCents: limitObj?.cents ?? 0,
      monthlyUsedCents: usedObj?.cents ?? 0,
      currency: limitObj?.currency || usedObj?.currency || 'USD',
    };
  }

  async function fetchKimiCodeQuota(acc) {
    if (acc.region === 'local') {
      const baseMeta = {
        id: acc.id,
        label: acc.label,
        region: 'local',
        baseUrl: 'http://127.0.0.1:58627',
        configured: true,
        connected: false,
      };
      try {
        const tokPath = path.join(os.homedir(), '.kimi-code', 'server.token');
        const localTok = String(acc.apiKey || (fs.existsSync(tokPath) ? fs.readFileSync(tokPath, 'utf8') : '')).trim();
        if (!localTok) return { ...baseMeta, configured: false, error: '未检测到本机 ~/.kimi-code/server.token' };
        const resp = await rawHttpOnce('http://127.0.0.1:58627/api/v1/oauth/usage', {
          method: 'GET',
          headers: { Authorization: `Bearer ${localTok}`, Accept: 'application/json' },
          timeoutMs: 4000,
          useProxy: false,
        });
        const raw = await new Promise((resolve, reject) => {
          let s = '';
          resp.on('data', (c) => { s += c.toString('utf8'); if (s.length > 512 * 1024) resp.destroy(); });
          resp.on('end', () => resolve(s));
          resp.on('error', reject);
        });
        if ((resp.statusCode || 500) >= 400) return { ...baseMeta, error: `本机 Kimi Code HTTP ${resp.statusCode}` };
        const j = JSON.parse(raw);
        const q = j?.data?.quota || {};
        const u = q.usages || {};
        const usages = {};
        for (const [dst, src] of [['limit5h', u.limit5h || u.limit_5h], ['limit7d', u.limit7d || u.limit_7d], ['monthTotal', u.monthTotal || u.limit_month_total], ['monthCode', u.monthCode || u.limit_month_code]]) {
          const parsedEntry = parseKimiUsageEntry(src);
          if (parsedEntry) usages[dst] = parsedEntry;
        }
        return {
          ...baseMeta,
          connected: true,
          usages,
          membership: parseKimiMembership(j?.data || j),
          extraUsage: q.extraUsage || null,
          error: null,
        };
      } catch (e) {
        return { ...baseMeta, error: e?.message || '无法连接本机 Kimi Code :58627' };
      }
    }

    const baseUrl = resolveKimiBaseUrl(acc);
    const token = String(acc.apiKey || '').trim();
    const baseMeta = {
      id: acc.id,
      label: acc.label,
      region: acc.region,
      baseUrl,
      configured: Boolean(token),
      connected: false,
    };
    if (!token) return { ...baseMeta, error: '未配置 API Key' };
    const endpoint = `${baseUrl}/usages`;
    try {
      const resp = await rawHttpOnce(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        timeoutMs: 8000,
        useProxy: true,
      });
      const raw = await new Promise((resolve, reject) => {
        let s = '';
        resp.on('data', (c) => {
          s += c.toString('utf8');
          if (s.length > 512 * 1024) resp.destroy();
        });
        resp.on('end', () => resolve(s));
        resp.on('error', reject);
      });
      const status = resp.statusCode || 500;
      if (status >= 400) {
        let msg = `HTTP ${status}`;
        try {
          const j = JSON.parse(raw);
          msg = j?.error?.message || j?.message || msg;
        } catch { /* ignore */ }
        if (status === 401) msg = '认证失败 (401)，请检查 Kimi Code API Key / Token';
        else if (status === 404) msg = '接口不可用 (404)，请确认接入点为 Kimi Coding';
        return { ...baseMeta, status, error: msg };
      }
      const parsed = JSON.parse(raw);
      const u = parsed?.usages || parsed || {};
      const usages = {};
      const l5 = parseKimiUsageEntry(u.limit_5h ?? u.limit5h);
      const l7 = parseKimiUsageEntry(u.limit_7d ?? u.limit7d ?? u.limit_week ?? u.weekly);
      const mt = parseKimiUsageEntry(u.limit_month_total ?? u.monthTotal ?? u.limit_month ?? u.month_total ?? u.monthly);
      const mc = parseKimiUsageEntry(u.limit_month_code ?? u.monthCode);
      if (l5) usages.limit5h = l5;
      if (l7) usages.limit7d = l7;
      if (mt) usages.monthTotal = mt;
      if (mc) usages.monthCode = mc;

      // Also parse newer Kimi Coding CLI schema: limits[] (only fill windows missing from usages)
      if (Array.isArray(parsed?.limits)) {
        for (const item of parsed.limits) {
          const detail = parseKimiUsageEntry(item?.detail || item);
          if (!detail) continue;
          const unit = String(item?.window?.timeUnit || item?.timeUnit || '').toUpperCase();
          const dur = Number(item?.window?.duration || item?.duration || 0);
          const mins = unit.includes('DAY') ? dur * 1440 : (unit.includes('HOUR') ? dur * 60 : dur);
          if (mins > 0 && mins <= 360 && !usages.limit5h) usages.limit5h = detail;
          else if (mins > 360 && mins <= 11520 && !usages.limit7d) usages.limit7d = detail;
          else if (mins > 11520 && !usages.monthTotal) usages.monthTotal = detail;
        }
      }
      // Top-level parsed.usage represents the primary weekly quota bucket in Kimi /coding/v1/usages;
      // never fabricate monthTotal from it when limit7d is already present.
      if (parsed?.usage && typeof parsed.usage === 'object' && !usages.limit7d) {
        const topUsage = parseKimiUsageEntry(parsed.usage);
        if (topUsage) usages.limit7d = topUsage;
      }

      const extraUsage = parsed?.extraUsage || parseKimiBoosterWallet(parsed?.boosterWallet || parsed?.booster_wallet) || null;
      const membership = parseKimiMembership(parsed);
      return {
        ...baseMeta,
        connected: true,
        usages,
        membership,
        extraUsage,
        error: null,
      };
    } catch (e) {
      return { ...baseMeta, error: e?.message || 'Kimi Code 额度请求失败' };
    }
  }


  async function rawHttpJson(urlStr, opts = {}) {
    const resp = await rawHttpOnce(urlStr, { ...opts, useProxy: opts.useProxy !== false });
    const raw = await new Promise((resolve, reject) => {
      let s = '';
      resp.on('data', (c) => { s += c.toString('utf8'); if (s.length > 512 * 1024) resp.destroy(); });
      resp.on('end', () => resolve(s));
      resp.on('error', reject);
    });
    let data = null;
    try { data = JSON.parse(raw); } catch { data = null; }
    return { status: resp.statusCode || 500, data, raw };
  }

  function readLocalGeminiOAuthFiles() {
    const out = [];
    // Priority 1: Antigravity CLI's own OAuth token (~/.gemini/antigravity-cli/antigravity-oauth-token)
    // This token has the real Antigravity scopes and returns paidTier (e.g. Google AI Ultra) + real model quotas!
    try {
      if (fs.existsSync(AGY_TOKEN_FILE)) {
        const raw = JSON.parse(fs.readFileSync(AGY_TOKEN_FILE, 'utf8'));
        const tok = (raw && typeof raw.token === 'object' && raw.token) ? raw.token : raw;
        const accessToken = String(tok?.access_token || tok?.accessToken || '').trim();
        const refreshToken = String(tok?.refresh_token || tok?.refreshToken || '').trim();
        const expiryMs = tok?.expiry ? Date.parse(String(tok.expiry)) : (Number(tok?.expiry_date || 0) || 0);
        const email = String(raw?.id_token_email || raw?.email || '').trim();
        if (accessToken || refreshToken) {
          out.push({
            source: 'antigravity-oauth-token',
            filePath: AGY_TOKEN_FILE,
            email,
            accessToken,
            refreshToken,
            expiryDate: Number.isFinite(expiryMs) ? expiryMs : 0,
            clientId: String(tok?.client_id || raw?.client_id || '').trim(),
            clientSecret: String(tok?.client_secret || raw?.client_secret || '').trim(),
          });
        }
      }
    } catch { /* ignore */ }

    try {
      const oauthPath = path.join(os.homedir(), '.gemini', 'oauth_creds.json');
      if (fs.existsSync(oauthPath)) {
        const c = JSON.parse(fs.readFileSync(oauthPath, 'utf8'));
        if (c && (c.access_token || c.refresh_token)) {
          let email = '';
          try {
            const gaPath = path.join(os.homedir(), '.gemini', 'google_accounts.json');
            if (fs.existsSync(gaPath)) {
              const ga = JSON.parse(fs.readFileSync(gaPath, 'utf8'));
              if (typeof ga?.active === 'string' && ga.active.includes('@')) email = ga.active.trim();
            }
          } catch { /* ignore */ }
          out.push({
            source: 'gemini-oauth-file',
            filePath: oauthPath,
            email,
            accessToken: String(c.access_token || '').trim(),
            refreshToken: String(c.refresh_token || '').trim(),
            expiryDate: Number(c.expiry_date || 0) || 0,
            clientId: String(c.client_id || '').trim(),
            clientSecret: String(c.client_secret || '').trim(),
          });
        }
      }
    } catch { /* ignore */ }

    try {
      const adcPaths = [
        process.env.GOOGLE_APPLICATION_CREDENTIALS || '',
        process.platform === 'win32'
          ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'gcloud', 'application_default_credentials.json')
          : path.join(os.homedir(), '.config', 'gcloud', 'application_default_credentials.json'),
      ].filter(Boolean);
      for (const p of adcPaths) {
        if (!fs.existsSync(p)) continue;
        const c = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (c && c.refresh_token && c.client_id) {
          out.push({
            source: 'gcloud-adc',
            filePath: p,
            email: '',
            accessToken: '',
            refreshToken: String(c.refresh_token || '').trim(),
            expiryDate: 0,
            clientId: String(c.client_id || '').trim(),
            clientSecret: String(c.client_secret || '').trim(),
            projectId: String(c.quota_project_id || c.project_id || '').trim(),
          });
        }
      }
    } catch { /* ignore */ }
    return out;
  }

  async function refreshGoogleOAuthToken(creds) {
    if (!creds) return creds;
    const now = Date.now();
    if (creds.accessToken && (!creds.expiryDate || creds.expiryDate > now + 60000)) {
      return creds;
    }
    const clientId = creds.clientId || process.env.GOOGLE_OAUTH_CLIENT_ID || '';
    const clientSecret = creds.clientSecret || process.env.GOOGLE_OAUTH_CLIENT_SECRET || '';
    if (!creds.refreshToken || !clientId) return creds;
    const params = new URLSearchParams({
      client_id: clientId,
      refresh_token: creds.refreshToken,
      grant_type: 'refresh_token',
    });
    if (clientSecret) params.set('client_secret', clientSecret);
    try {
      const r = await rawHttpJson('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: params.toString(),
        timeoutMs: 8000,
      });
      if (r.status < 400 && r.data?.access_token) {
        creds.accessToken = String(r.data.access_token).trim();
        if (r.data.expires_in) creds.expiryDate = Date.now() + Number(r.data.expires_in) * 1000;
        if (r.data.refresh_token) creds.refreshToken = String(r.data.refresh_token).trim();
      }
    } catch (e) {
      log('[google:refresh-err]', e.message);
    }
    return creds;
  }

  async function fetchGoogleUserInfo(accessToken) {
    if (!accessToken) return null;
    try {
      const r = await rawHttpJson('https://www.googleapis.com/oauth2/v2/userinfo', {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        timeoutMs: 6000,
      });
      if (r.status < 400 && r.data) {
        return {
          email: String(r.data.email || '').trim(),
          name: String(r.data.name || '').trim(),
          avatar: String(r.data.picture || '').trim(),
        };
      }
    } catch { /* ignore */ }
    return null;
  }

  function normalizeGooglePlanName(raw) {
    const s = String(raw || '').trim();
    if (!s) return 'Google AI';
    if (/ultra/i.test(s) && /20x/i.test(s)) return 'AI Ultra 20x';
    if (/ultra/i.test(s) && /5x/i.test(s)) return 'AI Ultra 5x';
    if (/^google\s*ai\s*ultra$/i.test(s) || /^ai\s*ultra$/i.test(s) || /^ultra$/i.test(s)) return 'AI Ultra';
    if (/^google\s*ai\s*pro$/i.test(s) || /^ai\s*pro$/i.test(s)) return 'AI Pro';
    if (/^google\s*ai\s*plus$/i.test(s) || /^ai\s*plus$/i.test(s) || /^plus$/i.test(s)) return 'AI Plus';
    if (/^google\s*ai\s*free$/i.test(s) || /^ai\s*free$/i.test(s)) return 'AI Free';
    if (/^gemini\s*enterprise$/i.test(s)) return 'Enterprise';
    return s;
  }

  function mapCloudCodeTierToPlan(tierObj) {
    if (!tierObj || typeof tierObj !== 'object') return '';
    const id = String(tierObj.id || tierObj.tier || '').trim().toLowerCase();
    const name = String(tierObj.name || '').trim();
    const desc = String(tierObj.description || '').trim();
    const upgradeText = String(tierObj.upgradeSubscriptionText || '').trim();
    // Match only the tier's own identity (id/name/description), never upgradeSubscriptionText
    // which mentions higher plans like "upgrade to a Google AI Ultra plan" on Pro/Free accounts.
    const ownText = `${id} ${name} ${desc}`;
    if (/ultra|g1[-_]?ultra/i.test(ownText)) {
      if (/20x/i.test(ownText)) return 'AI Ultra 20x';
      if (/5x|\blite\b|ultra[-_]?lite/i.test(ownText) || /upgrade to a higher[\w\s]*ultra/i.test(upgradeText)) {
        return 'AI Ultra 5x';
      }
      return 'AI Ultra';
    }
    if (/pro|g1[-_]?pro|standard[-_]?tier/i.test(ownText)) return 'AI Pro';
    if (/plus|g1[-_]?plus/i.test(ownText)) return 'AI Plus';
    if (/enterprise|business/i.test(ownText)) return 'Enterprise';
    if (/free|legacy/i.test(ownText)) return 'AI Free';
    return name ? normalizeGooglePlanName(name) : '';
  }

  async function getAgyNativeOAuthCreds() {
    const raw = (await readAgyKeyringToken().catch(() => null)) || readAgyTokenFile();
    if (!raw || typeof raw !== 'object') return null;
    const tok = (raw && typeof raw.token === 'object' && raw.token) ? raw.token : raw;
    const accessToken = String(tok?.access_token || tok?.accessToken || '').trim();
    const refreshToken = String(tok?.refresh_token || tok?.refreshToken || '').trim();
    if (!accessToken && !refreshToken) return null;
    const expiryMs = tok?.expiry ? Date.parse(String(tok.expiry)) : (Number(tok?.expiry_date || 0) || 0);
    const email = String(raw?.id_token_email || raw?.email || '').trim();
    return {
      source: 'antigravity-oauth-token',
      filePath: AGY_TOKEN_FILE,
      email,
      accessToken,
      refreshToken,
      expiryDate: Number.isFinite(expiryMs) ? expiryMs : 0,
      clientId: String(tok?.client_id || raw?.client_id || '').trim(),
      clientSecret: String(tok?.client_secret || raw?.client_secret || '').trim(),
    };
  }

  async function queryGoogleCloudCodeQuota(accessToken, projectHint = '') {
    if (!accessToken) return { ok: false, error: '缺少 Google OAuth Access Token', availableModels: [] };
    const hdrs = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'antigravity/1.5.14 win32/amd64',
    };
    let projectId = String(projectHint || '').trim();
    let detectedPlan = '';
    let creditsInfo = null;
    const bases = [
      'https://daily-cloudcode-pa.googleapis.com',
      'https://cloudcode-pa.googleapis.com',
    ];

    let loadErr = '';
    let loadStatus = 0;

    // Step 1: loadCodeAssist -> resolve project & subscription tier
    for (const apiBase of bases) {
      try {
        const loadRes = await rawHttpJson(`${apiBase}/v1internal:loadCodeAssist`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({
            ...(projectId ? { cloudaicompanionProject: projectId } : {}),
            metadata: { ideType: 'ANTIGRAVITY' },
          }),
          timeoutMs: 7000,
        });
        loadStatus = loadRes.status;
        if (loadRes.status < 400 && loadRes.data) {
          if (typeof loadRes.data.cloudaicompanionProject === 'string' && loadRes.data.cloudaicompanionProject.trim()) {
            projectId = loadRes.data.cloudaicompanionProject.trim();
          }
          const tier = loadRes.data.paidTier || loadRes.data.currentTier || null;
          const pName = mapCloudCodeTierToPlan(tier);
          if (pName) detectedPlan = pName;
          if (loadRes.data.availableCredits != null || loadRes.data.credits != null) {
            creditsInfo = loadRes.data.availableCredits ?? loadRes.data.credits;
          }
          if (projectId || detectedPlan) break;
        } else if (loadRes.status >= 400) {
          loadErr = loadRes.data?.error?.message || `HTTP ${loadRes.status}`;
        }
      } catch (e) {
        loadErr = e?.message || loadErr;
      }
    }

    const groups = [];
    const seenLabels = new Set();
    const pushGroup = (label, remainingFrac, resetAt, detail = '') => {
      if (remainingFrac == null || !Number.isFinite(Number(remainingFrac))) return;
      const cleanLabel = String(label || 'Google AI').trim();
      const key = cleanLabel.toLowerCase();
      if (seenLabels.has(key)) return;
      seenLabels.add(key);
      const remPct = Math.max(0, Math.min(100, Math.round(Number(remainingFrac) * 1000) / 10));
      const usedPct = Math.max(0, Math.min(100, Math.round((100 - remPct) * 10) / 10));
      groups.push({ label: cleanLabel, remainingPct: remPct, usedPct, resetAt: resetAt || '', detail });
    };

    const availableModels = [];
    const seenModels = new Set();
    const collectModelsFromPayload = (parsed) => {
      if (parsed?.models && typeof parsed.models === 'object' && !Array.isArray(parsed.models)) {
        for (const [mId, mObj] of Object.entries(parsed.models)) {
          const cleanId = String(mId || mObj?.modelId || mObj?.id || '').trim();
          if (!cleanId) continue;
          if (!seenModels.has(cleanId)) {
            seenModels.add(cleanId);
            availableModels.push({
              id: cleanId,
              name: String(mObj?.displayName || mObj?.name || cleanId).trim(),
              displayName: String(mObj?.displayName || mObj?.name || cleanId).trim(),
              provider: 'antigravity',
              providerName: 'Antigravity',
              quotaInfo: mObj?.quotaInfo || null,
              maxContextSize: resolveModelMaxContext(cleanId, mObj?.maxContextSize || mObj?.inputTokenLimit),
              source: 'cloudcode',
            });
          }
          const qi = mObj?.quotaInfo;
          if (qi && qi.remainingFraction != null) {
            pushGroup(mObj.displayName || cleanId, qi.remainingFraction, qi.resetTime || qi.resetAt || '');
          }
        }
      } else if (Array.isArray(parsed?.models)) {
        for (const mObj of parsed.models) {
          const cleanId = String(mObj?.modelId || mObj?.id || mObj?.name || '').trim();
          if (!cleanId || seenModels.has(cleanId)) continue;
          seenModels.add(cleanId);
          availableModels.push({
            id: cleanId,
            name: String(mObj?.displayName || mObj?.name || cleanId).trim(),
            displayName: String(mObj?.displayName || mObj?.name || cleanId).trim(),
            provider: 'antigravity',
            providerName: 'Antigravity',
            quotaInfo: mObj?.quotaInfo || null,
            maxContextSize: resolveModelMaxContext(cleanId, mObj?.maxContextSize || mObj?.inputTokenLimit),
            source: 'cloudcode',
          });
        }
      }
    };

    let lastStatus = 0;
    let lastErr = '';
    let summaryGroups = [];
    let summaryNote = '';
    const rawModelBuckets = [];

    for (const apiBase of bases) {
      let baseWorked = false;
      try {
        const rSum = await rawHttpJson(`${apiBase}/v1internal:retrieveUserQuotaSummary`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({ ...(projectId ? { project: projectId } : {}) }),
          timeoutMs: 7000,
        });
        lastStatus = rSum.status;
        if (rSum.status < 400 && rSum.data) {
          baseWorked = true;
          const parsedSum = extractAgyStructuredQuotaGroups(rSum.data);
          if (parsedSum?.length) summaryGroups = parsedSum;
          if (typeof rSum.data.description === 'string' && rSum.data.description.trim()) {
            summaryNote = rSum.data.description.trim();
          }
        } else if (rSum.status >= 400) {
          lastErr = rSum.data?.error?.message || `HTTP ${rSum.status}`;
        }
      } catch (e) {
        lastErr = e.message;
      }

      try {
        const rQuota = await rawHttpJson(`${apiBase}/v1internal:retrieveUserQuota`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({ ...(projectId ? { project: projectId } : {}) }),
          timeoutMs: 7000,
        });
        lastStatus = rQuota.status;
        if (rQuota.status < 400 && rQuota.data) {
          baseWorked = true;
          const list = Array.isArray(rQuota.data.buckets) ? rQuota.data.buckets : [];
          for (const b of list) {
            const rem = b.remainingFraction ?? (b.remainingAmount != null && b.maxAmount > 0 ? b.remainingAmount / b.maxAmount : null);
            if (rem != null && Number.isFinite(Number(rem))) {
              rawModelBuckets.push({
                modelId: String(b.modelId || b.id || '').trim(),
                remainingFraction: Number(rem),
                resetTime: String(b.resetTime || b.resetAt || '').trim(),
              });
            }
          }
        } else if (rQuota.status >= 400) {
          lastErr = rQuota.data?.error?.message || `HTTP ${rQuota.status}`;
        }
      } catch (e) {
        lastErr = e.message;
      }

      try {
        const rModels = await rawHttpJson(`${apiBase}/v1internal:fetchAvailableModels`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({ ...(projectId ? { project: projectId } : {}) }),
          timeoutMs: 7000,
        });
        if (rModels.status < 400 && rModels.data) {
          baseWorked = true;
          const prevLen = groups.length;
          collectModelsFromPayload(rModels.data);
          groups.length = prevLen;
        }
      } catch (e) {
        lastErr = e.message;
      }

      if (baseWorked && (summaryGroups.length || rawModelBuckets.length || availableModels.length)) break;
    }

    const clampPct = (n) => Math.max(0, Math.min(100, Math.round(Number(n) * 10) / 10));
    const modelMetaById = new Map(availableModels.map((m) => [String(m.id || '').toLowerCase(), m]));
    const isInternalModelId = (id) => /^tab_|^chat_\d+/i.test(String(id || ''));

    const buildFallbackGroup = (groupLabel, matcherFn) => {
      const matched = [];
      for (const b of rawModelBuckets) {
        if (!b.modelId || isInternalModelId(b.modelId)) continue;
        if (matcherFn(b.modelId)) matched.push(b);
      }
      if (!matched.length) {
        for (const m of availableModels) {
          if (!m.id || isInternalModelId(m.id) || m.quotaInfo?.remainingFraction == null) continue;
          if (matcherFn(m.id)) {
            matched.push({
              modelId: m.id,
              remainingFraction: Number(m.quotaInfo.remainingFraction),
              resetTime: String(m.quotaInfo.resetTime || m.quotaInfo.resetAt || '').trim(),
            });
          }
        }
      }
      if (!matched.length) return null;
      let minFrac = 1;
      let earliestReset = '';
      let earliestMs = Infinity;
      const modelNames = [];
      const seenNames = new Set();
      for (const item of matched) {
        if (item.remainingFraction < minFrac) minFrac = item.remainingFraction;
        if (item.resetTime) {
          const ms = Date.parse(item.resetTime);
          if (Number.isFinite(ms) && ms < earliestMs) {
            earliestMs = ms;
            earliestReset = item.resetTime;
          }
        }
        const meta = modelMetaById.get(item.modelId.toLowerCase());
        const disp = String(meta?.displayName || meta?.name || item.modelId).trim();
        if (disp && !seenNames.has(disp.toLowerCase())) {
          seenNames.add(disp.toLowerCase());
          modelNames.push(disp);
        }
      }
      const remPct = clampPct(minFrac * 100);
      const usedPct = clampPct(100 - remPct);
      const bucket = {
        id: `${groupLabel.toLowerCase().replace(/[^a-z0-9]/g, '-')}-5h`,
        label: 'Five Hour Limit Remaining',
        window: '5h',
        remainingFraction: minFrac,
        remainingPct: remPct,
        usedPct,
        resetAt: earliestReset,
      };
      const desc = modelNames.length ? `Models within this group: ${modelNames.join(', ')}` : '';
      return {
        label: groupLabel,
        description: desc,
        models: modelNames,
        buckets: [bucket],
        remainingPct: remPct,
        usedPct,
        resetAt: earliestReset,
        detail: desc,
      };
    };

    // Google 现在对部分地区账号只返回 Claude/GPT 组，Gemini 的周限额就整条消失了。
    // 这里把能拿到的周限额并回 Gemini 组：优先接口返回，其次 agy CLI /usage 缓存；
    // 两边都没有时保留一条“未获取”的周限额行，不让它静默不见。
    const withGeminiWeekly = (group) => {
      if (!group || !/gemini/i.test(group.label)) return group;
      const buckets = Array.isArray(group.buckets) ? [...group.buckets] : [];
      const hasWeekly = buckets.some((b) => b.window === 'weekly' && Number.isFinite(Number(b.remainingPct)));
      if (hasWeekly) return group;
      const cliGroups = Array.isArray(cachedAgyCliQuota?.groups) ? cachedAgyCliQuota.groups : [];
      const cliGem = cliGroups.find((g) => /gemini/i.test(String(g.label || '')));
      const cliWeeklyBucket = (Array.isArray(cliGem?.buckets) ? cliGem.buckets : [])
        .find((b) => b.window === 'weekly' && Number.isFinite(Number(b.remainingPct)));
      const cliWeeklyPct = cliWeeklyBucket
        ? Number(cliWeeklyBucket.remainingPct)
        : (cliGem && !Array.isArray(cliGem.buckets) && Number.isFinite(Number(cliGem.remainingPct)) && Number(cliGem.remainingPct) <= 100
          ? Number(cliGem.remainingPct)
          : null);
      const weeklyBucket = cliWeeklyPct != null
        ? {
            id: 'gemini-models-weekly',
            label: 'Weekly Limit Remaining',
            window: 'weekly',
            remainingFraction: cliWeeklyPct / 100,
            remainingPct: clampPct(cliWeeklyPct),
            usedPct: clampPct(100 - cliWeeklyPct),
            resetAt: String(cliWeeklyBucket?.resetAt || cliGem?.resetAt || '').trim(),
            source: 'agy-cli',
          }
        : {
            id: 'gemini-models-weekly',
            label: 'Weekly Limit Remaining',
            window: 'weekly',
            remainingPct: null,
            usedPct: null,
            resetAt: '',
            unavailable: true,
          };
      return { ...group, buckets: [...buckets, weeklyBucket] };
    };
    const sanitizeGeminiGroup = withGeminiWeekly;

    const finalGroups = [];
    const hasGeminiInSummary = summaryGroups.some((g) => /gemini/i.test(g.label));
    const hasClaudeInSummary = summaryGroups.some((g) => /claude|gpt/i.test(g.label));

    if (hasGeminiInSummary) {
      for (const g of summaryGroups.filter((x) => /gemini/i.test(x.label))) finalGroups.push(sanitizeGeminiGroup(g));
    } else {
      const gemGrp = buildFallbackGroup('Gemini Models', (id) => /gemini/i.test(id));
      if (gemGrp) finalGroups.push(sanitizeGeminiGroup(gemGrp));
    }

    if (hasClaudeInSummary) {
      finalGroups.push(...summaryGroups.filter((g) => /claude|gpt/i.test(g.label)));
    } else {
      const cgGrp = buildFallbackGroup('Claude and GPT models', (id) => /claude|gpt|oss/i.test(id));
      if (cgGrp) finalGroups.push(cgGrp);
    }

    for (const g of summaryGroups) {
      if (!/gemini|claude|gpt/i.test(g.label)) finalGroups.push(g);
    }

    return {
      ok: finalGroups.length > 0,
      groups: finalGroups,
      description: summaryNote,
      availableModels,
      projectId,
      plan: detectedPlan,
      credits: creditsInfo,
      error: finalGroups.length ? null : (lastErr || loadErr || ((lastStatus === 401 || loadStatus === 401) ? 'Google OAuth Token 已过期或无效 (401)' : '接口未返回配额桶信息')),
    };
  }

  // Read the same live quota summary used by Antigravity's own View Usage panel.
  // The public Cloud Code endpoint can omit the Gemini weekly bucket.
  async function fetchAgyIdeQuota(force = false) {
    const daemonDir = path.join(os.homedir(), '.gemini', 'antigravity', 'daemon');
    let discoveries = [];
    try {
      discoveries = fs.readdirSync(daemonDir)
        .filter((name) => /^hub_\d+\.json$/i.test(name))
        .map((name) => {
          const filePath = path.join(daemonDir, name);
          try {
            const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            return { ...value, filePath, mtimeMs: fs.statSync(filePath).mtimeMs };
          } catch { return null; }
        })
        .filter((d) => d?.csrfToken && (d?.httpPort || d?.httpsPort))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
    } catch { return { ok: false, groups: [] }; }

    for (const d of discoveries.slice(0, 8)) {
      const useHttp = Boolean(d.httpPort);
      const port = useHttp ? d.httpPort : d.httpsPort;
      try {
        const result = await rawHttpJson(`${useHttp ? 'http' : 'https'}://127.0.0.1:${port}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Connect-Protocol-Version': '1',
            'x-codeium-csrf-token': String(d.csrfToken),
          },
          body: JSON.stringify({ request: {}, forceRefresh: Boolean(force) }),
          timeoutMs: force ? 10000 : 4000,
          useProxy: false,
        });
        const payload = result.data?.response || result.data || null;
        const groups = result.status < 400 ? extractAgyStructuredQuotaGroups(payload) : null;
        if (groups?.length) {
          return { ok: true, structured: true, groups, description: String(payload?.description || '').trim() };
        }
      } catch { /* Try the next running IDE, then fall back to OAuth. */ }
    }
    return { ok: false, groups: [] };
  }

  function syncDetectedGooglePlanAndEmail(detectedPlan, resolvedEmail = '', targetAccountId = '') {
    const cleanPlan = detectedPlan ? normalizeGooglePlanName(detectedPlan) : '';
    const cleanEmail = String(resolvedEmail || '').trim();
    const activeId = String(settings.activeGoogleAccountId || '').trim();
    let changed = false;

    if (!activeId || targetAccountId === activeId) {
      const nextAccount = { ...DEFAULT_SETTINGS.account, ...(settings.account || {}) };
      if (cleanPlan && nextAccount.plan !== cleanPlan) {
        nextAccount.plan = cleanPlan;
        changed = true;
      }
      if (cleanEmail && nextAccount.email !== cleanEmail) {
        nextAccount.email = cleanEmail;
        changed = true;
      }
      if (changed) settings.account = nextAccount;
    }

    const matchId = targetAccountId || activeId;
    if (matchId && Array.isArray(settings.googleAccounts)) {
      const target = settings.googleAccounts.find((g) => g.id === matchId);
      if (target) {
        if (cleanPlan && target.plan !== cleanPlan) { target.plan = cleanPlan; changed = true; }
        if (cleanEmail && target.email !== cleanEmail) { target.email = cleanEmail; changed = true; }
      }
    }
    if (changed) saveSettings();
    return cleanPlan;
  }

  async function resolveLiveGoogleAccountTier(activeGoogle, force = false) {
    const accountKey = activeGoogle?.id || 'local';
    if (!force && cachedLiveGoogleTier && cachedLiveGoogleTier.accountKey === accountKey && (Date.now() - cachedLiveGoogleTier.fetchedAt < 60000)) {
      return { plan: cachedLiveGoogleTier.plan || '', email: cachedLiveGoogleTier.email || '' };
    }
    let cand = null;
    if (activeGoogle && (activeGoogle.accessToken || activeGoogle.refreshToken)) {
      cand = { type: 'saved', acc: activeGoogle };
    } else {
      const agyKeyringCred = await getAgyNativeOAuthCreds().catch(() => null);
      const localCreds = readLocalGeminiOAuthFiles();
      const first = agyKeyringCred || localCreds[0] || null;
      if (first) cand = { type: 'local', acc: first };
    }
    if (!cand) return { plan: '', email: '' };
    const creds = await refreshGoogleOAuthToken({ ...cand.acc });
    if (!creds?.accessToken) return { plan: '', email: creds?.email || '' };

    let detectedPlan = '';
    const hdrs = {
      Authorization: `Bearer ${creds.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'antigravity/1.5.14 win32/amd64',
    };
    for (const apiBase of ['https://daily-cloudcode-pa.googleapis.com', 'https://cloudcode-pa.googleapis.com']) {
      try {
        const loadRes = await rawHttpJson(`${apiBase}/v1internal:loadCodeAssist`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({
            ...(creds.projectId ? { cloudaicompanionProject: creds.projectId } : {}),
            metadata: { ideType: 'ANTIGRAVITY' },
          }),
          timeoutMs: 6000,
        });
        if (loadRes.status < 400 && loadRes.data) {
          const tier = loadRes.data.paidTier || loadRes.data.currentTier || null;
          const pName = mapCloudCodeTierToPlan(tier);
          if (pName) { detectedPlan = pName; break; }
        }
      } catch { /* try next endpoint */ }
    }
    const info = await fetchGoogleUserInfo(creds.accessToken);
    const resolvedEmail = String(info?.email || creds.email || '').trim();
    const normalizedPlan = syncDetectedGooglePlanAndEmail(detectedPlan, resolvedEmail, cand.type === 'saved' ? cand.acc.id : '');
    if (normalizedPlan || resolvedEmail) {
      cachedLiveGoogleTier = {
        accountKey,
        plan: normalizedPlan,
        email: resolvedEmail,
        fetchedAt: Date.now(),
      };
    }
    return { plan: normalizedPlan, email: resolvedEmail };
  }

  async function fetchGoogleQuota(acpModels, opts = {}) {
    const force = Boolean(opts.force);
    const activeGoogle = normalizeGoogleAccounts(settings.googleAccounts).find((g) => g.id === settings.activeGoogleAccountId) || null;
    const loggedOut = Boolean(settings.account?.loggedOut) && !activeGoogle;
    const detectedEmail = loggedOut ? '' : detectGoogleAiEmail();
    const email = activeGoogle?.email || (loggedOut ? '' : (settings.account?.email || detectedEmail || ''));
    const agyInstalled = detectAgyExeAvailable();
    const groups = [];
    const pushGroup = (label, remainingFrac, resetAt, detail = '') => {
      if (remainingFrac == null || !Number.isFinite(Number(remainingFrac))) return;
      const remPct = Math.max(0, Math.min(100, Math.round(Number(remainingFrac) * 1000) / 10));
      const usedPct = Math.max(0, Math.min(100, Math.round((100 - remPct) * 10) / 10));
      groups.push({ label, remainingPct: remPct, usedPct, resetAt: resetAt || '', detail });
    };

    if (loggedOut) {
      return {
        connected: false,
        loggedOut: true,
        agyInstalled,
        source: 'logged-out',
        email: '',
        groups: [],
        note: '已退出反重力 CLI 账号，请点击登录或切换谷歌账号以同步套餐与额度。',
      };
    }

    // Prefer the desktop IDE's live View Usage data, including Gemini weekly quota.
    const ideQuota = await fetchAgyIdeQuota(force);
    if (ideQuota.ok) {
      const liveTier = await resolveLiveGoogleAccountTier(activeGoogle, force).catch(() => ({ plan: '', email: '' }));
      return {
        connected: true,
        agyInstalled,
        source: 'antigravity-ide-usage',
        email: liveTier.email || email,
        plan: liveTier.plan || settings.account?.plan || 'Google AI',
        credits: null,
        description: ideQuota.description || '',
        groups: ideQuota.groups,
      };
    }

    // If CLI quota is cached and structured (e.g. contains both Gemini + Claude weekly/5h), use it directly.
    if (agyInstalled && cachedAgyCliQuota?.ok && cachedAgyCliQuota.structured && (Date.now() - cachedAgyCliQuota.fetchedAt < 60000) && !force) {
      const livePlan = cachedAgyCliQuota.plan ? syncDetectedGooglePlanAndEmail(cachedAgyCliQuota.plan, email) : '';
      return {
        connected: true,
        agyInstalled,
        source: 'agy-cli-usage',
        email,
        plan: livePlan || settings.account?.plan || 'Google AI',
        credits: cachedAgyCliQuota.credits ?? null,
        groups: cachedAgyCliQuota.groups,
      };
    }

    // Source 1: ACP caps.models quotaInfo (if agy exposes it)
    for (const m of acpModels || []) {
      const qi = m.quotaInfo;
      if (qi && (qi.remainingFraction != null || qi.usedPct != null)) {
        const rem = qi.remainingFraction != null ? Number(qi.remainingFraction) : (1 - Number(qi.usedPct) / 100);
        pushGroup(m.displayName || m.name || m.id, rem, qi.resetTime || qi.resetAt || '');
      }
    }
    if (groups.length) {
      const liveTier = await resolveLiveGoogleAccountTier(activeGoogle, force).catch(() => ({ plan: '', email: '' }));
      return {
        connected: true,
        agyInstalled,
        source: 'acp',
        email: liveTier.email || email,
        plan: liveTier.plan || settings.account?.plan || 'Google AI',
        groups,
      };
    }

    // Source 2: Antigravity CLI native OAuth token (Windows Credential Manager / file) first, then saved Google OAuth Account, then ~/.gemini/oauth_creds.json / gcloud ADC
    const agyKeyringCred = await getAgyNativeOAuthCreds().catch(() => null);
    const localCreds = readLocalGeminiOAuthFiles();
    const agyNativeCreds = agyKeyringCred
      ? [agyKeyringCred]
      : localCreds.filter((c) => c.source === 'antigravity-oauth-token');
    const otherLocalCreds = localCreds.filter((c) => c.source !== 'antigravity-oauth-token');
    const candidates = [];
    for (const agyCred of agyNativeCreds) {
      candidates.push({ type: 'local', acc: agyCred });
    }
    if (activeGoogle && (activeGoogle.accessToken || activeGoogle.refreshToken)) {
      candidates.push({ type: 'saved', acc: activeGoogle });
    }
    for (const localCred of otherLocalCreds) {
      candidates.push({ type: 'local', acc: localCred });
    }

    let oauthErr = '';
    let detectedPlanFallback = '';
    let detectedEmailFallback = '';
    for (const cand of candidates) {
      const creds = await refreshGoogleOAuthToken({ ...cand.acc });
      if (!creds.accessToken) continue;
      const qRes = await queryGoogleCloudCodeQuota(creds.accessToken, creds.projectId);
      const info = await fetchGoogleUserInfo(creds.accessToken);
      if (qRes.plan && !detectedPlanFallback) detectedPlanFallback = qRes.plan;
      if ((info?.email || creds.email) && !detectedEmailFallback) detectedEmailFallback = info?.email || creds.email;
      if (Array.isArray(qRes.availableModels) && qRes.availableModels.length) {
        cachedCloudCodeModels = {
          accountId: settings.activeGoogleAccountId || cand.acc.email || 'local',
          fetchedAt: Date.now(),
          models: qRes.availableModels,
        };
      }
      if (cand.type === 'saved') {
        const target = settings.googleAccounts.find((g) => g.id === cand.acc.id);
        if (target) {
          let changed = false;
          if (creds.accessToken !== target.accessToken) { target.accessToken = creds.accessToken; changed = true; }
          if (creds.expiryDate && creds.expiryDate !== target.expiryDate) { target.expiryDate = creds.expiryDate; changed = true; }
          if (info?.email && info.email !== target.email) { target.email = info.email; changed = true; }
          if (info?.name && info.name !== target.name) { target.name = info.name; changed = true; }
          if (info?.avatar && info.avatar !== target.avatar) { target.avatar = info.avatar; changed = true; }
          if (qRes.plan && qRes.plan !== target.plan) { target.plan = qRes.plan; changed = true; }
          if (qRes.projectId && qRes.projectId !== target.projectId) { target.projectId = qRes.projectId; changed = true; }
          if (qRes.ok) { target.lastSyncedAt = Date.now(); changed = true; }
          if (changed) {
            if (qRes.plan && target.id === settings.activeGoogleAccountId) {
              settings.account = { ...DEFAULT_SETTINGS.account, ...(settings.account || {}), plan: qRes.plan };
            }
            saveSettings();
          }
        }
      } else if (cand.type === 'local' && qRes.plan) {
        const resolvedEmail = info?.email || creds.email || '';
        const isPrimaryAgyCred = cand.acc.source === 'antigravity-oauth-token' && !activeGoogle;
        const sameEmail = !email || !resolvedEmail || email.toLowerCase() === resolvedEmail.toLowerCase();
        if (isPrimaryAgyCred || sameEmail) {
          let changed = false;
          const planChanged = settings.account?.plan !== qRes.plan;
          const emailChanged = Boolean(resolvedEmail && settings.account?.email !== resolvedEmail);
          if (planChanged || emailChanged) {
            settings.account = {
              ...DEFAULT_SETTINGS.account,
              ...(settings.account || {}),
              ...(resolvedEmail ? { email: resolvedEmail } : {}),
              plan: qRes.plan,
            };
            changed = true;
          }
          if (activeGoogle && activeGoogle.plan !== qRes.plan) {
            const target = settings.googleAccounts.find((g) => g.id === activeGoogle.id);
            if (target) { target.plan = qRes.plan; changed = true; }
          }
          if (changed) saveSettings();
        }
      }
      if (qRes.ok) {
        const resolvedTier = qRes.plan ? normalizeGooglePlanName(qRes.plan) : '';
        const resolvedAddr = String(info?.email || creds.email || email || '').trim();
        if (resolvedTier || resolvedAddr) {
          cachedLiveGoogleTier = {
            accountKey: activeGoogle?.id || 'local',
            plan: resolvedTier || normalizeGooglePlanName(settings.account?.plan || ''),
            email: resolvedAddr,
            fetchedAt: Date.now(),
          };
        }
        const hasGemWeekly = qRes.groups.some((g) => /gemini/i.test(g.label) && Array.isArray(g.buckets) && g.buckets.some((b) => b.window === 'weekly'));
        if (agyInstalled && !hasGemWeekly && Date.now() > agyCliEligibilityBlockedUntil && !agyCliAuthBlocked) {
          if (cachedAgyCliQuota?.ok && cachedAgyCliQuota.structured && Array.isArray(cachedAgyCliQuota.groups) && cachedAgyCliQuota.groups.length) {
            return {
              connected: true,
              agyInstalled,
              source: 'agy-cli-usage',
              email: resolvedAddr,
              plan: normalizeGooglePlanName(qRes.plan || cachedAgyCliQuota.plan || creds.plan || settings.account?.plan || 'Google AI'),
              credits: cachedAgyCliQuota.credits ?? qRes.credits ?? null,
              groups: cachedAgyCliQuota.groups,
            };
          }
          // Probe CLI /usage asynchronously in background so UI never stalls 18s on location check
          fetchAgyCliQuota(false).catch(() => {});
        }
        return {
          connected: true,
          agyInstalled,
          source: cand.type === 'saved' ? 'google-oauth' : cand.acc.source,
          email: resolvedAddr,
          plan: normalizeGooglePlanName(qRes.plan || creds.plan || settings.account?.plan || 'Google AI'),
          credits: qRes.credits ?? null,
          description: qRes.description || '',
          groups: qRes.groups,
        };
      }
      oauthErr = qRes.error || oauthErr;
    }

    // Source 4: Direct headless `agy -p "/usage"` CLI invocation (uses agy OS keyring natively)
    let cliQuotaErr = '';
    let cliRawPreview = '';
    if (agyInstalled) {
      const cliQ = await fetchAgyCliQuota(force);
      if (cliQ.ok && Array.isArray(cliQ.groups) && cliQ.groups.length) {
        const livePlan = cliQ.plan ? syncDetectedGooglePlanAndEmail(cliQ.plan, email) : '';
        return {
          connected: true,
          agyInstalled,
          source: 'agy-cli-usage',
          email,
          plan: livePlan || settings.account?.plan || 'Google AI',
          credits: cliQ.credits ?? null,
          groups: cliQ.groups,
        };
      }
      cliQuotaErr = cliQ.error || '';
      cliRawPreview = cliQ.rawPreview || '';
    }

    const localDetected = readLocalGeminiOAuthFiles();
    const errParts = [];
    if (oauthErr) errParts.push(`OAuth/Cloud Code：${oauthErr}`);
    if (cliQuotaErr) errParts.push(`CLI /usage：${cliQuotaErr}`);
    return {
      connected: false,
      agyInstalled,
      source: 'acp-local-only',
      email: detectedEmailFallback || email,
      ...(detectedPlanFallback ? { plan: normalizeGooglePlanName(detectedPlanFallback) } : {}),
      groups: [],
      hasLocalCreds: localDetected.length > 0 || Boolean(agyKeyringCred),
      error: errParts.join('；') || null,
      cliUsagePreview: cliRawPreview || null,
      note: errParts.length
        ? `${errParts.join('；')}。${cliRawPreview ? `（CLI 输出片段：${cliRawPreview}）` : ''} 可在「设置 → 账户」登录反重力账号，或在终端运行 \`agy acp --login\`。`
        : (agyInstalled
          ? 'agy CLI 登录令牌由系统凭据管理器托管且 ACP 不下发配额百分比。'
          : '本机未检测到 agy CLI，且尚未连接带 cloud-platform 权限的 Google OAuth 凭证；请安装 agy CLI 后登录。'),
    };
  }

  let cachedAgyCliModels = null;
  let cachedCloudCodeModels = null;
  let cachedAgyCliQuota = null;
  let cachedLiveGoogleTier = null;
  let agyCliAuthBlocked = false;
  let agyCliEligibilityBlockedUntil = 0;

  function bustModelCaches() {
    cachedAgyCliModels = null;
    cachedCloudCodeModels = null;
    cachedAgyCliQuota = null;
    cachedLiveGoogleTier = null;
    agyCliAuthBlocked = false;
    agyCliEligibilityBlockedUntil = 0;
  }

  function detectAgyPlanFromText(text) {
    if (/ultra/i.test(text) && /20x/i.test(text)) return 'Ultra 20x';
    if (/ultra/i.test(text) && /5x/i.test(text)) return 'Ultra 5x';
    if (/Google AI Ultra/i.test(text)) return 'Ultra';
    if (/Google AI Pro|AI Pro/i.test(text)) return 'AI Pro';
    if (/Gemini Enterprise/i.test(text)) return 'Enterprise';
    return '';
  }

  function extractAgyStructuredQuotaGroups(payload) {
    const rawGroups = payload?.command?.data?.groups || payload?.data?.groups || payload?.groups;
    if (!Array.isArray(rawGroups) || !rawGroups.length) return null;
    const clampPct = (n) => Math.max(0, Math.min(100, Math.round(Number(n) * 10) / 10));
    const groups = [];
    const seen = new Set();
    for (const g of rawGroups) {
      if (!g || typeof g !== 'object') continue;
      const label = String(g.name || g.label || g.displayName || '').trim();
      if (!label || seen.has(label.toLowerCase())) continue;
      const description = typeof g.description === 'string' ? g.description.trim() : '';
      const models = [];
      const modelsMatch = description.match(/Models within this group:\s*(.+)$/i);
      if (modelsMatch) {
        for (const item of modelsMatch[1].split(',')) {
          const name = item.trim();
          if (name && !models.some((x) => x.toLowerCase() === name.toLowerCase())) models.push(name);
        }
      }
      const buckets = [];
      for (const b of Array.isArray(g.buckets) ? g.buckets : []) {
        if (!b || typeof b !== 'object') continue;
        const frac = b.remaining_fraction ?? b.remainingFraction;
        if (frac == null || !Number.isFinite(Number(frac))) continue;
        const remainingPct = clampPct(Number(frac) * 100);
        const usedPct = clampPct(100 - remainingPct);
        const rawWin = String(b.window || '').trim().toLowerCase();
        const rawId = String(b.id || b.bucketId || '').trim();
        const rawLbl = String(b.name || b.label || b.displayName || rawId || '').trim();
        const win = rawWin || (/weekly|week|7d/i.test(rawId + ' ' + rawLbl) ? 'weekly' : (/5h|five\s*hour/i.test(rawId + ' ' + rawLbl) ? '5h' : ''));
        buckets.push({
          id: rawId,
          label: rawLbl,
          window: win,
          description: String(b.description || '').trim(),
          remainingFraction: Number(frac),
          remainingPct,
          usedPct,
          resetAt: String(b.reset_time || b.resetTime || b.resetAt || '').trim(),
        });
      }
      if (!buckets.length) continue;
      const primary = buckets.find((b) => b.window === 'weekly')
        || buckets.find((b) => b.window === '5h')
        || buckets[0];
      seen.add(label.toLowerCase());
      groups.push({
        label,
        description,
        models,
        buckets,
        remainingPct: primary.remainingPct,
        usedPct: primary.usedPct,
        resetAt: primary.resetAt,
        detail: description,
      });
    }
    return groups.length ? groups : null;
  }

  function parseAgyCliQuotaOutput(rawText) {
    const txt = String(rawText || '').trim();
    if (!txt) return { ok: false, groups: [], error: 'agy -p "/usage" 无输出' };

    let textBody = txt;
    let objPayload = null;
    try {
      const parsed = JSON.parse(txt);
      if (parsed && typeof parsed === 'object') {
        objPayload = parsed;
        const respStr = typeof parsed.response === 'string' ? parsed.response.trim() : '';
        if (respStr) {
          textBody = respStr;
          try {
            const inner = JSON.parse(textBody);
            if (inner && typeof inner === 'object') objPayload = inner;
          } catch { /* plain text response inside json envelope */ }
        } else if (parsed.error || parsed.status === 'ERROR') {
          const rawErr = String(parsed.error || 'agy -p "/usage" 返回 ERROR').trim();
          if (/eligibility check failed|not currently available in your location/i.test(rawErr)) {
            return {
              ok: false,
              groups: [],
              error: `地区/代理限制（${rawErr}）：请确认代理出口地区为美国/日本/新加坡等 Antigravity 支持区域（香港与部分地区不可用）`,
            };
          }
          return { ok: false, groups: [], error: rawErr };
        }
      }
    } catch { /* plain text output */ }

    const structuredGroups = extractAgyStructuredQuotaGroups(objPayload);
    if (structuredGroups) {
      return {
        ok: true,
        structured: true,
        groups: structuredGroups,
        description: String(objPayload?.command?.data?.description || objPayload?.data?.description || objPayload?.description || '').trim(),
        plan: String(objPayload.plan || objPayload.tier || detectAgyPlanFromText(textBody) || '').trim(),
        credits: objPayload.credits ?? objPayload.availableCredits ?? null,
      };
    }

    const groups = [];
    const seen = new Set();
    const pushGrp = (label, remPct, usedPct, resetAt = '') => {
      const clean = String(label || '').replace(/[:|│]+$/g, '').trim();
      if (!clean || seen.has(clean.toLowerCase())) return;
      let rem = remPct != null ? Number(remPct) : null;
      let used = usedPct != null ? Number(usedPct) : null;
      if (rem == null && used != null && Number.isFinite(used)) rem = 100 - used;
      if (used == null && rem != null && Number.isFinite(rem)) used = 100 - rem;
      if (!Number.isFinite(rem) || !Number.isFinite(used)) return;
      rem = Math.max(0, Math.min(100, Math.round(rem * 10) / 10));
      used = Math.max(0, Math.min(100, Math.round(used * 10) / 10));
      seen.add(clean.toLowerCase());
      groups.push({ label: clean, remainingPct: rem, usedPct: used, resetAt: String(resetAt || '').trim() });
    };

    if (objPayload) {
      const arr = Array.isArray(objPayload.groups) ? objPayload.groups
        : (Array.isArray(objPayload.quotas) ? objPayload.quotas
          : (Array.isArray(objPayload.buckets) ? objPayload.buckets
            : (Array.isArray(objPayload.models) ? objPayload.models : [])));
      for (const g of arr) {
        const bi = g.bucketInfo || g.quotaInfo || g;
        const lbl = g.label || g.name || g.displayName || g.model || g.modelId || g.id;
        const rem = bi.remainingPct ?? (bi.remainingFraction != null ? Number(bi.remainingFraction) * 100 : null);
        const used = bi.usedPct ?? bi.usagePercent ?? (bi.usedRatio != null ? Number(bi.usedRatio) * 100 : null);
        if (lbl && (rem != null || used != null)) {
          pushGrp(lbl, rem, used, bi.resetTime || bi.resetAt || g.reset || '');
        }
      }
      if (groups.length) {
        return {
          ok: true,
          groups,
          plan: String(objPayload.plan || objPayload.tier || '').trim(),
          credits: objPayload.credits ?? objPayload.availableCredits ?? null,
        };
      }
    }

    // Reject conversational LLM refusals or missing-auth notices
    if (/authentication required|not logged in|please sign in|login required/i.test(textBody)) {
      return { ok: false, groups: [], error: 'agy CLI 尚未完成登录认证（Authentication required）' };
    }
    if (/GEMINI_API_KEY|AI Studio|no account quota to show/i.test(textBody)) {
      return { ok: false, groups: [], error: '当前 agy 处于 GEMINI_API_KEY 直连模式，无 Google 订阅配额' };
    }
    if (/i don'?t have access|cannot (check|view|access)|unable to (check|view|access)|无法获取|无法访问|抱歉/i.test(textBody)) {
      return { ok: false, groups: [], error: '当前 agy CLI 版本未在无头模式启用 /usage 命令输出', rawPreview: textBody.slice(0, 240) };
    }

    const lines = textBody.split(/\r?\n/);
    let currentLabel = '';
    for (const rawLine of lines) {
      const line = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (!line || /^[-=─│┌┐└┘\s]+$/.test(line)) continue;
      const pctMatch = line.match(/(\d+(?:\.\d+)?)\s*%/);
      if (!pctMatch) {
        if (/(gemini|claude|gpt|orchestrator|flash|pro|ultra|neon|carbon|argon|hydrogen|5-?hour|weekly)/i.test(line) && line.length < 64) {
          currentLabel = line.replace(/[│|]/g, '').trim();
        }
        continue;
      }
      const pctVal = Number(pctMatch[1]);
      const isUsed = /(used|consumed|已用|消耗)/i.test(line) && !/(remaining|left|avail|可用|剩余)/i.test(line);
      const remMatch = line.match(/(\d+(?:\.\d+)?)\s*%\s*(remaining|left|available|可用|剩余)/i);
      const usedMatch = line.match(/(\d+(?:\.\d+)?)\s*%\s*(used|consumed|已用|消耗)/i);
      const remVal = remMatch ? Number(remMatch[1]) : (isUsed ? null : pctVal);
      const usedVal = usedMatch ? Number(usedMatch[1]) : (isUsed ? pctVal : null);

      let label = line
        .slice(0, pctMatch.index)
        .replace(/[│|[\]#=*]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if ((!label || label.length < 2) && currentLabel) label = currentLabel;
      if (!label || label.length < 2) continue;

      const resetMatch = line.match(/(?:resets?\s*(?:in|at)?|重置[于在]?)\s*([0-9A-Za-z:\-\s/,]+?)(?:[)\].,;]|$)/i);
      pushGrp(label, remVal, usedVal, resetMatch ? resetMatch[1].trim() : '');
      currentLabel = '';
    }

    if (groups.length) {
      return { ok: true, groups, plan: detectAgyPlanFromText(textBody), credits: null };
    }

    return { ok: false, groups: [], error: 'agy -p "/usage" 未包含可解析的配额百分比', rawPreview: textBody.slice(0, 240) };
  }

  async function fetchAgyCliQuota(force = false) {
    if (!detectAgyExeAvailable()) return { ok: false, skipped: true, groups: [] };
    if (!force && cachedAgyCliQuota && Date.now() - cachedAgyCliQuota.fetchedAt < 60000) {
      return cachedAgyCliQuota;
    }
    // Never invoke `agy -p "/usage"` without an existing Antigravity native OAuth credential,
    // because unauthenticated `agy.exe` automatically opens the user's browser to Google OAuth!
    const hasNativeCred = Boolean((await readAgyKeyringToken().catch(() => null)) || readAgyTokenFile());
    if (!hasNativeCred) {
      return {
        ok: false,
        skipped: true,
        needsLogin: true,
        groups: [],
        error: '尚未检测到反重力 CLI 登录凭据，请先完成登录后再查询套餐额度（已跳过自动唤起命令行，避免重复弹出浏览器登录页）',
      };
    }
    if (agyCliEligibilityBlockedUntil > Date.now() && !force) {
      return cachedAgyCliQuota || {
        ok: false,
        skipped: true,
        groups: [],
        error: '地区/代理限制：请确认代理出口地区为美国/日本/新加坡等 Antigravity 支持区域',
      };
    }
    if (agyCliAuthBlocked && !force) {
      return cachedAgyCliQuota || {
        ok: false,
        skipped: true,
        needsLogin: true,
        groups: [],
        error: '反重力 CLI 登录凭据已失效（Authentication required），请重新登录后再试',
      };
    }
    const exe = settings.agyExe || defaultAgyExe();
    const env = { ...process.env };
    if (settings.proxy) {
      env.HTTPS_PROXY = settings.proxy;
      env.HTTP_PROXY = settings.proxy;
      env.https_proxy = settings.proxy;
      env.http_proxy = settings.proxy;
      env.ALL_PROXY = settings.proxy;
      env.all_proxy = settings.proxy;
      const bypassList = '127.0.0.1,localhost,::1,.local,.bilibili.com,.bilivideo.com,.hdslb.com,.cn,.baidu.com,api.deepseek.com,api.kimi.com,api.moonshot.cn,open.bigmodel.cn,api.minimaxi.com,dashscope.aliyuncs.com';
      env.NO_PROXY = bypassList;
      env.no_proxy = bypassList;
    }
    const runOnce = (args) => new Promise((resolve) => {
      const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe);
      let child = null;
      let text = '';
      let settled = false;
      let timer = null;
      const finish = (code) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ code, text: text.trim() });
      };
      try {
        child = spawn(exe, args, {
          cwd: settings.cwd,
          env,
          windowsHide: true,
          shell: useShell,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        return resolve({ code: 1, text: String(e?.message || e || '') });
      }
      const onChunk = (chunk) => {
        if (settled) return;
        text += chunk.toString('utf8');
        if (text.length > 512 * 1024) text = text.slice(-512 * 1024);
        if (/authentication required|waiting for authentication/i.test(text)) {
          agyCliAuthBlocked = true;
          try { child.kill(); } catch { /* ignore */ }
          finish(1);
        }
      };
      child.stdout?.on('data', onChunk);
      child.stderr?.on('data', onChunk);
      child.on('error', (e) => {
        text += `\n${e?.message || e}`;
        finish(1);
      });
      child.on('close', (code) => finish(code ?? 0));
      timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        finish(1);
      }, 15000);
    });

    let res = await runOnce(['-p', '/usage', '--output-format', 'json', '--print-timeout', '12s']);
    let parsed = parseAgyCliQuotaOutput(res.text);
    if (!parsed.ok && !agyCliAuthBlocked && !/GEMINI_API_KEY|Authentication required|Waiting for authentication|Eligibility check failed/i.test(res.text)) {
      const resPlain = await runOnce(['-p', '/usage', '--print-timeout', '12s']);
      const parsedPlain = parseAgyCliQuotaOutput(resPlain.text);
      if (parsedPlain.ok || (!parsed.error && parsedPlain.error)) {
        parsed = parsedPlain;
      }
    }
    if (parsed.ok) {
      agyCliAuthBlocked = false;
      agyCliEligibilityBlockedUntil = 0;
    } else if (/eligibility check failed|not currently available in your location|地区\/代理限制/i.test(`${res.text || ''} ${parsed.error || ''}`)) {
      agyCliEligibilityBlockedUntil = Date.now() + 10 * 60 * 1000;
    }
    cachedAgyCliQuota = { ...parsed, fetchedAt: Date.now() };
    return cachedAgyCliQuota;
  }

  function parseAgyCliModelsOutput(rawText) {
    const txt = String(rawText || '').trim();
    if (!txt) return [];
    if (txt.startsWith('[') || txt.startsWith('{')) {
      try {
        const parsed = JSON.parse(txt);
        const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.models) ? parsed.models : []);
        return arr
          .map((m) => {
            const id = typeof m === 'string' ? m.trim() : String(m.modelId || m.id || m.name || '').trim();
            const name = typeof m === 'string' ? id : String(m.displayName || m.name || id).trim();
            if (!id) return null;
            return {
              id,
              name,
              displayName: name,
              provider: 'antigravity',
              providerName: 'Antigravity',
              quotaInfo: m.quotaInfo || null,
              maxContextSize: resolveModelMaxContext(id, m.maxContextSize || m.contextWindow),
              source: 'agy-cli',
            };
          })
          .filter(Boolean);
      } catch { /* fallback to line parsing */ }
    }
    const out = [];
    const seen = new Set();
    for (const rawLine of txt.split(/\r?\n/)) {
      const line = rawLine.replace(/^[\s*•\-–]+/, '').trim();
      if (!line || /^[-=─│┌┐└┘]+$/.test(line)) continue;
      if (/^(available models|model id|models|usage:|options:|id\s+name)/i.test(line)) continue;
      const cols = line.split(/\s{2,}|\t|\s+-\s+|\s+\|\s+/).map((c) => c.trim()).filter(Boolean);
      const id = (cols[0] || line.split(/\s+/)[0] || '').trim();
      if (!id || id.length < 3 || !/^[a-z0-9][a-z0-9._:/()-]*$/i.test(id)) continue;
      if (!/(gemini|claude|gpt|orchestrator|carbon|neon|argon|hydrogen|flash|pro)/i.test(id + ' ' + line)) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      const name = (cols[1] && cols[1].length > 1 ? cols[1] : id);
      out.push({
        id,
        name,
        displayName: name,
        provider: 'antigravity',
        providerName: 'Antigravity',
        quotaInfo: null,
        maxContextSize: resolveModelMaxContext(id),
        source: 'agy-cli',
      });
    }
    return out;
  }

  async function fetchAgyCliModels(force = false) {
    if (!detectAgyExeAvailable()) return [];
    if (!force && cachedAgyCliModels && Date.now() - cachedAgyCliModels.fetchedAt < 15000) {
      return cachedAgyCliModels.models;
    }
    const exe = settings.agyExe || defaultAgyExe();
    const env = { ...process.env };
    if (settings.proxy) {
      env.HTTPS_PROXY = settings.proxy;
      env.HTTP_PROXY = settings.proxy;
      env.https_proxy = settings.proxy;
      env.http_proxy = settings.proxy;
    }
    return new Promise((resolve) => {
      execFile(exe, ['models'], {
        cwd: settings.cwd,
        env,
        timeout: 8000,
        windowsHide: true,
        shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe),
      }, (err, stdout, stderr) => {
        const models = err ? [] : parseAgyCliModelsOutput(`${stdout || ''}\n${stderr || ''}`);
        if (models.length) {
          cachedAgyCliModels = { fetchedAt: Date.now(), models };
        }
        resolve(models);
      });
    });
  }

  async function resolveEffectiveAcpModels(agent, opts = {}) {
    const loggedOut = Boolean(settings.account?.loggedOut) && !String(settings.activeGoogleAccountId || '').trim();
    if (loggedOut) return [];
    const force = Boolean(opts.force);
    const baseModels = formatAcpModels(agent?.caps?.models || []);
    const byId = new Map();
    for (const m of baseModels) byId.set(m.id, m);

    if (detectAgyExeAvailable()) {
      const cliModels = await fetchAgyCliModels(force).catch(() => []);
      for (const cm of cliModels) {
        if (!byId.has(cm.id)) byId.set(cm.id, cm);
      }
    }

    if (!loggedOut) {
      const activeAcc = normalizeGoogleAccounts(settings.googleAccounts).find((g) => g.id === settings.activeGoogleAccountId) || null;
      if (force && activeAcc && (activeAcc.accessToken || activeAcc.refreshToken)) {
        const creds = await refreshGoogleOAuthToken({ ...activeAcc });
        if (creds.accessToken) {
          const qRes = await queryGoogleCloudCodeQuota(creds.accessToken, creds.projectId);
          if (qRes.availableModels?.length) {
            cachedCloudCodeModels = {
              accountId: settings.activeGoogleAccountId || creds.email || 'local',
              fetchedAt: Date.now(),
              models: qRes.availableModels,
            };
          }
          if (qRes.plan) {
            const target = settings.googleAccounts.find((g) => g.id === activeAcc.id);
            if (target && target.plan !== qRes.plan) {
              target.plan = qRes.plan;
              settings.account = { ...DEFAULT_SETTINGS.account, ...(settings.account || {}), plan: qRes.plan };
              saveSettings();
            }
          }
        }
      }
      if (cachedCloudCodeModels?.models?.length) {
        const curAccKey = settings.activeGoogleAccountId || cachedCloudCodeModels.accountId;
        if (!cachedCloudCodeModels.accountId || cachedCloudCodeModels.accountId === curAccKey) {
          for (const gm of cachedCloudCodeModels.models) {
            const existing = byId.get(gm.id);
            if (existing) {
              if (!existing.quotaInfo && gm.quotaInfo) existing.quotaInfo = gm.quotaInfo;
            } else {
              byId.set(gm.id, gm);
            }
          }
        }
      }
    }

    return [...byId.values()];
  }


  const customProviderQuotaCache = new Map();
  const CUSTOM_PROVIDER_QUOTA_TTL_MS = 45 * 1000;

  function detectProviderVendor(prov) {
    const name = String(prov?.name || '').toLowerCase();
    const baseUrl = String(prov?.baseUrl || '').toLowerCase();
    const modelsTxt = (Array.isArray(prov?.models) ? prov.models : [])
      .map((m) => String(typeof m === 'string' ? m : (m?.model || m?.id || m?.displayName || '')))
      .join(' ')
      .toLowerCase();
    if (/kimi\.com|kimi\.ai|moonshot/i.test(baseUrl) || (/\bkimi\b/.test(name) && /coding/i.test(baseUrl))) return 'kimi';
    if (/minimaxi\.com|minimax\.io|minimax/i.test(baseUrl) || /\bminimax\b/i.test(name) || /\bminimax-/i.test(modelsTxt)) return 'minimax';
    if (/api\.deepseek\.com/i.test(baseUrl)) return 'deepseek';
    if (/openrouter\.ai/i.test(baseUrl)) return 'openrouter';
    if (/bigmodel\.cn|z\.ai/i.test(baseUrl) || /智谱|zhipu|\bglm\b/i.test(name)) return 'zhipu';
    if (/opencode\.ai/i.test(baseUrl) || /opencode/i.test(name)) return 'opencode';
    if (/anthropic\.com/i.test(baseUrl) || String(prov?.type || '') === 'anthropic') return 'anthropic';
    if (/generativelanguage\.googleapis\.com/i.test(baseUrl) || String(prov?.type || '') === 'google-genai') return 'google';
    if (/api\.openai\.com/i.test(baseUrl)) return 'openai';
    return 'custom';
  }

  function resolveUrlOrigin(rawUrl, fallback = '') {
    try {
      return new URL(String(rawUrl || '').trim()).origin;
    } catch {
      return fallback;
    }
  }

  function toIsoDateMaybe(val) {
    if (val === undefined || val === null || val === '') return '';
    if (typeof val === 'string') {
      const t = val.trim();
      if (!t) return '';
      if (/^\d+$/.test(t)) return toIsoDateMaybe(Number(t));
      return t;
    }
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return '';
    return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  }

  function buildMiniMaxUsageEntry(totalRaw, remainsRaw, resetRaw, remainsDurationMs = 0, pctOpts = {}) {
    const parseNum = (v) => {
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const total = parseNum(totalRaw);
    const remaining = parseNum(remainsRaw);
    const remPctRaw = parseNum(pctOpts.remainingPercent);
    const usedPctRaw = parseNum(pctOpts.usedPercent);
    const remRatioRaw = parseNum(pctOpts.remainingRatio);
    const usedRatioRaw = parseNum(pctOpts.usedRatio);

    let resetAt = toIsoDateMaybe(resetRaw);
    if (!resetAt && Number.isFinite(Number(remainsDurationMs)) && Number(remainsDurationMs) > 0) {
      const ms = Number(remainsDurationMs);
      resetAt = new Date(Date.now() + (ms < 1e7 ? ms * 1000 : ms)).toISOString();
    }

    if (total !== null && total > 0 && remaining !== null && remaining >= 0) {
      const clampedRem = Math.min(total, Math.max(0, remaining));
      const used = Math.max(0, total - clampedRem);
      const usedRatio = Math.max(0, Math.min(1, used / total));
      return {
        usedRatio,
        used,
        limit: total,
        remaining: clampedRem,
        unit: '次',
        resetAt,
      };
    }

    // Newer MiniMax M-Plan / Token Plan tiers (e.g. M4) may return total=0 and report
    // percentage-only remaining/used fields such as current_interval_remaining_percent.
    let usedRatio = null;
    if (remPctRaw !== null && remPctRaw >= 0 && remPctRaw <= 100) {
      usedRatio = Math.max(0, Math.min(1, (100 - remPctRaw) / 100));
    } else if (usedPctRaw !== null && usedPctRaw >= 0 && usedPctRaw <= 100) {
      usedRatio = Math.max(0, Math.min(1, usedPctRaw / 100));
    } else if (remRatioRaw !== null && remRatioRaw >= 0 && remRatioRaw <= 1) {
      usedRatio = Math.max(0, Math.min(1, 1 - remRatioRaw));
    } else if (usedRatioRaw !== null && usedRatioRaw >= 0 && usedRatioRaw <= 1) {
      usedRatio = Math.max(0, Math.min(1, usedRatioRaw));
    }
    if (usedRatio === null) return null;
    return {
      usedRatio,
      used: null,
      limit: null,
      remaining: null,
      unit: '%',
      resetAt,
    };
  }

  async function fetchMiniMaxProviderQuota(prov) {
    const token = String(prov?.apiKey || '').trim();
    const baseUrl = String(prov?.baseUrl || '').trim();
    const isGlobal = /minimax\.io/i.test(baseUrl);
    const configuredOrigin = resolveUrlOrigin(baseUrl, '');
    const candidateOrigins = [];
    const pushOrigin = (o) => {
      const clean = String(o || '').trim().replace(/\/+$/, '');
      if (clean && !candidateOrigins.includes(clean)) candidateOrigins.push(clean);
    };
    if (isGlobal) {
      pushOrigin('https://api.minimax.io');
      pushOrigin('https://www.minimax.io');
      if (configuredOrigin) pushOrigin(configuredOrigin);
    } else {
      pushOrigin('https://www.minimaxi.com');
      pushOrigin('https://api.minimaxi.com');
      if (configuredOrigin) pushOrigin(configuredOrigin);
      pushOrigin('https://api.minimax.io');
    }

    const endpoints = [];
    for (const orig of candidateOrigins) {
      endpoints.push(`${orig}/v1/api/openplatform/coding_plan/remains`);
      endpoints.push(`${orig}/v1/token_plan/remains`);
    }

    const baseMeta = {
      quotaKind: 'minimax',
      supported: true,
      configured: Boolean(token),
      connected: false,
      endpoint: configuredOrigin || candidateOrigins[0] || 'https://www.minimaxi.com',
    };
    if (!token) return { ...baseMeta, error: '尚未填写 API Key' };

    const configuredModelIds = (Array.isArray(prov?.models) ? prov.models : [])
      .map((m) => String(typeof m === 'string' ? m : (m?.model || m?.id || '')).trim().toLowerCase())
      .filter(Boolean);

    const extractEntry5h = (obj, fallback = null) => buildMiniMaxUsageEntry(
      obj?.current_interval_total_count ?? obj?.interval_total_count ?? obj?.total ?? fallback?.current_interval_total_count,
      obj?.current_interval_usage_count ?? obj?.interval_usage_count ?? obj?.remains ?? obj?.remaining ?? fallback?.current_interval_usage_count,
      obj?.end_time ?? obj?.current_interval_reset_time ?? obj?.interval_reset_time ?? fallback?.current_interval_reset_time,
      obj?.remains_time ?? obj?.interval_remains_time ?? fallback?.remains_time,
      {
        remainingPercent: obj?.current_interval_remaining_percent ?? obj?.interval_remaining_percent ?? obj?.remaining_percent ?? fallback?.current_interval_remaining_percent,
        usedPercent: obj?.current_interval_used_percent ?? obj?.current_interval_usage_percent ?? obj?.used_percent ?? obj?.usage_percent ?? fallback?.current_interval_used_percent,
        remainingRatio: obj?.current_interval_remaining_ratio ?? obj?.remaining_ratio ?? fallback?.current_interval_remaining_ratio,
        usedRatio: obj?.current_interval_used_ratio ?? obj?.used_ratio ?? fallback?.current_interval_used_ratio,
      },
    );

    const extractEntry7d = (obj, fallback = null) => buildMiniMaxUsageEntry(
      obj?.current_weekly_total_count ?? obj?.weekly_total_count ?? fallback?.current_weekly_total_count,
      obj?.current_weekly_usage_count ?? obj?.weekly_usage_count ?? obj?.weekly_remains ?? fallback?.current_weekly_usage_count,
      obj?.weekly_end_time ?? obj?.current_weekly_reset_time ?? obj?.weekly_reset_time ?? fallback?.current_weekly_reset_time,
      obj?.weekly_remains_time ?? fallback?.weekly_remains_time,
      {
        remainingPercent: obj?.current_weekly_remaining_percent ?? obj?.weekly_remaining_percent ?? fallback?.current_weekly_remaining_percent,
        usedPercent: obj?.current_weekly_used_percent ?? obj?.weekly_used_percent ?? obj?.weekly_usage_percent ?? fallback?.current_weekly_used_percent,
        remainingRatio: obj?.current_weekly_remaining_ratio ?? obj?.weekly_remaining_ratio ?? fallback?.current_weekly_remaining_ratio,
        usedRatio: obj?.current_weekly_used_ratio ?? obj?.weekly_used_ratio ?? fallback?.current_weekly_used_ratio,
      },
    );

    let lastErr = '';
    let lastNote = '';
    let authErr = '';
    for (const ep of endpoints) {
      try {
        const res = await rawHttpJson(ep, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          timeoutMs: 6500,
          useProxy: /minimax\.io/i.test(ep),
        });
        if (res.status === 404) continue;
        if (res.status === 401 || res.status === 403) {
          authErr = `认证失败 (${res.status})，请检查 MiniMax API Key`;
          continue;
        }
        if (res.status >= 400 || !res.data || typeof res.data !== 'object') {
          lastErr = res.data?.base_resp?.status_msg || res.data?.error?.message || res.data?.message || `HTTP ${res.status}`;
          continue;
        }
        const br = res.data.base_resp;
        if (br && Number(br.status_code) !== 0) {
          const msg = String(br.status_msg || `状态码 ${br.status_code}`);
          if (/plan|coding|subscribe|套餐|not found|permission|invalid|cookie/i.test(msg)) {
            if (!lastNote) lastNote = msg;
          } else {
            lastErr = msg;
          }
          continue;
        }
        const data = (res.data.data && typeof res.data.data === 'object') ? res.data.data : res.data;
        const rawList = Array.isArray(data.model_remains) ? data.model_remains
          : (Array.isArray(res.data.model_remains) ? res.data.model_remains : []);
        const usages = {};
        const modelRemains = [];

        const parsedList = [];
        for (const mr of rawList) {
          if (!mr || typeof mr !== 'object') continue;
          const mName = String(mr.model_name || mr.model || 'MiniMax').trim();
          const m5 = extractEntry5h(mr, null);
          const m7 = extractEntry7d(mr, null);
          if (m5 || m7) {
            parsedList.push({ mr, mName, m5, m7 });
          }
          if (m5) {
            modelRemains.push({
              model: mName,
              ...m5,
            });
          }
        }

        const pickPrimary = () => {
          if (parsedList.length) {
            const byCfg = parsedList.find((x) => {
              const low = x.mName.toLowerCase();
              return configuredModelIds.some((cid) => cid === low || low.includes(cid) || cid.includes(low.replace(/\*+$/, '')));
            });
            if (byCfg) return byCfg;
            const byTextModel = parsedList.find((x) => /minimax-m/i.test(x.mName));
            if (byTextModel) return byTextModel;
            return parsedList[0];
          }
          return null;
        };

        const picked = pickPrimary();
        const l5 = picked?.m5 || extractEntry5h(rawList[0] || data, data);
        const l7 = picked?.m7 || extractEntry7d(rawList[0] || data, data);
        if (l5) usages.limit5h = l5;
        if (l7) usages.limit7d = l7;

        if (!usages.limit5h && !usages.limit7d && !modelRemains.length) {
          if (!lastNote) lastNote = '当前 Key 未开通 MiniMax Coding Plan / M-Plan 套餐配额（按量计费账号仅展示本机 Token 用量）';
          continue;
        }
        return {
          ...baseMeta,
          endpoint: resolveUrlOrigin(ep, baseMeta.endpoint),
          connected: true,
          usages,
          modelRemains,
          planName: String(data.plan_name || data.plan || 'Coding Plan').trim(),
          error: null,
        };
      } catch (e) {
        lastErr = e?.message || 'MiniMax 额度请求失败';
      }
    }
    log('[quota:minimax]', `failed prov=${prov?.id || 'minimax'}`, lastNote || authErr || lastErr || 'empty');
    if (lastNote) return { ...baseMeta, note: lastNote };
    return { ...baseMeta, error: authErr || lastErr || '未获取到 MiniMax 套餐额度' };
  }

  async function fetchDeepSeekProviderQuota(prov) {
    const token = String(prov?.apiKey || '').trim();
    const baseMeta = {
      quotaKind: 'balance',
      supported: true,
      configured: Boolean(token),
      connected: false,
    };
    if (!token) return { ...baseMeta, error: '尚未填写 API Key' };
    try {
      const res = await rawHttpJson('https://api.deepseek.com/user/balance', {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        timeoutMs: 6000,
        useProxy: false,
      });
      if (res.status >= 400 || !res.data) {
        return { ...baseMeta, error: res.data?.error?.message || `HTTP ${res.status}` };
      }
      const balances = (Array.isArray(res.data.balance_infos) ? res.data.balance_infos : []).map((b) => ({
        currency: String(b.currency || 'CNY'),
        total: String(b.total_balance ?? '0'),
        granted: String(b.granted_balance ?? '0'),
        toppedUp: String(b.topped_up_balance ?? '0'),
      }));
      return {
        ...baseMeta,
        connected: true,
        available: Boolean(res.data.is_available),
        balances,
        error: null,
      };
    } catch (e) {
      return { ...baseMeta, error: e?.message || 'DeepSeek 余额查询失败' };
    }
  }

  async function fetchOpenRouterProviderQuota(prov) {
    const token = String(prov?.apiKey || '').trim();
    const baseMeta = {
      quotaKind: 'credits',
      supported: true,
      configured: Boolean(token),
      connected: false,
    };
    if (!token) return { ...baseMeta, error: '尚未填写 API Key' };
    try {
      const res = await rawHttpJson('https://openrouter.ai/api/v1/credits', {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        timeoutMs: 6000,
        useProxy: true,
      });
      if (res.status >= 400 || !res.data?.data) {
        return { ...baseMeta, error: res.data?.error?.message || `HTTP ${res.status}` };
      }
      const total = Number(res.data.data.total_credits || 0);
      const used = Number(res.data.data.total_usage || 0);
      const remaining = Math.max(0, total - used);
      const usedRatio = total > 0 ? Math.max(0, Math.min(1, used / total)) : 0;
      return {
        ...baseMeta,
        connected: true,
        totalCredits: total,
        usedCredits: used,
        remainingCredits: remaining,
        usedRatio,
        error: null,
      };
    } catch (e) {
      return { ...baseMeta, error: e?.message || 'OpenRouter 额度查询失败' };
    }
  }

  async function fetchSingleCustomProviderQuota(prov, opts = {}) {
    const vendor = detectProviderVendor(prov);
    const cacheKey = `${prov.id}|${vendor}|${prov.baseUrl}|${String(prov.apiKey || '').slice(-8)}`;
    const cached = customProviderQuotaCache.get(cacheKey);
    if (!opts.force && cached && (Date.now() - cached.fetchedAt) < CUSTOM_PROVIDER_QUOTA_TTL_MS) {
      return cached.result;
    }

    let result;
    if (vendor === 'kimi') {
      const baseLow = String(prov.baseUrl || '').toLowerCase();
      const region = baseLow.includes('kimi.ai') ? 'global' : (baseLow.includes('kimi.com') ? 'cn' : 'custom');
      const kRes = await fetchKimiCodeQuota({
        id: prov.id,
        label: prov.name || 'Kimi Code',
        region,
        baseUrl: prov.baseUrl || '',
        apiKey: prov.apiKey || '',
      });
      result = {
        quotaKind: 'kimi',
        supported: true,
        configured: Boolean(kRes.configured),
        connected: Boolean(kRes.connected),
        usages: kRes.usages || {},
        membership: kRes.membership || null,
        extraUsage: kRes.extraUsage || null,
        error: kRes.error || null,
      };
    } else if (vendor === 'minimax') {
      result = await fetchMiniMaxProviderQuota(prov);
    } else if (vendor === 'deepseek') {
      result = await fetchDeepSeekProviderQuota(prov);
    } else if (vendor === 'openrouter') {
      result = await fetchOpenRouterProviderQuota(prov);
    } else {
      result = {
        quotaKind: 'ledger',
        supported: false,
        configured: Boolean(String(prov?.apiKey || '').trim()),
        connected: Boolean(String(prov?.apiKey || '').trim()),
        note: '该供应商未提供额度查询接口，面板自动统计本机真实 Token 用量',
        error: null,
      };
    }

    customProviderQuotaCache.set(cacheKey, { fetchedAt: Date.now(), result });
    return result;
  }

  async function fetchCustomProvidersQuota(customProviders = [], opts = {}) {
    const list = Array.isArray(customProviders) ? customProviders.filter((p) => p && p.id) : [];
    return Promise.all(list.map(async (prov) => {
      const vendor = detectProviderVendor(prov);
      const quota = await fetchSingleCustomProviderQuota(prov, opts);
      return {
        id: prov.id,
        name: prov.name || prov.id,
        type: prov.type || 'openai',
        baseUrl: prov.baseUrl || '',
        vendor,
        modelCount: Array.isArray(prov.models) ? prov.models.length : 0,
        models: (Array.isArray(prov.models) ? prov.models : []).map((m) => ({
          id: m.model || m.id || '',
          displayName: m.displayName || m.name || m.model || m.id || '',
        })).filter((m) => m.id),
        quota,
      };
    }));
  }

  return {
    fetchKimiCodeQuota,
    fetchGoogleQuota,
    fetchCustomProvidersQuota,
    normalizeGooglePlanName,
    bustModelCaches,
    resolveEffectiveAcpModels,
  };
}
