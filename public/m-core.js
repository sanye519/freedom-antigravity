'use strict';

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function readJsonLS(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

const UI_KEY = 'agy.ui.v1';
const LAST_SID_KEY = 'agy.mobile.sid.v1';

const UI = Object.assign({
  theme: '',
  translateThinking: true,
  translateEngine: 'hunyuan',
  autoFoldProcess: true,
  fontScale: 'medium',
}, readJsonLS(UI_KEY, {}));

function saveUI() {
  try { localStorage.setItem(UI_KEY, JSON.stringify(UI)); } catch { /* ignore */ }
}

const S = {
  sid: null,
  cwd: '',
  sessions: [],
  workspaces: [],
  workspaceNames: {},
  models: [],
  bases: [],
  modelId: 'gemini-4-hydrogen-high',
  effort: 'high',
  modeId: 'auto',
  workMode: 'normal',
  goalDraft: { objective: '', criteria: '', maxTurns: 100 },
  goal: null,
  busy: false,
  turnBusy: false,
  events: [],
  tailTurns: 4,
  totalTurns: 0,
  hasMoreTurns: false,
  queue: [],
  asks: [],
  perms: [],
  planApprovals: [],
  subagents: new Map(),
  swarm: null,
  browserOps: [],
  browserActiveInTurn: false,
  ctxUsage: null,
  quotaData: null,
  serverSettings: null,
  pendingAtts: [],
  activeView: 'chat',
  sse: null,
  listSse: null,
  sideChatTab: { messages: [], busy: false, modelId: '' },
};

const EFFORT_ORDER = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_LABEL = { off: '关闭', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max' };
const MODE_META = {
  default: { label: '绝对安全', desc: '执行文件操作与命令前询问确认' },
  'accept-edits': { label: '半自动', desc: '自动允许编辑文件，命令仍询问' },
  auto: { label: '全自动', desc: '自动执行读写与命令' },
  plan: { label: '计划模式', desc: '只读调研，提交计划审批后再执行' },
};
const WORK_MODE_META = {
  normal: { label: '普通', desc: '单轮常规对话与工具执行' },
  plan: { label: '计划', desc: '只读分析并生成可审批方案' },
  goal: { label: '目标', desc: '多轮连续自动推进直到达成目标' },
  swarm: { label: '蜂群', desc: '多智能体分工并在看板协作' },
};

let toastTimer = null;
function toast(msg) {
  const box = $('mToast');
  if (!box) return;
  box.textContent = String(msg || '');
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 2400);
}

async function api(url, opts) {
  const r = await fetch(url, opts);
  const txt = await r.text();
  let d = null;
  try { d = JSON.parse(txt); } catch { d = { error: txt }; }
  if (r.status === 401) {
    showMobileAuthGate();
    throw new Error(d?.error || '请先输入访问口令');
  }
  if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
  return d;
}

function fmtCount(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num)) return '0';
  if (num >= 1e9) return (num / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
  if (num >= 1e6) return (num / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (num >= 1e3) return (num / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(Math.round(num));
}

function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function fmtRelTime(ts) {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - Number(ts));
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return Math.floor(diff / 60000) + '分前';
  if (diff < 86400000) return Math.floor(diff / 3600000) + '小时前';
  const d = new Date(Number(ts));
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function fmtBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(1) + ' MB';
}

function folderBaseName(p) {
  const parts = String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : (p || '默认工作区');
}

function activeWorkspaceCwd() {
  const cur = S.sessions.find((x) => x.id === S.sid);
  return cur?.cwd || S.cwd || S.serverSettings?.cwd || '';
}

function currentEffectiveTheme() {
  if (UI.theme === 'dark' || UI.theme === 'light') return UI.theme;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyMobileTheme() {
  const t = currentEffectiveTheme();
  document.documentElement.dataset.theme = t;
  document.documentElement.style.colorScheme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#0b0b0c' : '#ffffff');
  const iconName = t === 'dark' ? 'sun' : 'moon';
  if (window.kimiIcon && $('mAuthThemeBtn')) {
    $('mAuthThemeBtn').innerHTML = '';
    $('mAuthThemeBtn').appendChild(window.kimiIcon(iconName));
  }
}

function applyMobileFontScale() {
  const valid = ['small', 'medium', 'large', 'xlarge'];
  const scale = valid.includes(UI.fontScale) ? UI.fontScale : 'medium';
  UI.fontScale = scale;
  document.documentElement.dataset.fontScale = scale;
}

function toggleMobileTheme() {
  UI.theme = currentEffectiveTheme() === 'dark' ? 'light' : 'dark';
  saveUI();
  applyMobileTheme();
}

/* ── Auth Gate ── */
function showMobileAuthGate() {
  document.body.dataset.authLocked = '1';
  const gate = $('mAuthGate');
  if (gate) gate.hidden = false;
}

function hideMobileAuthGate() {
  delete document.body.dataset.authLocked;
  const gate = $('mAuthGate');
  if (gate) gate.hidden = true;
}

function initMobileAuthGate() {
  const gate = $('mAuthGate');
  const form = $('mAuthForm');
  const inp = $('mAuthPassInput');
  const eye = $('mAuthEyeBtn');
  const err = $('mAuthErr');
  const themeBtn = $('mAuthThemeBtn');
  if (!gate || !form || !inp) return;

  themeBtn?.addEventListener('click', toggleMobileTheme);

  const syncEye = () => {
    if (!eye) return;
    const hasVal = inp.value.length > 0;
    eye.hidden = !hasVal;
    if (!hasVal) inp.type = 'password';
    if (window.kimiIcon) {
      eye.innerHTML = '';
      eye.appendChild(window.kimiIcon(inp.type === 'text' ? 'eye-off' : 'eye'));
    }
  };
  inp.addEventListener('input', () => {
    if (err) err.hidden = true;
    syncEye();
  });
  eye?.addEventListener('click', () => {
    inp.type = inp.type === 'password' ? 'text' : 'password';
    syncEye();
    inp.focus();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pass = inp.value;
    if (!pass) {
      if (err) { err.textContent = '请输入访问口令'; err.hidden = false; }
      return;
    }
    const btn = $('mAuthSubmitBtn');
    if (btn) btn.disabled = true;
    try {
      const r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ passcode: pass }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error || '口令不正确');
      inp.value = '';
      syncEye();
      hideMobileAuthGate();
      await bootMobileApp();
    } catch (ex) {
      if (err) { err.textContent = ex.message || '验证失败'; err.hidden = false; }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

/* ── Bottom Sheet ── */
let activeSheetOnDismiss = null;

function closeSheet() {
  if ($('mSheet')) $('mSheet').hidden = true;
  if ($('mSheetBackdrop')) $('mSheetBackdrop').hidden = true;
  const fn = activeSheetOnDismiss;
  activeSheetOnDismiss = null;
  if (typeof fn === 'function') fn();
}

function openSheet(title, renderFn, onDismiss = null) {
  const prevDismiss = activeSheetOnDismiss;
  activeSheetOnDismiss = null;
  if (typeof prevDismiss === 'function') prevDismiss();

  const sheet = $('mSheet');
  const back = $('mSheetBackdrop');
  const body = $('mSheetBody');
  const ttl = $('mSheetTitle');
  if (!sheet || !body || !ttl) {
    if (typeof onDismiss === 'function') onDismiss();
    return;
  }
  activeSheetOnDismiss = typeof onDismiss === 'function' ? onDismiss : null;
  ttl.textContent = title || '';
  body.innerHTML = '';
  if (typeof renderFn === 'function') renderFn(body, closeSheet);
  if (back) back.hidden = false;
  sheet.hidden = false;
}

function openMobilePromptSheet({ title = '输入内容', placeholder = '', defaultValue = '', confirmText = '确定', cancelText = '取消', multiline = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      activeSheetOnDismiss = null;
      closeSheet();
      resolve(val);
    };
    openSheet(title, (sb) => {
      const inp = document.createElement(multiline ? 'textarea' : 'input');
      inp.className = multiline ? 'm-sheet-textarea' : 'm-sheet-input';
      if (!multiline) inp.type = 'text';
      inp.placeholder = placeholder || '';
      inp.value = defaultValue ?? '';

      const acts = el('div', 'm-sheet-acts');
      const cancelBtn = el('button', 'm-btn-ghost', cancelText || '取消');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => finish(null));

      const okBtn = el('button', 'm-btn-primary', confirmText || '确定');
      okBtn.type = 'button';
      okBtn.addEventListener('click', () => finish(inp.value));

      inp.addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        if ((!multiline && e.key === 'Enter') || (multiline && e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          finish(inp.value);
        }
      });

      acts.append(cancelBtn, okBtn);
      sb.append(inp, acts);
      setTimeout(() => {
        inp.focus();
        try {
          const len = inp.value.length;
          inp.setSelectionRange(len, len);
        } catch { /* ignore */ }
      }, 60);
    }, () => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    });
  });
}

