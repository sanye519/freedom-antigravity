import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export function findChromiumExe() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || '';
}

export function httpRequestJson(urlStr, method = 'GET', timeoutMs = 800) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = http.request({
      host: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const txt = Buffer.concat(chunks).toString('utf8');
        if ((res.statusCode || 500) >= 400) return reject(new Error(`HTTP ${res.statusCode}: ${txt.slice(0, 120)}`));
        try { resolve(JSON.parse(txt)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    req.end();
  });
}

export function cdpRawConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');
    let settled = false;
    const req = http.request({
      host: u.hostname,
      port: Number(u.port),
      path: u.pathname + u.search,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    });

    const failInit = (err) => {
      if (!settled) { settled = true; reject(err); }
    };
    req.setTimeout(5000, () => req.destroy(new Error('CDP WebSocket 连接超时')));
    req.on('error', failInit);
    req.on('response', (res) => failInit(new Error(`CDP 握手失败 HTTP ${res.statusCode}`)));

    req.on('upgrade', (_res, socket, head) => {
      try { socket.setNoDelay(true); } catch { /* ignore */ }
      let inChunks = head && head.length ? [Buffer.from(head)] : [];
      let inLen = inChunks.length ? inChunks[0].length : 0;
      let fragOpcode = 0;
      let fragChunks = [];
      let closed = false;
      let nextId = 1;
      const pending = new Map();
      const eventHandlers = new Set();
      const closeHandlers = new Set();

      const peekHeaderBuf = () => {
        if (inChunks.length === 1) return inChunks[0];
        if (inChunks[0].length >= 14) return inChunks[0];
        const merged = Buffer.concat(inChunks, inLen);
        inChunks = [merged];
        return merged;
      };

      const sendFrame = (opcode, payloadBuf) => {
        if (closed || socket.destroyed) return;
        const payload = payloadBuf || Buffer.alloc(0);
        const len = payload.length;
        const headerLen = len < 126 ? 2 : (len <= 65535 ? 4 : 10);
        const frame = Buffer.allocUnsafe(headerLen + 4 + len);
        frame[0] = 0x80 | (opcode & 0x0f);
        if (len < 126) {
          frame[1] = 0x80 | len;
        } else if (len <= 65535) {
          frame[1] = 0x80 | 126;
          frame.writeUInt16BE(len, 2);
        } else {
          frame[1] = 0x80 | 127;
          frame.writeBigUInt64BE(BigInt(len), 2);
        }
        const mask = crypto.randomBytes(4);
        mask.copy(frame, headerLen);
        for (let i = 0; i < len; i++) frame[headerLen + 4 + i] = payload[i] ^ mask[i & 3];
        try { socket.write(frame); } catch { /* ignore */ }
      };

      const cleanup = (reason) => {
        if (closed) return;
        closed = true;
        for (const [, p] of pending) {
          clearTimeout(p.timer);
          p.reject(new Error(reason || 'CDP 连接已关闭'));
        }
        pending.clear();
        for (const fn of closeHandlers) { try { fn(); } catch { /* ignore */ } }
        try { socket.destroy(); } catch { /* ignore */ }
      };

      const handleMessageText = (txt) => {
        let msg;
        try { msg = JSON.parse(txt); } catch { return; }
        if (msg.id != null && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result || {});
          return;
        }
        if (msg.method) {
          for (const fn of eventHandlers) {
            try { fn(msg.method, msg.params || {}); } catch { /* ignore */ }
          }
        }
      };

      const drainFrames = () => {
        while (inLen >= 2) {
          const hdr = peekHeaderBuf();
          const fin = (hdr[0] & 0x80) !== 0;
          const opcode = hdr[0] & 0x0f;
          const masked = (hdr[1] & 0x80) !== 0;
          let len = hdr[1] & 0x7f;
          let off = 2;
          if (len === 126) {
            if (inLen < 4) return;
            len = hdr.readUInt16BE(2);
            off = 4;
          } else if (len === 127) {
            if (inLen < 10) return;
            const big = hdr.readBigUInt64BE(2);
            len = Number(big);
            off = 10;
          }
          if (masked) {
            if (inLen < off + 4) return;
            off += 4;
          }
          if (inLen < off + len) return;
          const full = inChunks.length === 1 ? inChunks[0] : Buffer.concat(inChunks, inLen);
          let payload = full.subarray(off, off + len);
          if (masked) {
            payload = Buffer.from(payload);
            const mk = full.subarray(off - 4, off);
            for (let i = 0; i < payload.length; i++) payload[i] ^= mk[i & 3];
          }
          const rest = full.subarray(off + len);
          inChunks = rest.length ? [rest] : [];
          inLen = rest.length;

          if (opcode === 0x8) { cleanup('CDP closed'); return; }
          if (opcode === 0x9) { sendFrame(0xA, payload); continue; }
          if (opcode === 0xA) continue;
          if (opcode === 0x1 || opcode === 0x2) {
            if (fin) {
              if (opcode === 0x1) handleMessageText(payload.toString('utf8'));
            } else {
              fragOpcode = opcode;
              fragChunks = [Buffer.from(payload)];
            }
          } else if (opcode === 0x0 && fragChunks.length) {
            fragChunks.push(Buffer.from(payload));
            if (fin) {
              const joined = Buffer.concat(fragChunks);
              fragChunks = [];
              if (fragOpcode === 0x1) handleMessageText(joined.toString('utf8'));
              fragOpcode = 0;
            }
          }
        }
      };

      socket.on('data', (chunk) => {
        inChunks.push(chunk);
        inLen += chunk.length;
        drainFrames();
      });
      socket.on('close', () => cleanup('CDP socket closed'));
      socket.on('error', () => cleanup('CDP socket error'));

      const client = {
        get isOpen() { return !closed; },
        notify(method, params = {}) {
          if (closed) return false;
          const id = nextId++;
          sendFrame(0x1, Buffer.from(JSON.stringify({ id, method, params }), 'utf8'));
          return true;
        },
        call(method, params = {}, timeoutMs = 8000) {
          if (closed) return Promise.reject(new Error('CDP 已断开'));
          const id = nextId++;
          return new Promise((resCall, rejCall) => {
            const timer = setTimeout(() => {
              pending.delete(id);
              rejCall(new Error(`CDP ${method} 超时`));
            }, timeoutMs);
            pending.set(id, { resolve: resCall, reject: rejCall, timer });
            sendFrame(0x1, Buffer.from(JSON.stringify({ id, method, params }), 'utf8'));
          });
        },
        onEvent(fn) { eventHandlers.add(fn); return () => eventHandlers.delete(fn); },
        onClose(fn) { closeHandlers.add(fn); return () => closeHandlers.delete(fn); },
        close() {
          try { sendFrame(0x8, Buffer.alloc(0)); } catch { /* ignore */ }
          cleanup('closed');
        },
      };

      settled = true;
      drainFrames();
      resolve(client);
    });

    req.end();
  });
}


