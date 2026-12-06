'use strict';

/* Gemini opens via browser extension embed locally, or directly in a browser window/tab. */
function buildGeminiWebUrl() {
  // Gemini 官网跟随浏览器当前登录账号，不强迫使用 CLI 的授权账号。
  return 'https://gemini.google.com/app';
}

function isLocalBrowserHost() {
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(String(window.location.hostname || '').toLowerCase());
}

function openGeminiWebWindow() {
  const url = buildGeminiWebUrl();
  const availW = Number(window.screen?.availWidth || window.innerWidth || 1440);
  const availH = Number(window.screen?.availHeight || window.innerHeight || 900);
  const width = Math.min(500, Math.max(400, Math.round(availW * 0.30)));
  const height = Math.min(860, Math.max(620, Math.round(availH * 0.86)));
  const left = Math.max(0, Number(window.screen?.availLeft || 0) + availW - width - 16);
  const top = Number(window.screen?.availTop || 0) + 48;
  const features = `popup=yes,width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes,noopener,noreferrer`;
  let win = window.open(url, 'agy_gemini_web_companion', features);
  if (!win) {
    win = window.open(url, '_blank', 'noopener,noreferrer');
  }
  if (!win) {
    toast('弹窗被浏览器拦截，请允许本站弹窗后重试');
    return false;
  }
  try { win.focus(); } catch { /* browser controlled */ }
  return true;
}

function openGeminiWebDirect() {
  const url = buildGeminiWebUrl();
  if (window.innerWidth <= 860) {
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win) {
      toast('弹窗被浏览器拦截，请允许本站弹窗后重试');
      return false;
    }
    try { win.focus(); } catch { /* browser controlled */ }
    return true;
  }
  return openGeminiWebWindow();
}

let geminiModalReady = false;
let geminiEmbedHealthy = false;
let geminiEmbedTimeoutTimer = 0;
let geminiPreloadTimer = 0;
let geminiCacheEvictTimer = 0;
const GEMINI_CACHE_TTL_MS = 30 * 60 * 1000;

function clearGeminiCacheEvictTimer() {
  if (geminiCacheEvictTimer) {
    clearTimeout(geminiCacheEvictTimer);
    geminiCacheEvictTimer = 0;
  }
}

function scheduleGeminiCacheEviction() {
  clearGeminiCacheEvictTimer();
  geminiCacheEvictTimer = setTimeout(() => {
    geminiCacheEvictTimer = 0;
    if (isGeminiModalOpen()) return;
    const body = $('geminiModalBody');
    const modal = $('geminiModal');
    if (body) body.innerHTML = '';
    if (modal) modal.classList.remove('is-keepalive');
    geminiModalReady = false;
    geminiEmbedHealthy = false;
  }, GEMINI_CACHE_TTL_MS);
}

function preloadGeminiModalInBackground() {
  if (document.documentElement.dataset.agyGeminiEmbed !== '1') return;
  const modal = $('geminiModal');
  const body = $('geminiModalBody');
  if (!modal || !body) return;
  if (geminiModalReady && body.querySelector('iframe')) return;
  clearGeminiCacheEvictTimer();
  body.innerHTML = '';
  renderRightGeminiTab({ url: buildGeminiWebUrl() }, body, { modal: true });
  geminiModalReady = true;
  modal.classList.add('is-keepalive');
  modal.setAttribute('aria-hidden', 'true');
  modal.inert = true;
  modal.hidden = true;
  scheduleGeminiCacheEviction();
}

function scheduleGeminiBackgroundPreload(delayMs = 200) {
  if (geminiModalReady && $('geminiModalBody')?.querySelector('iframe')) return;
  if (geminiPreloadTimer) clearTimeout(geminiPreloadTimer);
  geminiPreloadTimer = setTimeout(() => {
    geminiPreloadTimer = 0;
    if (document.documentElement.dataset.agyGeminiEmbed === '1') {
      preloadGeminiModalInBackground();
    }
  }, delayMs);
}

if (typeof MutationObserver === 'function') {
  const geminiEmbedAttrObserver = new MutationObserver(() => {
    if (document.documentElement.dataset.agyGeminiEmbed !== '1') return;
    if (document.body?.dataset?.authLocked === '1') return;
    const authGate = $('authGate');
    if (authGate && !authGate.hidden) return;
    scheduleGeminiBackgroundPreload(80);
  });
  geminiEmbedAttrObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-agy-gemini-embed'],
  });
}

function isGeminiModalOpen() {
  return Boolean($('geminiModal') && !$('geminiModal').hidden);
}

function openGeminiModal() {
  const hasEmbedExt = document.documentElement.dataset.agyGeminiEmbed === '1';
  if (!hasEmbedExt && !isLocalBrowserHost()) {
    openGeminiWebDirect();
    return;
  }
  const modal = $('geminiModal');
  const body = $('geminiModalBody');
  if (!modal || !body) return;
  clearGeminiCacheEvictTimer();
  cancelAnimatedClose(modal);
  if (typeof closeUsagePopover === 'function') closeUsagePopover();
  if (typeof closeAcctPopover === 'function') closeAcctPopover();
  if (typeof closeMenu === 'function') closeMenu();

  if (!geminiModalReady || !body.querySelector('iframe')) {
    body.innerHTML = '';
    renderRightGeminiTab({ url: buildGeminiWebUrl() }, body, { modal: true });
    geminiModalReady = true;
  }
  modal.classList.toggle('is-keepalive', Boolean(body.querySelector('iframe')));
  modal.setAttribute('aria-hidden', 'false');
  modal.inert = false;
  modal.hidden = false;
  window.__agyAmbience?.setPaused?.(true);
  syncRightPanelIcon();
  requestAnimationFrame(() => {
    if (!isGeminiModalOpen()) return;
    const frame = body.querySelector('iframe');
    if (frame) frame.focus({ preventScroll: true });
    else modal.querySelector('.gemini-modal-dialog')?.focus({ preventScroll: true });
  });
}