function openMobileConfirmSheet({ title = '确认操作', message = '', confirmText = '确定', cancelText = '取消', danger = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      activeSheetOnDismiss = null;
      closeSheet();
      resolve(Boolean(val));
    };
    openSheet(title, (sb) => {
      if (message) sb.appendChild(el('div', 'm-sheet-msg', message));
      const acts = el('div', 'm-sheet-acts');
      const cancelBtn = el('button', 'm-btn-ghost', cancelText || '取消');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => finish(false));

      const okBtn = el('button', 'm-btn-primary' + (danger ? ' m-btn-danger' : ''), confirmText || '确定');
      okBtn.type = 'button';
      okBtn.addEventListener('click', () => finish(true));

      acts.append(cancelBtn, okBtn);
      sb.appendChild(acts);
    }, () => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    });
  });
}

/* ── Model Helpers ── */
function resolveModelMaxContext(modelId, explicitLimit) {
  const id = String(modelId || '');
  const isCustom = id.startsWith('custom:');
  const hit = (S.models || []).find((m) => m.id === id);
  const exp = Number(explicitLimit || hit?.maxContextSize || 0);
  const low = id.toLowerCase();
  const isGoogleOfficial = !isCustom && /gemini|orchestrator|hydrogen|neon|argon|carbon/.test(low);
  if (Number.isFinite(exp) && exp > 0) return isGoogleOfficial ? Math.min(exp, 512000) : exp;
  if (isGoogleOfficial) return 512000;
  if (/k3\.?1|kimi-k3|gpt-4\.1|deepseek-v4/.test(low)) return 1048576;
  if (/gemini/.test(low)) return 1000000;
  if (/kimi|moonshot/.test(low)) return low.includes('128k') ? 128000 : 256000;
  if (/minimax/.test(low)) return 256000;
  if (/deepseek|glm-|gpt-4o|gpt-oss/.test(low)) return 128000;
  return 200000;
}