export function createCdpBrowserController({
  DATA_DIR,
  getBrowserCdpPort,
  hasChromeDevtoolsMcp,
  log,
  settings,
}) {
  const browserLive = {
    port: 0,
    proc: null,
    launchPromise: null,
    knownTargetIds: new Set(),
    // 记录每个 CDP 标签页最近归属的会话，避免新会话误抢旧会话遗留的页面画面
    targetOwners: new Map(),
    // 每个会话一份独立投屏状态：同一浏览器进程，但各自绑定独立标签页与画面推送
    sessions: new Map(),
  };

  function normalizeBrowserSessionKey(raw) {
    const k = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    return k || 'default';
  }

  function browserSessionTag(key) {
    return `#agy-sess-${key}`;
  }

  function getBrowserLiveState(rawKey) {
    const key = normalizeBrowserSessionKey(rawKey);
    let st = browserLive.sessions.get(key);
    if (!st) {
      st = {
        key,
        client: null,
        targetId: '',
        targetUrl: '',
        targetTitle: '',
        streaming: false,
        lastFrame: null,
        preferredUrl: '',
        preferSwitchAt: 0,
        preferNewAt: 0,
        sseClients: new Set(),
        recentPointers: [],
        preNewTargetIds: null,
        viewportSize: null,
        targetPollTimer: null,
        idleStopTimer: null,
        attachPromise: null,
      };
      browserLive.sessions.set(key, st);
    }
    return st;
  }

  // 其他会话正在投屏的标签页：选目标时排除，保证两个会话不会看到同一个页面
  function collectAttachedTargetIds(exceptKey) {
    const ids = new Set();
    for (const [k, st] of browserLive.sessions) {
      if (k !== exceptKey && st.targetId && (st.streaming || st.sseClients.size)) ids.add(st.targetId);
    }
    return ids;
  }

  const BROWSER_POINTER_BINDING = '__agyAcpPointerEvent';
  const BROWSER_POINTER_SCRIPT = `(() => {
    if (window.__agyAcpPointerBridgeInstalled) return;
    window.__agyAcpPointerBridgeInstalled = true;
    let lastMoveAt = 0;
    let lastDownAt = 0;
    let lastX = 0;
    let lastY = 0;
    const emitRaw = (payload) => {
      try {
        const send = window.${BROWSER_POINTER_BINDING};
        if (typeof send !== 'function') return;
        send(JSON.stringify({ ...payload, ts: Date.now() }));
      } catch { /* The page must never be affected by the observer. */ }
    };
    const emit = (type, event, extra = {}) => {
      const x = Number(event?.clientX ?? lastX);
      const y = Number(event?.clientY ?? lastY);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        lastX = x;
        lastY = y;
      }
      emitRaw({
        type,
        x: lastX,
        y: lastY,
        button: Number(event?.button ?? -1),
        buttons: Number(event?.buttons || 0),
        clickCount: Number(event?.detail || 0),
        deltaX: Number(event?.deltaX || 0),
        deltaY: Number(event?.deltaY || 0),
        trusted: Boolean(event?.isTrusted),
        pointerType: String(event?.pointerType || 'mouse'),
        ...extra,
      });
    };
    const elementCenter = (target) => {
      if (!target || typeof target.getBoundingClientRect !== 'function') return null;
      const r = target.getBoundingClientRect();
      if (!r || (r.width <= 0 && r.height <= 0)) return null;
      return {
        x: Math.max(0, Math.round(r.left + Math.min(r.width / 2, Math.max(12, r.width / 2)))),
        y: Math.max(0, Math.round(r.top + Math.min(r.height / 2, Math.max(10, r.height / 2)))),
      };
    };
    window.addEventListener('pointermove', (event) => {
      lastMoveAt = Date.now();
      emit('move', event);
    }, { capture: true, passive: true });
    window.addEventListener('mousemove', (event) => {
      if (Date.now() - lastMoveAt < 24) return;
      lastMoveAt = Date.now();
      emit('move', event);
    }, { capture: true, passive: true });
    window.addEventListener('pointerdown', (event) => {
      lastDownAt = Date.now();
      emit('down', event);
    }, { capture: true, passive: true });
    window.addEventListener('mousedown', (event) => {
      if (Date.now() - lastDownAt < 32) return;
      lastDownAt = Date.now();
      emit('down', event);
    }, { capture: true, passive: true });
    window.addEventListener('click', (event) => {
      if (Date.now() - lastDownAt < 80) return;
      const pt = (event.clientX || event.clientY) ? { x: event.clientX, y: event.clientY } : elementCenter(event.target);
      if (!pt) return;
      lastX = pt.x;
      lastY = pt.y;
      emitRaw({ type: 'down', x: pt.x, y: pt.y, button: Number(event.button ?? 0), buttons: 1, clickCount: 1, trusted: Boolean(event.isTrusted), pointerType: 'mouse' });
      setTimeout(() => emitRaw({ type: 'up', x: pt.x, y: pt.y, button: Number(event.button ?? 0), buttons: 0, trusted: Boolean(event.isTrusted), pointerType: 'mouse' }), 60);
    }, { capture: true, passive: true });
    window.addEventListener('pointerup', (event) => emit('up', event), { capture: true, passive: true });
    window.addEventListener('pointercancel', (event) => emit('up', event), { capture: true, passive: true });
    window.addEventListener('wheel', (event) => emit('wheel', event), { capture: true, passive: true });
    const emitTargetFocus = (actionKind, event) => {
      const elTarget = event?.target;
      if (!elTarget || elTarget === document || elTarget === window) return;
      const tag = String(elTarget.tagName || '').toUpperCase();
      if (!['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(tag) && !elTarget.isContentEditable) return;
      const pt = elementCenter(elTarget);
      if (!pt) return;
      lastX = pt.x;
      lastY = pt.y;
      emitRaw({ type: 'action', actionKind, x: pt.x, y: pt.y, button: 0, buttons: 0 });
    };
    window.addEventListener('focusin', (event) => emitTargetFocus('focus', event), { capture: true, passive: true });
    window.addEventListener('input', (event) => emitTargetFocus('input', event), { capture: true, passive: true });
  })();`;

  async function installBrowserPointerObserver(client) {
    if (!client || !client.isOpen) return;
    await client.call('Runtime.enable', {}, 5000).catch(() => {});
    await client.call('Runtime.addBinding', { name: BROWSER_POINTER_BINDING }, 5000).catch(() => {});
    await client.call('Page.addScriptToEvaluateOnNewDocument', { source: BROWSER_POINTER_SCRIPT }, 5000).catch(() => {});
    await client.call('Runtime.evaluate', {
      expression: BROWSER_POINTER_SCRIPT,
      returnByValue: true,
      awaitPromise: false,
    }, 5000).catch(() => {});
  }

  function browserLiveStatusPayload(st) {
    return {
      t: 'status',
      streaming: st.streaming,
      port: browserLive.port || getBrowserCdpPort(),
      targetId: st.targetId || '',
      url: st.targetUrl || '',
      title: st.targetTitle || '',
      session: st.key,
      headless: settings.browser?.headless !== false,
      mcpEnabled: hasChromeDevtoolsMcp(),
    };
  }

  function broadcastBrowserLive(st, ev) {
    for (const write of st.sseClients) {
      try { write(ev); } catch { /* ignore */ }
    }
  }

  async function probeCdpPort(port) {
    try {
      const v = await httpRequestJson(`http://127.0.0.1:${port}/json/version`, 'GET', 450);
      return Boolean(v && (v.webSocketDebuggerUrl || v.Browser));
    } catch {
      return false;
    }
  }

  async function ensureCdpBrowser({ autoLaunch = true } = {}) {
    const preferredPort = getBrowserCdpPort();
    if (await probeCdpPort(preferredPort)) {
      browserLive.port = preferredPort;
      return { port: preferredPort, launched: false };
    }
    if (preferredPort !== 9222 && await probeCdpPort(9222)) {
      browserLive.port = 9222;
      return { port: 9222, launched: false };
    }
    if (!autoLaunch) throw new Error('未检测到运行中的调试浏览器');
    if (browserLive.launchPromise) return browserLive.launchPromise;

    browserLive.launchPromise = (async () => {
      const exe = findChromiumExe();
      if (!exe) throw new Error('本机未检测到 Chrome 或 Edge 浏览器');
      const profileDir = path.join(DATA_DIR, 'browser-profile');
      fs.mkdirSync(profileDir, { recursive: true });
      const headless = settings.browser?.headless !== false;
      const args = [
        `--remote-debugging-port=${preferredPort}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1440,900',
        '--force-device-scale-factor=2',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        ...(headless ? ['--headless=new'] : []),
        'about:blank',
      ];
      const proc = spawn(exe, args, { detached: false, stdio: 'ignore', windowsHide: headless });
      browserLive.proc = proc;
      proc.on('exit', () => {
        if (browserLive.proc === proc) browserLive.proc = null;
      });
      const deadline = Date.now() + 7000;
      while (Date.now() < deadline) {
        if (await probeCdpPort(preferredPort)) {
          browserLive.port = preferredPort;
          return { port: preferredPort, launched: true };
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(`浏览器调试端口 ${preferredPort} 启动超时`);
    })().finally(() => {
      browserLive.launchPromise = null;
    });

    return browserLive.launchPromise;
  }

  function urlRoughMatches(pageUrl, wantedUrl) {
    const a = String(pageUrl || '').trim();
    const b = String(wantedUrl || '').trim();
    if (!a || !b) return false;
    if (a === b || a.startsWith(b) || b.startsWith(a)) return true;
    try {
      const ua = new URL(a);
      const ub = new URL(b);
      return ua.origin === ub.origin && (ua.pathname === ub.pathname || ua.pathname.startsWith(ub.pathname));
    } catch {
      return false;
    }
  }

  function pickBestCdpTarget(list, currentTargetId, { excludeIds = new Set(), sessionKey = '', sessionTag = '', preferredUrl = '', preferSwitchAt = 0, preferNewAt = 0, preNewTargetIds = null } = {}) {
    const pages = (Array.isArray(list) ? list : []).filter((t) => (
      t && t.type === 'page' && t.webSocketDebuggerUrl
      && !String(t.url || '').startsWith('devtools://')
      && !String(t.url || '').startsWith('chrome-extension://')
    ));
    if (!pages.length) return null;
    const liveIds = new Set(pages.map((p) => p.id));
    for (const tid of browserLive.targetOwners.keys()) {
      if (!liveIds.has(tid)) browserLive.targetOwners.delete(tid);
    }
    const available = pages.filter((p) => !excludeIds.has(p.id));
    if (!available.length) return null;

    const isOtherSessionTag = (p) => String(p.url || '').includes('#agy-sess-') && (!sessionTag || !String(p.url || '').includes(sessionTag));
    const isOwnedByOther = (p) => {
      const owner = browserLive.targetOwners.get(p.id);
      return Boolean(owner && sessionKey && owner !== sessionKey);
    };

    const now = Date.now();
    if (preferredUrl && now - preferSwitchAt < 30000) {
      const ownMatched = available.find((p) => !isOtherSessionTag(p) && !isOwnedByOther(p) && urlRoughMatches(p.url, preferredUrl));
      if (ownMatched) return ownMatched;
      const urlMatched = available.find((p) => !isOtherSessionTag(p) && urlRoughMatches(p.url, preferredUrl));
      if (urlMatched) return urlMatched;
    }

    if (preferNewAt && now - preferNewAt < 15000 && preNewTargetIds) {
      const freshAfterNew = available.find((p) => !isOtherSessionTag(p) && !isOwnedByOther(p) && !preNewTargetIds.has(p.id));
      if (freshAfterNew) return freshAfterNew;
    }

    const nonBlankFree = available.filter((p) => p.url && p.url !== 'about:blank' && !isOtherSessionTag(p) && !isOwnedByOther(p));
    const brandNew = nonBlankFree.find((p) => !browserLive.knownTargetIds.has(p.id));
    const brandNewAny = available.find((p) => !browserLive.knownTargetIds.has(p.id) && !isOtherSessionTag(p) && !isOwnedByOther(p));
    for (const p of pages) browserLive.knownTargetIds.add(p.id);

    if (brandNew) return brandNew;
    if (preferNewAt && now - preferNewAt < 15000 && brandNewAny) return brandNewAny;

    // 当前已绑定的标签页保持粘性，但不得保留已被其他会话接管的标签页
    if (currentTargetId) {
      const cur = available.find((p) => p.id === currentTargetId);
      if (cur && !isOwnedByOther(cur) && (cur.url !== 'about:blank' || !nonBlankFree.length)) return cur;
    }
    // 本会话专属标签页（URL 锚点标记）优先
    if (sessionTag) {
      const tagged = available.find((p) => String(p.url || '').includes(sessionTag));
      if (tagged) return tagged;
    }
    if (nonBlankFree.length) return nonBlankFree[0];
    const freeAny = available.filter((p) => !isOtherSessionTag(p) && !isOwnedByOther(p));
    return freeAny[0] || null;
  }

  function computeAdaptiveViewport(panelW, panelH) {
    const pw = Number(panelW);
    const ph = Number(panelH);
    if (!Number.isFinite(pw) || !Number.isFinite(ph) || pw < 180 || ph < 180) return null;
    const aspect = ph / pw;
    const width = Math.round(Math.max(1024, Math.min(1440, pw * 2)));
    const height = Math.round(Math.max(720, Math.min(1680, width * aspect)));
    return { width, height };
  }

  async function applyViewportOverride(client, vp) {
    if (!client || !client.isOpen || !vp) return;
    await client.call('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 2,
      mobile: false,
    }, 3000).catch(() => {});
  }

  async function resizeBrowserViewport(rawKey, panelW, panelH) {
    const st = getBrowserLiveState(rawKey);
    const vp = computeAdaptiveViewport(panelW, panelH);
    if (!vp) return null;
    const changed = !st.viewportSize || st.viewportSize.width !== vp.width || st.viewportSize.height !== vp.height;
    st.viewportSize = vp;
    if (changed && st.client && st.client.isOpen) {
      await applyViewportOverride(st.client, vp);
    }
    return vp;
  }

  async function attachScreencastToTarget(st, port, target) {
    if (st.client && st.client.isOpen && st.targetId === target.id && st.streaming) {
      st.targetUrl = target.url || st.targetUrl;
      st.targetTitle = target.title || st.targetTitle;
      return;
    }
    const targetChanged = Boolean(st.targetId && st.targetId !== target.id);
    if (targetChanged) {
      st.lastFrame = null;
      broadcastBrowserLive(st, { t: 'frame_clear' });
    }
    if (st.client) {
      try { st.client.close(); } catch { /* ignore */ }
      st.client = null;
    }
    const client = await cdpRawConnect(target.webSocketDebuggerUrl);
    st.client = client;
    browserLive.port = port;
    st.targetId = target.id;
    browserLive.targetOwners.set(target.id, st.key);
    st.targetUrl = target.url || '';
    st.targetTitle = target.title || '';

    client.onEvent((method, params) => {
      if (method === 'Page.screencastFrame' && params?.data) {
        client.call('Page.screencastFrameAck', { sessionId: params.sessionId }, 4000).catch(() => {});
        const frame = {
          t: 'frame',
          data: params.data,
          mimeType: 'image/jpeg',
          metadata: params.metadata || null,
          url: st.targetUrl || '',
          title: st.targetTitle || '',
          ts: Date.now(),
        };
        st.lastFrame = frame;
        broadcastBrowserLive(st, frame);
      } else if (method === 'Runtime.bindingCalled' && params?.name === BROWSER_POINTER_BINDING) {
        try {
          const pointer = JSON.parse(params.payload || '{}');
          if (Number.isFinite(pointer.x) && Number.isFinite(pointer.y)) {
            const ev = { t: 'pointer', ...pointer, receivedAt: Date.now() };
            st.recentPointers.push(ev);
            if (st.recentPointers.length > 30) st.recentPointers.shift();
            broadcastBrowserLive(st, ev);
          }
        } catch { /* Ignore malformed observer messages. */ }
      } else if (method === 'Page.frameNavigated' && params?.frame && !params.frame.parentId) {
        st.targetUrl = params.frame.url || st.targetUrl;
        broadcastBrowserLive(st, { t: 'pointer_nav' });
        broadcastBrowserLive(st, browserLiveStatusPayload(st));
        installBrowserPointerObserver(client).catch(() => {});
      } else if (method === 'Page.domContentEventFired') {
        installBrowserPointerObserver(client).catch(() => {});
      }
    });

    client.onClose(() => {
      if (st.client === client) {
        st.client = null;
        st.streaming = false;
        broadcastBrowserLive(st, browserLiveStatusPayload(st));
      }
    });

    await client.call('Page.enable', {}, 5000);
    await installBrowserPointerObserver(client);
    if (st.viewportSize) {
      await applyViewportOverride(client, st.viewportSize);
    }
    await client.call('Page.startScreencast', {
      format: 'jpeg',
      quality: 96,
      maxWidth: 2880,
      maxHeight: 3360,
      everyNthFrame: 1,
    }, 5000);
    st.streaming = true;
    broadcastBrowserLive(st, browserLiveStatusPayload(st));
  }

  async function refreshBrowserLiveTarget(st) {
    if (!st || st.attachPromise) return;
    try {
      const curPort = browserLive.port || getBrowserCdpPort();
      const curList = await httpRequestJson(`http://127.0.0.1:${curPort}/json/list`, 'GET', 700);
      const sessionTag = browserSessionTag(st.key);
      const best = pickBestCdpTarget(curList, st.targetId, {
        excludeIds: collectAttachedTargetIds(st.key),
        sessionKey: st.key,
        sessionTag,
        preferredUrl: st.preferredUrl,
        preferSwitchAt: st.preferSwitchAt,
        preferNewAt: st.preferNewAt,
        preNewTargetIds: st.preNewTargetIds,
      });
      if (best) {
        if (best.id !== st.targetId || !st.streaming) {
          await attachScreencastToTarget(st, curPort, best);
        } else if (best.url !== st.targetUrl || best.title !== st.targetTitle) {
          st.targetUrl = best.url || st.targetUrl;
          st.targetTitle = best.title || st.targetTitle;
          broadcastBrowserLive(st, browserLiveStatusPayload(st));
        }
      }
    } catch { /* ignore */ }
  }

  function noteBrowserToolActivity(s, title, rawIn) {
    const ttl = String(title || '').toLowerCase();
    if (!/(?:chrome-devtools|new_page|navigate_page|select_page|take_snapshot|take_screenshot|evaluate_script|fill_form|\bclick\b|\bhover\b|\bfill\b|\bdrag\b|press_key|wait_for|browser_)/i.test(ttl)) return;
    const st = getBrowserLiveState(s.id);
    const targetUrl = String(rawIn?.url || '').trim();
    if (/^https?:\/\//i.test(targetUrl)) {
      st.preferredUrl = targetUrl;
      st.preferSwitchAt = Date.now();
    }
    if (/new_page/i.test(ttl)) {
      st.preNewTargetIds = browserLive.knownTargetIds.size > 0 ? new Set(browserLive.knownTargetIds) : null;
      st.preferNewAt = Date.now();
      st.lastFrame = null;
      st.recentPointers = [];
      broadcastBrowserLive(st, { t: 'frame_clear' });
    } else if (/select_page|navigate_page/i.test(ttl)) {
      st.preferSwitchAt = Date.now();
    }
    if (st.sseClients.size > 0) {
      setTimeout(() => refreshBrowserLiveTarget(st), 180);
    }
  }

  async function ensureScreencastActive(rawKey, { autoLaunch = true } = {}) {
    const st = getBrowserLiveState(rawKey);
    if (st.attachPromise) return st.attachPromise;
    st.attachPromise = (async () => {
      const { port } = await ensureCdpBrowser({ autoLaunch });
      const sessionTag = browserSessionTag(st.key);
      const pick = (list) => pickBestCdpTarget(list, st.targetId, {
        excludeIds: collectAttachedTargetIds(st.key),
        sessionKey: st.key,
        sessionTag,
        preferredUrl: st.preferredUrl,
        preferSwitchAt: st.preferSwitchAt,
        preferNewAt: st.preferNewAt,
        preNewTargetIds: st.preNewTargetIds,
      });
      let list = await httpRequestJson(`http://127.0.0.1:${port}/json/list`, 'GET', 1000).catch(() => []);
      let target = pick(list);
      if (!target) {
        // 没有可分配的标签页：为本会话创建专属标签页（URL 锚点做标记，便于重启后找回）
        const newUrl = `about:blank${sessionTag}`;
        const created = await httpRequestJson(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(newUrl)}`, 'PUT', 1500).catch(() => null);
        if (created?.webSocketDebuggerUrl) target = created;
        else {
          list = await httpRequestJson(`http://127.0.0.1:${port}/json/list`, 'GET', 1000).catch(() => []);
          target = pick(list);
        }
      }
      if (!target) throw new Error('未找到可投屏的浏览器页面');
      await attachScreencastToTarget(st, port, target);

      if (!st.targetPollTimer) {
        st.targetPollTimer = setInterval(async () => {
          if (!st.sseClients.size) return;
          await refreshBrowserLiveTarget(st);
        }, 400);
      }
      return browserLiveStatusPayload(st);
    })().finally(() => {
      st.attachPromise = null;
    });
    return st.attachPromise;
  }

  async function stopScreencast(st, closeBrowser = false) {
    if (!st) return;
    if (st.idleStopTimer) { clearTimeout(st.idleStopTimer); st.idleStopTimer = null; }
    if (st.targetPollTimer) { clearInterval(st.targetPollTimer); st.targetPollTimer = null; }
    const cli = st.client;
    st.client = null;
    st.streaming = false;
    st.lastFrame = null;
    st.recentPointers = [];
    st.targetId = '';
    st.targetUrl = '';
    st.targetTitle = '';
    st.preferredUrl = '';
    st.preferSwitchAt = 0;
    st.preferNewAt = 0;
    st.preNewTargetIds = null;
    if (cli && cli.isOpen) {
      await cli.call('Page.stopScreencast', {}, 1500).catch(() => {});
      cli.close();
    }
    if (closeBrowser) {
      if (browserLive.proc) {
        try { browserLive.proc.kill(); } catch { /* ignore */ }
        browserLive.proc = null;
      }
      browserLive.targetOwners.clear();
    }
    broadcastBrowserLive(st, { t: 'frame_clear' });
    broadcastBrowserLive(st, { t: 'pointer_reset' });
    broadcastBrowserLive(st, browserLiveStatusPayload(st));
  }

  async function stopAllScreencasts(closeBrowser = false) {
    for (const st of browserLive.sessions.values()) {
      await stopScreencast(st, false).catch(() => {});
    }
    if (closeBrowser && browserLive.proc) {
      try { browserLive.proc.kill(); } catch { /* ignore */ }
      browserLive.proc = null;
      for (const st of browserLive.sessions.values()) {
        st.targetId = '';
        st.targetUrl = '';
        st.targetTitle = '';
        st.lastFrame = null;
      }
    }
  }

  function stopAllBrowserEngines() {
    try {
      if (browserLive.proc && browserLive.proc.exitCode === null) {
        browserLive.proc.kill();
      }
    } catch { /* ignore */ }
  }

  return {
    browserLive,
    normalizeBrowserSessionKey,
    browserSessionTag,
    getBrowserLiveState,
    browserLiveStatusPayload,
    broadcastBrowserLive,
    probeCdpPort,
    ensureCdpBrowser,
    noteBrowserToolActivity,
    ensureScreencastActive,
    resizeBrowserViewport,
    stopScreencast,
    stopAllScreencasts,
    stopAllBrowserEngines,
  };
}