function closeGeminiModal() {
  const modal = $('geminiModal');
  if (!modal || modal.hidden) return;
  if (geminiEmbedTimeoutTimer) { clearTimeout(geminiEmbedTimeoutTimer); geminiEmbedTimeoutTimer = 0; }
  const hasLiveFrame = Boolean(geminiModalReady && modal.querySelector('iframe'));
  modal.classList.toggle('is-keepalive', hasLiveFrame);
  modal.setAttribute('aria-hidden', 'true');
  modal.inert = true;
  if (hasLiveFrame) {
    cancelAnimatedClose(modal);
    modal.hidden = true;
    scheduleGeminiCacheEviction();
    window.__agyAmbience?.setPaused?.(false);
    syncRightPanelIcon();
  } else {
    animateOutAndHide(modal, 130, () => {
      window.__agyAmbience?.setPaused?.(false);
      syncRightPanelIcon();
    });
  }
  $('geminiChatToggle')?.focus({ preventScroll: true });
}

function toggleGeminiModal() {
  if (isGeminiModalOpen()) closeGeminiModal();
  else openGeminiModal();
}

if ($('geminiModal')) {
  $('geminiModal').addEventListener('click', (e) => {
    if (e.target === $('geminiModal')) closeGeminiModal();
  });
}

window.addEventListener('message', (e) => {
  if (e.origin !== 'https://gemini.google.com' || e.source === window) return;
  const data = e.data;
  if (!data || data.source !== 'agy-gemini-embed') return;
  if (data.action === 'toggle') toggleGeminiModal();
  else if (data.action === 'close') closeGeminiModal();
  else if (data.action === 'usage') { closeGeminiModal(); openUsagePopover(); }
  else if (data.action === 'theme-toggle') runShortcutAction('toggleTheme');
  else if (data.action === 'ready') {
    geminiEmbedHealthy = true;
    if (geminiEmbedTimeoutTimer) { clearTimeout(geminiEmbedTimeoutTimer); geminiEmbedTimeoutTimer = 0; }
    const fb = document.querySelector('#geminiModal .gemini-embed-fallback');
    if (fb) fb.hidden = true;
    syncGeminiTheme();
  }
});

const BROWSER_TOOL_STRICT_RE = /(?:chrome-devtools|playwright|puppeteer|\bbrowser_[a-z_]+|open_browser_url|navigate_page|new_page|select_page|close_page|list_pages|take_screenshot|take_snapshot|fill_form|type_text|press_key|evaluate_script|wait_for|list_console_messages|get_console_message|list_network_requests|get_network_request|get_css_styles|lighthouse_audit|emulate|resize_page|screencast_start|screencast_stop|handle_dialog|upload_file)/i;
const BROWSER_TOOL_SOFT_RE = /\b(?:click|hover|drag|fill|navigate|screenshot|snapshot)\b/i;

function isBrowserToolEvent(ev) {
  if (!ev) return false;
  const title = String(ev.title || '');
  const kind = String(ev.kind || '').toLowerCase();
  if (kind === 'execute' || kind === 'bash') return false;
  if (BROWSER_TOOL_STRICT_RE.test(title)) return true;
  if (kind === 'fetch' && /http/i.test(title)) return true;
  if (BROWSER_TOOL_SOFT_RE.test(title)) {
    const inp = ev.rawInput;
    if (inp && typeof inp === 'object' && ('pageId' in inp || 'uid' in inp || 'from_uid' in inp || 'url' in inp || 'selector' in inp)) {
      return true;
    }
    if (typeof inp === 'string' && /"pageId"|"uid"|"selector"|"url"\s*:/.test(inp)) {
      return true;
    }
  }
  return false;
}

function extractBrowserImages(ev) {
  const imgs = [];
  if (Array.isArray(ev.images)) {
    for (const im of ev.images) {
      if (im?.data) imgs.push({ src: `data:${im.mimeType || 'image/png'};base64,${im.data}` });
    }
  }
  const rawOut = typeof ev.rawOutput === 'string' ? ev.rawOutput : '';
  const dataMatches = rawOut.match(/data:image\/[a-z0-9+.-]+;base64,[A-Za-z0-9+/=]+/gi) || [];
  for (const src of dataMatches) {
    if (!imgs.some((x) => x.src === src)) imgs.push({ src });
  }
  return imgs;
}

const browserLiveState = {
  es: null,
  sessionKey: '',
  streaming: false,
  manualActive: false,
  targetId: '',
  url: '',
  title: '',
  lastFrameSrc: '',
  fallbackFrameSrc: '',
  meta: null,
  error: '',
};

const browserPointerState = {
  visible: false,
  x: 0,
  y: 0,
  drawX: 0,
  drawY: 0,
  down: false,
  button: -1,
  buttons: 0,
  trail: [],
  clicks: [],
  lastEvent: null,
  lastEventAt: 0,
};
let browserPointerAnimation = 0;
let browserPointerLastFrameAt = 0;

