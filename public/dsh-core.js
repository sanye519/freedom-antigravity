'use strict';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const S = {
  sid: null,
  es: null,
  models: [],
  modes: [],
  commands: [],
  bases: [],
  base: null,
  effort: null,
  modelId: null,
  modeId: null,
  busy: false,
  ai: null,
  lastAiEl: null,
  thought: null,
  tools: new Map(),
  pendingImages: [],
  pendingFiles: [],
  workMode: null,
  queue: [],
  queuePaused: false,
  waitingOn: { runningSubagents: 0, subagentTitles: [], bgTasks: [] },
  steps: [],
  stepsExpanded: false,
  swarm: null,
  pendingQuote: null,
  goal: null,
  goalDraft: { criteria: '', maxTurns: 100 },
  subagents: new Map(),
  subagentNodes: new Map(),
  subagentGroupEl: null,
  subagentGroupOpen: null,
  activeSubagentId: null,
  bgAgentsPopOpen: false,
  tSend: 0,
  tPromptSent: 0,
  firstAt: 0,
  doneAt: 0,
  doneUsage: null,
  metricTurns: [],
  turnOutline: [],
  _jumpingOutline: false,
  _historyExpanded: false,
  liveTurnMetric: null,
  activeUsageTotals: null,
  slashIndex: 0,
  slashItems: [],
  serverSettings: null,
  gatewayTotals: null,
  quotaData: null,
  health: null,
  agyReady: false,
  agyError: null,
  rightTab: 'launcher',
  rpTabs: [],
  rpActiveId: null,
  browserOps: [],
  browserActiveInTurn: false,
  draftCwd: '',
  currentTitle: '新会话',
};

const KIND_ICON = {
  read: '◫', edit: '✎', write: '✎', execute: '▶', bash: '▶',
  search: '⌕', fetch: '⇣', think: '✻', other: '•',
};

const STATUS_LABEL = {
  pending: '待批准',
  in_progress: '执行中',
  running: '执行中',
  completed: '完成',
  failed: '失败',
  cancelled: '已取消',
};

function fmtCount(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n ?? '-');
  if (v >= 1000000000) {
    const b = v / 1000000000;
    return `${Math.abs(b - Math.round(b)) < 0.05 ? Math.round(b) : b.toFixed(1)}B`;
  }
  if (v >= 1000000) {
    const m = v / 1000000;
    return `${Math.abs(m - Math.round(m)) < 0.05 ? Math.round(m) : m.toFixed(1)}M`;
  }
  if (v >= 1000) {
    const k = v / 1000;
    return Math.abs(k - Math.round(k)) < 0.05 ? `${Math.round(k)}k` : `${k.toFixed(1)}k`;
  }
  return String(v);
}

/* ── view helpers ── */
let toastTimer = null;
function cancelAnimatedClose(el) {
  if (!el) return;
  if (el._closeAnimTimer) {
    clearTimeout(el._closeAnimTimer);
    el._closeAnimTimer = null;
  }
  el.classList.remove('is-closing');
}

function animateOutAndHide(el, ms = 170, onDone) {
  if (!el || el.hidden) return;
  if (el._closeAnimTimer) return;
  el.classList.add('is-closing');
  el._closeAnimTimer = setTimeout(() => {
    el._closeAnimTimer = null;
    el.classList.remove('is-closing');
    el.hidden = true;
    if (typeof onDone === 'function') onDone();
  }, ms);
}

function animateOutAndRemove(el, ms = 155) {
  if (!el || !el.isConnected) return;
  if (el._closeAnimTimer) return;
  el.classList.add('is-closing');
  el._closeAnimTimer = setTimeout(() => {
    el._closeAnimTimer = null;
    el.remove();
  }, ms);
}

window.__agyCancelCloseAnim = cancelAnimatedClose;
window.__agyAnimateOutAndHide = animateOutAndHide;

function toast(msg) {
  const t = $('toast');
  cancelAnimatedClose(t);
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { animateOutAndHide(t, 160); }, 2200);
}

function threadHost() {
  return S._replayHost || $('thread');
}

function initElPinBottom(box) {
  if (!box || box._pinBound) return;
  box._pinBound = true;
  box._pinBottom = true;
  box._lastScrollTop = box.scrollTop;
  box._lastScrollHeight = box.scrollHeight;
  box._lastTouchY = 0;
  box._programmaticScrollAt = 0;

  box.addEventListener('wheel', (e) => {
    box._programmaticScrollAt = 0;
    if (e.deltaY < 0) box._pinBottom = false;
  }, { passive: true });

  box.addEventListener('pointerdown', () => {
    box._programmaticScrollAt = 0;
  }, { passive: true });

  box.addEventListener('touchstart', (e) => {
    box._programmaticScrollAt = 0;
    box._lastTouchY = e.touches?.[0]?.clientY || 0;
  }, { passive: true });

  box.addEventListener('touchmove', (e) => {
    const curY = e.touches?.[0]?.clientY || 0;
    if (curY > box._lastTouchY + 4) box._pinBottom = false;
    box._lastTouchY = curY;
  }, { passive: true });

  box.addEventListener('scroll', () => {
    const curTop = box.scrollTop;
    const curH = box.scrollHeight;
    const cliH = box.clientHeight;
    const dist = curH - curTop - cliH;
    const shrank = curH < (box._lastScrollHeight || 0) - 4;
    const inProgrammaticGrace = (performance.now() - (box._programmaticScrollAt || 0)) < 120;
    if (cliH > 0 && curH > cliH + 2 && curTop < (box._lastScrollTop || 0) - 2 && !shrank && !inProgrammaticGrace) {
      box._pinBottom = false;
    } else if (dist <= 20) {
      box._pinBottom = true;
    }
    box._lastScrollTop = curTop;
    box._lastScrollHeight = curH;
  }, { passive: true });
}

function scrollElBottom(box, force) {
  if (!box) return;
  initElPinBottom(box);
  if (force) {
    box._pinBottom = true;
  } else if (!box._pinBottom) {
    return;
  }
  box._programmaticScrollAt = performance.now();
  box.scrollTop = box.scrollHeight;
  box._lastScrollTop = box.scrollTop;
  box._lastScrollHeight = box.scrollHeight;
}

function scrollBottom(force) {
  if (S._replaying) return;
  scrollElBottom($('scroll'), force);
}

function showThread(on, opts = {}) {
  if ($('chatCol')) $('chatCol').classList.toggle('is-empty', !on);
  $('welcome').classList.toggle('hide', on);
  $('thread').classList.toggle('hide', !on);
  if (!on && $('convToc')) $('convToc').hidden = true;
  if (!on && typeof closeSessionSearch === 'function') closeSessionSearch({ resetQuery: true });
  if ($('new')) $('new').classList.toggle('on', !S.sid && !on);
  if (typeof syncComposerMascotPose === 'function') syncComposerMascotPose(on, opts);
  if (typeof renderBgAgentsBar === 'function') renderBgAgentsBar();
}

