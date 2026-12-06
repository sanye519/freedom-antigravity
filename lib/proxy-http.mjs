import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';

export function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}


export const NO_DIRECT_FALLBACK_DOMAINS = [
  '.googleapis.com',
  '.google.com',
  'googleapis.com',
  'google.com',
];

export function isDirectFallbackForbidden(hostname) {
  const h = String(hostname || '').toLowerCase();
  return NO_DIRECT_FALLBACK_DOMAINS.some((d) => (d.startsWith('.') ? h.endsWith(d) : h === d));
}


export function probeLocalTcpPort(port, timeoutMs = 450) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: Number(port) });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch { /* ignore */ }
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}


export async function readStreamText(res, maxBytes = 2 * 1024 * 1024, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    const t = setTimeout(() => {
      if (!done) {
        done = true;
        const e = new Error('Response body timed out'); e.name = 'TimeoutError';
        try { res.destroy(e); } catch { /* ignore */ }
        reject(e);
      }
    }, timeoutMs);
    res.on('data', (c) => {
      total += c.length;
      if (total <= maxBytes) chunks.push(c);
    });
    res.on('end', () => {
      clearTimeout(t);
      if (!done) { done = true; resolve(Buffer.concat(chunks).toString('utf8')); }
    });
    res.on('error', (e) => {
      clearTimeout(t);
      if (!done) { done = true; reject(e); }
    });
  });
}

export const CODING_PLAN_SUFFIXES = [
  '/api/claudecode', '/api/anthropic', '/apps/anthropic', '/api/coding',
  '/claudecode', '/anthropic', '/step_plan', '/coding', '/claude',
];

export function endsWithVersionSegment(u) {
  const tail = u.slice(u.lastIndexOf('/') + 1);
  return /^v\d+(?:beta|alpha)?$/i.test(tail);
}

export function stripCodingSuffix(u) {
  for (const sfx of CODING_PLAN_SUFFIXES) {
    if (u.endsWith(sfx)) return u.slice(0, u.length - sfx.length).replace(/\/+$/, '');
  }
  return null;
}

export function resolveProviderModelUrls(baseUrl, type = 'openai') {
  const n = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!n || type === 'vertexai') return [];
  if (type === 'google-genai') {
    if (endsWithVersionSegment(n)) return [`${n}/models`];
    return [`${n}/v1beta/models`, `${n}/models`];
  }
  const out = [];
  if (endsWithVersionSegment(n)) {
    out.push(`${n}/models`);
    if (!n.endsWith('/v1')) out.push(`${n}/v1/models`);
  } else {
    out.push(`${n}/v1/models`, `${n}/models`);
  }
  const stripped = stripCodingSuffix(n);
  if (stripped && stripped.includes('://')) {
    out.push(`${stripped}/v1/models`, `${stripped}/models`);
  }
  return [...new Set(out)];
}