function resetBrowserPointer() {
  browserPointerState.visible = false;
  browserPointerState.down = false;
  browserPointerState.trail = [];
  browserPointerState.clicks = [];
  browserPointerState.lastEvent = null;
  const viewport = $('rpBody')?.querySelector('.rp-br-live-viewport');
  viewport?.querySelector('.rp-remote-cursor')?.classList.add('is-hidden');
  const canvas = viewport?.querySelector('.rp-remote-pointer-canvas');
  if (canvas) canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
}

function describeBrowserToolOp(ev) {
  const title = String(ev?.title || '');
  let inp = ev?.rawInput;
  if (typeof inp === 'string') {
    try { inp = JSON.parse(inp); } catch { inp = {}; }
  }
  if (!inp || typeof inp !== 'object') inp = {};
  const rules = [
    [/navigate_page|open_browser_url|(?:^|[_\s-])navigate(?:$|[_\s-])/i, '打开网页', () => inp.url || inp.type || ''],
    [/new_page/i, '新建标签页', () => inp.url || ''],
    [/select_page/i, '切换标签页', () => (inp.pageId != null ? `#${inp.pageId}` : '')],
    [/close_page/i, '关闭标签页', () => (inp.pageId != null ? `#${inp.pageId}` : '')],
    [/(?:^|[_\s-])drag(?:$|[_\s-])/i, '拖拽元素', () => ''],
    [/(?:^|[_\s-])hover(?:$|[_\s-])/i, '悬停元素', () => ''],
    [/(?:^|[_\s-])click(?:$|[_\s-])/i, '点击元素', () => inp.toolSummary || ''],
    [/fill_form/i, '填写表单', () => `${Array.isArray(inp.elements) ? inp.elements.length : 0} 项`],
    [/(?:^|[_\s-])fill(?:$|[_\s-])/i, '输入内容', () => String(inp.value || '').slice(0, 20)],
    [/type_text/i, '键入文本', () => String(inp.text || '').slice(0, 20)],
    [/press_key/i, '按键操作', () => String(inp.key || '')],
    [/take_screenshot|screenshot/i, '页面截图', () => ''],
    [/take_snapshot|snapshot/i, '读取结构', () => ''],
    [/evaluate_script/i, '执行脚本', () => ''],
    [/wait_for/i, '等待元素', () => (Array.isArray(inp.text) ? String(inp.text[0] || '').slice(0, 18) : '')],
    [/network_request/i, '网络检查', () => ''],
    [/console_message/i, '控制台日志', () => ''],
    [/resize_page|emulate/i, '视口调整', () => ''],
    [/scroll|wheel/i, '滚动页面', () => ''],
  ];
  for (const [re, label, getDetail] of rules) {
    if (re.test(title)) {
      const detail = String(getDetail() || '').trim();
      return { label, detail };
    }
  }
  return { label: title.replace(/^mcp_chrome-devtools_/, '') || '浏览器操作', detail: '' };
}

function handleBrowserPointerEvent(ev) {
  const p = browserPointerState;
  const now = performance.now();
  const x = Number(ev.x);
  const y = Number(ev.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (!p.visible) {
    p.drawX = x;
    p.drawY = y;
    p.trail.push({ x, y, at: now, dragging: false });
  }
  p.visible = true;
  p.x = x;
  p.y = y;
  p.button = Number(ev.button ?? p.button);
  p.buttons = Number(ev.buttons || 0);
  p.lastEvent = { ...ev };
  p.lastEventAt = Date.now();
  p.lastPerfAt = now;

  if (ev.type === 'move') {
    const previous = p.trail[p.trail.length - 1];
    if (!previous || Math.hypot(x - previous.x, y - previous.y) >= 2) {
      p.trail.push({ x, y, at: now, dragging: p.down || p.buttons > 0 });
    }
    p.down = p.buttons > 0;
  } else if (ev.type === 'down') {
    p.down = true;
    p.trail.push({ x, y, at: now, dragging: true });
    p.clicks.push({ x, y, at: now, button: Number(ev.button || 0), kind: 'click' });
    p.actionTag = Number(ev.button) === 2 ? '右键' : '点击';
    p.actionTagAt = now;
  } else if (ev.type === 'up') {
    p.down = false;
  } else if (ev.type === 'wheel') {
    p.clicks.push({ x, y, at: now, button: 1, kind: 'wheel', deltaY: Number(ev.deltaY || 0) });
    p.actionTag = '滚动';
    p.actionTagAt = now;
  } else if (ev.type === 'action') {
    const label = ev.actionKind === 'input' ? '输入' : '聚焦';
    p.clicks.push({ x, y, at: now, button: 0, kind: 'action', label });
    p.actionTag = label;
    p.actionTagAt = now;
  }
  if (p.trail.length > 320) p.trail.splice(0, p.trail.length - 320);
  if (p.clicks.length > 24) p.clicks.splice(0, p.clicks.length - 24);
  scheduleBrowserPointerAnimation();
}

function isBrowserTaskActive() {
  const ops = Array.isArray(S.browserOps) ? S.browserOps : [];
  const hasRunningOp = ops.some((x) => {
    if (x.status !== 'running' && x.status !== 'in_progress') return false;
    if (x.subId) return S.subagents?.get?.(x.subId)?.status === 'running';
    return Boolean(S.busy);
  });
  if (hasRunningOp) return true;
  if (S.busy && S.browserActiveInTurn) return true;
  if (ops.some((x) => x.subId && S.subagents?.get?.(x.subId)?.status === 'running')) return true;
  return false;
}

function settleBrowserOps({ subId = null, mainOnly = false, status = 'completed' } = {}) {
  const ops = Array.isArray(S.browserOps) ? S.browserOps : [];
  let changed = false;
  for (const op of ops) {
    if (op.status !== 'running' && op.status !== 'in_progress') continue;
    if (subId && op.subId !== subId) continue;
    if (mainOnly && op.subId) continue;
    op.status = status;
    changed = true;
  }
  return changed;
}

function autoOpenBrowserRightPanel() {
  if (S.serverSettings?.browser?.panelEnabled === false) return false;
  if (S.browserAutoOpenSuppressedInTurn) {
    if (S.rightTab === 'browser' && !$('rightPanel')?.hidden && !$('rightPanel')?.classList.contains('is-closing')) {
      ensureBrowserLiveStream(true);
      updateBrowserLiveDomInPlace();
      renderRpTabBar();
    }
    return false;
  }
  const rp = $('rightPanel');
  const isPeeking = typeof rightPeekActive !== 'undefined' && Boolean(rightPeekActive);
  const isClosed = !rp || rp.hidden || rp.classList.contains('is-closing') || isPeeking;
  const isLauncherOnly = !isClosed && !S.rpTabs?.length && S.rightTab === 'launcher';
  if (isClosed || isLauncherOnly || S.rightTab !== 'browser') {
    if (isClosed || isLauncherOnly) {
      S.browserPanelAutoOpened = true;
      S.browserPrevTabId = null;
    } else if (S.rpActiveId && S.rightTab !== 'browser') {
      S.browserPrevTabId = S.rpActiveId;
    }
    if (!(S.rpTabs || []).some((t) => t.kind === 'browser')) S.browserAutoOpenedTab = true;
    openRightPanel('browser');
    return true;
  }
  ensureBrowserLiveStream(true);
  updateBrowserLiveDomInPlace();
  renderRpTabBar();
  return true;
}

function notifyServerStopBrowserLive(sessionKey) {
  const key = String(sessionKey || '').trim();
  if (!key) return;
  fetch('/api/browser/live/stop', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session: key }),
    keepalive: true,
  }).catch(() => {});
}