function fmtMsgTime(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (d.toDateString() === now.toDateString()) return `${hh}:${mm}`;
  const yest = new Date(now.getTime() - 86400000);
  if (d.toDateString() === yest.toDateString()) return `昨天 ${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function makeIconBtn(icoName, fallback, title, onClick) {
  const b = el('button', 'msg-act-btn');
  b.type = 'button';
  b.title = title;
  if (window.kimiIcon) b.appendChild(window.kimiIcon(icoName));
  else b.textContent = fallback;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick(b);
  });
  return b;
}

async function copyTextSafe(text) {
  const str = String(text ?? '');
  if (!str) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (ok) return true;
  } catch { /* ignore */ }
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

function makeCopyBtn(getText) {
  return makeIconBtn('copy', '⧉', '复制', async (b) => {
    const val = String(typeof getText === 'function' ? getText() : getText || '');
    try { await navigator.clipboard.writeText(val); } catch { /* ignore */ }
    if (window.kimiIcon) {
      b.innerHTML = '';
      b.appendChild(window.kimiIcon('check'));
      b.style.color = 'var(--ok)';
      setTimeout(() => {
        b.innerHTML = '';
        b.appendChild(window.kimiIcon('copy'));
        b.style.color = '';
      }, 1100);
    }
    toast('已复制');
  });
}

function getActiveTabMeta() {
  const curCwd = S.draftCwd || (lastSessions.find((x) => x.id === S.sid)?.cwd) || S.serverSettings?.cwd || '';
  const project = getWorkspaceDisplayName(curCwd) || 'Freedom Antigravity';
  const session = S.currentTitle || '新会话';
  const showProj = UI.tabShowProject !== false;
  const showSess = UI.tabShowSession !== false;
  const parts = UI.tabOrder === 'session-project'
    ? [showSess ? session : '', showProj ? project : '']
    : [showProj ? project : '', showSess ? session : ''];
  const clean = parts.filter(Boolean);
  return {
    project,
    session,
    title: clean.length ? `${clean.join(' · ')} · Freedom Antigravity` : 'Freedom Antigravity',
  };
}

function applyTabTitle() {
  document.title = getActiveTabMeta().title;
}

function setWsName(text, cwd) {
  S.currentTitle = text || '新会话';
  const curCwd = cwd || (lastSessions.find((x) => x.id === S.sid)?.cwd) || S.draftCwd || S.serverSettings?.cwd || '';
  const folder = getWorkspaceDisplayName(curCwd);
  if ($('heroWsName')) $('heroWsName').textContent = folder || '工作区';
  applyTabTitle();
}

const CTX_RING_CIRC = 53.41; // 2 * pi * 8.5

function resolveModelMaxContext(modelId) {
  const id = String(modelId || S.modelId || S.serverSettings?.defaultModel || '');
  const found = (S.models || []).find((m) => m.id === id);
  const isCustom = id.startsWith('custom:') || Boolean(found?.custom);
  const low = id.toLowerCase();
  const isGoogleOfficial = !isCustom && /gemini|orchestrator|hydrogen|neon|argon|carbon/.test(low);
  const exp = Number(found?.maxContextSize || found?.contextLimit || 0);
  if (Number.isFinite(exp) && exp > 0) {
    return isGoogleOfficial ? Math.min(exp, 512000) : exp;
  }
  if (isGoogleOfficial) return 512000;
  if (/k3\.?1|kimi-k3|gpt-4\.1|deepseek-v4/.test(low)) return 1048576;
  if (/gemini/.test(low)) return 1000000;
  if (/kimi|moonshot/.test(low)) return low.includes('128k') ? 128000 : 256000;
  if (/minimax/.test(low)) return 256000;
  if (/deepseek|glm-|gpt-4o|gpt-oss/.test(low)) return 128000;
  if (/claude/.test(low)) return 200000;
  return 200000;
}

function renderCtxRingVisual() {
  const ring = $('ctxRingFill');
  const threshEl = $('ctxRingThresh');
  const btn = $('ctxRingBtn');
  if (btn) btn.removeAttribute('title');
  const curModelId = String(S.modelId || '');
  const modelMax = resolveModelMaxContext(curModelId);
  const isCustom = curModelId.startsWith('custom:');
  const isGoogleOfficial = !isCustom && /gemini|orchestrator|hydrogen|neon|argon|carbon/i.test(curModelId);
  // 只呈现模型真实回报的上下文；流式输出和草稿都是估算，不计入圆环。
  const used = Math.max(0, Number(S.ctxUsage?.used || 0));
  const rawSize = Number(S.ctxUsage?.size || 0);
  const size = isGoogleOfficial ? modelMax : (Math.max(0, rawSize || modelMax) || modelMax);
  const ratio = size > 0 ? Math.max(0, Math.min(1, used / size)) : 0;
  const pctInt = size > 0 ? Math.round((used / size) * 100) : 0;
  if (ring) ring.style.strokeDashoffset = String((CTX_RING_CIRC * (1 - ratio)).toFixed(2));

  const threshTokens = size > 0
    ? (isGoogleOfficial ? Math.min(size, 512000) : Math.round(size * 0.85))
    : 0;
  const threshRatio = size > 0 ? Math.max(0.08, Math.min(0.96, threshTokens / size)) : 0;
  const threshPct = size > 0 ? Math.round((threshTokens / size) * 100) : 0;
  if (threshEl) {
    threshEl.hidden = size <= 0;
    if (size > 0) {
      threshEl.style.strokeDashoffset = String((CTX_RING_CIRC * (1 - threshRatio) + 1.1).toFixed(2));
    }
  }

  if (btn) btn.classList.remove('live');
  const tip = size > 0
    ? `实际上下文 ${fmtCount(used)} / ${fmtCount(size)} tokens (${pctInt}%) · 自动压缩线 ${fmtCount(threshTokens)} (${threshPct}%)`
    : `实际上下文 ${fmtCount(used)} tokens`;
  if (btn) {
    btn.setAttribute('data-tip', tip);
    btn.setAttribute('aria-label', tip);
  }
}

function setCtxUsage(raw) {
  const curModelId = String(S.modelId || '');
  const modelMax = resolveModelMaxContext(curModelId);
  const isGoogleOfficial = !curModelId.startsWith('custom:') && /gemini|orchestrator|hydrogen|neon|argon|carbon/i.test(curModelId);
  const pop = $('ctxPopover');
  if (!raw) {
    S.ctxUsage = null;
    renderCtxRingVisual();
    if (pop && !pop.hidden && typeof loadCtxPopoverData === 'function') {
      loadCtxPopoverData().catch(() => {});
    }
    return;
  }
  const used = Number(raw.used ?? raw.inputTokens ?? 0);
  const reported = Number(raw.size || 0);
  const size = isGoogleOfficial ? modelMax : ((!reported || (reported === 200000 && modelMax !== 200000)) ? modelMax : reported);
  if (!Number.isFinite(used)) return;
  const pctInt = size > 0 ? Math.round((used / size) * 100) : 0;
  S.ctxUsage = { used, size, pct: pctInt };
  renderCtxRingVisual();
  if (pop && !pop.hidden && typeof loadCtxPopoverData === 'function') {
    loadCtxPopoverData().catch(() => {});
  }
}

let ctxPopoverReqSeq = 0;

function closeCtxPopover() {
  const pop = $('ctxPopover');
  const btn = $('ctxRingBtn');
  if (typeof animateOutAndHide === 'function') animateOutAndHide(pop, 150);
  else if (pop) pop.hidden = true;
  if (btn) {
    btn.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
  }
}

function renderCtxPopoverContent(data) {
  const pop = $('ctxPopover');
  if (!pop) return;
  pop.textContent = '';

  const curModelId = String(S.modelId || data?.model || '');
  const localModelMax = resolveModelMaxContext(curModelId);
  const isGoogleOfficial = !curModelId.startsWith('custom:')
    && /gemini|orchestrator|hydrogen|neon|argon|carbon/i.test(curModelId);
  const maxCtx = isGoogleOfficial
    ? localModelMax
    : Number(data?.maxContext || localModelMax || 512000);
  const liveUsed = Number(S.ctxUsage?.used || 0);
  const dataUsed = Number(data?.reportedUsed || data?.totalTokens || 0);
  const used = liveUsed > 0 ? liveUsed : dataUsed;
  const pct = maxCtx > 0 ? Math.min(100, Math.round((used / maxCtx) * 100)) : 0;

  const head = el('div', 'ctx-pop-head');
  const titleRow = el('div', 'ctx-pop-title-row');
  titleRow.appendChild(el('span', 'ctx-pop-title', '上下文成分透视'));

  const compactBtn = el('button', 'ctx-pop-compact-btn', '压缩');
  compactBtn.type = 'button';
  const canCompact = Boolean(S.sid && data?.canCompact && !S.busy);
  compactBtn.disabled = !canCompact;
  compactBtn.title = !S.sid
    ? '当前尚未开始对话'
    : (S.busy ? '生成进行中，稍后可压缩' : (data?.canCompact ? '立即归并早期对话，释放上下文空间' : '当前有效轮次较少，暂无需压缩'));
  compactBtn.addEventListener('click', async () => {
    if (!S.sid || compactBtn.disabled) return;
    compactBtn.disabled = true;
    compactBtn.textContent = '压缩中…';
    try {
      const res = await api(`/api/session/${S.sid}/compact`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ keepTail: 4 }),
      });
      if (res?.compacted) toast('已压缩早期对话，释放了上下文空间');
      else toast(res?.message || '当前历史较短，无需压缩');
      await loadCtxPopoverData();
    } catch (e) {
      toast(e?.message || '压缩失败');
      await loadCtxPopoverData().catch(() => {});
    }
  });
  titleRow.appendChild(compactBtn);
  head.appendChild(titleRow);
  head.appendChild(el('span', 'ctx-pop-metric', `${fmtCount(used)} / ${fmtCount(maxCtx)} (${pct}%)`));
  pop.appendChild(head);

  // Stacked proportional bar
  const bar = el('div', 'ctx-pop-bar');
  const items = Array.isArray(data?.items) ? data.items : [];
  const totalForBar = items.reduce((sum, it) => sum + Math.max(0, Number(it.tokens || 0)), 0);
  if (totalForBar <= 0) {
    bar.appendChild(el('div', 'ctx-pop-seg empty'));
  } else {
    for (const it of items) {
      const tk = Number(it.tokens || 0);
      if (tk <= 0) continue;
      const seg = el('div', `ctx-pop-seg seg-${it.color || 'misc'}`);
      const wPct = Math.max(2, (tk / totalForBar) * 100);
      seg.style.width = `${wPct.toFixed(2)}%`;
      seg.title = `${it.label}: ${fmtCount(tk)} tokens (${it.pctOfUsed ?? 0}%)`;
      bar.appendChild(seg);
    }
  }
  pop.appendChild(bar);

  // Category rows
  const list = el('div', 'ctx-pop-list');
  for (const it of items) {
    const tk = Number(it.tokens || 0);
    if (tk <= 0 && (it.id === 'compaction' || it.id === 'overhead' || it.id === 'attachments')) continue;
    const row = el('div', 'ctx-pop-row');
    const left = el('div', 'ctx-pop-row-left');
    left.appendChild(el('span', `ctx-pop-dot seg-${it.color || 'misc'}`));
    left.appendChild(el('span', 'ctx-pop-label', it.label));
    if (it.detail) left.appendChild(el('span', 'ctx-pop-detail', it.detail));
    const right = el('div', 'ctx-pop-row-right');
    right.appendChild(el('span', 'ctx-pop-tokens', fmtCount(tk)));
    right.appendChild(el('span', 'ctx-pop-pct', `${it.pctOfUsed ?? 0}%`));
    row.append(left, right);
    list.appendChild(row);
  }
  pop.appendChild(list);
  syncCtxPopoverGeometry();
}

let ctxPopoverObserver = null;
let ctxPopoverResizeBound = false;

function syncCtxPopoverGeometry() {
  const pop = $('ctxPopover');
  const modelBtn = $('modelBtn');
  if (!pop || pop.hidden || !modelBtn) return;
  const sendBtn = $('send');
  const stopBtn = $('stop');
  const rightBtn = (sendBtn && !sendBtn.hidden)
    ? sendBtn
    : ((stopBtn && !stopBtn.hidden) ? stopBtn : modelBtn);
  const mRect = modelBtn.getBoundingClientRect();
  const rRect = rightBtn.getBoundingClientRect();
  if (!mRect.width || !rRect.width) return;
  const pad = 12;
  const rawLeft = mRect.left;
  const rawRight = Math.max(mRect.right, rRect.right);
  const targetWidth = Math.max(180, Math.min(rawRight - rawLeft, window.innerWidth - pad * 2));
  const targetLeftViewport = Math.max(pad, Math.min(rawLeft, window.innerWidth - pad - targetWidth));
  const parentEl = pop.offsetParent || pop.parentElement || $('composer');
  const parentRect = parentEl.getBoundingClientRect();
  const relLeft = targetLeftViewport - (parentRect.left + (parentEl.clientLeft || 0));
  pop.style.left = `${relLeft.toFixed(1)}px`;
  pop.style.right = 'auto';
  pop.style.width = `${targetWidth.toFixed(1)}px`;
  pop.style.maxWidth = `${targetWidth.toFixed(1)}px`;
  pop.classList.toggle('is-compact', targetWidth < 280);
}

function ensureCtxPopoverObserver() {
  const crowRight = document.querySelector('#composer .crow-right');
  if (!ctxPopoverObserver && typeof ResizeObserver === 'function' && crowRight) {
    ctxPopoverObserver = new ResizeObserver(() => {
      syncCtxPopoverGeometry();
    });
    ctxPopoverObserver.observe(crowRight);
    const modelBtn = $('modelBtn');
    if (modelBtn) ctxPopoverObserver.observe(modelBtn);
  }
  if (!ctxPopoverResizeBound) {
    ctxPopoverResizeBound = true;
    window.addEventListener('resize', () => {
      syncCtxPopoverGeometry();
    }, { passive: true });
  }
}

async function loadCtxPopoverData() {
  const seq = ++ctxPopoverReqSeq;
  const curCwd = (typeof activeWorkspaceCwd === 'function' ? activeWorkspaceCwd() : '') || S.draftCwd || S.serverSettings?.cwd || '';
  const endpoint = S.sid
    ? `/api/session/${S.sid}/context?model=${encodeURIComponent(S.modelId || '')}`
    : `/api/context/preview?cwd=${encodeURIComponent(curCwd)}&model=${encodeURIComponent(S.modelId || '')}`;
  const data = await api(endpoint);
  if (seq !== ctxPopoverReqSeq) return;
  renderCtxPopoverContent(data);
}

async function openCtxPopover() {
  const pop = $('ctxPopover');
  const btn = $('ctxRingBtn');
  if (!pop || !btn) return;
  if (typeof cancelAnimatedClose === 'function') cancelAnimatedClose(pop);
  if (typeof closeUsagePopover === 'function') closeUsagePopover();
  if (typeof closeAcctPopover === 'function') closeAcctPopover();
  if (S.bgAgentsPopOpen) {
    S.bgAgentsPopOpen = false;
    $('bgAgentsBtn')?.setAttribute('aria-expanded', 'false');
    if (typeof renderBgAgentsBar === 'function') renderBgAgentsBar();
  }
  if (S.stepsExpanded) {
    S.stepsExpanded = false;
    if (typeof renderStepsDock === 'function') renderStepsDock();
  }
  ensureCtxPopoverObserver();
  pop.hidden = false;
  btn.classList.add('open');
  btn.setAttribute('aria-expanded', 'true');
  syncCtxPopoverGeometry();
  requestAnimationFrame(() => syncCtxPopoverGeometry());
  if (!pop.childElementCount) {
    pop.textContent = '';
    pop.appendChild(el('div', 'ctx-pop-loading', '正在统计上下文成分…'));
    syncCtxPopoverGeometry();
  }
  try {
    await loadCtxPopoverData();
  } catch (e) {
    if (!pop.hidden) {
      pop.textContent = '';
      pop.appendChild(el('div', 'ctx-pop-loading', e?.message || '上下文统计加载失败'));
    }
  }
}

function toggleCtxPopover() {
  const pop = $('ctxPopover');
  if (!pop || pop.hidden || pop.classList.contains('is-closing')) openCtxPopover();
  else closeCtxPopover();
}

/* ── preferences & environment behaviors ── */
const UI_KEY = 'agy.ui.v1';
const DEF_KEY = 'agy.defaults.v1';
const SC_KEY = 'agy.shortcuts.v1';
const ACCOUNT_NAME = '用户';

const DEFAULT_COMPOSER_BAR_FIELDS = {
  steps: true,
  turns: true,
  ttft: true,
  tps: true,
  subagents: true,
  quota: true,
};

const UI = {
  theme: 'dark',
  lang: 'zh-CN',
  fontScale: 'medium',
  uiFont: 'system',
  chatFont: 'system',
  codeFont: 'system',
  tabShowProject: true,
  tabShowSession: true,
  tabOrder: 'project-session',
  sidebarWidth: 257,
  sidebarAutoHide: true,
  pinnedHeight: null,
  notify: false,
  notifySound: true,
  uiSounds: true,
  sendKey: 'enter',
  steerOnSend: false,
  pasteImageAutoMention: true,
  turnFolding: false,
  activityRunFolding: false,
  autoFoldProcess: true,
  translateThinking: true,
  translateEngine: 'hunyuan',
  showLeftMascot: false,
  showComposerMascot: true,
  floatingComposer: true,
  composerTransparency: 0.58,
  composerBarFields: { ...DEFAULT_COMPOSER_BAR_FIELDS },
};
const DEF = { base: 'gemini-4-hydrogen', effort: 'high', modeId: 'auto' };

const FONT_STACKS = {
  ui: {
    system: '"Geist", "Noto Sans SC", system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    native: 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    pingfang: '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    noto: '"Inter", "Noto Sans SC", system-ui, sans-serif',
    serif: 'Georgia, "Songti SC", "SimSun", serif',
  },
  chat: {
    system: '"Geist", "Noto Sans SC", system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    native: 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    pingfang: '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    noto: '"Inter", "Noto Sans SC", system-ui, sans-serif',
    serif: 'Georgia, "Noto Serif SC", "Songti SC", serif',
  },
  code: {
    system: '"JetBrains Mono", ui-monospace, "Cascadia Mono", Consolas, monospace',
    native: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
    cascadia: '"Cascadia Code", "Cascadia Mono", ui-monospace, monospace',
    jetbrains: '"JetBrains Mono", ui-monospace, Consolas, monospace',
    fira: '"Fira Code", ui-monospace, Consolas, monospace',
    consolas: 'Consolas, ui-monospace, monospace',
  },
};

function readJson(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return {};
}

const SIDEBAR_DEFAULT_W = 256;
const SIDEBAR_MIN_W = Math.round(SIDEBAR_DEFAULT_W / 3);
const SIDEBAR_MAX_W = 480;

function clampSidebarWidth(w) {
  return Math.max(SIDEBAR_MIN_W, Math.min(SIDEBAR_MAX_W, Math.round(Number(w) || SIDEBAR_DEFAULT_W)));
}

function applySidebarWidth(w) {
  const num = clampSidebarWidth(w);
  document.documentElement.style.setProperty('--side-w', num + 'px');
  const side = $('side');
  if (side) {
    side.classList.toggle('is-narrow', num < 170);
    side.classList.toggle('is-ultra-narrow', num < 125);
  }
}

function applySidebarAutoHide() {
  const app = $('app');
  if (!app) return;
  app.dataset.sidebarAutohide = UI.sidebarAutoHide === false ? '0' : '1';
  const mobileNow = typeof isMobile === 'function'
    ? isMobile()
    : Boolean(window.matchMedia && window.matchMedia('(max-width: 860px)').matches);
  if (mobileNow) return;
  if (typeof clearSidePeekImmediate === 'function') clearSidePeekImmediate();
  app.classList.remove('side-peek', 'side-peek-closing', 'side-closing', 'side-opening');
  if (UI.sidebarAutoHide === false) {
    app.classList.remove('collapsed');
    applySidebarWidth(UI.sidebarWidth);
    if (typeof applyPinnedHeight === 'function') applyPinnedHeight(UI.pinnedHeight);
    if (typeof restoreSidebarScroll === 'function') restoreSidebarScroll();
  } else {
    app.classList.add('collapsed');
  }
}

$('topbarSideBtn')?.addEventListener('click', (e) => {
  const mobileNow = typeof isMobile === 'function'
    ? isMobile()
    : Boolean(window.matchMedia && window.matchMedia('(max-width: 860px)').matches);
  if (mobileNow) return;
  const app = $('app');
  if (app && UI.sidebarAutoHide === false && app.classList.contains('collapsed') && typeof toggleSidebar === 'function') {
    e.preventDefault();
    e.stopImmediatePropagation();
    toggleSidebar();
  }
});

function getComposerBarFieldEnabled(key) {
  if (!key) return true;
  const map = UI.composerBarFields;
  if (!map || typeof map !== 'object') return DEFAULT_COMPOSER_BAR_FIELDS[key] !== false;
  return map[key] !== false;
}

/* ── 输入框上方信息栏：代码级扩展接口（仅供开发者在代码中接入，不在设置界面展示） ──
 *
 * 接入示例：
 *   const dispose = window.AgyComposerBar.registerField({
 *     id: 'git-branch',            // 必填，唯一字段 ID
 *     order: 60,                   // 排序权重，默认 50（越小越靠左）
 *     visible: true,               // 可选 boolean 或 (ctx) => boolean，返回 false 时隐藏
 *     title: '当前 Git 分支',      // 可选 tooltip，支持 string 或 (ctx) => string
 *     className: 'branch-pill',    // 可选附加 className
 *     getText: (ctx) => ctx.hasConversation ? 'main' : '', // 返回纯文本；返回 null/空字符串时隐藏
 *     // 或提供 render: (ctx) => Node | string | null
 *     onClick: (ctx, ev) => { console.log('clicked', ctx.S.sid); }, // 提供后渲染为 <button>，否则为 <span>
 *   });
 *   window.AgyComposerBar.updateField('git-branch', { title: '切换分支' });
 *   window.AgyComposerBar.refresh();
 *   dispose(); // 或 window.AgyComposerBar.unregisterField('git-branch');
 */
const composerBarCustomFields = new Map();

function triggerComposerBarRefresh() {
  if (typeof renderComposerBarCustomFields === 'function') renderComposerBarCustomFields();
  if (typeof syncStatusPillsBarVisibility === 'function') syncStatusPillsBarVisibility();
}

window.AgyComposerBar = {
  registerField(def) {
    if (!def || typeof def !== 'object') {
      throw new Error('AgyComposerBar.registerField requires a field definition object');
    }
    const id = String(def.id || '').trim();
    if (!id) {
      throw new Error('AgyComposerBar.registerField requires a non-empty string id');
    }
    const entry = {
      id,
      order: Number.isFinite(Number(def.order)) ? Number(def.order) : 50,
      visible: def.visible === undefined ? true : def.visible,
      title: def.title ?? '',
      className: String(def.className || '').trim(),
      render: typeof def.render === 'function' ? def.render : null,
      getText: typeof def.getText === 'function' ? def.getText : null,
      onClick: typeof def.onClick === 'function' ? def.onClick : null,
    };
    composerBarCustomFields.set(id, entry);
    triggerComposerBarRefresh();
    return () => {
      if (composerBarCustomFields.get(id) === entry) {
        composerBarCustomFields.delete(id);
        triggerComposerBarRefresh();
      }
    };
  },
  unregisterField(id) {
    const key = String(id || '').trim();
    if (!key || !composerBarCustomFields.has(key)) return false;
    composerBarCustomFields.delete(key);
    triggerComposerBarRefresh();
    return true;
  },
  updateField(id, patch) {
    const key = String(id || '').trim();
    const cur = composerBarCustomFields.get(key);
    if (!cur || !patch || typeof patch !== 'object') return false;
    if (patch.order !== undefined && Number.isFinite(Number(patch.order))) cur.order = Number(patch.order);
    if (patch.visible !== undefined) cur.visible = patch.visible;
    if (patch.title !== undefined) cur.title = patch.title;
    if (patch.className !== undefined) cur.className = String(patch.className || '').trim();
    if (patch.render !== undefined) cur.render = typeof patch.render === 'function' ? patch.render : null;
    if (patch.getText !== undefined) cur.getText = typeof patch.getText === 'function' ? patch.getText : null;
    if (patch.onClick !== undefined) cur.onClick = typeof patch.onClick === 'function' ? patch.onClick : null;
    triggerComposerBarRefresh();
    return true;
  },
  listFields() {
    return [...composerBarCustomFields.values()]
      .sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id))
      .map((f) => Object.freeze({ ...f }));
  },
  refresh() {
    triggerComposerBarRefresh();
  },
};

function getDefaultRightPanelW() {
  return Math.max(280, Math.round(window.innerWidth / 3));
}

function getRightPanelMinW() {
  return Math.max(120, Math.round(getDefaultRightPanelW() / 3));
}

function getRightPanelMaxW() {
  return Math.max(320, Math.round(window.innerWidth * 0.6));
}

function applyRightWidth(w) {
  const maxW = getRightPanelMaxW();
  const minW = getRightPanelMinW();
  const num = Math.max(minW, Math.min(maxW, Math.round(Number(w) || getDefaultRightPanelW())));
  document.documentElement.style.setProperty('--right-w', num + 'px');
  const panel = $('rightPanel');
  if (panel) panel.classList.toggle('is-narrow', num < 240);
}

function getPinnedListHeightBounds() {
  const side = $('side');
  const measuredH = side ? side.getBoundingClientRect().height : 0;
  const sideH = measuredH > 0 ? measuredH : Math.max(0, window.innerHeight - 16);
  const minH = 44;
  // Reserve room for brand, section labels, splitter, minimum workspace list, and account footer.
  const maxH = Math.max(88, Math.round(sideH - 220));
  return { minH, maxH };
}

function applyPinnedHeight(h) {
  const list = $('pinnedList');
  if (!list) return;
  const num = Number(h);
  if (!Number.isFinite(num) || num <= 0) {
    list.classList.remove('is-custom-height');
    list.style.removeProperty('--pinned-h');
    return;
  }
  const { minH, maxH } = getPinnedListHeightBounds();
  const clamped = Math.max(minH, Math.min(maxH, Math.round(num)));
  list.style.setProperty('--pinned-h', clamped + 'px');
  list.classList.add('is-custom-height');
}

function applyFonts() {
  const root = document.documentElement.style;
  root.setProperty('--font-ui', FONT_STACKS.ui[UI.uiFont] || FONT_STACKS.ui.system);
  root.setProperty('--font-chat', FONT_STACKS.chat[UI.chatFont] || FONT_STACKS.chat.system);
  root.setProperty('--font-mono', FONT_STACKS.code[UI.codeFont] || FONT_STACKS.code.system);
}

function normalizeComposerTransparency(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0.58;
  return Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;
}

function applyComposerTransparency() {
  const t = normalizeComposerTransparency(UI.composerTransparency);
  UI.composerTransparency = t;
  const lightAlpha = Number(Math.max(0, Math.min(1, 1 - t)).toFixed(3));
  const darkAlpha = t >= 1 ? 0 : Number(Math.min(1, Math.max(0, (1 - t) * 1.0476)).toFixed(3));
  const blurPx = Number((Math.max(0, 1 - t) * 9.52).toFixed(2));
  const root = document.documentElement.style;
  root.setProperty('--composer-bg-alpha', String(lightAlpha));
  root.setProperty('--composer-bg-alpha-dark', String(darkAlpha));
  root.setProperty('--composer-blur', `${blurPx}px`);
}

function adjustComposerTransparency(delta) {
  const cur = normalizeComposerTransparency(UI.composerTransparency);
  const next = Math.round(Math.min(1, Math.max(0, cur + Number(delta || 0))) * 100) / 100;
  UI.composerTransparency = next;
  saveUI();
  applyComposerTransparency();
  return next;
}

function loadPrefs() {
  Object.assign(UI, readJson(UI_KEY));
  if (UI.theme !== 'dark' && UI.theme !== 'light') UI.theme = 'dark';
  const savedBarFields = UI.composerBarFields && typeof UI.composerBarFields === 'object' ? UI.composerBarFields : {};
  UI.composerBarFields = { ...DEFAULT_COMPOSER_BAR_FIELDS };
  for (const k of Object.keys(DEFAULT_COMPOSER_BAR_FIELDS)) {
    if (typeof savedBarFields[k] === 'boolean') UI.composerBarFields[k] = savedBarFields[k];
  }
  Object.assign(DEF, readJson(DEF_KEY));
  applyTheme();
  applyMascots();
  applyFloatingComposer();
  applyComposerTransparency();
  applyFontScale();
  applyFonts();
  applySidebarWidth(UI.sidebarWidth);
  applyPinnedHeight(UI.pinnedHeight);
  applySidebarAutoHide();
  const oneThirdW = getDefaultRightPanelW();
  if (!UI.rightWidth || UI.rightWidthVer !== 2) {
    UI.rightWidth = oneThirdW;
    UI.rightWidthVer = 2;
    saveUI();
  }
  applyRightWidth(UI.rightWidth);
  applyLanguage();
  applyTabTitle();
}

function saveUI() { try { localStorage.setItem(UI_KEY, JSON.stringify(UI)); } catch { /* ignore */ } }
function saveDEF() { try { localStorage.setItem(DEF_KEY, JSON.stringify(DEF)); } catch { /* ignore */ } }

function syncGeminiTheme() {
  const theme = UI.theme === 'dark' ? 'dark' : 'light';
  const frame = document.querySelector('#geminiModal iframe');
  if (frame?.contentWindow) {
    try {
      frame.contentWindow.postMessage({
        source: 'agy-gemini-embed',
        action: 'theme',
        theme,
      }, 'https://gemini.google.com');
    } catch { /* cross-origin delivery is handled by the extension */ }
  }
}

function applyTheme() {
  const dark = UI.theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#121212' : '#ffffff';
  syncGeminiTheme();
  document.dispatchEvent(new Event('hub:mode'));
}

function toggleThemeDirect() {
  UI.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  saveUI();
  applyTheme();
  if (settingsCtrl) settingsCtrl.refreshIfOpen('general');
}
window.__agyToggleThemeDirect = toggleThemeDirect;

const hiddenComposerScopes = new Set();
let composerAnimTimer = null;
let composerMascotFlip = null;
function currentComposerScope() {
  return S.sid || '__new__';
}
function isCurrentComposerHidden() {
  return hiddenComposerScopes.has(currentComposerScope());
}
function clearComposerAnimTimers() {
  if (composerAnimTimer) { clearTimeout(composerAnimTimer); composerAnimTimer = null; }
  if (composerMascotFlip) { try { composerMascotFlip.cancel(); } catch { /* ignore */ } composerMascotFlip = null; }
}
function syncComposerHiddenState() {
  clearComposerAnimTimers();
  const hidden = isCurrentComposerHidden();
  const stage = $('composerStage');
  const col = $('chatCol');
  const mascot = $('composerMascot');
  if (stage) {
    stage.classList.remove('composer-anim-hiding', 'composer-anim-showing');
    stage.classList.toggle('composer-hidden', hidden);
  }
  if (col) col.classList.toggle('composer-hidden', hidden);
  if (mascot) {
    mascot.title = hidden ? '点击恢复当前会话输入框' : '点击隐藏当前会话输入框';
    mascot.setAttribute('aria-pressed', hidden ? 'true' : 'false');
  }
}
function playMascotFlip(mascot, beforeRect) {
  if (!mascot || !beforeRect || !beforeRect.width || typeof mascot.animate !== 'function') return;
  const afterRect = mascot.getBoundingClientRect();
  if (!afterRect.width) return;
  const dx = (beforeRect.left + beforeRect.width / 2) - (afterRect.left + afterRect.width / 2);
  const dy = (beforeRect.top + beforeRect.height / 2) - (afterRect.top + afterRect.height / 2);
  const scale = Math.max(0.45, Math.min(2.2, beforeRect.width / afterRect.width));
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(scale - 1) < 0.05) return;
  composerMascotFlip = mascot.animate(
    [
      { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${scale.toFixed(3)})` },
      { transform: 'translate(0px, 0px) scale(1)' },
    ],
    { duration: 340, easing: 'cubic-bezier(.22, 1.18, .36, 1)' },
  );
  composerMascotFlip.onfinish = () => { composerMascotFlip = null; };
}
function toggleComposerHidden() {
  const key = currentComposerScope();
  const nextHidden = !hiddenComposerScopes.has(key);
  if (nextHidden) hiddenComposerScopes.add(key);
  else hiddenComposerScopes.delete(key);

  const stage = $('composerStage');
  const col = $('chatCol');
  const mascot = $('composerMascot');
  if (!stage || !col) {
    syncComposerHiddenState();
    return nextHidden;
  }

  clearComposerAnimTimers();
  const mascotVisible = UI.showComposerMascot !== false && mascot && mascot.offsetParent !== null;
  const beforeRect = mascotVisible ? mascot.getBoundingClientRect() : null;

  if (mascot) {
    mascot.title = nextHidden ? '点击恢复当前会话输入框' : '点击隐藏当前会话输入框';
    mascot.setAttribute('aria-pressed', nextHidden ? 'true' : 'false');
  }

  if (nextHidden) {
    closeUsagePopover();
    if (S.bgAgentsPopOpen) {
      S.bgAgentsPopOpen = false;
      $('bgAgentsBtn')?.setAttribute('aria-expanded', 'false');
      renderBgAgentsBar();
    }
    if (S.stepsExpanded) {
      S.stepsExpanded = false;
      renderStepsDock();
    }
    stage.classList.remove('composer-hidden', 'composer-anim-showing');
    stage.classList.add('composer-anim-hiding');
    col.classList.add('composer-hidden');
    if ($('input') && (document.activeElement === $('input') || $('input').contains(document.activeElement))) {
      $('input').blur();
    }
    playMascotFlip(mascot, beforeRect);
    composerAnimTimer = setTimeout(() => {
      composerAnimTimer = null;
      stage.classList.remove('composer-anim-hiding');
      if (isCurrentComposerHidden()) stage.classList.add('composer-hidden');
    }, 260);
    if (UI.showComposerMascot === false) {
      toast(`已隐藏输入框，按 ${shortcuts.toggleComposer || 'Shift+R'} 恢复`);
    }
  } else {
    stage.classList.remove('composer-hidden', 'composer-anim-hiding');
    stage.classList.add('composer-anim-showing');
    col.classList.remove('composer-hidden');
    void stage.offsetWidth;
    playMascotFlip(mascot, beforeRect);
    requestAnimationFrame(() => {
      stage.classList.remove('composer-anim-showing');
    });
    if ($('input')) requestAnimationFrame(() => $('input')?.focus());
  }
  return nextHidden;
}