export function buildExtraProviderHeaders(baseUrl, sessionId = '') {
  const u = String(baseUrl || '');
  const extra = {};
  if (/opencode\.ai/i.test(u)) {
    const cleanSes = String(sessionId || 'default').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'default';
    extra['x-opencode-session'] = `ses_${cleanSes}`;
    extra['x-opencode-request'] = `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    extra['x-opencode-client'] = 'cli';
    extra['user-agent'] = 'opencode/1.2.0';
  } else if (/api\.kimi\.com\/coding/i.test(u)) {
    extra['user-agent'] = 'KimiCLI/1.28.0';
  }
  return extra;
}

export function buildProviderHeaders(type, apiKey, baseUrl = '', sessionId = '') {
  const k = String(apiKey || '').trim();
  const extra = buildExtraProviderHeaders(baseUrl, sessionId);
  if (type === 'anthropic') {
    const h = { 'anthropic-version': '2023-06-01', ...extra };
    if (k) h['x-api-key'] = k;
    return h;
  }
  if (type === 'google-genai') {
    return { ...extra, ...(k ? { 'x-goog-api-key': k } : {}) };
  }
  return { ...extra, ...(k ? { authorization: `Bearer ${k}` } : {}) };
}

export function parseProviderModels(bodyText) {
  let j;
  try { j = JSON.parse(bodyText); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const list = Array.isArray(j.data) ? j.data : (Array.isArray(j.models) ? j.models : null);
  if (!list) return null;
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawId = item.slug ?? item.id ?? item.name;
    if (typeof rawId !== 'string') continue;
    const id = (rawId.startsWith('models/') ? rawId.slice(7) : rawId).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName = typeof item.displayName === 'string' && item.displayName.trim()
      ? item.displayName.trim()
      : (typeof item.display_name === 'string' && item.display_name.trim() ? item.display_name.trim() : undefined);
    const ctxLen = Number(item.context_length ?? item.inputTokenLimit ?? item.max_context_length ?? 0);
    out.push({
      id,
      name: displayName || id,
      maxContextSize: Number.isFinite(ctxLen) && ctxLen > 0 ? ctxLen : 256000,
    });
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

export function providerErrorText(kind, status, detail) {
  if (kind === 'auth') return '认证失败，请检查 API Key';
  if (kind === 'notFound') return '未找到模型列表端点，请检查 Base URL';
  if (kind === 'timeout') return '请求超时，请检查网络或代理设置';
  if (kind === 'network') return `请求失败，请检查网络或 Base URL 是否可达${detail ? ` (${detail})` : ''}`;
  if (kind === 'parse') return '接口返回格式无法解析为模型列表';
  if (kind === 'unsupportedType') return 'Vertex AI 不支持自动拉取模型列表';
  return `HTTP ${status || 500}${detail ? ': ' + detail.slice(0, 120) : ''}`;
}


export function json(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  const cors = res._corsOrigin ? { 'access-control-allow-origin': res._corsOrigin, vary: 'Origin' } : {};
  if (res._acceptGzip && buf.length >= 16384) {
    const gz = zlib.gzipSync(buf, { level: 1 });
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'content-encoding': 'gzip',
      'content-length': gz.length,
      vary: res._corsOrigin ? 'Accept-Encoding, Origin' : 'Accept-Encoding',
      ...(res._corsOrigin ? { 'access-control-allow-origin': res._corsOrigin } : {}),
    });
    res.end(gz);
    return;
  }
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': buf.length,
    ...cors,
  });
  res.end(buf);
}


export function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 64 * 1024 * 1024) {
        req.destroy();
        reject(new Error('request body too large'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}


export function createProxyHttpClient({ settings, saveSettings, log }) {
  const directHttpAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 16, maxFreeSockets: 6 });
  const directHttpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 16, maxFreeSockets: 6, maxCachedSessions: 64 });
  const proxyAgents = new Map();
  const prewarmedSockets = new Map();
  const prewarmInFlight = new Set();

  function popPrewarmedSocket(key) {
    const entry = prewarmedSockets.get(key);
    if (!entry) return null;
    prewarmedSockets.delete(key);
    clearTimeout(entry.timer);
    const sock = entry.sock;
    if (!sock || sock.destroyed || !sock.writable || (Date.now() - entry.at) > 35000) {
      try { sock?.destroy(); } catch { /* ignore */ }
      return null;
    }
    return sock;
  }

  function stashPrewarmedSocket(key, sock) {
    if (!sock || sock.destroyed || !sock.writable) return;
    const prev = prewarmedSockets.get(key);
    if (prev) {
      clearTimeout(prev.timer);
      try { prev.sock?.destroy(); } catch { /* ignore */ }
    }
    try { sock.unref?.(); } catch { /* ignore */ }
    const timer = setTimeout(() => {
      const cur = prewarmedSockets.get(key);
      if (cur && cur.sock === sock) {
        prewarmedSockets.delete(key);
        try { sock.destroy(); } catch { /* ignore */ }
      }
    }, 35000);
    timer.unref?.();
    sock.once('close', () => {
      const cur = prewarmedSockets.get(key);
      if (cur && cur.sock === sock) {
        clearTimeout(cur.timer);
        prewarmedSockets.delete(key);
      }
    });
    sock.once('error', () => {
      const cur = prewarmedSockets.get(key);
      if (cur && cur.sock === sock) {
        clearTimeout(cur.timer);
        prewarmedSockets.delete(key);
      }
    });
    prewarmedSockets.set(key, { sock, at: Date.now(), timer });
  }

  function getProxyTunnelAgent(u, proxyStr) {
    const key = `${proxyStr}|${u.origin}`;
    let agent = proxyAgents.get(key);
    if (agent) return agent;
    while (proxyAgents.size >= 24) {
      const oldestKey = proxyAgents.keys().next().value;
      const old = proxyAgents.get(oldestKey);
      proxyAgents.delete(oldestKey);
      try { old?.destroy(); } catch { /* ignore */ }
    }
    const isHttps = u.protocol === 'https:';
    agent = new http.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 8, maxFreeSockets: 4 });
    agent.createConnection = (_opts, cb) => {
      const warm = popPrewarmedSocket(key);
      if (warm) return cb(null, warm);
      createProxySocket(u, proxyStr, 15000).then((tunnelSock) => {
        if (!isHttps) return cb(null, tunnelSock);
        const tlsSock = tls.connect({ socket: tunnelSock, servername: u.hostname });
        const onErr = (err) => {
          try { tunnelSock.destroy(); } catch { /* ignore */ }
          cb(err);
        };
        tlsSock.once('error', onErr);
        tlsSock.once('secureConnect', () => {
          tlsSock.removeListener('error', onErr);
          cb(null, tlsSock);
        });
      }).catch((err) => cb(err));
    };
    proxyAgents.set(key, agent);
    return agent;
  }

  function createProxySocketOnce(targetUrl, proxyUrl, timeoutMs) {
    return new Promise((resolve, reject) => {
      let pUrl;
      try { pUrl = new URL(proxyUrl); } catch (e) {
        e.__proxyLocalErr = true;
        return reject(e);
      }
      const tHost = targetUrl.hostname;
      const tPort = Number(targetUrl.port) || (targetUrl.protocol === 'https:' ? 443 : 80);
      const sock = net.connect(Number(pUrl.port) || 80, pUrl.hostname);
      // 代理隧道必须开 TCP keep-alive：Clash 切节点/重启会造成半开连接，
      // 没有 keep-alive 时只能靠上层 90 秒空闲看门狗发现，体感就是"卡住后断掉"。
      sock.setKeepAlive(true, 15000);
      let done = false;
      const fail = (err, localErr = false) => {
        clearTimeout(timer);
        if (!done) {
          done = true;
          if (localErr) err.__proxyLocalErr = true;
          try { sock.destroy(); } catch { /* ignore */ }
          reject(err);
        }
      };
      const timer = setTimeout(() => {
        const e = new Error('proxy connect timeout');
        e.name = 'TimeoutError';
        fail(e, false);
      }, Math.min(timeoutMs, 5000));
      sock.once('error', (err) => fail(err, err?.code === 'ECONNREFUSED' || err?.code === 'ENOTFOUND' || err?.code === 'EHOSTUNREACH'));
      sock.once('connect', () => {
        sock.write(`CONNECT ${tHost}:${tPort} HTTP/1.1\r\nHost: ${tHost}:${tPort}\r\nConnection: keep-alive\r\n\r\n`);
        let head = '';
        const onData = (chunk) => {
          head += chunk.toString('latin1');
          const idx = head.indexOf('\r\n\r\n');
          if (idx === -1) {
            if (head.length > 8192) fail(new Error('proxy response header too large'));
            return;
          }
          sock.removeListener('data', onData);
          const statusLine = head.slice(0, head.indexOf('\r\n'));
          const code = Number(statusLine.split(/\s+/)[1] || 0);
          if (code !== 200) return fail(new Error(`proxy CONNECT HTTP ${code || '?'}`));
          clearTimeout(timer);
          done = true;
          // Return plain tunneled TCP socket so https.request performs a single TLS handshake cleanly
          resolve(sock);
        };
        sock.on('data', onData);
      });
    });
  }

  // CONNECT 建立阶段对瞬时错误（代理抖动、切节点）做有限重试；
  // __proxyLocalErr（本机代理不可达）不重试，直接交给上层直连回退判断。
  async function createProxySocket(targetUrl, proxyUrl, timeoutMs) {
    const maxAttempts = 3;
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        return await createProxySocketOnce(targetUrl, proxyUrl, timeoutMs);
      } catch (err) {
        lastErr = err;
        if (err?.__proxyLocalErr || err?.name === 'AbortError') throw err;
        const retryable = /timeout|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|ECONNREFUSED|hang up/i.test(String(err?.message || err?.code || ''));
        if (!retryable || attempt >= maxAttempts - 1) throw err;
        log('[proxy:connect-retry]', `attempt=${attempt + 1}`, String(err?.message || err).slice(0, 120));
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
    throw lastErr;
  }


  const DIRECT_DOMAINS = [
    '.bilibili.com', '.bilivideo.com', '.hdslb.com', '.biliapi.net', '.biliapi.com',
    '.baidu.com', '.bdimg.com', '.qq.com', '.weixin.qq.com', '.163.com', '.jd.com', '.taobao.com',
    '.cn', '.local', 'api.deepseek.com', 'api.kimi.com', 'api.moonshot.cn', 'open.bigmodel.cn', 'api.minimaxi.com',
    'dashscope.aliyuncs.com',
  ];

  function shouldBypassProxy(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h || isLoopbackHost(h)) return true;
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return true;
    if (settings.proxyScope === 'all') {
      return ['.bilibili.com', '.bilivideo.com', '.hdslb.com', '.local'].some((d) => h === d.replace(/^\./, '') || h.endsWith(d));
    }
    return DIRECT_DOMAINS.some((d) => {
      const clean = d.startsWith('.') ? d.slice(1) : d;
      return h === clean || h.endsWith('.' + clean);
    });
  }

  async function rawHttpOnce(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = 10000, useProxy = false, signal = null, timing = null, _retriedReused = false, _forceFreshSocket = false } = {}) {
    const u = new URL(urlStr);
    const proxyStr = useProxy && settings.proxy && !shouldBypassProxy(u.hostname) ? settings.proxy : '';
    if (timing && !timing.httpStartPerf) timing.httpStartPerf = performance.now();
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const e = new Error('Aborted'); e.name = 'AbortError';
        return reject(e);
      }
      const isHttps = u.protocol === 'https:';
      const lib = isHttps ? https : http;
      let settled = false;
      let activeReq = null;
      let activeSock = null;
      const deadlineTimer = setTimeout(() => {
        const e = new Error('Request timed out'); e.name = 'TimeoutError';
        if (activeReq) try { activeReq.destroy(e); } catch { /* ignore */ }
        if (activeSock) try { activeSock.destroy(e); } catch { /* ignore */ }
        finishErr(e);
      }, timeoutMs);
      let cleanupAbort = null;
      const finishErr = (err) => {
        clearTimeout(deadlineTimer);
        if (cleanupAbort) cleanupAbort();
        if (!settled) { settled = true; reject(err); }
      };

      const issue = (customSocket, usePooledAgent = false) => {
        activeSock = customSocket;
        const reqOpts = {
          protocol: (customSocket || proxyStr) ? 'http:' : u.protocol,
          hostname: u.hostname,
          port: u.port || (isHttps ? 443 : 80),
          path: u.pathname + u.search,
          method,
          headers,
          timeout: timeoutMs,
        };
        if (usePooledAgent && proxyStr) {
          reqOpts.agent = getProxyTunnelAgent(u, proxyStr);
        } else if (customSocket) {
          const sockAgent = new http.Agent({ keepAlive: false });
          sockAgent.createConnection = () => customSocket;
          reqOpts.agent = sockAgent;
        } else if (!_forceFreshSocket) {
          reqOpts.agent = isHttps ? directHttpsAgent : directHttpAgent;
        } else {
          reqOpts.agent = false;
        }
        const onAbort = () => {
          const e = new Error('Aborted'); e.name = 'AbortError';
          req.destroy(e);
          finishErr(e);
        };
        cleanupAbort = () => {
          if (signal) signal.removeEventListener('abort', onAbort);
        };
        const req = ((customSocket || proxyStr) ? http : lib).request(reqOpts, (res) => {
          if (timing && !timing.headersPerf) timing.headersPerf = performance.now();
          clearTimeout(deadlineTimer);
          res.once('end', cleanupAbort);
          res.once('close', cleanupAbort);
          if (settled) return;
          settled = true;
          resolve(res);
        });
        activeReq = req;
        // Keep the abort hook after response headers arrive: request close can precede the response stream ending.
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        req.on('timeout', () => {
          const e = new Error('Request timed out'); e.name = 'TimeoutError';
          req.destroy(e);
          finishErr(e);
        });
        req.on('error', (err) => {
          if (!settled && !_retriedReused && req.reusedSocket && !signal?.aborted) {
            clearTimeout(deadlineTimer);
            if (cleanupAbort) cleanupAbort();
            settled = true;
            rawHttpOnce(urlStr, {
              method, headers, body, timeoutMs, useProxy, signal, timing,
              _retriedReused: true, _forceFreshSocket: true,
            }).then(resolve, reject);
            return;
          }
          finishErr(err);
        });
        if (body != null) req.write(body);
        req.end(() => {
          if (timing && !timing.reqSentPerf) timing.reqSentPerf = performance.now();
        });
      };

      if (proxyStr) {
        if (!_forceFreshSocket) {
          issue(null, true);
        } else {
          createProxySocket(u, proxyStr, timeoutMs).then((tunnelSock) => {
            if (!isHttps) return issue(tunnelSock, false);
            activeSock = tunnelSock;
            const tlsSock = tls.connect({ socket: tunnelSock, servername: u.hostname });
            tlsSock.once('secureConnect', () => issue(tlsSock, false));
            tlsSock.once('error', (err) => { try { tunnelSock.destroy(); } catch { /* ignore */ } finishErr(err); });
          }, finishErr);
        }
      } else if (!_forceFreshSocket) {
        const directKey = `direct|${u.origin}`;
        const warm = isHttps ? popPrewarmedSocket(directKey) : null;
        if (warm) issue(warm, false);
        else issue(null, false);
      } else {
        issue(null, false);
      }
    });
  }

  async function prewarmUpstream(urlStr) {
    let u;
    try { u = new URL(String(urlStr || '').trim()); } catch { return false; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const isHttps = u.protocol === 'https:';
    const proxyStr = settings.proxy && !shouldBypassProxy(u.hostname) ? settings.proxy : '';
    const key = proxyStr ? `${proxyStr}|${u.origin}` : `direct|${u.origin}`;
    if (prewarmInFlight.has(key) || prewarmedSockets.has(key)) return true;
    if (proxyStr) {
      const ag = proxyAgents.get(key);
      if (ag && Object.keys(ag.freeSockets || {}).length > 0) return true;
    } else {
      const ag = isHttps ? directHttpsAgent : directHttpAgent;
      if (Object.keys(ag.freeSockets || {}).length > 0) return true;
    }
    if (!proxyStr && !isHttps) return false;
    prewarmInFlight.add(key);
    try {
      if (proxyStr) {
        const tunnelSock = await createProxySocketOnce(u, proxyStr, 5000);
        if (!isHttps) {
          stashPrewarmedSocket(key, tunnelSock);
          return true;
        }
        await new Promise((res, rej) => {
          const tlsSock = tls.connect({ socket: tunnelSock, servername: u.hostname });
          const t = setTimeout(() => { try { tlsSock.destroy(); tunnelSock.destroy(); } catch { /* ignore */ } rej(new Error('timeout')); }, 5000);
          tlsSock.once('secureConnect', () => {
            clearTimeout(t);
            stashPrewarmedSocket(key, tlsSock);
            res(true);
          });
          tlsSock.once('error', (err) => {
            clearTimeout(t);
            try { tunnelSock.destroy(); } catch { /* ignore */ }
            rej(err);
          });
        });
        return true;
      }
      await new Promise((res, rej) => {
        const port = Number(u.port || 443);
        const tlsSock = tls.connect({ host: u.hostname, port, servername: u.hostname });
        const t = setTimeout(() => { try { tlsSock.destroy(); } catch { /* ignore */ } rej(new Error('timeout')); }, 5000);
        tlsSock.once('secureConnect', () => {
          clearTimeout(t);
          stashPrewarmedSocket(key, tlsSock);
          res(true);
        });
        tlsSock.once('error', (err) => {
          clearTimeout(t);
          try { tlsSock.destroy(); } catch { /* ignore */ }
          rej(err);
        });
      });
      return true;
    } catch {
      return false;
    } finally {
      prewarmInFlight.delete(key);
    }
  }


  async function autoAdaptProxyPort() {
    const cur = String(settings.proxy || '').trim();
    if (!cur) return;
    let parsed;
    try { parsed = new URL(cur); } catch { return; }
    if (!isLoopbackHost(parsed.hostname)) return;
    const curPort = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    if (curPort && await probeLocalTcpPort(curPort)) return;
    const candidates = [7897, 7891, 7899, 10808, 10809, 1080].filter((p) => p !== curPort);
    for (const candPort of candidates) {
      if (await probeLocalTcpPort(candPort)) {
        const nextProxy = `http://127.0.0.1:${candPort}`;
        log(`[proxy] auto-adapted ${cur} -> ${nextProxy}`);
        settings.proxy = nextProxy;
        saveSettings();
        return;
      }
    }
  }

  async function openUpstreamStream(urlStr, opts = {}) {
    const hostname = new URL(urlStr).hostname;
    const wantProxy = Boolean(settings.proxy && !shouldBypassProxy(hostname));
    if (wantProxy) {
      try {
        return await rawHttpOnce(urlStr, { ...opts, useProxy: true });
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        // Only fallback to direct connection when local proxy is unreachable AND host isn't region-gated Google API
        if (err?.__proxyLocalErr && !isDirectFallbackForbidden(hostname)) {
          return await rawHttpOnce(urlStr, { ...opts, useProxy: false });
        }
        throw err;
      }
    }
    return await rawHttpOnce(urlStr, { ...opts, useProxy: false });
  }


  async function fetchProviderModels({ baseUrl, type = 'openai', apiKey = '', timeoutMs = 15000 }) {
    if (type === 'vertexai') {
      return { ok: false, kind: 'unsupportedType', status: 400, error: providerErrorText('unsupportedType') };
    }
    const urls = resolveProviderModelUrls(baseUrl, type);
    if (!urls.length) {
      return { ok: false, kind: 'notFound', status: 400, error: '请输入有效的 Base URL' };
    }
    const headers = buildProviderHeaders(type, apiKey, baseUrl, 'models');
    for (const url of urls) {
      let res;
      let bodyText;
      try {
        res = await openUpstreamStream(url, { method: 'GET', headers, timeoutMs: Math.min(timeoutMs, 10000) });
        bodyText = await readStreamText(res, 2 * 1024 * 1024, Math.min(timeoutMs, 10000));
      } catch (err) {
        const kind = (err?.name === 'TimeoutError' || err?.name === 'AbortError' || /timeout/i.test(String(err?.message))) ? 'timeout' : 'network';
        return { ok: false, kind, status: 502, error: providerErrorText(kind, 502, err?.message) };
      }
      const status = res.statusCode || 500;
      if (status === 401 || status === 403) {
        return { ok: false, kind: 'auth', status, error: providerErrorText('auth', status) };
      }
      if (status === 404 || status === 405) continue;
      if (status < 200 || status >= 300) {
        return { ok: false, kind: 'http', status, error: providerErrorText('http', status, bodyText) };
      }
      const models = parseProviderModels(bodyText);
      if (models === null) {
        return { ok: false, kind: 'parse', status: 502, error: providerErrorText('parse') };
      }
      return { ok: true, status: 200, url, models };
    }
    return { ok: false, kind: 'notFound', status: 404, error: providerErrorText('notFound', 404) };
  }


  return {
    createProxySocketOnce,
    createProxySocket,
    shouldBypassProxy,
    rawHttpOnce,
    autoAdaptProxyPort,
    openUpstreamStream,
    prewarmUpstream,
    fetchProviderModels,
  };
}