function resetBrowserLiveSessionState({ stopServer = false, closeBrowserTab = false } = {}) {
  const prevKey = browserLiveState.sessionKey || '';
  cancelBrowserPanelAutoClose();
  stopBrowserLiveStream();
  browserLiveState.sessionKey = '';
  browserLiveState.manualActive = false;
  browserLiveState.targetId = '';
  browserLiveState.url = '';
  browserLiveState.title = '';
  browserLiveState.lastFrameSrc = '';
  browserLiveState.fallbackFrameSrc = '';
  browserLiveState.meta = null;
  browserLiveState.error = '';
  S.browserOps = [];
  S.browserActiveInTurn = false;
  resetBrowserPointer();
  if (stopServer && prevKey) notifyServerStopBrowserLive(prevKey);
  if (closeBrowserTab) {
    const brTab = (S.rpTabs || []).find((t) => t.kind === 'browser');
    S.browserPanelAutoOpened = false;
    S.browserAutoOpenedTab = false;
    S.browserPrevTabId = null;
    if (brTab) {
      if (typeof closeRightPanelTab === 'function') closeRightPanelTab(brTab.id);
      if (!S.rpTabs.length && $('rightPanel') && !$('rightPanel').hidden) {
        $('rightPanel').hidden = true;
        syncRightPanelIcon();
      }
    }
  } else {
    updateBrowserLiveDomInPlace();
  }
  S.browserAutoOpenSuppressedInTurn = false;
}

function handleBrowserTaskEnded() {
  if (isBrowserTaskActive() || browserLiveState.manualActive) return;
  const prevKey = browserLiveState.sessionKey || browserLiveSessionKey();
  const hadLive = Boolean(
    browserLiveState.es
    || browserLiveState.streaming
    || browserLiveState.lastFrameSrc
    || browserLiveState.fallbackFrameSrc,
  );
  browserLiveState.lastFrameSrc = '';
  browserLiveState.fallbackFrameSrc = '';
  browserLiveState.meta = null;
  browserLiveState.error = '';
  resetBrowserPointer();
  stopBrowserLiveStream();
  if (hadLive && prevKey) notifyServerStopBrowserLive(prevKey);
  updateBrowserLiveDomInPlace();
  if (typeof renderRpTabBar === 'function') renderRpTabBar();
  scheduleBrowserPanelAutoClose(1200);
}

function updateBrowserLiveDomInPlace() {
  const body = $('rpBody');
  if (!body || S.rightTab !== 'browser' || $('rightPanel')?.hidden) return;
  const stage = body.querySelector('.rp-br-live-stage');
  if (!stage) return;
  const viewport = stage.querySelector('.rp-br-live-viewport');
  const img = stage.querySelector('.rp-br-live-img');
  const dot = stage.querySelector('.rp-br-live-dot');

  const active = isBrowserTaskActive();
  const showLive = active || browserLiveState.manualActive;
  const ended = !showLive;
  const src = showLive ? (browserLiveState.lastFrameSrc || browserLiveState.fallbackFrameSrc || '') : '';
  if (viewport) viewport.classList.toggle('is-ended', ended);
  if (img && src) {
    if (img.src !== src) img.src = src;
    img.hidden = false;
  } else if (img) {
    img.hidden = true;
    img.removeAttribute('src');
  }
  if (dot) {
    dot.classList.toggle('on', active);
    dot.classList.toggle('ended', !active && !browserLiveState.manualActive);
    dot.classList.remove('shot');
  }
  scheduleBrowserPointerAnimation();
}