function applyMascots() {
  const hideLeft = UI.showLeftMascot === false;
  const hideComp = UI.showComposerMascot === false;
  document.documentElement.dataset.hideLeftMascot = hideLeft ? '1' : '0';
  document.documentElement.dataset.hideComposerMascot = hideComp ? '1' : '0';
  if (hideComp) hiddenComposerScopes.clear();
  syncComposerHiddenState();
}

function applyFloatingComposer() {
  const floating = UI.floatingComposer !== false;
  document.documentElement.dataset.floatingComposer = floating ? '1' : '0';
}

function applyFontScale() {
  document.documentElement.dataset.fontScale = UI.fontScale || 'medium';
}

function applyLanguage() {
  const dict = (window.DSH_I18N && window.DSH_I18N['zh-CN']) || {};
  if ($('new')) $('new').title = dict.newSession || '新建会话';
  if ($('pinnedLabel')) $('pinnedLabel').textContent = dict.pinned || '置顶';
  if ($('wsLabel')) $('wsLabel').textContent = dict.workspace || '工作区';
  if ($('projAddBtn')) $('projAddBtn').title = '打开或添加本地项目';
  if ($('attachBtn')) $('attachBtn').title = '添加';
  if ($('modelBtn')) $('modelBtn').title = '模型与思考强度';
  if ($('input')) {
    initComposerEditor($('input'));
    $('input').placeholder = dict.inputPlaceholder || '';
  }
  if ($('stop')) $('stop').title = dict.stop || '停止';
}