function splitModel(m) {
  const baseTitle = m.displayName && m.custom ? String(m.displayName) : String(m.name || m.id || '');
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

function rebuildModelGroups(models) {
  S.models = Array.isArray(models) ? models : [];
  const map = new Map();
  for (const m of S.models) {
    const p = splitModel(m);
    let g = map.get(p.base);
    if (!g) {
      g = {
        base: p.base,
        name: p.name,
        custom: Boolean(m.custom),
        providerName: m.providerName || (m.custom ? '自定义' : 'Antigravity'),
        maxContextSize: Number(m.maxContextSize || 0),
        defaultEffort: m.defaultEffort || '',
        efforts: [],
      };
      map.set(p.base, g);
    }
    if (m.custom && Array.isArray(m.supportEfforts) && m.supportEfforts.length) {
      for (const eff of m.supportEfforts) {
        if (!g.efforts.some((x) => x.effort === eff)) g.efforts.push({ effort: eff, id: m.id, name: m.name });
      }
    } else if (!g.efforts.some((x) => x.effort === p.effort)) {
      g.efforts.push({ effort: p.effort, id: p.id, name: m.name });
    }
  }
  const order = { off: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };
  for (const g of map.values()) g.efforts.sort((a, b) => (order[a.effort] ?? 9) - (order[b.effort] ?? 9));
  S.bases = [...map.values()];
}

function findModelGroupAndEffort(modelId, explicitEffort) {
  for (const g of S.bases) {
    const exact = g.efforts.find((e) => e.id === modelId && (!explicitEffort || e.effort === explicitEffort));
    if (exact) return { group: g, eff: exact };
  }
  for (const g of S.bases) {
    if (g.base === modelId || g.efforts.some((e) => e.id === modelId)) {
      const eff = g.efforts.find((e) => e.effort === explicitEffort) || g.efforts.find((e) => e.effort === 'high') || g.efforts[0];
      return { group: g, eff };
    }
  }
  return null;
}

function paintComposerSelectors() {
  const matched = findModelGroupAndEffort(S.modelId, S.effort);
  const modelLabel = matched?.group?.name || S.modelId || '选择模型';
  if ($('mModelName')) $('mModelName').textContent = modelLabel;
  const effBadge = $('mEffortBadge');
  if (effBadge) {
    const eff = matched?.eff?.effort || S.effort;
    if (eff && EFFORT_LABEL[eff]) {
      effBadge.textContent = EFFORT_LABEL[eff];
      effBadge.hidden = false;
    } else {
      effBadge.hidden = true;
    }
  }
  if ($('mModeBtn')) $('mModeBtn').textContent = MODE_META[S.modeId]?.label || S.modeId || '全自动';
  if ($('mWorkModeBtn')) $('mWorkModeBtn').textContent = WORK_MODE_META[S.workMode]?.label || '普通';
}

function renderCtxRing() {
  const maxCtx = resolveModelMaxContext(S.modelId);
  const used = Number(S.ctxUsage?.used || 0);
  const pct = maxCtx > 0 ? Math.min(100, Math.round((used / maxCtx) * 100)) : 0;
  if ($('mCtxPct')) $('mCtxPct').textContent = pct + '%';
  const arc = $('mCtxArc');
  if (arc) {
    const circ = 2 * Math.PI * 9;
    arc.style.strokeDashoffset = String(circ * (1 - pct / 100));
  }
}

/* ── Mobile Preview Modal (used directly & by dsh-markdown.js) ── */
function closePreviewModal() {
  if ($('mPreviewModal')) $('mPreviewModal').hidden = true;
  if ($('mPreviewBody')) $('mPreviewBody').innerHTML = '';
}

function openMediaLightbox(list, index = 0) {
  const item = Array.isArray(list) ? list[index] : list;
  if (!item?.src) return;
  $('mPreviewTitle').textContent = item.name || '图片预览';
  const dl = $('mPreviewDownload');
  if (dl) { dl.href = item.src; dl.download = item.name || 'image.png'; dl.hidden = false; }
  const body = $('mPreviewBody');
  body.innerHTML = '';
  const img = el('img', 'm-preview-img');
  img.src = item.src;
  img.alt = item.name || '';
  body.appendChild(img);
  $('mPreviewModal').hidden = false;
}

async function openDocPreviewModal({ name, url, previewUrl }) {
  $('mPreviewTitle').textContent = name || '文件预览';
  const dl = $('mPreviewDownload');
  if (dl) {
    if (url) { dl.href = url; dl.download = name || 'file'; dl.hidden = false; }
    else dl.hidden = true;
  }
  const body = $('mPreviewBody');
  body.innerHTML = '<div class="m-card">正在读取文件…</div>';
  $('mPreviewModal').hidden = false;
  try {
    if (previewUrl) {
      const r = await api(previewUrl);
      body.innerHTML = '';
      if (r.kind === 'markdown' && typeof md === 'function') {
        const box = el('div', 'm-a-body');
        box.innerHTML = md(r.text || r.content || '');
        body.appendChild(box);
        return;
      }
      if (Array.isArray(r.sheets) && r.sheets.length) {
        for (const sh of r.sheets.slice(0, 3)) {
          const card = el('div', 'm-card');
          card.appendChild(el('strong', null, sh.name || 'Sheet'));
          const tblWrap = el('div', 'm-a-body');
          const rows = (sh.rows || []).slice(0, 60);
          tblWrap.innerHTML = '<table>' + rows.map((row, ri) =>
            '<tr>' + (row || []).map((cell) => `<${ri === 0 ? 'th' : 'td'}>${esc(cell ?? '')}</${ri === 0 ? 'th' : 'td'}>`).join('') + '</tr>'
          ).join('') + '</table>';
          card.appendChild(tblWrap);
          body.appendChild(card);
        }
        return;
      }
      const pre = el('pre', 'm-preview-code', r.text || r.content || JSON.stringify(r, null, 2));
      body.appendChild(pre);
      return;
    }
    if (url) {
      const resp = await fetch(url);
      const txt = await resp.text();
      body.innerHTML = '';
      body.appendChild(el('pre', 'm-preview-code', txt.slice(0, 200000)));
    }
  } catch (e) {
    body.innerHTML = '';
    body.appendChild(el('div', 'm-card', e.message || '预览失败'));
  }
}

function openWorkspaceRelInPanel(cwd, rel) {
  if (typeof switchMobileView === 'function') switchMobileView('files');
  if (typeof openMobileWorkspaceFile === 'function') openMobileWorkspaceFile(cwd, rel);
}

/* ── Keyboard / Viewport Fit & PWA Install ── */
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if ($('mPwaInstallBtn')) $('mPwaInstallBtn').hidden = false;
});