function stopBrowserLiveStream() {
  if (browserLiveState.es) {
    try { browserLiveState.es.close(); } catch { /* ignore */ }
    browserLiveState.es = null;
  }
  browserLiveState.streaming = false;
}

function browserLiveSessionKey() {
  return S.sid || 'default';
}

function currentBrowserViewportBox() {
  const vp = $('rpBody')?.querySelector('.rp-br-live-viewport') || $('rpBody');
  const rect = vp?.getBoundingClientRect?.();
  if (!rect || rect.width < 120 || rect.height < 120) return null;
  return { width: Math.round(rect.width), height: Math.round(rect.height) };
}

let browserResizeSyncTimer = 0;
function syncBrowserRemoteViewportSize() {
  if (browserResizeSyncTimer) clearTimeout(browserResizeSyncTimer);
  browserResizeSyncTimer = setTimeout(() => {
    browserResizeSyncTimer = 0;
    if (!isBrowserTaskActive() && !browserLiveState.manualActive) return;
    const box = currentBrowserViewportBox();
    if (!box) return;
    fetch('/api/browser/live/resize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: browserLiveSessionKey(), width: box.width, height: box.height }),
    }).catch(() => {});
  }, 160);
}

function ensureBrowserLiveStream(autoStart = true) {
  if (S.serverSettings?.browser?.liveStream === false) return;
  const sessionKey = browserLiveSessionKey();
  if (browserLiveState.es && browserLiveState.sessionKey === sessionKey) return;
  if (browserLiveState.es) {
    try { browserLiveState.es.close(); } catch { /* ignore */ }
    browserLiveState.es = null;
  }
  browserLiveState.sessionKey = sessionKey;
  browserLiveState.error = '';
  const box = currentBrowserViewportBox();
  const vpQuery = box ? `&vw=${box.width}&vh=${box.height}` : '';
  const es = new EventSource('/api/browser/live/stream?autoStart=' + (autoStart ? '1' : '0') + '&session=' + encodeURIComponent(sessionKey) + vpQuery);
  browserLiveState.es = es;
  es.onmessage = (e) => {
    if (browserLiveState.es !== es || browserLiveState.sessionKey !== sessionKey) return;
    let ev;
    try { ev = JSON.parse(e.data); } catch { return; }
    if (ev.t === 'status') {
      if (ev.session && ev.session !== sessionKey) return;
      if (ev.targetId && browserLiveState.targetId && ev.targetId !== browserLiveState.targetId) {
        browserLiveState.lastFrameSrc = '';
        browserLiveState.fallbackFrameSrc = '';
      }
      if (ev.targetId !== undefined) browserLiveState.targetId = ev.targetId || '';
      browserLiveState.streaming = Boolean(ev.streaming);
      if (ev.url) browserLiveState.url = ev.url;
      if (ev.title !== undefined) browserLiveState.title = ev.title || '';
      if (ev.streaming) browserLiveState.error = '';
      updateBrowserLiveDomInPlace();
    } else if (ev.t === 'frame_clear') {
      browserLiveState.lastFrameSrc = '';
      browserLiveState.fallbackFrameSrc = '';
      updateBrowserLiveDomInPlace();
    } else if (ev.t === 'frame' && ev.data) {
      if (!isBrowserTaskActive() && !browserLiveState.manualActive) return;
      browserLiveState.streaming = true;
      browserLiveState.error = '';
      browserLiveState.lastFrameSrc = `data:${ev.mimeType || 'image/jpeg'};base64,${ev.data}`;
      if (ev.metadata) browserLiveState.meta = ev.metadata;
      if (ev.url) browserLiveState.url = ev.url;
      if (ev.title !== undefined) browserLiveState.title = ev.title || '';
      updateBrowserLiveDomInPlace();
    } else if (ev.t === 'pointer') {
      if (!isBrowserTaskActive() && !browserLiveState.manualActive) return;
      handleBrowserPointerEvent(ev);
    } else if (ev.t === 'pointer_nav') {
      browserPointerState.clicks = [];
      scheduleBrowserPointerAnimation();
    } else if (ev.t === 'pointer_reset') {
      resetBrowserPointer();
    } else if (ev.t === 'error') {
      browserLiveState.error = ev.message || '实时画面连接失败';
      updateBrowserLiveDomInPlace();
    }
  };
  es.onerror = () => {
    if (browserLiveState.es === es) {
      browserLiveState.streaming = false;
      updateBrowserLiveDomInPlace();
    }
  };
}

let browserAutoCloseTimer = null;

function cancelBrowserPanelAutoClose() {
  if (browserAutoCloseTimer) {
    clearTimeout(browserAutoCloseTimer);
    browserAutoCloseTimer = null;
  }
}