function playNotifySound(force) {
  if (!force && !UI.notifySound) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ac = new AudioCtx();
    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.12);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.3);
    setTimeout(() => { try { ac.close(); } catch { /* ignore */ } }, 400);
  } catch { /* ignore */ }
}

let uiAudioCtx = null;
let lastUiSoundAt = 0;

function ensureUiAudioCtx() {
  if (uiAudioCtx) {
    if (uiAudioCtx.state === 'suspended') {
      try { uiAudioCtx.resume(); } catch { /* ignore */ }
    }
    return uiAudioCtx;
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  uiAudioCtx = new AudioCtx();
  return uiAudioCtx;
}

function playUiSound(kind = 'click') {
  if (UI.uiSounds === false) return;
  const perfNow = performance.now();
  const minGap = kind === 'send' ? 35 : 28;
  if (perfNow - lastUiSoundAt < minGap && kind !== 'send') return;
  lastUiSoundAt = perfNow;
  try {
    const ac = ensureUiAudioCtx();
    if (!ac) return;
    const now = ac.currentTime;
    const playTone = (freqStart, freqEnd, dur, gainPeak, type = 'sine', offset = 0) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      const t0 = now + offset;
      osc.frequency.setValueAtTime(freqStart, t0);
      if (freqEnd && freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(freqEnd, t0 + dur);
      }
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.01);
    };
    if (kind === 'switchOn') {
      playTone(540, 860, 0.048, 0.045, 'sine', 0);
    } else if (kind === 'switchOff') {
      playTone(640, 390, 0.048, 0.04, 'sine', 0);
    } else if (kind === 'shortcut') {
      playTone(1120, 1420, 0.032, 0.032, 'triangle', 0);
    } else if (kind === 'send') {
      playTone(587, 740, 0.045, 0.05, 'sine', 0);
      playTone(880, 988, 0.065, 0.045, 'sine', 0.035);
    } else {
      playTone(900, 440, 0.022, 0.032, 'sine', 0);
    }
  } catch { /* ignore */ }
}
window.__agyPlayUiSound = playUiSound;