function initMobileViewportAndPwa() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/m-sw.js', { scope: '/m' }).catch(() => {});
  }
  const syncVp = () => {
    const app = $('mApp');
    if (!app || !window.visualViewport) return;
    if (window.scrollY !== 0) window.scrollTo(0, 0);
    const vv = window.visualViewport;
    app.style.height = Math.round(vv.height) + 'px';
    const top = (vv.scale && vv.scale > 1.05) ? 0 : Math.max(0, Math.round(vv.offsetTop || 0));
    app.style.transform = top ? `translateY(${top}px)` : '';
  };
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncVp);
    window.visualViewport.addEventListener('scroll', syncVp);
    syncVp();
  }
  $('mPwaInstallBtn')?.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice.catch(() => {});
    deferredInstallPrompt = null;
    $('mPwaInstallBtn').hidden = true;
  });
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (!isStandalone && isIos && $('mPwaInstallHint')) {
    $('mPwaInstallHint').textContent = 'Safari 点分享 → 添加到主屏幕';
    $('mPwaInstallHint').hidden = false;
  }
}

function wireMobileChromeIcons() {
  const map = [
    ['mDrawerBtn', 'sidebar'],
    ['mSearchBtn', 'search'],
    ['mGeminiBtn', 'vendor-google'],
    ['mSettingsBtn', 'settings'],
    ['mAttachBtn', 'plus'],
    ['mSendBtn', 'send'],
    ['mDrawerCloseBtn', 'close'],
    ['mSheetClose', 'close'],
    ['mPreviewClose', 'close'],
  ];
  for (const [id, ico] of map) {
    const node = $(id);
    if (node && window.kimiIcon) {
      node.innerHTML = '';
      node.appendChild(window.kimiIcon(ico));
    }
  }
}
