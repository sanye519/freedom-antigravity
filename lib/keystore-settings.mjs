import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const AGY_TOKEN_FILE = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'antigravity-oauth-token');

export function isAgyLoggedOut(settingsObj) {
  return Boolean(settingsObj?.account?.loggedOut) && !String(settingsObj?.activeGoogleAccountId || '').trim();
}

export function validCwd(p) {
  try { return Boolean(p) && fs.statSync(p).isDirectory(); } catch { return false; }
}

export function defaultAgyExe() {
  if (process.env.AGY_EXE) return process.env.AGY_EXE;
  const local = path.join(os.homedir(), 'AppData', 'Local', 'agy', 'bin', 'agy.exe');
  if (fs.existsSync(local)) return local;
  return 'agy';
}

export function defaultCwd() {
  if (process.env.AGY_ACP_CWD && validCwd(process.env.AGY_ACP_CWD)) return process.env.AGY_ACP_CWD;
  return os.homedir();
}

export const DEFAULT_SETTINGS = {
  agyExe: defaultAgyExe(),
  cwd: defaultCwd(),
  proxy: process.env.AGY_PROXY ?? 'http://127.0.0.1:7897',
  proxyScope: 'overseas-only',
  defaultModel: 'gemini-4-hydrogen-high',
  defaultPermissionMode: process.env.AGY_ACP_MODE || 'auto',
  defaultThinking: 'high',
  subagentModel: 'gemini-4-hydrogen-high',
  subagentThinking: 'high',
  defaultPlanMode: false,
  autoSessionTitle: false,
  autoApproveTools: true,
  collabRulesEnabled: true,
  crossSessionEnabled: true,
  autoResumeOnRestart: true,
  debugMode: false,
  translateThinking: true,
  translateEngine: process.env.AGY_TRANSLATE_ENGINE === 'argos' ? 'argos' : 'hunyuan',
  browser: { panelEnabled: true, liveStream: true, headless: true, cdpPort: 9229 },
  account: { name: '用户', email: '', plan: 'Google AI Pro', avatar: '', planUrl: 'https://one.google.com/about/google-ai-plans/', loggedOut: false },
  kimiCodeAccounts: [
    { id: 'kimi-1', label: 'Kimi Code 账号 1', region: 'cn', baseUrl: '', apiKey: '', enabled: true },
    { id: 'kimi-2', label: 'Kimi Code 账号 2', region: 'cn', baseUrl: '', apiKey: '', enabled: true },
  ],
  googleAccounts: [],
  activeGoogleAccountId: '',
  workspaces: [],
  workspaceNames: {},
  hiddenWorkspaces: [],
  hiddenSkills: [],
  disabledSkills: [],
  starredModels: [],
  customProviders: [],
  mcpServers: [],
  gitee: { token: '', baseUrl: 'https://gitee.com', username: '', name: '', avatarUrl: '', lastVerifiedAt: 0 },
  authPasscodeHash: '',
  authSecret: '',
};

// ───────────────────────── Google AI 账户识别 ─────────────────────────
export function detectGoogleAiEmail() {
  try {
    if (typeof AGY_TOKEN_FILE === 'string' && fs.existsSync(AGY_TOKEN_FILE)) {
      const raw = JSON.parse(fs.readFileSync(AGY_TOKEN_FILE, 'utf8'));
      const tokEmail = String(raw?.id_token_email || raw?.email || '').trim();
      if (tokEmail.includes('@')) return tokEmail;
    }
  } catch { /* ignore */ }
  try {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const storagePath = path.join(appData, 'Antigravity', 'app_storage.json');
    if (fs.existsSync(storagePath)) {
      const raw = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
      const email = raw?.['agy.onboarding.lastLoginUsername'];
      if (typeof email === 'string' && email.includes('@')) return email.trim();
    }
  } catch { /* ignore */ }
  return '';
}

export function normalizeKimiCodeAccounts(list) {
  if (list === undefined || list === null) {
    return DEFAULT_SETTINGS.kimiCodeAccounts.map((k) => ({ ...k }));
  }
  const arr = Array.isArray(list) ? list : [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const src = arr[i];
    if (!src || typeof src !== 'object') continue;
    let id = String(src.id || '').trim() || `kimi-${i + 1}`;
    while (seen.has(id)) id = `${id}-${crypto.randomUUID().slice(0, 4)}`;
    seen.add(id);
    const region = ['cn', 'global', 'local', 'custom'].includes(src.region) ? src.region : 'cn';
    out.push({
      id,
      label: String(src.label || `Kimi Code 账号 ${i + 1}`).trim().slice(0, 40) || `Kimi Code 账号 ${i + 1}`,
      region,
      baseUrl: String(src.baseUrl || '').trim().replace(/\/+$/, ''),
      apiKey: String(src.apiKey || '').trim(),
      enabled: src.enabled !== false,
    });
  }
  return out;
}