document.addEventListener('click', (e) => {
  if (e.button && e.button !== 0) return;
  const target = e.target;
  if (!target || typeof target.closest !== 'function') return;
  if (target.closest('#send, .rp-sc-send-btn')) return;
  const sw = target.closest('.sw, [role="switch"]');
  if (sw) {
    if (sw.disabled || sw.getAttribute('aria-disabled') === 'true') return;
    const prevOn = sw.classList.contains('on') || sw.getAttribute('aria-pressed') === 'true' || sw.getAttribute('aria-checked') === 'true';
    playUiSound(!prevOn ? 'switchOn' : 'switchOff');
    return;
  }
  const chk = target.closest('input[type="checkbox"], input[type="radio"]');
  if (chk && !chk.disabled) {
    playUiSound(chk.checked ? 'switchOn' : 'switchOff');
    return;
  }
  const clickable = target.closest('button, [role="button"], .rp-tab-pill, .session, .pin-card, .amb-opt, .seg button, .kmenu-row, .composer-mascot, .brand-gemini, .proj-hd');
  if (!clickable) return;
  if (clickable.disabled || clickable.getAttribute('aria-disabled') === 'true') return;
  if (clickable.textContent?.trim() === '试听' && clickable.closest('#setBody')) return;
  playUiSound('click');
}, true);