function scheduleBrowserPanelAutoClose(delayMs = 450) {
  if (!S.browserPanelAutoOpened && !S.browserAutoOpenedTab) return;
  if (S.busy || isBrowserTaskActive()) return;
  cancelBrowserPanelAutoClose();
  browserAutoCloseTimer = setTimeout(() => {
    browserAutoCloseTimer = null;
    if (S.busy || isBrowserTaskActive()) return;
    if (!S.browserPanelAutoOpened && !S.browserAutoOpenedTab) return;
    const wasPanelAutoOpened = Boolean(S.browserPanelAutoOpened);
    const wasTabAutoOpened = Boolean(S.browserAutoOpenedTab);
    const prevTabId = S.browserPrevTabId || null;
    S.browserPanelAutoOpened = false;
    S.browserAutoOpenedTab = false;
    S.browserPrevTabId = null;

    const brTab = wasTabAutoOpened ? (S.rpTabs || []).find((t) => t.kind === 'browser') : null;
    if (wasPanelAutoOpened) {
      if (typeof closeRightPanel === 'function') {
        closeRightPanel();
      } else if ($('rightPanel') && !$('rightPanel').hidden) {
        $('rightPanel').hidden = true;
        stopBrowserLiveStream();
        syncRightPanelIcon();
      }
      if (brTab) {
        S.rpTabs = S.rpTabs.filter((t) => t.id !== brTab.id);
        if (S.rpActiveId === brTab.id) {
          const next = (prevTabId && S.rpTabs.find((t) => t.id === prevTabId)) || S.rpTabs[0] || null;
          S.rpActiveId = next ? next.id : null;
          S.rightTab = next ? next.kind : 'launcher';
        }
        renderRpTabBar();
      }
      return;
    }

    if (brTab && S.rightTab === 'browser') {
      stopBrowserLiveStream();
      S.rpTabs = S.rpTabs.filter((t) => t.id !== brTab.id);
      const next = (prevTabId && S.rpTabs.find((t) => t.id === prevTabId)) || S.rpTabs[0] || null;
      S.rpActiveId = next ? next.id : null;
      S.rightTab = next ? next.kind : 'launcher';
      if (!next && typeof closeRightPanel === 'function') closeRightPanel();
      else if (typeof renderRightPanel === 'function') renderRightPanel();
      if (typeof saveRightPanelState === 'function') saveRightPanelState();
    }
  }, delayMs);
}

function trackBrowserToolEvent(ev, isReplay, subId) {
  if (!ev) return;
  const key = subId ? `${subId}:${ev.id}` : String(ev.id || '');
  let op = S.browserOps.find((x) => x.key === key);
  if (!op && !isBrowserToolEvent(ev)) return;

  const imgs = extractBrowserImages(ev);
  const desc = describeBrowserToolOp(ev);
  if (!op) {
    op = {
      key,
      subId: subId || '',
      label: desc.label,
      detail: desc.detail,
      status: ev.status || 'running',
      startedAt: Number(ev.ts || Date.now()),
    };
    S.browserOps.push(op);
    if (S.browserOps.length > 200) S.browserOps.shift();
  } else {
    if (subId && !op.subId) op.subId = subId;
    if (ev.status) op.status = ev.status;
    if (desc.label) op.label = desc.label;
    if (desc.detail) op.detail = desc.detail;
  }

  if (isReplay) return;

  S.browserActiveInTurn = true;
  if (imgs.length && isBrowserTaskActive()) browserLiveState.fallbackFrameSrc = imgs[imgs.length - 1].src;
  const isRunningOp = op.status === 'running' || op.status === 'in_progress';
  const allowPanel = S.serverSettings?.browser?.panelEnabled !== false;
  if (!allowPanel) return;
  if (isRunningOp) {
    browserLiveState.manualActive = false;
    if (/new_page/i.test(String(ev.title || ''))) {
      browserLiveState.lastFrameSrc = '';
      browserLiveState.fallbackFrameSrc = '';
    }
    cancelBrowserPanelAutoClose();
    autoOpenBrowserRightPanel();
  } else if (!isBrowserTaskActive()) {
    handleBrowserTaskEnded();
  } else {
    updateBrowserLiveDomInPlace();
    renderRpTabBar();
  }
}

function browserViewportMetrics(imgEl) {
  const viewport = imgEl?.closest('.rp-br-live-viewport');
  const rect = viewport?.getBoundingClientRect() || imgEl?.getBoundingClientRect();
  if (!rect) return null;
  const natW = Number(browserLiveState.meta?.deviceWidth || imgEl.naturalWidth || 1280);
  const natH = Number(browserLiveState.meta?.deviceHeight || imgEl.naturalHeight || 800);
  const scale = Math.min(rect.width / natW, rect.height / natH) || 1;
  return {
    rect, natW, natH, scale,
    offX: (rect.width - natW * scale) / 2,
    offY: (rect.height - natH * scale) / 2,
  };
}

function scheduleBrowserPointerAnimation() {
  if (!browserPointerAnimation) browserPointerAnimation = requestAnimationFrame(renderBrowserPointerOverlay);
}