export function normalizeGoogleAccounts(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i += 1) {
    const src = list[i];
    if (!src || typeof src !== 'object') continue;
    const email = String(src.email || '').trim();
    let id = String(src.id || '').trim() || (email ? `g-${email.toLowerCase().replace(/[^a-z0-9]/g, '_')}` : `g-${i + 1}`);
    while (seen.has(id)) id = `${id}-${crypto.randomUUID().slice(0, 4)}`;
    seen.add(id);
    out.push({
      id,
      email,
      name: String(src.name || (email ? email.split('@')[0] : `Google 账号 ${i + 1}`)).trim().slice(0, 60),
      avatar: String(src.avatar || ''),
      plan: String(src.plan || 'Google AI Pro').trim() || 'Google AI Pro',
      planUrl: String(src.planUrl || 'https://one.google.com/about/google-ai-plans/').trim() || 'https://one.google.com/about/google-ai-plans/',
      source: String(src.source || 'oauth'),
      accessToken: String(src.accessToken || '').trim(),
      refreshToken: String(src.refreshToken || '').trim(),
      expiryDate: Number(src.expiryDate || 0) || 0,
      clientId: String(src.clientId || '').trim(),
      clientSecret: String(src.clientSecret || '').trim(),
      projectId: String(src.projectId || '').trim(),
      lastSyncedAt: Number(src.lastSyncedAt || 0) || 0,
    });
  }
  return out;
}