function sendSystemNotify(title, body, force) {
  playNotifySound(false);
  if ((force || (UI.notify && document.hidden)) && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification(title, { body, icon: '/assets/icon-192.png?v=3' }); } catch { /* ignore */ }
  }
}

function accountDisplay() {
  const acc = (S.serverSettings && S.serverSettings.account) || {};
  const loggedOut = Boolean(acc.loggedOut);
  const rawPlan = acc.plan || '';
  return {
    name: acc.name || ACCOUNT_NAME,
    email: loggedOut ? '' : (acc.email || acc.detectedEmail || ''),
    plan: loggedOut ? '未登录' : (rawPlan || 'Google AI'),
    avatar: acc.avatar || '',
    planUrl: acc.planUrl || 'https://one.google.com/about/google-ai-plans/',
    loggedOut,
  };
}

function openAccountPlanPage() {
  const acc = accountDisplay();
  let target = acc.planUrl || 'https://one.google.com/about/google-ai-plans/';
  if (!/^https?:\/\//i.test(target)) target = 'https://one.google.com/about/google-ai-plans/';
  if (acc.email && !/[?&]authuser=/i.test(target)) {
    target += (target.includes('?') ? '&' : '?') + 'authuser=' + encodeURIComponent(acc.email);
  }
  window.open(target, '_blank', 'noopener,noreferrer');
}

function formatPlanBadgeName(rawPlan) {
  const s = String(rawPlan || '').trim();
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

function compressAvatarImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('无法解析该图片格式'));
      img.onload = () => {
        const size = 128;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx2d = canvas.getContext('2d');
        const minSide = Math.min(img.width, img.height);
        const sx = Math.floor((img.width - minSide) / 2);
        const sy = Math.floor((img.height - minSide) / 2);
        ctx2d.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL('image/webp', 0.86));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function renderAvatarEl(avaEl, avatarUrl, name) {
  if (!avaEl) return;
  const initial = String(name || '用').trim().slice(0, 1) || '用';
  avaEl.innerHTML = '';
  avaEl.textContent = initial;
  const src = String(avatarUrl || '').trim();
  if (!src) return;
  const img = document.createElement('img');
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.style.opacity = '0';
  img.addEventListener('load', () => { img.style.opacity = '1'; });
  img.addEventListener('error', () => { img.remove(); });
  img.src = src;
  if (img.complete && img.naturalWidth > 0) img.style.opacity = '1';
  avaEl.appendChild(img);
}

const ACCOUNT_SNAPSHOT_KEY = 'agy.accountSnapshot.v1';

function saveAccountSnapshot(acc) {
  if (!acc || typeof acc !== 'object') return;
  try {
    localStorage.setItem(ACCOUNT_SNAPSHOT_KEY, JSON.stringify({
      name: acc.name || '',
      plan: acc.plan || '',
      email: acc.email || acc.detectedEmail || '',
      avatar: acc.avatar || '',
      planUrl: acc.planUrl || '',
      loggedOut: Boolean(acc.loggedOut),
    }));
  } catch {
    try {
      localStorage.setItem(ACCOUNT_SNAPSHOT_KEY, JSON.stringify({
        name: acc.name || '',
        plan: acc.plan || '',
        email: acc.email || acc.detectedEmail || '',
        avatar: '',
        planUrl: acc.planUrl || '',
        loggedOut: Boolean(acc.loggedOut),
      }));
    } catch { /* ignore */ }
  }
}

function paintAccount() {
  if (S.serverSettings?.account) saveAccountSnapshot(S.serverSettings.account);
  const acc = accountDisplay();
  renderAvatarEl($('ava'), acc.avatar, acc.name);
  const planBadge = acc.loggedOut ? '未登录' : formatPlanBadgeName(acc.plan);
  $('acctName').textContent = acc.loggedOut ? '未登录 (点击登录)' : acc.name;
  $('acctName').title = acc.loggedOut ? '点击登录谷歌反重力 CLI 账号' : acc.name;
  $('acctPlan').textContent = planBadge;
  if ($('acctPlanBtn')) {
    $('acctPlanBtn').title = acc.loggedOut
      ? '未登录反重力 CLI · 点击立即登录谷歌反重力账号'
      : (acc.email
          ? `${acc.email} (${planBadge}) · 点击升级或查看 Google AI 套餐页面`
          : `${planBadge} · 点击升级或查看 Google AI / Antigravity 套餐页面`);
  }
  if ($('acctPopover') && !$('acctPopover').hidden) {
    renderAcctPopover();
  }
}


/* ── model / effort / mode pickers ── */
const EFFORT_ORDER = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_LABEL = { off: '关闭', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max' };

function splitModel(m) {
  const baseTitle = m.displayName && m.custom
    ? String(m.displayName)
    : String(m.name || m.id || '');
  for (const e of EFFORT_ORDER) {
    if (m.id.endsWith('-' + e)) {
      return {
        base: m.id.slice(0, -(e.length + 1)),
        name: baseTitle.replace(/\s*\([^)]*\)\s*$/, ''),
        effort: e,
        id: m.id,
      };
    }
  }
  return { base: m.id, name: baseTitle, effort: null, id: m.id };
}

function fmtCtxShort(tokens) {
  const n = Number(tokens || 0);
  if (!n) return '';
  if (n >= 1000000) {
    const m = n / 1000000;
    return (Math.abs(m - Math.round(m)) < 0.05 ? Math.round(m) : m.toFixed(1)) + 'M ctx';
  }
  if (n >= 1000) return Math.round(n / 1000) + 'k ctx';
  return n + ' ctx';
}

function modelCapabilities(group) {
  const caps = [];
  const hasThinking = (group.efforts || []).some((e) => Boolean(e.effort && e.effort !== 'off'));
  if (hasThinking) caps.push('思考');
  if (!group.custom || group.protocol === 'openai') caps.push('图片输入');
  if (!group.custom) caps.push('工具调用');
  return caps;
}

function modelMetaSummary(group) {
  const parts = [group.providerName || 'Antigravity'];
  const ctx = fmtCtxShort(group.maxContextSize || resolveModelMaxContext(group.efforts?.[0]?.id || group.base));
  if (ctx) parts.push(ctx);
  parts.push(...modelCapabilities(group));
  return parts.join(' · ');
}

function toggleStarredModel(baseKey, onDone) {
  const cur = new Set((S.serverSettings && S.serverSettings.starredModels) || []);
  if (cur.has(baseKey)) cur.delete(baseKey);
  else cur.add(baseKey);
  const next = [...cur];
  if (S.serverSettings) S.serverSettings.starredModels = next;
  rebuildModelGroups();
  if (onDone) onDone();
  api('/api/settings', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ starredModels: next }),
  }).catch(() => {});
}

let openMenu = null;
let openSubMenu = null;
let subCloseTimer = null;

function closeSubMenu() {
  if (subCloseTimer) { clearTimeout(subCloseTimer); subCloseTimer = null; }
  if (openSubMenu) {
    openSubMenu.remove();
    openSubMenu = null;
  }
  if (openMenu) {
    openMenu.querySelectorAll('.sub-open').forEach((n) => n.classList.remove('sub-open'));
  }
}

function closeMenu() {
  closeSubMenu();
  if (!openMenu) return;
  const closing = openMenu;
  openMenu = null;
  document.removeEventListener('mousedown', onOutside, true);
  animateOutAndRemove(closing, 150);
}

function onOutside(e) {
  if (!openMenu) return;
  if (openMenu.contains(e.target)) return;
  if (openSubMenu && openSubMenu.contains(e.target)) return;
  if (openMenu.__btn && openMenu.__btn.contains(e.target)) return;
  closeMenu();
}