function renderBrowserPointerOverlay(now = performance.now()) {
  browserPointerAnimation = 0;
  if (S.rightTab !== 'browser' || $('rightPanel')?.hidden || document.hidden) return;
  const minGap = typeof window.__agyGetFrameIntervalMs === 'function' ? window.__agyGetFrameIntervalMs(now) : (1000 / 120);
  if (browserPointerLastFrameAt && (now - browserPointerLastFrameAt) < (minGap - 0.5)) {
    scheduleBrowserPointerAnimation();
    return;
  }
  const viewport = $('rpBody')?.querySelector('.rp-br-live-viewport');
  const img = viewport?.querySelector('.rp-br-live-img');
  const canvas = viewport?.querySelector('.rp-remote-pointer-canvas');
  const cursor = viewport?.querySelector('.rp-remote-cursor');
  const metrics = img ? browserViewportMetrics(img) : null;
  if (!viewport || !canvas || !cursor || !metrics) return;

  const p = browserPointerState;
  const dt = Math.min(80, Math.max(1, now - (browserPointerLastFrameAt || now - 16)));
  browserPointerLastFrameAt = now;
  const ease = 1 - Math.exp(-dt / 42);
  p.drawX += (p.x - p.drawX) * ease;
  p.drawY += (p.y - p.drawY) * ease;
  if (Math.abs(p.x - p.drawX) < 0.08) p.drawX = p.x;
  if (Math.abs(p.y - p.drawY) < 0.08) p.drawY = p.y;
  p.trail = [];

  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  const pixelW = Math.max(1, Math.round(metrics.rect.width * dpr));
  const pixelH = Math.max(1, Math.round(metrics.rect.height * dpr));
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, metrics.rect.width, metrics.rect.height);
  const point = (x, y) => ({
    x: metrics.offX + x * metrics.scale,
    y: metrics.offY + y * metrics.scale,
  });

  p.clicks = p.clicks.filter((click) => now - click.at < 700);
  for (const click of p.clicks) {
    const age = now - click.at;
    const progress = Math.min(1, age / 700);
    const alpha = Math.max(0, 1 - progress);
    const center = point(click.x, click.y);
    ctx.beginPath();
    ctx.arc(center.x, center.y, 5 + progress * 18, 0, Math.PI * 2);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = `rgba(198, 255, 0, ${alpha * 0.85})`;
    ctx.stroke();
  }

  const current = point(p.drawX, p.drawY);
  const idleExpired = !isBrowserTaskActive() && p.lastPerfAt && (now - p.lastPerfAt > 5000);
  cursor.style.transform = `translate3d(${current.x - 4}px, ${current.y - 2}px, 0)`;
  cursor.classList.toggle('is-hidden', !p.visible || img.hidden || Boolean(idleExpired));
  cursor.classList.toggle('is-down', p.down);
  if (p.clicks.length > 0 || Math.abs(p.x - p.drawX) > 0.1 || Math.abs(p.y - p.drawY) > 0.1) {
    scheduleBrowserPointerAnimation();
  }
}

function mapCanvasPointToCdp(imgEl, clientX, clientY) {
  const rect = imgEl.getBoundingClientRect();
  const natW = Number(browserLiveState.meta?.deviceWidth || imgEl.naturalWidth || 1280);
  const natH = Number(browserLiveState.meta?.deviceHeight || imgEl.naturalHeight || 800);
  const scale = Math.min(rect.width / natW, rect.height / natH);
  const drawW = natW * scale;
  const drawH = natH * scale;
  const offX = (rect.width - drawW) / 2;
  const offY = (rect.height - drawH) / 2;
  const x = Math.max(0, Math.min(natW, Math.round((clientX - rect.left - offX) / (scale || 1))));
  const y = Math.max(0, Math.min(natH, Math.round((clientY - rect.top - offY) / (scale || 1))));
  return { x, y };
}

function renderRightBrowserTab(tab, body) {
  body.innerHTML = '';

  const wrap = el('div', 'rp-br-wrap');
  const stage = el('div', 'rp-br-live-stage');

  const viewport = el('div', 'rp-br-live-viewport');
  viewport.tabIndex = 0;
  const dot = el('span', 'rp-br-live-dot');
  viewport.appendChild(dot);

  const liveImg = document.createElement('img');
  liveImg.className = 'rp-br-live-img';
  liveImg.alt = '浏览器实时画面';
  liveImg.hidden = true;
  viewport.appendChild(liveImg);

  const pointerCanvas = document.createElement('canvas');
  pointerCanvas.className = 'rp-remote-pointer-canvas';
  pointerCanvas.setAttribute('aria-hidden', 'true');
  viewport.appendChild(pointerCanvas);
  const remoteCursor = el('div', 'rp-remote-cursor is-hidden');
  remoteCursor.setAttribute('aria-hidden', 'true');
  remoteCursor.innerHTML = '<svg viewBox="0 0 24 24"><path class="rp-remote-cursor-arrow" d="M4.2 2.2 L4.2 18.6 L8.3 14.7 L11.4 21.3 L14.1 20.0 L11.0 13.4 L16.8 13.0 Z"/></svg>';
  viewport.appendChild(remoteCursor);

  stage.appendChild(viewport);

  viewport.addEventListener('click', (e) => {
    viewport.focus();
    if (!browserLiveState.streaming || liveImg.hidden) return;
    const pt = mapCanvasPointToCdp(liveImg, e.clientX, e.clientY);
    api('/api/browser/live/input', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'mouse', type: 'click', x: pt.x, y: pt.y, button: 'left', session: browserLiveSessionKey() }),
    }).catch(() => {});
  });
  viewport.addEventListener('wheel', (e) => {
    if (!browserLiveState.streaming || liveImg.hidden) return;
    e.preventDefault();
    const pt = mapCanvasPointToCdp(liveImg, e.clientX, e.clientY);
    api('/api/browser/live/input', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'wheel', x: pt.x, y: pt.y, deltaX: e.deltaX, deltaY: e.deltaY, session: browserLiveSessionKey() }),
    }).catch(() => {});
  }, { passive: false });
  viewport.addEventListener('keydown', (e) => {
    if (!browserLiveState.streaming || liveImg.hidden) return;
    if (['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      api('/api/browser/live/input', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'key', key: e.key, code: e.code, keyCode: e.keyCode, session: browserLiveSessionKey() }),
      }).catch(() => {});
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      api('/api/browser/live/input', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'text', text: e.key, session: browserLiveSessionKey() }),
      }).catch(() => {});
    }
  });

  stage.style.minHeight = '';
  wrap.appendChild(stage);
  body.appendChild(wrap);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => syncBrowserRemoteViewportSize());
    ro.observe(viewport);
  }
  if (isBrowserTaskActive() || browserLiveState.manualActive) {
    ensureBrowserLiveStream(true);
    syncBrowserRemoteViewportSize();
  }
  updateBrowserLiveDomInPlace();
}