export function createKeystoreSettings({
  ROOT_DIR,
  DATA_DIR,
  SETTINGS_FILE,
  log,
  isDeepSeekReasoningModel,
  getOpenUpstreamStream,
  normalizeGooglePlanName,
}) {
  const KEYSTORE_FILE = path.join(DATA_DIR, '.keystore.dpapi');
  let _settingsMasterKey = null;

  function getSettingsMasterKey(createIfMissing = false) {
    if (_settingsMasterKey) return _settingsMasterKey;
    if (process.platform !== 'win32') return null;
    try {
      if (fs.existsSync(KEYSTORE_FILE)) {
        const sealedB64 = fs.readFileSync(KEYSTORE_FILE, 'utf8').trim();
        if (sealedB64) {
          const ps = 'Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $r=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($r))';
          const rawB64 = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { input: sealedB64, encoding: 'utf8', windowsHide: true, timeout: 8000 }).trim();
          const keyBuf = Buffer.from(rawB64, 'base64');
          if (keyBuf.length === 32) { _settingsMasterKey = keyBuf; return _settingsMasterKey; }
        }
      }
      if (!createIfMissing) return null;
      const keyBuf = crypto.randomBytes(32);
      const ps = 'Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $p=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($p))';
      const sealedB64 = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { input: keyBuf.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 8000 }).trim();
      if (sealedB64) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(KEYSTORE_FILE, sealedB64, 'utf8');
        _settingsMasterKey = keyBuf;
        return _settingsMasterKey;
      }
    } catch (e) {
      log('[settings:keystore]', e?.message || String(e));
    }
    return null;
  }

  function sealSecretValue(plain) {
    const s = String(plain || '').trim();
    if (!s) return '';
    if (s.startsWith('enc:v1:')) return s;
    const key = getSettingsMasterKey(true);
    if (!key) return s;
    try {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(s, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
    } catch {
      return s;
    }
  }

  function unsealSecretValue(val) {
    const s = String(val || '').trim();
    if (!s || !s.startsWith('enc:v1:')) return s;
    const key = getSettingsMasterKey(false);
    if (!key) return '';
    try {
      const parts = s.slice(7).split(':');
      if (parts.length !== 3) return '';
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[0], 'base64'));
      decipher.setAuthTag(Buffer.from(parts[1], 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64')), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  }

  function transformSettingsSecrets(obj, fn) {
    if (!obj || typeof obj !== 'object') return obj;
    if (Array.isArray(obj.customProviders)) {
      obj.customProviders = obj.customProviders.map((p) => (p && typeof p === 'object' ? { ...p, apiKey: fn(p.apiKey) } : p));
    }
    if (Array.isArray(obj.kimiCodeAccounts)) {
      obj.kimiCodeAccounts = obj.kimiCodeAccounts.map((k) => (k && typeof k === 'object' ? { ...k, apiKey: fn(k.apiKey) } : k));
    }
    if (Array.isArray(obj.googleAccounts)) {
      obj.googleAccounts = obj.googleAccounts.map((g) => (g && typeof g === 'object'
        ? {
            ...g,
            accessToken: fn(g.accessToken),
            refreshToken: fn(g.refreshToken),
            clientSecret: fn(g.clientSecret),
          }
        : g));
    }
    if (Array.isArray(obj.mcpServers)) {
      const SENSITIVE_ENV_RE = /KEY|TOKEN|SECRET|PASS|AUTH|CRED/i;
      obj.mcpServers = obj.mcpServers.map((m) => {
        if (!m || typeof m !== 'object' || !Array.isArray(m.env)) return m;
        return {
          ...m,
          env: m.env.map((e) => (e && typeof e === 'object' && SENSITIVE_ENV_RE.test(String(e.name || ''))
            ? { ...e, value: fn(e.value) }
            : e)),
        };
      });
    }
    if (obj.gitee && typeof obj.gitee === 'object') {
      obj.gitee = { ...obj.gitee, token: fn(obj.gitee.token) };
    }
    if (obj.authSecret !== undefined) {
      obj.authSecret = fn(obj.authSecret);
    }
    return obj;
  }

  function loadSettings() {
    const out = {
      ...DEFAULT_SETTINGS,
      browser: { ...DEFAULT_SETTINGS.browser },
      account: { ...DEFAULT_SETTINGS.account },
      kimiCodeAccounts: normalizeKimiCodeAccounts(undefined),
      googleAccounts: [],
      activeGoogleAccountId: '',
    };
    try {
      if (fs.existsSync(SETTINGS_FILE)) {
        const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
        if (saved && typeof saved === 'object') {
          Object.assign(out, saved);
          out.browser = { ...DEFAULT_SETTINGS.browser, ...(saved.browser || {}) };
          delete out.orchestrator;
          delete out.browser.searchEngine;
          delete out.browser.webFetchEnabled;
          out.translateEngine = saved.translateEngine === 'argos' ? 'argos' : 'hunyuan';
          out.account = { ...DEFAULT_SETTINGS.account, ...(saved.account || {}) };
          out.kimiCodeAccounts = normalizeKimiCodeAccounts(saved.kimiCodeAccounts);
          out.googleAccounts = normalizeGoogleAccounts(saved.googleAccounts);
          out.gitee = { ...DEFAULT_SETTINGS.gitee, ...(saved.gitee && typeof saved.gitee === 'object' ? saved.gitee : {}) };
          out.activeGoogleAccountId = String(saved.activeGoogleAccountId || '').trim();
          out.subagentModel = String(saved.subagentModel || '');
          out.subagentThinking = String(saved.subagentThinking || '');
          if (typeof out.translateThinking !== 'boolean') out.translateThinking = true;
          if (typeof out.crossSessionEnabled !== 'boolean') out.crossSessionEnabled = true;
          delete out.autoCompactTokens;
          if (!Array.isArray(out.workspaces)) out.workspaces = [];
          if (!out.workspaceNames || typeof out.workspaceNames !== 'object' || Array.isArray(out.workspaceNames)) out.workspaceNames = {};
          if (!Array.isArray(out.hiddenWorkspaces)) out.hiddenWorkspaces = [];
          if (!Array.isArray(out.hiddenSkills)) out.hiddenSkills = [];
          if (!Array.isArray(out.disabledSkills)) out.disabledSkills = [];
          if (!Array.isArray(out.starredModels)) out.starredModels = [];
          if (!Array.isArray(out.customProviders)) out.customProviders = [];
          if (!Array.isArray(out.mcpServers)) out.mcpServers = [];
          transformSettingsSecrets(out, unsealSecretValue);
        }
      }
    } catch (e) { log('[settings:load]', e.message); }
    delete out.lanEnabled;
    delete out.kimiCu;
    delete out.accessToken;
    delete out.preventSleep;
    delete out.usagePort;
    delete out.opencodeAccount;
    delete out.opencodeAccounts;
    delete out.customQuotaPanels;
    delete out.googleQuotaEnabled;
    delete out.googleOAuthClient;
    delete out.skillDefaultsVersion;
    if (!validCwd(out.cwd)) out.cwd = defaultCwd();
    return out;
  }

  const settings = loadSettings();

  // 一次性校正：历史配置里 DeepSeek 的 xhigh 档位实际会被降级成 high，这里统一折成真实的 max
  function migrateCustomModelEfforts() {
    let changed = false;
    for (const p of Array.isArray(settings.customProviders) ? settings.customProviders : []) {
      for (const m of Array.isArray(p?.models) ? p.models : []) {
        if (!m || typeof m !== 'object') continue;
        const mid = String(m.model || m.id || '');
        if (!isDeepSeekReasoningModel(mid)) continue;
        if (Array.isArray(m.supportEfforts) && m.supportEfforts.includes('xhigh') && !m.supportEfforts.includes('max')) {
          m.supportEfforts = m.supportEfforts.map((x) => (String(x).toLowerCase() === 'xhigh' ? 'max' : x));
          changed = true;
        }
        if (String(m.defaultEffort || '').toLowerCase() === 'xhigh') {
          m.defaultEffort = 'max';
          changed = true;
        }
      }
    }
    return changed;
  }

  try {
    if (migrateCustomModelEfforts()) {
      saveSettings();
      log('[settings:migrate-efforts] deepseek xhigh -> max');
    }
  } catch (e) { log('[settings:migrate-efforts]', e?.message || String(e)); }

  function saveSettings() {
    try {
      const toDisk = transformSettingsSecrets({ ...settings }, sealSecretValue);
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(toDisk, null, 2), 'utf8');
    } catch (e) { log('[settings:save]', e.message); }
  }

  const googleAvatarCache = new Map();

  function isAllowedGoogleAvatarUrl(rawUrl) {
    try {
      const u = new URL(String(rawUrl || '').trim());
      if (u.protocol !== 'https:') return false;
      const h = u.hostname.toLowerCase();
      return h === 'lh3.googleusercontent.com'
        || h.endsWith('.googleusercontent.com')
        || h.endsWith('.ggpht.com')
        || h === 'accounts.google.com';
    } catch {
      return false;
    }
  }

  function avatarToClientUrl(rawAvatar) {
    const av = String(rawAvatar || '').trim();
    if (!av) return '';
    if (av.startsWith('data:image/')) return av;
    if (isAllowedGoogleAvatarUrl(av)) return `/api/google-account/avatar?url=${encodeURIComponent(av)}`;
    return av;
  }

  async function fetchGoogleAvatarBinary(targetUrl, depth = 0) {
    if (!isAllowedGoogleAvatarUrl(targetUrl)) throw new Error('不支持的头像地址');
    const now = Date.now();
    const cached = googleAvatarCache.get(targetUrl);
    if (cached && now - cached.cachedAt < 6 * 3600 * 1000) return cached;

    const resp = await getOpenUpstreamStream()(targetUrl, {
      method: 'GET',
      headers: { Accept: 'image/*,*/*;q=0.8' },
      timeoutMs: 8000,
    });
    const status = resp.statusCode || 500;
    if ([301, 302, 303, 307, 308].includes(status) && resp.headers.location && depth < 3) {
      resp.resume();
      const nextUrl = new URL(resp.headers.location, targetUrl).toString();
      return fetchGoogleAvatarBinary(nextUrl, depth + 1);
    }
    if (status < 200 || status >= 300) {
      resp.resume();
      throw new Error(`HTTP ${status}`);
    }
    const ctype = String(resp.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!ctype.startsWith('image/')) {
      resp.resume();
      throw new Error(`非图片响应: ${ctype || 'unknown'}`);
    }
    const buf = await new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      resp.on('data', (c) => {
        total += c.length;
        if (total > 512 * 1024) {
          resp.destroy(new Error('头像图片过大'));
          return;
        }
        chunks.push(c);
      });
      resp.on('end', () => resolve(Buffer.concat(chunks)));
      resp.on('error', reject);
    });
    const entry = { buf, contentType: ctype, cachedAt: now };
    if (googleAvatarCache.size >= 32) {
      const oldestKey = googleAvatarCache.keys().next().value;
      if (oldestKey) googleAvatarCache.delete(oldestKey);
    }
    googleAvatarCache.set(targetUrl, entry);
    return entry;
  }

  function publicSettings() {
    const loggedOutNow = isAgyLoggedOut(settings);
    const detectedEmail = loggedOutNow ? '' : detectGoogleAiEmail();
    const activeGoogle = normalizeGoogleAccounts(settings.googleAccounts).find((g) => g.id === settings.activeGoogleAccountId) || null;
    const customAvatar = String(settings.account?.avatar || '').trim();
    const hasCustomDataAvatar = customAvatar.startsWith('data:image/');
    const account = {
      ...DEFAULT_SETTINGS.account,
      ...(settings.account || {}),
      detectedEmail,
    };
    if (activeGoogle) {
      if (activeGoogle.email) account.email = activeGoogle.email;
      if (!String(settings.account?.name || '').trim() && activeGoogle.name) account.name = activeGoogle.name;
      if (activeGoogle.plan && activeGoogle.plan !== '已授权未同步套餐') account.plan = activeGoogle.plan;
      if (!hasCustomDataAvatar && activeGoogle.avatar) account.avatar = activeGoogle.avatar;
      if (activeGoogle.planUrl) account.planUrl = activeGoogle.planUrl;
      account.loggedOut = false;
    } else if (!account.loggedOut && !account.email && detectedEmail) {
      account.email = detectedEmail;
    }
    account.avatar = avatarToClientUrl(account.avatar);
    if (account.plan === '已授权未同步套餐') account.plan = 'Google AI';
    account.plan = normalizeGooglePlanName(account.plan);
    const SENSITIVE_ENV_RE = /KEY|TOKEN|SECRET|PASS|AUTH|CRED/i;
    const safeSettings = { ...settings };
    delete safeSettings.authSecret;
    delete safeSettings.authPasscodeHash;
    const authDisabled = String(process.env.AGY_AUTH_DISABLED || '').trim() === '1';
    const envPasscode = String(process.env.AGY_ACCESS_PASSCODE || '').trim();
    return {
      ...safeSettings,
      account,
      agyInstalled: detectAgyExeAvailable(),
      mcpServers: (Array.isArray(settings.mcpServers) ? settings.mcpServers : []).map((m) => {
        if (!m || typeof m !== 'object' || !Array.isArray(m.env)) return m;
        return {
          ...m,
          env: m.env.map((e) => (e && typeof e === 'object' && SENSITIVE_ENV_RE.test(String(e.name || '')) && e.value
            ? { ...e, value: '••••' + String(e.value).slice(-4), secretSet: true }
            : e)),
        };
      }),
      customProviders: settings.customProviders.map((p) => ({
        ...p,
        apiKeySet: Boolean(p.apiKey),
        apiKey: p.apiKey ? '••••' + String(p.apiKey).slice(-4) : '',
      })),
      kimiCodeAccounts: normalizeKimiCodeAccounts(settings.kimiCodeAccounts).map((k) => ({
        id: k.id,
        label: k.label,
        region: k.region,
        baseUrl: k.baseUrl,
        enabled: k.enabled !== false,
        apiKeySet: Boolean(k.apiKey),
        apiKey: k.apiKey ? '••••' + String(k.apiKey).slice(-4) : '',
      })),
      googleAccounts: normalizeGoogleAccounts(settings.googleAccounts).map((g) => ({
        id: g.id,
        email: g.email,
        name: g.name,
        avatar: avatarToClientUrl(g.avatar),
        plan: g.plan,
        planUrl: g.planUrl,
        source: g.source,
        projectId: g.projectId,
        tokenSet: Boolean(g.accessToken || g.refreshToken),
        hasRefreshToken: Boolean(g.refreshToken),
        expiryDate: g.expiryDate || 0,
        lastSyncedAt: g.lastSyncedAt || 0,
        active: g.id === settings.activeGoogleAccountId,
      })),
      gitee: {
        baseUrl: String(settings.gitee?.baseUrl || 'https://gitee.com').trim().replace(/\/+$/, '') || 'https://gitee.com',
        username: String(settings.gitee?.username || ''),
        name: String(settings.gitee?.name || ''),
        avatarUrl: String(settings.gitee?.avatarUrl || ''),
        lastVerifiedAt: Number(settings.gitee?.lastVerifiedAt || 0) || 0,
        tokenSet: Boolean(settings.gitee?.token),
        envFallback: !settings.gitee?.token && Boolean(String(process.env.GITEE_TOKEN || process.env.Gitee || '').trim()),
        token: settings.gitee?.token ? '••••' + String(settings.gitee.token).slice(-4) : '',
      },
      authEnabled: !authDisabled && Boolean(envPasscode || settings.authPasscodeHash),
    };
  }

  function detectAgyExeAvailable() {
    const exe = String(settings?.agyExe || defaultAgyExe() || '').trim();
    if (!exe) return false;
    if (path.isAbsolute(exe) || exe.includes('\\') || exe.includes('/')) {
      try { return fs.existsSync(exe); } catch { return false; }
    }
    const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
    const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
    for (const dir of pathDirs) {
      for (const ext of exts) {
        try {
          if (fs.existsSync(path.join(dir, exe + ext))) return true;
        } catch { /* ignore */ }
      }
    }
    return false;
  }

  const AGY_CRED_READ_PS = path.join(ROOT_DIR, 'tools', 'agy-cred-read.ps1');
  const AGY_CRED_WRITE_PS = path.join(ROOT_DIR, 'tools', 'agy-cred-write.ps1');
  const AGY_CRED_DELETE_PS = path.join(ROOT_DIR, 'tools', 'agy-cred-delete.ps1');

  function readAgyTokenFile() {
    try {
      const j = JSON.parse(fs.readFileSync(AGY_TOKEN_FILE, 'utf8'));
      return j && j.token && j.token.access_token ? j : null;
    } catch { return null; }
  }

  function runPowershell(scriptPath, args = [], timeout = 15000, stdinText = null) {
    return new Promise((resolve) => {
      const proc = execFile(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...args],
        { windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout) => {
          resolve({ ok: !err, out: String(stdout || '').trim(), err: err ? err.message : '' });
        },
      );
      if (stdinText !== null && proc.stdin) {
        proc.stdin.on('error', () => {});
        proc.stdin.end(String(stdinText), 'utf8');
      }
    });
  }

  async function readAgyKeyringToken() {
    if (process.platform !== 'win32') return null;
    const r = await runPowershell(AGY_CRED_READ_PS);
    if (!r.ok || !r.out) return null;
    try {
      const j = JSON.parse(r.out.replace(/^\uFEFF/, ''));
      return j && j.token && j.token.access_token ? j : null;
    } catch { return null; }
  }

  async function writeAgyKeyringToken(json) {
    if (process.platform !== 'win32') return false;
    try {
      const r = await runPowershell(AGY_CRED_WRITE_PS, [], 15000, JSON.stringify(json));
      return r.ok && /^ok/m.test(r.out);
    } catch { return false; }
  }

  function tokenExpiryMs(t) {
    const raw = t && t.token && t.token.expiry;
    const ms = raw ? Date.parse(raw) : 0;
    return Number.isFinite(ms) ? ms : 0;
  }

  async function syncAgyTokenStores() {
    if (isAgyLoggedOut(settings)) return false;
    const fileTok = readAgyTokenFile();
    const keyTok = await readAgyKeyringToken();
    let best = null;
    if (fileTok && keyTok) best = tokenExpiryMs(fileTok) >= tokenExpiryMs(keyTok) ? fileTok : keyTok;
    else best = fileTok || keyTok;
    if (!best) return false;
    if (!fileTok || tokenExpiryMs(best) > tokenExpiryMs(fileTok)) {
      try { fs.mkdirSync(path.dirname(AGY_TOKEN_FILE), { recursive: true }); fs.writeFileSync(AGY_TOKEN_FILE, JSON.stringify(best), 'utf8'); } catch { /* ignore */ }
    }
    if (!keyTok || tokenExpiryMs(best) > tokenExpiryMs(keyTok)) {
      await writeAgyKeyringToken(best);
    }
    return true;
  }

  async function deleteAgyKeyringToken() {
    if (process.platform !== 'win32') return false;
    try {
      const r = await runPowershell(AGY_CRED_DELETE_PS, [], 15000);
      return r.ok;
    } catch { return false; }
  }

  async function clearAgyLocalCredentials() {
    try {
      if (fs.existsSync(AGY_TOKEN_FILE)) fs.unlinkSync(AGY_TOKEN_FILE);
    } catch { /* ignore */ }
    try {
      const gDir = path.join(os.homedir(), '.gemini');
      for (const fn of ['oauth_creds.json', 'google_accounts.json']) {
        const fp = path.join(gDir, fn);
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      }
    } catch { /* ignore */ }
    await deleteAgyKeyringToken();
  }

  return {
    settings,
    detectAgyExeAvailable,
    saveSettings,
    isAllowedGoogleAvatarUrl,
    avatarToClientUrl,
    fetchGoogleAvatarBinary,
    publicSettings,
    AGY_TOKEN_FILE,
    readAgyTokenFile,
    readAgyKeyringToken,
    writeAgyKeyringToken,
    syncAgyTokenStores,
    clearAgyLocalCredentials,
  };
}