function openPicker(btn, items, current, onPick) {
  const same = openMenu && openMenu.__btn === btn;
  closeMenu();
  if (same) return;
  const menu = el('div', 'menu');
  menu.__btn = btn;

  const showSub = (rowEl, it) => {
    closeSubMenu();
    if (!Array.isArray(it.subItems) || !it.subItems.length) return;
    rowEl.classList.add('sub-open');
    const sub = el('div', 'menu menu-sub');
    if (it.subTitle) sub.appendChild(el('div', 'menu-sub-title', it.subTitle));
    for (const si of it.subItems) {
      const sb = el('button', 'mi' + (si.active ? ' on' : ''));
      sb.type = 'button';
      sb.appendChild(el('span', 'mi-lbl', si.label));
      if (si.active) {
        const chk = window.kimiIcon ? window.kimiIcon('check') : el('span', null, '✓');
        chk.classList.add('mi-chk');
        sb.appendChild(chk);
      }
      sb.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeMenu();
        onPick(it.value, it, si);
      });
      sub.appendChild(sb);
    }
    sub.addEventListener('mouseenter', () => {
      if (subCloseTimer) { clearTimeout(subCloseTimer); subCloseTimer = null; }
    });
    sub.addEventListener('mouseleave', () => {
      subCloseTimer = setTimeout(closeSubMenu, 160);
    });
    document.body.appendChild(sub);
    const mr = menu.getBoundingClientRect();
    const rr = rowEl.getBoundingClientRect();
    const sw = sub.offsetWidth;
    const sh = sub.offsetHeight;
    const rightLeft = mr.right + 6;
    const leftSide = mr.left - sw - 6;
    sub.style.left = (rightLeft + sw <= window.innerWidth - 8 ? rightLeft : Math.max(8, leftSide)) + 'px';
    sub.style.top = Math.max(8, Math.min(rr.top - 4, window.innerHeight - sh - 8)) + 'px';
    openSubMenu = sub;
  };

  for (const it of items) {
    const hasSub = Array.isArray(it.subItems) && it.subItems.length > 0;
    const active = it.value === current;
    const b = el('button', 'mi' + (active ? ' on' : ''));
    b.type = 'button';
    if (it.vendorModel && window.vendorIconEl) {
      b.appendChild(window.vendorIconEl(it.vendorModel, 'mi-vico'));
    } else if (it.icon && window.kimiIcon) {
      b.appendChild(window.kimiIcon(it.icon, 'mi-vico'));
    }
    b.appendChild(el('span', 'mi-lbl', it.label));
    if (it.hint && !hasSub) b.appendChild(el('span', 'mh', it.hint));
    if (active && !hasSub) {
      const chk = window.kimiIcon ? window.kimiIcon('check') : el('span', null, '✓');
      chk.classList.add('mi-chk');
      b.appendChild(chk);
    }
    if (hasSub) {
      const chev = window.kimiIcon ? window.kimiIcon('chevron-right', 'mi-chev') : el('span', 'mi-chev', '›');
      b.appendChild(chev);
      b.addEventListener('mouseenter', () => {
        if (subCloseTimer) { clearTimeout(subCloseTimer); subCloseTimer = null; }
        showSub(b, it);
      });
      b.addEventListener('mouseleave', () => {
        subCloseTimer = setTimeout(closeSubMenu, 160);
      });
    } else {
      b.addEventListener('mouseenter', () => closeSubMenu());
    }
    b.addEventListener('click', () => { closeMenu(); onPick(it.value, it, null); });
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const r = btn.getBoundingClientRect();
  if (r.width >= 150) menu.style.minWidth = Math.min(320, Math.round(r.width)) + 'px';
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - mw - 8)) + 'px';
  const spaceAbove = r.top - 12;
  const spaceBelow = window.innerHeight - r.bottom - 12;
  if (spaceAbove >= mh || spaceAbove >= spaceBelow) {
    menu.style.maxHeight = Math.max(120, Math.min(320, spaceAbove)) + 'px';
    menu.style.bottom = (window.innerHeight - r.top + 8) + 'px';
  } else {
    menu.style.maxHeight = Math.max(120, Math.min(320, spaceBelow)) + 'px';
    menu.style.top = (r.bottom + 6) + 'px';
  }
  openMenu = menu;
  setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
}

function rebuildModelGroups() {
  const starred = new Set((S.serverSettings && S.serverSettings.starredModels) || []);
  const groups = new Map();
  for (const m of S.models) {
    const p = splitModel(m);
    if (!groups.has(p.base)) {
      groups.set(p.base, {
        base: p.base,
        name: p.name,
        starred: starred.has(p.base),
        provider: m.provider || (m.custom ? 'custom' : 'antigravity'),
        providerName: m.providerName || (m.custom ? '自定义模型' : 'Antigravity'),
        custom: Boolean(m.custom),
        protocol: m.protocol || '',
        maxContextSize: resolveModelMaxContext(m.id),
        defaultEffort: m.defaultEffort || '',
        efforts: [],
      });
    }
    const g = groups.get(p.base);
    g.maxContextSize = Math.max(g.maxContextSize || 0, resolveModelMaxContext(m.id));
    if (m.custom && Array.isArray(m.supportEfforts) && m.supportEfforts.length) {
      for (const eff of m.supportEfforts) {
        if (!g.efforts.some((e) => e.effort === eff)) {
          g.efforts.push({ effort: eff, id: m.id, name: m.name });
        }
      }
    } else {
      g.efforts.push({ effort: p.effort, id: p.id, name: m.name });
    }
  }
  S.bases = [...groups.values()].sort((a, b) => Number(b.starred) - Number(a.starred));
  const order = { off: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };
  for (const g of S.bases) {
    g.efforts.sort((a, b) => (order[a.effort] ?? 9) - (order[b.effort] ?? 9));
  }
}

const MODE_META = {
  default: { icon: 'shield-question', label: '绝对安全', desc: '执行文件操作与命令前询问确认' },
  'accept-edits': { icon: 'hand', label: '半自动', desc: '自动允许编辑文件，执行命令前仍需确认' },
  auto: { icon: 'full-access', label: '全自动', desc: '全自动执行读写与命令，无需逐次询问' },
  plan: { icon: 'list', label: '计划模式', desc: '先制定计划并评审，不直接修改代码' },
};

function modeKeyNorm(id) {
  const low = String(id || '').trim().toLowerCase();
  if (low === 'acceptedits' || low === 'accept-edits') return 'accept-edits';
  if (low === 'full-auto' || low === 'bypasspermissions' || low === 'auto') return 'auto';
  if (low === 'plan') return 'plan';
  return 'default';
}

function modeDisplayName(mOrId) {
  const id = typeof mOrId === 'string' ? mOrId : (mOrId?.id || '');
  const meta = MODE_META[modeKeyNorm(id)];
  if (meta?.label) return meta.label;
  return (typeof mOrId === 'object' && mOrId?.name) || id || '绝对安全';
}

function modeIconName(id) {
  return (MODE_META[modeKeyNorm(id)] && MODE_META[modeKeyNorm(id)].icon) || 'shield-question';
}

function paintPickers() {
  const g = S.bases.find((x) => x.base === S.base);
  if ($('modelLogo')) {
    $('modelLogo').innerHTML = '';
    if (g && window.vendorIconEl) $('modelLogo').appendChild(window.vendorIconEl(g));
  }
  if ($('modelLabel')) $('modelLabel').textContent = g ? g.name : '模型';
  const eff = g && g.efforts.find((e) => e.effort === S.effort);
  if ($('effortBadge')) $('effortBadge').textContent = eff && eff.effort ? (EFFORT_LABEL[eff.effort] || eff.effort) : '';
}

function paintMode() {
  const m = S.modes.find((x) => x.id === S.modeId);
  if ($('modeLabel')) $('modeLabel').textContent = modeDisplayName(m || S.modeId);
  if ($('modeBtn')) $('modeBtn').dataset.mode = modeKeyNorm(S.modeId);
  if ($('modeIco') && window.kimiIcon) {
    $('modeIco').innerHTML = '';
    $('modeIco').appendChild(window.kimiIcon(modeIconName(S.modeId)));
  }
  if (S.modeId === 'plan' && S.workMode !== 'plan') {
    S.workMode = 'plan';
    renderWorkModeRow();
  } else if (S.modeId && S.modeId !== 'plan' && S.workMode === 'plan') {
    S.workMode = null;
    renderWorkModeRow();
  }
}

function syncModelFromId(modelId, explicitThought) {
  if (!modelId) return;
  const found = S.models.find((m) => m.id === modelId);
  if (!found) {
    S.modelId = modelId;
    S.base = modelId;
    S.effort = explicitThought || null;
    if ($('modelLogo')) $('modelLogo').innerHTML = '';
    if ($('modelLabel')) $('modelLabel').textContent = String(modelId).split(':').pop() || modelId;
    if ($('effortBadge')) $('effortBadge').textContent = S.effort ? (EFFORT_LABEL[S.effort] || S.effort) : '';
    setCtxUsage(S.ctxUsage ? { used: S.ctxUsage.used, size: resolveModelMaxContext(S.modelId) } : null);
    return;
  }
  const p = splitModel(found);
  S.base = p.base;
  const grp = S.bases.find((x) => x.base === p.base);
  const desiredEffort = explicitThought || p.effort;
  if (grp && grp.efforts.length) {
    if (desiredEffort && grp.efforts.some((e) => e.effort === desiredEffort)) {
      S.effort = desiredEffort;
    } else if (grp.defaultEffort && grp.efforts.some((e) => e.effort === grp.defaultEffort)) {
      S.effort = grp.defaultEffort;
    } else if (!grp.efforts.some((e) => e.effort === S.effort)) {
      S.effort = (grp.efforts.find((e) => e.effort === 'medium') || grp.efforts[0]).effort;
    }
    const matched = grp.efforts.find((e) => e.effort === S.effort);
    S.modelId = matched ? matched.id : p.id;
  } else {
    S.effort = desiredEffort || null;
    S.modelId = p.id;
  }
  paintPickers();
  setCtxUsage(S.ctxUsage ? { used: S.ctxUsage.used, size: resolveModelMaxContext(S.modelId) } : null);
  if (S.quotaData) updateUsageFabBadge(S.quotaData);
}

let modelSyncSeq = 0;
function applyModel() {
  const g = S.bases.find((x) => x.base === S.base);
  if (!g) return Promise.resolve();
  const eff = g.efforts.find((e) => e.effort === S.effort) || g.efforts[0];
  if (!eff) return Promise.resolve();
  S.modelId = eff.id;
  S.effort = eff.effort;
  DEF.base = S.base;
  DEF.effort = S.effort;
  saveDEF();
  paintPickers();
  setCtxUsage(S.ctxUsage ? { used: S.ctxUsage.used, size: resolveModelMaxContext(S.modelId) } : null);
  if (S.quotaData) updateUsageFabBadge(S.quotaData);
  if (!S.sid) return Promise.resolve();
  const seq = ++modelSyncSeq;
  return api('/api/session/' + S.sid + '/model', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: eff.id, level: eff.effort || '' }),
  }).catch((err) => { if (seq === modelSyncSeq) setStatus(err.message, true); });
}