function renderRightGeminiTab(tab, body) {
  const wrap = el('div', 'gemini-web-shell');
  const host = el('div', 'gemini-embed-host');
  host.dataset.agyGeminiEmbedHost = 'true';
  host.dataset.agyGeminiUrl = tab.url || buildGeminiWebUrl();
  host.dataset.agyGeminiEmbedNonce = String(Date.now());
  geminiEmbedHealthy = false;

  const fallback = el('div', 'gemini-embed-fallback');
  fallback.hidden = true;
  fallback.appendChild(el('span', 'gemini-embed-fallback-txt', '页面响应较慢？'));
  const retryEmbedBtn = el('button', 'gemini-embed-action', '重试');
  retryEmbedBtn.type = 'button';
  retryEmbedBtn.addEventListener('click', () => {
    fallback.hidden = true;
    geminiEmbedHealthy = false;
    host.replaceChildren();
    host.dataset.agyGeminiEmbedNonce = String(Date.now());
    armEmbedTimeout();
  });
  const openDirectBtn = el('button', 'gemini-embed-action primary', '新窗口打开');
  openDirectBtn.type = 'button';
  openDirectBtn.addEventListener('click', () => { closeGeminiModal(); openGeminiWebDirect(); });
  fallback.append(retryEmbedBtn, openDirectBtn);
  const armEmbedTimeout = () => {
    if (document.documentElement.dataset.agyGeminiEmbed !== '1') return;
    if (geminiEmbedTimeoutTimer) clearTimeout(geminiEmbedTimeoutTimer);
    geminiEmbedTimeoutTimer = setTimeout(() => {
      geminiEmbedTimeoutTimer = 0;
      if (!geminiEmbedHealthy && fallback && fallback.isConnected) fallback.hidden = false;
    }, 9000);
  };

  wrap.appendChild(host);
  wrap.appendChild(fallback);
  armEmbedTimeout();

  if (document.documentElement.dataset.agyGeminiEmbed !== '1') {
    const setup = el('div', 'gemini-embed-setup');
    setup.appendChild(el('div', 'gemini-embed-setup-title', '启用一次，之后直接在这里使用 Gemini'));
    setup.appendChild(el('div', 'gemini-embed-setup-text', '这是浏览器要求的一次性安装。完成后会复用浏览器里的 Google 登录状态，不需要远程画面或独立浏览器。'));
    const steps = el('ol', 'gemini-embed-steps');
    steps.appendChild(el('li', '', '点击下方“打开扩展安装页”，开启“开发人员模式”。'));
    steps.appendChild(el('li', '', '点击“加载解压缩的扩展”，选择下方显示的 gemini-embed 文件夹。'));
    steps.appendChild(el('li', '', '回到这里点击“重新检测”，Gemini 就会显示在弹窗中。'));
    setup.appendChild(steps);
    const pathBox = el('code', 'gemini-embed-path', '正在读取扩展位置…');
    setup.appendChild(pathBox);
    api('/api/gemini/embed').then((info) => {
      if (info.extensionDir) pathBox.textContent = info.extensionDir;
    }).catch(() => { pathBox.textContent = '项目目录下的 extensions\\gemini-embed'; });
    const actions = el('div', 'gemini-embed-actions');
    const installBtn = el('button', 'gemini-embed-action primary', '1. 打开扩展安装页');
    installBtn.type = 'button';
    installBtn.addEventListener('click', () => {
      api('/api/gemini/embed', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'open-install-page' }) })
        .then(() => toast('扩展安装页已打开，请开启“开发人员模式”'))
        .catch((e) => toast(e.message || '请手动打开浏览器扩展管理页'));
    });
    const folderBtn = el('button', 'gemini-embed-action', '2. 打开扩展文件夹');
    folderBtn.type = 'button';
    folderBtn.addEventListener('click', () => {
      api('/api/gemini/embed', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'open-folder' }) })
        .then(() => toast('已打开扩展文件夹，安装时请选择这个文件夹'))
        .catch((e) => toast(e.message || '打开文件夹失败'));
    });
    const doneBtn = el('button', 'gemini-embed-action', '3. 我装好了，重新检测');
    doneBtn.type = 'button';
    doneBtn.addEventListener('click', () => window.location.reload());
    const directBtn = el('button', 'gemini-embed-action', '直接新窗口打开 Gemini');
    directBtn.type = 'button';
    directBtn.addEventListener('click', () => { closeGeminiModal(); openGeminiWebDirect(); });
    actions.appendChild(installBtn);
    actions.appendChild(folderBtn);
    actions.appendChild(doneBtn);
    actions.appendChild(directBtn);
    setup.appendChild(actions);
    wrap.appendChild(setup);
  }
  body.appendChild(wrap);
}

