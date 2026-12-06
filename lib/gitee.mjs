import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function normalizeGiteeBaseUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return 'https://gitee.com';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'https://gitee.com';
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return 'https://gitee.com';
  }
}

function getGiteeConfig(settings) {
  const g = settings?.gitee || {};
  const settingsTok = String(g.token || '').trim();
  const envTok = String(process.env.GITEE_TOKEN || process.env.Gitee || '').trim();
  const token = settingsTok || envTok;
  return {
    token,
    source: settingsTok ? 'settings' : (envTok ? 'env' : ''),
    baseUrl: normalizeGiteeBaseUrl(g.baseUrl || process.env.GITEE_BASE_URL),
    username: String(g.username || '').trim(),
  };
}

async function sendGiteeFetch({ token, baseUrl, method, cleanPath, query, body, authMode = 'bearer', timeoutMs = 20000 }) {
  const url = new URL(`${normalizeGiteeBaseUrl(baseUrl)}/api/v5${cleanPath}`);
  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(String(k), String(v));
    }
  }
  if (authMode === 'query') {
    url.searchParams.set('access_token', token);
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const headers = {
      accept: 'application/json',
      'user-agent': 'Freedom-Antigravity/1.0',
    };
    if (authMode === 'bearer') {
      headers.authorization = `Bearer ${token}`;
    } else if (authMode === 'token') {
      headers.authorization = `token ${token}`;
    }
    const init = { method, headers, signal: ac.signal };
    if (body != null && method !== 'GET' && method !== 'DELETE') {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const resp = await fetch(url.toString(), init);
    const text = await resp.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!resp.ok) {
      const rawMsg = (data && typeof data === 'object' && (data.message || data.error)) || `Gitee API 返回 ${resp.status}`;
      const msg = String(rawMsg).replaceAll(token, '<REDACTED>');
      return { ok: false, status: resp.status, error: msg, data };
    }
    return { ok: true, status: resp.status, data };
  } catch (e) {
    const msg = e?.name === 'AbortError' ? '请求 Gitee 超时' : `请求 Gitee 失败: ${String(e?.message || e).replaceAll(token, '<REDACTED>')}`;
    return { ok: false, status: 502, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

async function giteeRequest({ token, baseUrl, method = 'GET', apiPath = '/user', query = null, body = null, timeoutMs = 20000 }) {
  if (!token) {
    return { ok: false, status: 401, error: '尚未配置 Gitee 私人令牌，请先在「设置 -> 账户 -> Gitee 仓库令牌」中填写并验证。' };
  }
  const cleanPath = String(apiPath || '').trim();
  if (!cleanPath.startsWith('/') || cleanPath.includes('://') || cleanPath.includes('..')) {
    return { ok: false, status: 400, error: '非法的 Gitee API 路径' };
  }
  const upperMethod = String(method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(upperMethod)) {
    return { ok: false, status: 400, error: '不支持的 HTTP 方法' };
  }
  let res = await sendGiteeFetch({ token, baseUrl, method: upperMethod, cleanPath, query, body, authMode: 'bearer', timeoutMs });
  if (!res.ok && (res.status === 401 || res.status === 403)) {
    const retryQuery = await sendGiteeFetch({ token, baseUrl, method: upperMethod, cleanPath, query, body, authMode: 'query', timeoutMs });
    if (retryQuery.ok || (retryQuery.status !== 401 && retryQuery.status !== 403)) return retryQuery;
    res = retryQuery;
  }
  return res;
}

export async function verifyGiteeToken({ token, baseUrl }) {
  const cleanToken = String(token || '').trim();
  const cleanBase = normalizeGiteeBaseUrl(baseUrl);
  if (!cleanToken) return { ok: false, status: 400, error: '请先输入 Gitee 私人令牌' };
  const r = await giteeRequest({ token: cleanToken, baseUrl: cleanBase, method: 'GET', apiPath: '/user' });
  if (!r.ok) return r;
  const u = r.data || {};
  return {
    ok: true,
    baseUrl: cleanBase,
    user: {
      login: String(u.login || ''),
      name: String(u.name || u.login || ''),
      avatarUrl: String(u.avatar_url || ''),
      htmlUrl: String(u.html_url || ''),
    },
  };
}

function safeSegment(v, label) {
  const s = String(v || '').trim();
  if (!s || !/^[A-Za-z0-9_.-]+$/.test(s) || s === '.' || s === '..') {
    throw new Error(`非法的 ${label}`);
  }
  return s;
}

function parseRepoSlug(repoSpec, baseUrl) {
  const raw = String(repoSpec || '').trim().replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!raw) throw new Error('缺少仓库名称（格式：owner/repo 或完整 Gitee 仓库地址）');
  let slug = raw;
  if (/^https?:\/\//i.test(raw)) {
    const u = new URL(raw);
    const expectedHost = new URL(normalizeGiteeBaseUrl(baseUrl)).host;
    if (u.host !== expectedHost) {
      throw new Error(`仅支持从已配置的 Gitee 域名 (${expectedHost}) 克隆`);
    }
    slug = u.pathname.replace(/^\/+/, '');
  }
  const parts = slug.split('/').filter(Boolean);
  if (parts.length !== 2) throw new Error('仓库格式应为 owner/repo');
  return { owner: safeSegment(parts[0], 'owner'), repo: safeSegment(parts[1], 'repo') };
}

function resolveCloneTarget(targetDir, repoName, baseCwd, settings, validCwd) {
  const baseRoot = validCwd(baseCwd) ? path.resolve(baseCwd) : (validCwd(settings?.cwd) ? path.resolve(settings.cwd) : process.cwd());
  const raw = String(targetDir || '').trim();
  const resolved = raw ? path.resolve(baseRoot, raw) : path.join(baseRoot, repoName);
  const parent = path.dirname(resolved);
  if (!fs.existsSync(parent)) {
    throw new Error(`目标父目录不存在: ${parent}`);
  }
  if (fs.existsSync(resolved)) {
    const entries = fs.readdirSync(resolved);
    if (entries.length > 0) throw new Error(`目标目录已存在且非空: ${resolved}`);
  }
  return resolved;
}

function runGitClone({ cloneUrl, targetDir, branch, baseUrl, username, token }) {
  return new Promise((resolve) => {
    const args = ['clone'];
    if (branch) {
      args.push('-b', String(branch).trim());
    }
    args.push(cloneUrl, targetDir);
    const origin = new URL(normalizeGiteeBaseUrl(baseUrl)).origin;
    const basic = Buffer.from(`${username || 'oauth2'}:${token}`, 'utf8').toString('base64');
    const env = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `http.${origin}/.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    };
    execFile('git', args, { env, timeout: 120000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const cleanErr = String(stderr || stdout || err.message || 'git clone 失败').replaceAll(basic, '<REDACTED>').replaceAll(token, '<REDACTED>');
        return resolve({ ok: false, error: cleanErr.trim() });
      }
      resolve({ ok: true, targetDir, output: String(stdout || stderr || '').trim() });
    });
  });
}

export async function handleGiteeAction({ settings, validCwd, baseCwd, body }) {
  const cfg = getGiteeConfig(settings);
  const b = body && typeof body === 'object' ? body : {};
  const action = String(b.action || 'status').trim();

  if (action === 'status') {
    return {
      ok: true,
      configured: Boolean(cfg.token),
      source: cfg.source || '',
      baseUrl: cfg.baseUrl,
      username: cfg.username,
      name: String(settings?.gitee?.name || ''),
    };
  }

  if (action === 'me') {
    return giteeRequest({ ...cfg, method: 'GET', apiPath: '/user' });
  }

  if (action === 'repos') {
    const q = String(b.q || '').trim();
    if (q) {
      return giteeRequest({
        ...cfg,
        method: 'GET',
        apiPath: '/search/repositories',
        query: { q, owner: b.owner || cfg.username || undefined, page: b.page || 1, per_page: Math.min(50, Number(b.per_page || 20) || 20) },
      });
    }
    return giteeRequest({
      ...cfg,
      method: 'GET',
      apiPath: '/user/repos',
      query: {
        sort: b.sort || 'updated',
        direction: 'desc',
        page: b.page || 1,
        per_page: Math.min(50, Number(b.per_page || 20) || 20),
        affiliation: b.affiliation || 'owner,collaborator,organization_member',
      },
    });
  }

  if (action === 'repo') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    return giteeRequest({ ...cfg, method: 'GET', apiPath: `/repos/${owner}/${repo}` });
  }

  if (action === 'branches') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    return giteeRequest({ ...cfg, method: 'GET', apiPath: `/repos/${owner}/${repo}/branches` });
  }

  if (action === 'tree') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    const subPath = String(b.path || '').replace(/^\/+/, '');
    const encPath = subPath ? '/' + subPath.split('/').map(encodeURIComponent).join('/') : '';
    return giteeRequest({
      ...cfg,
      method: 'GET',
      apiPath: `/repos/${owner}/${repo}/contents${encPath}`,
      query: b.ref ? { ref: String(b.ref) } : null,
    });
  }

  if (action === 'file') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    const subPath = String(b.path || '').replace(/^\/+/, '');
    if (!subPath) return { ok: false, status: 400, error: '请提供文件路径' };
    const encPath = '/' + subPath.split('/').map(encodeURIComponent).join('/');
    const r = await giteeRequest({
      ...cfg,
      method: 'GET',
      apiPath: `/repos/${owner}/${repo}/contents${encPath}`,
      query: b.ref ? { ref: String(b.ref) } : null,
    });
    if (r.ok && r.data && r.data.encoding === 'base64' && typeof r.data.content === 'string') {
      try {
        r.data.decodedText = Buffer.from(r.data.content, 'base64').toString('utf8');
      } catch { /* binary file */ }
    }
    return r;
  }

  if (action === 'issues') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    return giteeRequest({
      ...cfg,
      method: 'GET',
      apiPath: `/repos/${owner}/${repo}/issues`,
      query: { state: b.state || 'open', page: b.page || 1, per_page: Math.min(50, Number(b.per_page || 20) || 20) },
    });
  }

  if (action === 'create_issue') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    const title = String(b.title || '').trim();
    if (!title) return { ok: false, status: 400, error: '请提供 Issue 标题' };
    return giteeRequest({
      ...cfg,
      method: 'POST',
      apiPath: `/repos/${owner}/issues`,
      body: { repo, title, body: String(b.body || ''), labels: b.labels || undefined },
    });
  }

  if (action === 'comment_issue') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    const number = safeSegment(b.number, 'issue number');
    const text = String(b.body || '').trim();
    if (!text) return { ok: false, status: 400, error: '评论内容不能为空' };
    return giteeRequest({
      ...cfg,
      method: 'POST',
      apiPath: `/repos/${owner}/${repo}/issues/${number}/comments`,
      body: { body: text },
    });
  }

  if (action === 'prs') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    return giteeRequest({
      ...cfg,
      method: 'GET',
      apiPath: `/repos/${owner}/${repo}/pulls`,
      query: { state: b.state || 'open', page: b.page || 1, per_page: Math.min(50, Number(b.per_page || 20) || 20) },
    });
  }

  if (action === 'pr_detail') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    const number = safeSegment(b.number, 'PR number');
    return giteeRequest({ ...cfg, method: 'GET', apiPath: `/repos/${owner}/${repo}/pulls/${number}` });
  }

  if (action === 'create_pr') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    const title = String(b.title || '').trim();
    const head = String(b.head || '').trim();
    const base = String(b.base || '').trim();
    if (!title || !head || !base) return { ok: false, status: 400, error: '创建 PR 需要 title、head（源分支）和 base（目标分支）' };
    return giteeRequest({
      ...cfg,
      method: 'POST',
      apiPath: `/repos/${owner}/${repo}/pulls`,
      body: { title, head, base, body: String(b.body || '') },
    });
  }

  if (action === 'comment_pr') {
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    const number = safeSegment(b.number, 'PR number');
    const text = String(b.body || '').trim();
    if (!text) return { ok: false, status: 400, error: '评论内容不能为空' };
    return giteeRequest({
      ...cfg,
      method: 'POST',
      apiPath: `/repos/${owner}/${repo}/pulls/${number}/comments`,
      body: { body: text },
    });
  }

  if (action === 'clone') {
    if (!cfg.token) {
      return { ok: false, status: 401, error: '尚未配置 Gitee 私人令牌，请先在「设置 -> 账户 -> Gitee 仓库令牌」中填写并验证。' };
    }
    const { owner, repo } = parseRepoSlug(b.repo || `${b.owner || ''}/${b.name || ''}`, cfg.baseUrl);
    const targetDir = resolveCloneTarget(b.targetDir, repo, baseCwd, settings, validCwd);
    const cloneUrl = `${cfg.baseUrl}/${owner}/${repo}.git`;
    return runGitClone({
      cloneUrl,
      targetDir,
      branch: b.branch ? String(b.branch).trim() : '',
      baseUrl: cfg.baseUrl,
      username: cfg.username,
      token: cfg.token,
    });
  }

  if (action === 'api') {
    return giteeRequest({
      ...cfg,
      method: b.method || 'GET',
      apiPath: b.path || '/user',
      query: b.query || null,
      body: b.body ?? null,
    });
  }

  return { ok: false, status: 400, error: `未知的 Gitee 操作: ${action}` };
}