/* ── api ── */
async function api(path, opts) {
  const r = await fetch(path, opts);
  const txt = await r.text();
  let data = {};
  try { data = txt ? JSON.parse(txt) : {}; } catch { data = { raw: txt }; }
  if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
  return data;
}

async function loadState(options = {}) {
  const preserveModel = Boolean(options.preserveModel && S.modelId);
  const selectedModel = preserveModel ? S.modelId : '';
  const selectedEffort = preserveModel ? S.effort : null;
  const [st, health] = await Promise.all([api('/api/state'), api('/health').catch(() => null)]);
  S.health = health;
  S.models = st.models || [];
  S.modes = st.modes || [];
  S.commands = st.commands || [];
  S.serverSettings = st.settings || S.serverSettings;
  const serverTranslateEngine = S.serverSettings?.translateEngine === 'argos' ? 'argos' : 'hunyuan';
  const translateEngineChanged = UI.translateEngine !== serverTranslateEngine;
  if (translateEngineChanged) {
    UI.translateEngine = serverTranslateEngine;
    saveUI();
  }
  if (typeof S.serverSettings?.translateThinking === 'boolean' && UI.translateThinking !== S.serverSettings.translateThinking) {
    UI.translateThinking = S.serverSettings.translateThinking;
    saveUI();
    refreshThinkingTranslation(translateEngineChanged);
  } else if (translateEngineChanged) {
    refreshThinkingTranslation(true);
  }
  S.gatewayTotals = st.gatewayTotals || null;
  S.agyReady = Boolean(st.agyReady);
  S.agyError = st.agyError || null;
  if (!S.draftCwd && S.serverSettings?.cwd) S.draftCwd = S.serverSettings.cwd;
  setWsName(S.currentTitle || '新会话', S.draftCwd);
  paintAccount();

  rebuildModelGroups();

  const prefModel = S.serverSettings?.defaultModel;
  let first = null;
  if (prefModel) {
    const m = S.models.find((x) => x.id === prefModel);
    if (m) first = S.bases.find((b) => b.base === splitModel(m).base);
  }
  first = first || S.bases.find((b) => b.base === DEF.base) || S.bases[0];
  if (first) {
    S.base = first.base;
    const defEff = S.serverSettings?.defaultThinking || DEF.effort || first.defaultEffort;
    const pick = first.efforts.find((e) => e.effort === defEff)
      || first.efforts.find((e) => e.effort === 'medium') || first.efforts[0];
    S.effort = pick.effort;
    S.modelId = pick.id;
    if (!preserveModel) {
      DEF.base = S.base;
      DEF.effort = S.effort;
      saveDEF();
    }
  } else if (S.serverSettings?.account?.loggedOut && !S.bases.length) {
    S.base = '';
    S.effort = null;
    S.modelId = '';
  }
  // A server restart only refreshes the catalog. It must never replace the
  // model already selected for the open conversation with the global default.
  if (preserveModel) syncModelFromId(selectedModel, selectedEffort);
  paintPickers();
  setCtxUsage(null);

  const prefMode = S.serverSettings?.defaultPlanMode
    ? 'plan'
    : (S.serverSettings?.defaultPermissionMode || DEF.modeId);
  const cur = S.modes.find((x) => x.id === prefMode)
    || (S.serverSettings?.defaultPlanMode ? S.modes.find((x) => /plan/i.test(x.id)) : null)
    || S.modes[0];
  if (cur) { S.modeId = cur.id; DEF.modeId = cur.id; saveDEF(); }
  paintMode();
  paintAccount();
  syncRightPanelIcon();
  renderSessions(lastSessions);
}

/* ── prompt menu & global shortcuts ── */
const PM_KEY = 'agy-prompt-menu.v1';
const PM_SEED = [
  { title: '梳理项目', hk: 'Alt+G', body: '先梳理当前项目的目录结构、入口文件和运行方式，再按需求分步修改并验证。' },
  { title: '代码审查', hk: 'Alt+D', body: '请结合上下文审查本次改动：指出潜在边界 bug、重复逻辑与遗漏场景，按严重程度列出问题、成因和修复建议。' },
  { title: '系统排查', hk: 'Alt+S', body: '排查问题时请同步检查系统其他模块或页面是否存在同类共性隐患，如有共性问题请一并给出统一修复方案。' },
  { title: '精简验证', hk: 'Alt+A', body: '只保留与本次需求直接相关的改动，清理临时代码并运行主链路验证后汇报结果。' },
];

const SHORTCUT_META = [
  { id: 'newSession', label: '新建会话', desc: '在当前工作区开启新对话', def: 'Alt+N' },
  { id: 'openSettings', label: '打开设置', desc: '打开或关闭设置中心', def: 'Ctrl+,' },
  { id: 'toggleSidebar', label: '展开/收起侧边栏', desc: '切换左侧会话栏可见状态', def: 'Alt+B' },
  { id: 'toggleRightPanel', label: '展开/收起右侧面板', desc: '切换右侧辅助面板', def: 'Alt+R' },
  { id: 'toggleSideChat', label: '打开/关闭侧边栏聊天', desc: '打开或关闭右侧栏的侧边聊天窗口', def: 'Shift+W' },
  { id: 'toggleTheme', label: '切换明暗主题', desc: '在亮色与暗色主题间切换', def: 'Alt+T' },
  { id: 'increaseLivingOpacity', label: '增强背景浓度', desc: '提高动态主体的画布浓度', def: 'Shift++' },
  { id: 'decreaseLivingOpacity', label: '减弱背景浓度', desc: '降低动态主体的画布浓度', def: 'Shift+-' },
  { id: 'increaseComposerTransparency', label: '增强输入框透光度', desc: '提高输入框透明度，让背后任务输出文字更清晰', def: 'Shift+ArrowUp' },
  { id: 'decreaseComposerTransparency', label: '减弱输入框透光度', desc: '降低输入框透明度，增强输入框背景遮挡', def: 'Shift+ArrowDown' },
  { id: 'toggleComposer', label: '隐藏/恢复输入框', desc: '隐藏或恢复当前会话的输入框', def: 'Shift+R' },
  { id: 'toggleGemini', label: '打开 Gemini 网页版', desc: '打开或关闭 Gemini 快捷弹窗', def: 'Shift+T' },
  { id: 'toggleUsage', label: '打开额度面板', desc: '打开或关闭额度面板', def: 'Shift+E' },
  { id: 'prevPinnedSession', label: '上一个置顶会话', desc: '非输入态按置顶顺序向上切（Shift+【）', def: 'Shift+[' },
  { id: 'nextPinnedSession', label: '下一个置顶会话', desc: '非输入态按置顶顺序向下切（Shift+】）', def: 'Shift+]' },
];

let pmItems = [];
let shortcuts = {};

function pmLoad() {
  try {
    const raw = localStorage.getItem(PM_KEY);
    if (raw) { pmItems = JSON.parse(raw); return; }
  } catch { /* ignore */ }
  pmItems = PM_SEED.slice();
  pmSave();
}
function pmSave() { try { localStorage.setItem(PM_KEY, JSON.stringify(pmItems)); } catch { /* ignore */ } }

function loadShortcuts() {
  const saved = readJson(SC_KEY);
  shortcuts = {};
  let migrated = false;
  for (const m of SHORTCUT_META) {
    // 仅迁移仍使用旧默认值的用户，保留用户自己设置过的其他快捷键。
    if (m.id === 'toggleComposer' && String(saved[m.id] || '').toLowerCase() === 'ctrl+z') {
      shortcuts[m.id] = m.def;
      migrated = true;
    } else {
      shortcuts[m.id] = saved[m.id] !== undefined ? saved[m.id] : m.def;
    }
  }
  if (migrated) saveShortcuts();
}
function saveShortcuts() { try { localStorage.setItem(SC_KEY, JSON.stringify(shortcuts)); } catch { /* ignore */ } }
function resetShortcuts() {
  shortcuts = {};
  for (const m of SHORTCUT_META) shortcuts[m.id] = m.def;
  saveShortcuts();
}

function insertText(text) {
  const input = $('input');
  if (!input) return;
  const curRange = getSelectionRangeIn(input);
  insertNodesInEditor([document.createTextNode(String(text || ''))], curRange);
}

function comboFromEvent(e) {
  if (['Shift', 'Control', 'Alt', 'Meta', 'Escape'].includes(e.key)) return '';
  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  if (!parts.length) return '';
  let keyName = e.key;
  if (/^Key([A-Z])$/.test(e.code || '')) {
    keyName = e.code.slice(3);
  } else if (/^Arrow(Up|Down|Left|Right)$/.test(e.code || '')) {
    keyName = e.code;
  } else if (e.code === 'BracketLeft') {
    keyName = '[';
  } else if (e.code === 'BracketRight') {
    keyName = ']';
  } else if (e.code === 'Equal' && e.shiftKey) {
    keyName = '+';
  } else if (e.code === 'Minus' && e.shiftKey) {
    keyName = '-';
  } else if (keyName.length === 1) {
    keyName = keyName.toUpperCase();
  }
  parts.push(keyName);
  return parts.join('+');
}
