'use strict';

/* ── Account Menu & Login/Switch Helpers ── */
const AGY_PENDING_LOGIN_KEY = 'agy.cliPendingLogin.v1';
let pendingCliLogin = null;
try {
  const savedLogin = JSON.parse(localStorage.getItem(AGY_PENDING_LOGIN_KEY) || 'null');
  if (savedLogin?.loginId && savedLogin?.authUrl) pendingCliLogin = savedLogin;
} catch { /* Ignore an invalid or unavailable local login draft. */ }

function setPendingCliLogin(login) {
  pendingCliLogin = login || null;
  try {
    if (pendingCliLogin) localStorage.setItem(AGY_PENDING_LOGIN_KEY, JSON.stringify(pendingCliLogin));
    else localStorage.removeItem(AGY_PENDING_LOGIN_KEY);
  } catch { /* The in-memory login state still works when storage is unavailable. */ }
}

let acctResizeObserver = null;

function syncAcctPopoverSize() {
  const pop = $('acctPopover');
  if (!pop || pop.hidden) return;
  const side = document.querySelector('.side') || $('acct');
  const w = side ? side.getBoundingClientRect().width : pop.getBoundingClientRect().width;
  if (!w) return;
  pop.classList.toggle('is-narrow', w < 252);
  pop.classList.toggle('is-compact', w < 208);
  pop.classList.toggle('is-detached-narrow', w < 200);
}

function ensureAcctResizeObserver() {
  if (acctResizeObserver) return;
  const side = document.querySelector('.side') || $('acct');
  if (typeof ResizeObserver === 'function' && side) {
    acctResizeObserver = new ResizeObserver(() => syncAcctPopoverSize());
    acctResizeObserver.observe(side);
  }
  window.addEventListener('resize', syncAcctPopoverSize);
}

async function refreshAccountModelsAndState(opts = {}) {
  const forceRestart = opts.forceRestart !== false;
  const silent = opts.silent !== false;
  const selectedModel = S.modelId || '';
  const selectedEffort = S.effort || null;
  try {
    const r = await api('/api/models/refresh', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ force: forceRestart }),
    });
    if (Array.isArray(r?.models)) S.models = r.models;
    if (Array.isArray(r?.modes) && r.modes.length) S.modes = r.modes;
    if (Array.isArray(r?.commands)) S.commands = r.commands;
    if (r?.settings) S.serverSettings = r.settings;
    S.agyReady = Boolean(r?.agyReady);
    S.agyError = r?.agyError || null;
    rebuildModelGroups();
    renderCtxRingVisual();

    const stillHasBase = S.bases.some((b) => b.base === S.base);
    const shouldDropLoggedOutAcp = Boolean(opts.clearLoggedOutAcp)
      && Boolean(S.serverSettings?.account?.loggedOut)
      && selectedModel
      && !String(selectedModel).startsWith('custom:');
    if (selectedModel && !shouldDropLoggedOutAcp) {
      // Refreshing account capabilities must not silently switch the active
      // conversation to another provider, even if its old entry is unavailable.
      syncModelFromId(selectedModel, selectedEffort);
    } else if ((!stillHasBase || shouldDropLoggedOutAcp) && S.bases.length) {
      const prefModel = S.serverSettings?.defaultModel;
      const prefHit = prefModel ? S.models.find((x) => x.id === prefModel) : null;
      const pickBase = (prefHit ? S.bases.find((b) => b.base === splitModel(prefHit).base) : null)
        || S.bases.find((b) => b.base === DEF.base)
        || S.bases[0];
      if (pickBase) {
        S.base = pickBase.base;
        const pick = pickBase.efforts.find((e) => e.effort === S.effort)
          || pickBase.efforts.find((e) => e.effort === 'medium')
          || pickBase.efforts[0];
        S.effort = pick.effort;
        S.modelId = pick.id;
        DEF.base = S.base;
        DEF.effort = S.effort;
        saveDEF();
      }
    } else if (shouldDropLoggedOutAcp && !S.bases.length) {
      S.base = '';
      S.effort = null;
      S.modelId = '';
    }
    paintPickers();
    paintMode();
    paintAccount();
    if (!silent) toast(`已同步当前账号模型（共 ${S.bases.length} 个模型组）`);
    return r;
  } catch (e) {
    if (!silent) toast(e.message || '刷新账号模型失败');
    return null;
  }
}

async function triggerAgyCliLogin(options = {}) {
  if (options?.force) setPendingCliLogin(null);
  if (!options?.force && pendingCliLogin?.authUrl) {
    window.open(pendingCliLogin.authUrl, 'agyGoogleAuth', 'width=540,height=680');
    if (settingsCtrl) settingsCtrl.refreshIfOpen('account');
    toast('已重新打开本次授权页，请授权后回到账户页粘贴授权码');
    return { ok: true, ...pendingCliLogin, needsCode: true, reused: true };
  }
  try {
    const r = await api('/api/google-account/agy-login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'cli-url' }),
    });
    if (r?.settings) S.serverSettings = r.settings;
    if (r?.completed) {
      setPendingCliLogin(null);
      paintAccount();
      await Promise.all([
        refreshAccountModelsAndState({ forceRestart: true, silent: true }),
        refreshQuota(true),
      ]);
      if (settingsCtrl) settingsCtrl.refreshIfOpen('account');
      toast('已完成反重力账号登录并刷新可用模型');
      return r;
    }
    if (r?.authUrl) {
      const popup = window.open(r.authUrl, 'agyGoogleAuth', 'width=540,height=680');
      if (r.needsCode && r.loginId) {
        setPendingCliLogin({ loginId: r.loginId, authUrl: r.authUrl, createdAt: Date.now() });
        renderAcctPopover();
        if (settingsCtrl) settingsCtrl.refreshIfOpen('account');
        toast(popup ? '已在当前设备打开登录确认页，请授权后粘贴验证码' : '请点击链接打开登录确认页并粘贴验证码');
      } else {
        toast(popup ? '已在当前设备弹出 Google 登录确认页' : '请允许浏览器弹窗或在卡片内点击打开确认页');
      }
      return r;
    }
  } catch (e) {
    toast(e.message || '启动登录确认页失败');
  }
  return null;
}

function agyCliLoginErrorMessage(error) {
  const raw = String(error?.message || error || '');
  if (/token exchange failed|oauth2\.googleapis\.com\/token/i.test(raw) && /EOF|timeout|timed out|ECONN|network|连接|超时/i.test(raw)) {
    return 'Google 授权令牌交换失败：当前代理无法连接 Google，请恢复代理网络后重新获取授权码';
  }
  return raw || '授权码验证失败，请重新获取授权码后重试';
}

async function submitAgyCliCode(code) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!pendingCliLogin?.loginId) {
    toast('当前没有待验证的 CLI 登录会话，请重新发起');
    return false;
  }
  if (!c) {
    toast('请输入浏览器确认页返回的授权码');
    return false;
  }
  try {
    const r = await api('/api/google-account/agy-login/code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginId: pendingCliLogin.loginId, code: c }),
    });
    if (r?.settings) S.serverSettings = r.settings;
    setPendingCliLogin(null);
    paintAccount();
    await Promise.all([
      refreshAccountModelsAndState({ forceRestart: true, silent: true }),
      refreshQuota(true),
    ]);
    if (settingsCtrl) settingsCtrl.refreshIfOpen('account');
    toast('已完成反重力账号登录并同步可用模型');
    return true;
  } catch (e) {
    setPendingCliLogin(null);
    if (settingsCtrl) settingsCtrl.refreshIfOpen('account');
    toast(agyCliLoginErrorMessage(e));
    return false;
  }
}

async function startAgyCliLoginFlow(options = {}) {
  if (typeof closeAcctPopover === 'function') closeAcctPopover();
  if (typeof closeUsagePopover === 'function') closeUsagePopover();
  if (typeof closeMobileDrawer === 'function') closeMobileDrawer();
  if (typeof openSettings === 'function') openSettings('account');
  return triggerAgyCliLogin(options);
}

async function logoutGoogleAccount(opts = {}) {
  try {
    const r = await api('/api/google-account/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clearLocalCreds: true, removeSaved: Boolean(opts.removeSaved) }),
    });
    if (r?.settings) S.serverSettings = r.settings;
    setPendingCliLogin(null);
    paintAccount();
    await Promise.all([
      refreshAccountModelsAndState({ forceRestart: true, silent: true, clearLoggedOutAcp: true }),
      refreshQuota(true),
    ]);
    if (settingsCtrl) settingsCtrl.refreshIfOpen('account');
    toast('已退出当前反重力 CLI 账号');
  } catch (e) {
    toast(e.message || '退出账号失败');
  }
}

function closeAcctPopover() {
  acctNameEditing = false;
  const pop = $('acctPopover');
  const btn = $('acctMenuBtn');
  animateOutAndHide(pop, 150);
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function openAcctPopover() {
  const pop = $('acctPopover');
  const btn = $('acctMenuBtn');
  if (!pop || !btn) return;
  cancelAnimatedClose(pop);
  closeMenu();
  closeSessionMenu();
  closeUsagePopover();
  ensureAcctResizeObserver();
  pop.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  syncAcctPopoverSize();
  renderAcctPopover();
  refreshQuota(false);
}

function toggleAcctPopover() {
  const pop = $('acctPopover');
  if (pop && !pop.hidden) closeAcctPopover();
  else openAcctPopover();
}

let acctAvatarInput = null;
let acctNameEditing = false;

async function updateQuickAccount(patch) {
  const previous = { ...(S.serverSettings?.account || {}) };
  if (!S.serverSettings) S.serverSettings = {};
  S.serverSettings.account = { ...previous, ...patch };
  paintAccount();
  try {
    const r = await api('/api/settings', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: patch }),
    });
    if (r?.settings) S.serverSettings = r.settings;
    paintAccount();
    toast(patch.name ? '昵称已保存' : '头像已保存');
  } catch (e) {
    S.serverSettings.account = previous;
    paintAccount();
    toast(e.message);
  }
}

function chooseAccountAvatar() {
  if (!acctAvatarInput) {
    acctAvatarInput = document.createElement('input');
    acctAvatarInput.type = 'file';
    acctAvatarInput.accept = 'image/*';
    acctAvatarInput.hidden = true;
    document.body.appendChild(acctAvatarInput);
    acctAvatarInput.addEventListener('change', async () => {
      const file = acctAvatarInput.files?.[0];
      acctAvatarInput.value = '';
      if (!file) return;
      try {
        const avatar = await compressAvatarImage(file);
        await updateQuickAccount({ avatar });
      } catch (e) { toast(e.message); }
    });
  }
  acctAvatarInput.click();
}

function renderAcctPopover() {
  const pop = $('acctPopover');
  if (!pop || (acctNameEditing && pop.querySelector('.acct-name-inline-inp'))) return;
  pop.innerHTML = '';
  const acc = accountDisplay();
  const head = el('div', 'acct-pop-head acct-pop-profile');
  const avaBtn = el('button', 'acct-pop-avatar');
  avaBtn.type = 'button';
  avaBtn.title = acc.loggedOut ? '点击登录反重力 CLI 账号' : '更换头像';
  avaBtn.setAttribute('aria-label', acc.loggedOut ? '登录反重力 CLI 账号' : '更换头像');
  const ava = el('div', 'ava');
  renderAvatarEl(ava, acc.avatar, acc.name);
  avaBtn.appendChild(ava);
  avaBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (acc.loggedOut) startAgyCliLoginFlow();
    else chooseAccountAvatar();
  });
  head.appendChild(avaBtn);
  const meta = el('div', 'acct-pop-meta');
  const nRow = el('div', 'acct-pop-name-row');
  const nameWrap = el('span', 'acct-name-edit-wrap');
  nameWrap.title = acc.loggedOut ? '点击登录反重力 CLI 账号' : '点击编辑昵称';
  nameWrap.appendChild(el('span', 'acct-pop-name set-label', acc.loggedOut ? '未登录（点击登录）' : acc.name));
  if (acc.loggedOut) {
    nameWrap.style.cursor = 'pointer';
    nameWrap.addEventListener('click', (e) => {
      e.stopPropagation();
      startAgyCliLoginFlow();
    });
  }
  if (!acc.loggedOut) {
    const pen = el('button', 'acct-name-pencil');
    pen.type = 'button'; pen.title = '编辑昵称'; pen.setAttribute('aria-label', '编辑昵称');
    if (window.kimiIcon) pen.appendChild(window.kimiIcon('pencil'));
    else pen.textContent = '✎';
    nameWrap.appendChild(pen);
    const startEdit = (e) => {
      e.stopPropagation();
      if (acctNameEditing) return;
      acctNameEditing = true;
      nRow.innerHTML = '';
      const input = el('input', 'acct-name-inline-inp');
      input.type = 'text'; input.maxLength = 40; input.value = acc.name; input.setAttribute('aria-label', '昵称');
      nRow.appendChild(input);
      input.addEventListener('click', (ev) => ev.stopPropagation());
      let settled = false;
      const cancel = () => { if (settled) return; settled = true; acctNameEditing = false; renderAcctPopover(); };
      const save = async () => {
        if (settled) return;
        settled = true;
        const name = input.value.trim();
        if (!name) { toast('昵称不能为空'); cancel(); return; }
        if (name !== acc.name) await updateQuickAccount({ name });
        acctNameEditing = false; renderAcctPopover();
      };
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); save(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancel(); }
      });
      input.addEventListener('blur', save);
      input.focus(); input.select();
    };
    nameWrap.addEventListener('click', startEdit);
    pen.addEventListener('click', startEdit);
  }
  nRow.appendChild(nameWrap);
  meta.appendChild(nRow);
  if (acc.email) meta.appendChild(el('div', 'acct-pop-email', acc.email));
  head.appendChild(meta);
  pop.appendChild(head);
  const menu = el('div', 'acct-pop-menu');
  const mkMenuItem = (iconName, label, subText, cls, onClick) => {
    const btn = el('button', 'acct-pop-item' + (cls ? ' ' + cls : ''));
    btn.type = 'button';
    if (iconName && window.kimiIcon) btn.appendChild(window.kimiIcon(iconName));
    btn.appendChild(el('span', null, label));
    if (subText) btn.appendChild(el('span', 'acct-pop-item-sub', subText));
    btn.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    return btn;
  };
  if (acc.loggedOut) {
    menu.appendChild(mkMenuItem('switch-account', '登录反重力 CLI', '', 'upgrade', () => { startAgyCliLoginFlow(); }));
  } else {
    menu.appendChild(mkMenuItem('crown', '升级套餐', '', 'upgrade', () => { closeAcctPopover(); openAccountPlanPage(); }));
  }
  menu.appendChild(mkMenuItem('bolt', '额度面板', '', '', () => { closeAcctPopover(); openUsagePopover(); }));
  menu.appendChild(mkMenuItem('settings', '设置', '', '', () => { closeAcctPopover(); closeMobileDrawer(); openSettings('account'); }));
  menu.appendChild(el('div', 'acct-pop-sep'));
  if (S.serverSettings?.authEnabled) {
    menu.appendChild(mkMenuItem('lock', '锁定工作台', '退出登录', '', () => {
      closeAcctPopover();
      window.__agyAuthGate?.lockWorkspace?.();
    }));
  }
  if (!acc.loggedOut) menu.appendChild(mkMenuItem('logout', '退出登录', '', 'danger', () => logoutGoogleAccount({ removeSaved: false })));
  pop.appendChild(menu);
  syncAcctPopoverSize();
}

/* ── Bottom-Right Floating Usage Pill & Real-Time Quota Panel (Kimi Code 1:1 + Antigravity Style) ── */
let quotaPollTimer = null;
let quotaAutoTimer = null;
let quotaLoading = false;
const QUOTA_AUTO_INTERVAL_MS = 5 * 60 * 1000;

function fmtExactDateTime(isoOrMs, withYear = false) {
  if (!isoOrMs) return '';
  const t = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, '0');
  const yr = withYear ? `${d.getFullYear()}-` : '';
  return `${yr}${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const QUOTA_TAB_KEY = 'agy_acp_quota_tab';
let quotaFilterTab = (() => {
  try {
    const saved = localStorage.getItem(QUOTA_TAB_KEY);
    return (saved === 'gateway' || saved === 'kimi' || (saved && saved.startsWith('prov:'))) ? saved : 'kimi';
  } catch { return 'kimi'; }
})();

function saveQuotaTab(tabId) {
  try { localStorage.setItem(QUOTA_TAB_KEY, tabId); } catch { /* ignore */ }
}

function normalizeKimiUsages(usages) {
  if (!usages || typeof usages !== 'object') return [];
  const defs = [
    ['limit5h', '5 小时限额'],
    ['limit7d', '每周限额'],
    ['monthTotal', '每月总限额'],
  ];
  const rows = [];
  const mcRatio = usages.monthCode ? Math.max(0, Math.min(1, Number(usages.monthCode.usedRatio || 0))) : null;
  for (const [key, label] of defs) {
    const entry = usages[key];
    if (!entry) continue;
    const ratio = Math.max(0, Math.min(1, Number(entry.usedRatio || 0)));
    const pct = Math.round(ratio * 1000) / 10;
    const availPct = Math.max(0, Math.round((100 - pct) * 10) / 10);
    const tone = pct >= 85 ? 'danger' : pct >= 60 ? 'warn' : 'ok';
    const hasQty = entry.limit != null && Number(entry.limit) > 0;
    const rightText = hasQty
      ? `可用 ${entry.remaining != null ? entry.remaining : Math.max(0, Number(entry.limit) - Number(entry.used || 0))} / ${entry.limit} · 已用 ${pct}%`
      : `可用 ${availPct}% · 已用 ${pct}%`;
    const exactReset = fmtExactDateTime(entry.resetAt);
    const detailText = exactReset ? `重置时间 ${exactReset}` : '套餐周期';
    const item = { key, label, pct, rightText, detail: detailText, ratio, resetAt: entry.resetAt || '', tone };
    if (key === 'monthTotal' && mcRatio !== null) {
      const codeRatio = Math.min(ratio, mcRatio);
      const kimiRatio = Math.max(0, ratio - codeRatio);
      item.stacked = { codePct: Math.round(codeRatio * 100), kimiPct: Math.round(kimiRatio * 100) };
    }
    rows.push(item);
  }
  return rows;
}

function extractGoogleGroupUsedPct(group) {
  if (!group || typeof group !== 'object') return null;
  const buckets = Array.isArray(group.buckets) ? group.buckets : [];
  const usedVals = [];
  for (const b of buckets) {
    if (!b || b.unavailable === true) continue;
    if (b.usedPct != null && Number.isFinite(Number(b.usedPct))) {
      usedVals.push(Math.max(0, Math.min(100, Number(b.usedPct))));
    } else if (b.remainingPct != null && Number.isFinite(Number(b.remainingPct))) {
      usedVals.push(Math.max(0, Math.min(100, 100 - Number(b.remainingPct))));
    }
  }
  if (usedVals.length) return Math.round(Math.max(...usedVals) * 10) / 10;
  if (group.usedPct != null && Number.isFinite(Number(group.usedPct))) {
    return Math.round(Math.max(0, Math.min(100, Number(group.usedPct))) * 10) / 10;
  }
  if (group.remainingPct != null && Number.isFinite(Number(group.remainingPct))) {
    return Math.round(Math.max(0, Math.min(100, 100 - Number(group.remainingPct))) * 10) / 10;
  }
  return null;
}

function resolveGoogleQuotaGroup(groups, modelId) {
  const valid = (Array.isArray(groups) ? groups : []).filter((g) => extractGoogleGroupUsedPct(g) != null);
  if (!valid.length) return null;
  const id = String(modelId || '').toLowerCase();
  if (id && !id.startsWith('custom:')) {
    const modelObj = (S.models || []).find((m) => String(m.id || '').toLowerCase() === id);
    const displayName = String(modelObj?.displayName || modelObj?.name || '').toLowerCase();
    const byModelList = valid.find((g) => Array.isArray(g.models) && g.models.some((name) => {
      const n = String(name || '').toLowerCase();
      return (displayName && (displayName.includes(n) || n.includes(displayName))) || id.includes(n.replace(/\s+/g, '-'));
    }));
    if (byModelList) return byModelList;
    if (/claude|gpt|oss/.test(id)) {
      const cg = valid.find((g) => /claude|gpt|oss/i.test(String(g.label || '')) || (g.models || []).some((n) => /claude|gpt|oss/i.test(String(n))));
      if (cg) return cg;
    }
    if (/gemini|orchestrator/.test(id)) {
      const gg = valid.find((g) => /gemini/i.test(String(g.label || '')) || (g.models || []).some((n) => /gemini/i.test(String(n))));
      if (gg) return gg;
    }
  }
  return valid[0];
}

function getQuotaProvidersList(d) {
  const serverProvs = Array.isArray(d?.providers) ? d.providers : [];
  const cfgProvs = Array.isArray(S.serverSettings?.customProviders) ? S.serverSettings.customProviders : [];
  const byId = new Map();
  const out = [];
  for (const sp of serverProvs) {
    if (!sp || !sp.id || byId.has(sp.id)) continue;
    byId.set(sp.id, sp);
    out.push(sp);
  }
  for (const cp of cfgProvs) {
    if (!cp || !cp.id || byId.has(cp.id)) continue;
    out.push({
      id: cp.id,
      name: cp.name || cp.id,
      type: cp.type || 'openai',
      baseUrl: cp.baseUrl || '',
      vendor: 'other',
      modelCount: Array.isArray(cp.models) ? cp.models.length : 0,
      models: (Array.isArray(cp.models) ? cp.models : []).map((m) => ({
        id: m.model || m.id || '',
        displayName: m.displayName || m.name || m.model || m.id || '',
      })).filter((m) => m.id),
      quota: {
        quotaKind: 'pending',
        configured: Boolean(cp.apiKeySet),
        connected: false,
        note: '正在同步供应商额度…',
      },
      tokenUsage: null,
    });
  }
  return out;
}

function getStandaloneLegacyKimiList(d, provList) {
  const raw = Array.isArray(d?.kimiCode)
    ? d.kimiCode
    : (Array.isArray(S.serverSettings?.kimiCodeAccounts) ? S.serverSettings.kimiCodeAccounts.filter((k) => k.enabled !== false) : []);
  const provs = Array.isArray(provList) ? provList : getQuotaProvidersList(d);
  const customKimiBases = new Set(
    provs
      .filter((p) => p && (p.vendor === 'kimi' || /kimi\.com|kimi\.ai/i.test(String(p.baseUrl || ''))))
      .map((p) => String(p.baseUrl || '').trim().replace(/\/+$/, '').toLowerCase()),
  );
  const hasCustomKimi = customKimiBases.size > 0;
  return raw.filter((k) => {
    if (!k) return false;
    const isConfigured = Boolean(k.configured || k.apiKeySet || k.connected);
    if (!isConfigured) return false;
    if (hasCustomKimi) {
      const kBase = String(k.baseUrl || (k.region === 'global' ? 'https://api.kimi.ai/coding/v1' : (k.region === 'cn' ? 'https://api.kimi.com/coding/v1' : ''))).trim().replace(/\/+$/, '').toLowerCase();
      if (kBase && customKimiBases.has(kBase)) return false;
    }
    return true;
  });
}

function getProviderIconName(prov) {
  const vInfo = window.modelVendorInfo
    ? window.modelVendorInfo({ name: prov?.name, provider: prov?.id, baseUrl: prov?.baseUrl, protocol: prov?.type })
    : null;
  if (vInfo && vInfo.key !== 'other' && vInfo.icon) return vInfo.icon;
  const v = String(prov?.vendor || '').toLowerCase();
  if (v && v !== 'other' && v !== 'custom' && v !== 'openrouter') return `vendor-${v}`;
  return '';
}

function updateUsageFabBadge(data) {
  const dot = $('usageFabDot');
  const lbl = $('usageFabLabel');
  const btn = $('usageFab');
  if (!dot || !lbl) return;
  const d = data || S.quotaData || {};
  const kimiArr = Array.isArray(d.kimiCode) ? d.kimiCode : [];
  const gq = d.googleQuota || {};
  const gw = d.gateway || S.gatewayTotals || {};
  const provList = getQuotaProvidersList(d);
  const standaloneKimi = getStandaloneLegacyKimiList(d, provList);

  const hasKimiTab = standaloneKimi.length > 0;
  const selectedProv = quotaFilterTab.startsWith('prov:')
    ? provList.find((p) => (`prov:${p.id}`) === quotaFilterTab)
    : (!hasKimiTab && quotaFilterTab === 'kimi'
      ? (provList.find((p) => p.vendor === 'kimi') || null)
      : null);

  if (selectedProv) {
    const q = selectedProv.quota || {};
    const pName = selectedProv.name || selectedProv.id;
    const pTok = Number(selectedProv.tokenUsage?.totalTokens || 0);
    if ((q.quotaKind === 'kimi' || q.quotaKind === 'minimax') && q.connected) {
      const wins = normalizeKimiUsages(q.usages);
      if (wins.length) {
        const m = Math.max(...wins.map((w) => w.pct));
        const remPct = Math.max(0, Math.round((100 - m) * 10) / 10);
        dot.dataset.state = remPct <= 15 ? 'danger' : remPct <= 40 ? 'warn' : 'ok';
        lbl.textContent = `${remPct}%`;
        if (btn) btn.title = `${pName}: 剩余 ${remPct}%（已用 ${m}%） · 本机 ${fmtCount(pTok)} tok`;
        return;
      }
    } else if (q.quotaKind === 'credits' && q.connected && Number(q.totalCredits || 0) > 0) {
      const remPct = Math.max(0, Math.round((1 - Number(q.usedRatio || 0)) * 1000) / 10);
      dot.dataset.state = remPct <= 15 ? 'danger' : remPct <= 40 ? 'warn' : 'ok';
      lbl.textContent = `${remPct}%`;
      if (btn) btn.title = `${pName}: 剩余 $${Number(q.remainingCredits || 0).toFixed(2)} / $${Number(q.totalCredits || 0).toFixed(2)}`;
      return;
    } else if (q.quotaKind === 'balance' && q.connected && Array.isArray(q.balances) && q.balances.length) {
      const b0 = q.balances[0];
      const sym = b0.currency === 'USD' ? '$' : (b0.currency === 'CNY' ? '¥' : `${b0.currency} `);
      dot.dataset.state = q.available !== false ? 'ok' : 'danger';
      lbl.textContent = `${sym}${Number(b0.total || 0).toFixed(2)}`;
      if (btn) btn.title = `${pName}: 余额 ${sym}${b0.total} · 本机 ${fmtCount(pTok)} tok`;
      return;
    }
    dot.dataset.state = 'local';
    lbl.textContent = pTok > 0 ? fmtCount(pTok) : '--';
    if (btn) btn.title = `${pName} · 本机 ${fmtCount(pTok)} tok`;
    return;
  }

  const activeTab = (quotaFilterTab === 'kimi' && hasKimiTab) ? 'kimi' : 'gateway';

  if (activeTab === 'gateway') {
    const grp = gq.connected ? resolveGoogleQuotaGroup(gq.groups, S.modelId) : null;
    const usedPct = extractGoogleGroupUsedPct(grp);
    if (usedPct != null) {
      const remPct = Math.max(0, Math.round((100 - usedPct) * 10) / 10);
      dot.dataset.state = remPct <= 15 ? 'danger' : remPct <= 40 ? 'warn' : 'ok';
      lbl.textContent = `${remPct}%`;
      if (btn) btn.title = `Antigravity (${grp.label}): 剩余 ${remPct}%（已用 ${usedPct}%） · 本机 ${fmtCount(gw.totalTokens || 0)} tok`;
      return;
    }
  } else {
    const summaryParts = [];
    let maxPct = -1;
    for (const k of kimiArr) {
      if (!k?.connected) continue;
      const wins = normalizeKimiUsages(k.usages);
      if (!wins.length) continue;
      const m = Math.max(...wins.map((w) => w.pct));
      const kRem = Math.max(0, Math.round((100 - m) * 10) / 10);
      maxPct = Math.max(maxPct, m);
      summaryParts.push(`${k.label || 'Kimi Code'}: 剩余 ${kRem}%（已用 ${m}%）`);
    }
    if (maxPct >= 0) {
      const remPct = Math.max(0, Math.round((100 - maxPct) * 10) / 10);
      dot.dataset.state = remPct <= 15 ? 'danger' : remPct <= 40 ? 'warn' : 'ok';
      lbl.textContent = `${remPct}%`;
      if (btn) btn.title = summaryParts.join(' · ') + ` · 本机 ${fmtCount(gw.totalTokens || 0)} tok`;
      return;
    }
  }

  dot.dataset.state = 'local';
  const tok = Number(gw.totalTokens || 0);
  lbl.textContent = tok > 0 ? fmtCount(tok) : '--';
  if (btn) btn.title = '查看实时额度（每5分钟自动刷新）';
}

function makeQuotaRingSvg(remainingPct) {
  const pct = Math.max(0, Math.min(100, Number(remainingPct) || 0));
  const r = 9.5;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - pct / 100);
  const toneCls = pct <= 15 ? 'danger' : (pct <= 40 ? 'warn' : 'ok');
  const wrap = document.createElement('span');
  wrap.className = `agy-q-ring ${toneCls}`;
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24"><circle class="agy-q-ring-track" cx="12" cy="12" r="${r}" fill="none" stroke-width="2.6"/><circle class="agy-q-ring-fill" cx="12" cy="12" r="${r}" fill="none" stroke-width="2.6" stroke-linecap="round" transform="rotate(-90 12 12)" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/></svg>`;
  return wrap;
}

function appendGoogleQuotaCards(parent, gq, opts = {}) {
  const groups = Array.isArray(gq?.groups) ? gq.groups : [];
  if (!gq?.connected || !groups.length) {
    if (gq?.error || gq?.note) {
      const offBox = el('div', 'quota-offline-box');
      const offTop = el('div', 'quota-offline-title');
      offTop.appendChild(el('span', null, gq.loggedOut ? '尚未登录反重力账号' : '未获取到反重力套餐实时额度'));
      offBox.appendChild(offTop);
      offBox.appendChild(el('div', 'quota-meta-line', gq.error || gq.note));
      if (!opts.inSettings) {
        const offActs = el('div', 'quota-offline-acts');
        if (gq.loggedOut) {
          const loginBtn = el('button', 'sval-sm primary', '登录反重力 CLI');
          loginBtn.type = 'button';
          loginBtn.addEventListener('click', (e) => { e.stopPropagation(); startAgyCliLoginFlow(); });
          offActs.appendChild(loginBtn);
        } else {
          const retryBtn = el('button', 'sval-sm primary', '重试');
          retryBtn.type = 'button';
          retryBtn.addEventListener('click', (e) => { e.stopPropagation(); refreshQuota(true); });
          offActs.appendChild(retryBtn);
        }
        offBox.appendChild(offActs);
      }
      parent.appendChild(offBox);
    }
    return;
  }

  for (const group of groups) {
    const grpWrap = el('div', 'agy-q-group');
    const grpHd = el('div', 'agy-q-group-hd');
    grpHd.appendChild(el('span', 'agy-q-group-name', group.label));

    const modelsList = Array.isArray(group.models) && group.models.length ? group.models.join('、') : '';
    const tipText = [
      modelsList ? `包含模型：${modelsList}` : (group.description || ''),
      gq.description ? '同组模型共享每周与 5 小时额度，按 Token 消耗比例计费。' : '',
    ].filter(Boolean).join('\n');
    if (tipText) {
      const infoBtn = el('span', 'agy-q-info');
      infoBtn.title = tipText;
      infoBtn.setAttribute('aria-label', tipText);
      if (window.kimiIcon) infoBtn.appendChild(window.kimiIcon('info'));
      else infoBtn.textContent = 'i';
      grpHd.appendChild(infoBtn);
    }
    grpWrap.appendChild(grpHd);

    const card = el('div', 'agy-q-card');
    const rawBuckets = (Array.isArray(group.buckets) && group.buckets.length > 0)
      ? group.buckets
      : [{
          window: '',
          label: group.label,
          remainingPct: group.remainingPct,
          usedPct: group.usedPct,
          resetAt: group.resetAt,
        }];

    // Sort 5h first, then weekly, uniformly across Gemini & Kimi quota panels
    const buckets = [...rawBuckets].sort((a, b) => {
      const ord = (w) => (w === '5h' ? 0 : (w === 'weekly' ? 1 : 2));
      return ord(a.window) - ord(b.window);
    });

    for (const bucket of buckets) {
      const remRaw = Number(bucket.remainingPct);
      const bucketUnavailable = bucket.unavailable === true || !Number.isFinite(remRaw);
      if (bucketUnavailable && bucket.window !== 'weekly' && bucket.window !== '5h') continue;
      const remInt = bucketUnavailable ? null : Math.max(0, Math.min(100, Math.round(remRaw)));
      const row = el('div', 'agy-q-row');

      const left = el('div', 'agy-q-left');
      const titleText = bucket.window === 'weekly'
        ? '每周限额剩余'
        : (bucket.window === '5h' ? '5 小时限额剩余' : (bucket.label || '当前周期剩余'));
      left.appendChild(el('div', 'agy-q-title', titleText));

      const exactReset = fmtExactDateTime(bucket.resetAt);
      if (exactReset) {
        left.appendChild(el('div', 'agy-q-sub', `重置时间 ${exactReset}`));
      }
      row.appendChild(left);

      const right = el('div', 'agy-q-right');
      if (bucketUnavailable) {
        right.appendChild(el('span', 'agy-q-pct', '--'));
        right.appendChild(makeQuotaRingSvg(0));
      } else {
        right.appendChild(el('span', 'agy-q-pct', `${remInt}%`));
        right.appendChild(makeQuotaRingSvg(remRaw));
      }
      row.appendChild(right);

      card.appendChild(row);
    }

    if (card.children.length) {
      grpWrap.appendChild(card);
      parent.appendChild(grpWrap);
    }
  }
}

function appendKimiQuotaCards(parent, kAcc, kWins, opts = {}) {
  const grpWrap = el('div', 'agy-q-group');

  const card = el('div', 'agy-q-card');
  const order = { limit5h: 0, limit7d: 1, monthTotal: 2 };
  const sortedWins = [...kWins].sort((a, b) => (order[a.key] ?? 9) - (order[b.key] ?? 9));

  for (const w of sortedWins) {
    const remRaw = Math.max(0, Math.min(100, Math.round((100 - Number(w.pct || 0)) * 10) / 10));
    const remDisplay = Number.isInteger(remRaw) ? `${remRaw}%` : `${remRaw.toFixed(1)}%`;
    const row = el('div', 'agy-q-row');

    const left = el('div', 'agy-q-left');
    const titleText = w.key === 'limit5h'
      ? '5 小时限额剩余'
      : (w.key === 'limit7d' ? '每周限额剩余' : `${w.label}剩余`);
    left.appendChild(el('div', 'agy-q-title', titleText));

    const metaParts = [];
    if (Number(w.limit) > 0 && w.remaining != null) metaParts.push(`剩余 ${fmtCount(w.remaining)} / ${fmtCount(w.limit)}`);
    const exactReset = fmtExactDateTime(w.resetAt);
    if (exactReset) metaParts.push(`重置时间 ${exactReset}`);
    if (metaParts.length) {
      left.appendChild(el('div', 'agy-q-sub', metaParts.join(' · ')));
    }
    row.appendChild(left);

    const right = el('div', 'agy-q-right');
    right.appendChild(el('span', 'agy-q-pct', remDisplay));
    right.appendChild(makeQuotaRingSvg(remRaw));
    row.appendChild(right);

    card.appendChild(row);
  }

  if (card.children.length) {
    grpWrap.appendChild(card);
    parent.appendChild(grpWrap);
  }
}

function appendProviderQuotaCards(parent, prov, opts = {}) {
  const q = prov?.quota || {};
  const pName = prov?.name || prov?.id || '自定义供应商';

  if (opts.inSettings) {
    const hdP = el('div', 'quota-sec-hd');
    const pTitle = el('span', 'quota-sec-title');
    const icoName = getProviderIconName(prov);
    if (icoName && window.kimiIcon) pTitle.appendChild(window.kimiIcon(icoName, 'vendor-ico-sm'));
    pTitle.appendChild(document.createTextNode(pName));
    hdP.appendChild(pTitle);

    const badges = el('span', 'quota-sec-badges');
    if (q.planName) badges.appendChild(el('span', 'quota-tag', q.planName));
    if (!q.configured) badges.appendChild(el('span', 'quota-tag off', '未填 Key'));
    else if (q.supported && !q.connected) badges.appendChild(el('span', 'quota-tag off', '未获取额度'));
    if (badges.children.length) hdP.appendChild(badges);
    parent.appendChild(hdP);
  }

  if ((q.quotaKind === 'kimi' || q.quotaKind === 'minimax') && q.connected) {
    const wins = normalizeKimiUsages(q.usages);
    if (wins.length) {
      appendKimiQuotaCards(parent, prov, wins, opts);
    }
    if (Array.isArray(q.modelRemains) && q.modelRemains.length > 1) {
      const subWrap = el('div', 'agy-q-group');
      const subCard = el('div', 'agy-q-card');
      for (const mr of q.modelRemains) {
        const pct = mr.pct != null
          ? Number(mr.pct || 0)
          : Math.round(Math.max(0, Math.min(1, Number(mr.usedRatio || 0))) * 1000) / 10;
        const remRaw = Math.max(0, Math.min(100, Math.round((100 - pct) * 10) / 10));
        const remDisplay = Number.isInteger(remRaw) ? `${remRaw}%` : `${remRaw.toFixed(1)}%`;
        const row = el('div', 'agy-q-row');
        const left = el('div', 'agy-q-left');
        left.appendChild(el('div', 'agy-q-title', mr.model || pName));
        const subParts = [];
        if (Number(mr.limit) > 0 && mr.remaining != null) {
          subParts.push(`5h 剩余 ${fmtCount(mr.remaining)} / ${fmtCount(mr.limit)}`);
        }
        const mrReset = fmtExactDateTime(mr.resetAt);
        if (mrReset) subParts.push(`重置时间 ${mrReset}`);
        if (subParts.length) {
          left.appendChild(el('div', 'agy-q-sub', subParts.join(' · ')));
        }
        row.appendChild(left);
        const right = el('div', 'agy-q-right');
        right.appendChild(el('span', 'agy-q-pct', remDisplay));
        right.appendChild(makeQuotaRingSvg(remRaw));
        row.appendChild(right);
        subCard.appendChild(row);
      }
      if (subCard.children.length) {
        subWrap.appendChild(subCard);
        parent.appendChild(subWrap);
      }
    }
    if (wins.length || (q.modelRemains && q.modelRemains.length)) return;
  }

  if (q.quotaKind === 'balance' && q.connected && Array.isArray(q.balances) && q.balances.length) {
    const wrap = el('div', 'agy-q-group');
    const card = el('div', 'agy-q-card');
    for (const b of q.balances) {
      const row = el('div', 'agy-q-row');
      const left = el('div', 'agy-q-left');
      left.appendChild(el('div', 'agy-q-title', `${b.currency} 账户可用余额`));
      left.appendChild(el('div', 'agy-q-sub', `充值 ${b.toppedUp} · 赠金 ${b.granted}`));
      row.appendChild(left);
      const right = el('div', 'agy-q-right');
      const sym = b.currency === 'USD' ? '$' : (b.currency === 'CNY' ? '¥' : `${b.currency} `);
      right.appendChild(el('span', 'agy-q-pct', `${sym}${b.total}`));
      row.appendChild(right);
      card.appendChild(row);
    }
    wrap.appendChild(card);
    parent.appendChild(wrap);
    return;
  }

  if (q.quotaKind === 'credits' && q.connected) {
    const total = Number(q.totalCredits || 0);
    const rem = Number(q.remainingCredits || 0);
    const remRaw = total > 0 ? Math.max(0, Math.min(100, Math.round((rem / total) * 1000) / 10)) : 100;
    const remDisplay = Number.isInteger(remRaw) ? `${remRaw}%` : `${remRaw.toFixed(1)}%`;
    const wrap = el('div', 'agy-q-group');
    const card = el('div', 'agy-q-card');
    const row = el('div', 'agy-q-row');
    const left = el('div', 'agy-q-left');
    left.appendChild(el('div', 'agy-q-title', '账户剩余额度'));
    left.appendChild(el('div', 'agy-q-sub', `剩余 $${rem.toFixed(2)} / 总额 $${total.toFixed(2)}`));
    row.appendChild(left);
    const right = el('div', 'agy-q-right');
    right.appendChild(el('span', 'agy-q-pct', remDisplay));
    right.appendChild(makeQuotaRingSvg(remRaw));
    row.appendChild(right);
    card.appendChild(row);
    wrap.appendChild(card);
    parent.appendChild(wrap);
    return;
  }

  const offBox = el('div', 'quota-offline-box');
  const offTop = el('div', 'quota-offline-title');
  const msg = !q.configured
    ? '该供应商尚未填写 API Key'
    : (q.note || q.error || (q.supported ? '暂未获取到供应商套餐额度' : '该供应商未开放额度查询接口，下方按本机真实调用实时统计'));
  offTop.appendChild(el('span', null, msg));
  offBox.appendChild(offTop);

  if (!opts.inSettings) {
    const offActs = el('div', 'quota-offline-acts');
    if (q.configured && q.quotaKind !== 'ledger') {
      const retryBtn = el('button', 'sval-sm primary', '重试');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', (e) => { e.stopPropagation(); refreshQuota(true); });
      offActs.appendChild(retryBtn);
    }
    const cfgBtn = el('button', 'sval-sm' + (q.configured ? '' : ' primary'), '配置供应商');
    cfgBtn.type = 'button';
    cfgBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeUsagePopover();
      closeAcctPopover();
      if (typeof closeMenu === 'function') closeMenu();
      openSettings('providers');
    });
    offActs.appendChild(cfgBtn);
    offBox.appendChild(offActs);
  }
  parent.appendChild(offBox);
}

let quotaEditor = null; // { mode: 'add'|'edit', kind: 'kimi', id?: string, draft: {...} }

async function saveQuotaPanelSettings(patch, okMsg) {
  try {
    const r = await api('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (r?.settings) S.serverSettings = r.settings;
    await refreshQuota(true);
    if (settingsCtrl) settingsCtrl.refreshIfOpen('account');
    if (okMsg) toast(okMsg);
  } catch (e) {
    toast(e.message || '保存套餐面板失败');
  }
}

function openQuotaPanelEditor(mode, kind, item = null) {
  if (mode === 'edit' && item) {
    quotaEditor = {
      mode: 'edit',
      kind: 'kimi',
      id: item.id,
      draft: {
        label: item.label || '',
        region: item.region || 'cn',
        baseUrl: item.baseUrl || '',
        apiKey: '',
      },
    };
  } else {
    quotaEditor = {
      mode: 'add',
      kind: 'kimi',
      draft: {
        label: '',
        region: 'cn',
        baseUrl: '',
        apiKey: '',
      },
    };
  }
  const pop = $('usagePopover');
  if (pop && !pop.hidden) renderQuotaContent(pop, S.quotaData);
}

function deleteQuotaPanelItem(kind, id, label) {
  const srv = S.serverSettings || {};
  const cur = Array.isArray(srv.kimiCodeAccounts) ? srv.kimiCodeAccounts : [];
  const next = cur.filter((x) => x.id !== id);
  if (next.length === 0 && quotaFilterTab === 'kimi') {
    quotaFilterTab = 'gateway';
    saveQuotaTab('gateway');
  }
  saveQuotaPanelSettings({ kimiCodeAccounts: next }, `已删除 ${label || 'Kimi Code 套餐'}`);
}

function renderQuotaEditorCard(container, opts) {
  if (!quotaEditor) return;
  const ed = quotaEditor;
  const d = ed.draft;
  const card = el('div', 'quota-editor-card');
  const titleRow = el('div', 'quota-editor-title');
  titleRow.appendChild(el('span', null, ed.mode === 'add' ? '添加 Kimi Code 面板' : '编辑 Kimi Code 面板'));
  const xBtn = el('button', 'quota-sec-act-btn');
  xBtn.type = 'button';
  xBtn.title = '取消';
  if (window.kimiIcon) xBtn.appendChild(window.kimiIcon('close'));
  else xBtn.textContent = '✕';
  xBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    quotaEditor = null;
    renderQuotaContent(container, S.quotaData, opts);
  });
  titleRow.appendChild(xBtn);
  card.appendChild(titleRow);

  const grid = el('div', 'quota-editor-grid');

  const row1 = el('div', 'quota-editor-row');
  const nameInp = el('input', 'quota-editor-inp');
  nameInp.value = d.label;
  nameInp.placeholder = '名称（如 Kimi Code 账号）';
  nameInp.addEventListener('input', () => { d.label = nameInp.value; });
  row1.appendChild(nameInp);

  const regSel = el('select', 'quota-editor-sel');
  regSel.style.flex = '0 0 112px';
  for (const [val, txt] of [['cn', '国内 .com'], ['global', '国际 .ai'], ['local', '本机 :58627'], ['custom', '自定义']]) {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = txt;
    if (d.region === val) o.selected = true;
    regSel.appendChild(o);
  }
  regSel.addEventListener('change', () => {
    d.region = regSel.value;
    renderQuotaContent(container, S.quotaData, opts);
  });
  row1.appendChild(regSel);
  grid.appendChild(row1);

  if (d.region === 'custom') {
    const urlRow = el('div', 'quota-editor-row');
    const urlInp = el('input', 'quota-editor-inp');
    urlInp.value = d.baseUrl;
    urlInp.placeholder = '自定义 Base URL（如 https://api.kimi.com/coding/v1）';
    urlInp.addEventListener('input', () => { d.baseUrl = urlInp.value; });
    urlRow.appendChild(urlInp);
    grid.appendChild(urlRow);
  }

  const keyRow = el('div', 'quota-editor-row');
  const keyInp = el('input', 'quota-editor-inp set-input-secret');
  keyInp.type = 'text';
  keyInp.name = 'kimi-api-key';
  keyInp.autocomplete = 'off';
  keyInp.spellcheck = false;
  keyInp.setAttribute('data-lpignore', 'true');
  keyInp.setAttribute('data-1p-ignore', 'true');
  keyInp.value = d.apiKey;
  keyInp.placeholder = ed.mode === 'edit' ? '留空保持原 API Key，输入新 Key 可覆盖' : 'API Key / Bearer Token（可选）';
  keyInp.addEventListener('input', () => { d.apiKey = keyInp.value; });
  keyRow.appendChild(keyInp);
  grid.appendChild(keyRow);

  card.appendChild(grid);

  const acts = el('div', 'quota-editor-acts');
  const cancelBtn = el('button', 'sval-sm', '取消');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    quotaEditor = null;
    renderQuotaContent(container, S.quotaData, opts);
  });
  acts.appendChild(cancelBtn);

  const saveBtn = el('button', 'sval-sm primary', '保存并同步');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const srv = S.serverSettings || {};
    const list = Array.isArray(srv.kimiCodeAccounts) ? srv.kimiCodeAccounts.map((x) => ({ ...x })) : [];
    if (ed.mode === 'add') {
      list.push({
        id: `kimi-${Date.now().toString(36)}`,
        label: d.label.trim() || `Kimi Code 账号 ${list.length + 1}`,
        region: d.region,
        baseUrl: d.baseUrl.trim(),
        apiKey: d.apiKey.trim(),
        enabled: true,
      });
    } else {
      const idx = list.findIndex((x) => x.id === ed.id);
      if (idx >= 0) {
        list[idx] = {
          ...list[idx],
          label: d.label.trim() || list[idx].label,
          region: d.region,
          baseUrl: d.baseUrl.trim(),
          ...(d.apiKey.trim() ? { apiKey: d.apiKey.trim() } : {}),
        };
      }
    }
    quotaEditor = null;
    await saveQuotaPanelSettings({ kimiCodeAccounts: list }, '已更新 Kimi Code 套餐面板');
  });
  acts.appendChild(saveBtn);
  card.appendChild(acts);
  return card;
}

function fmtTokenExact(value) {
  return `${Math.max(0, Number(value || 0)).toLocaleString('zh-CN')} tokens`;
}

function calcCacheHitRate(inputTokens, cachedReadTokens, cachedWriteTokens = 0) {
  const read = Math.max(0, Number(cachedReadTokens || 0));
  const write = Math.max(0, Number(cachedWriteTokens || 0));
  const plain = Math.max(0, Number(inputTokens || 0));
  const denom = plain + read + write;
  if (denom <= 0) return null;
  return Math.min(100, Math.max(0, (read / denom) * 100));
}

function fmtCacheHitRate(pct) {
  if (pct == null || !Number.isFinite(pct)) return '-';
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

function appendTokenModelRows(parent, models, opts = {}) {
  const rangeMode = Boolean(opts.range);
  const list = (Array.isArray(models) ? models.filter((m) => Number(rangeMode ? m.rangeTokens : m.totalTokens) > 0) : [])
    .slice()
    .sort((a, b) => (rangeMode
      ? (Number(b.rangeTokens || 0) - Number(a.rangeTokens || 0) || Number(b.totalTokens || 0) - Number(a.totalTokens || 0))
      : (Number(b.totalTokens || 0) - Number(a.totalTokens || 0) || Number(b.todayTokens || 0) - Number(a.todayTokens || 0))));
  if (!list.length) {
    parent.appendChild(el('div', 'token-empty', '暂无有记录的 Token 消耗'));
    return;
  }
  const wrap = el('div', 'quota-models token-model-list');
  const head = el('div', 'token-model-head');
  head.appendChild(el('span', null, '模型'));
  const labels = el('span', 'token-model-head-vals');
  labels.appendChild(el('span', null, '缓存命中'));
  labels.appendChild(el('span', null, rangeMode ? '范围' : '今日'));
  labels.appendChild(el('span', null, '历史'));
  head.appendChild(labels);
  wrap.appendChild(head);
  for (const m of list) {
    const row = el('div', 'quota-model-row token-model-row');
    const firstValue = rangeMode ? m.rangeTokens : m.todayTokens;
    const firstLabel = rangeMode ? '范围' : '今日';
    const cacheIn = rangeMode ? (m.rangeInputTokens ?? m.inputTokens) : m.todayInputTokens;
    const cacheRead = rangeMode ? (m.rangeCachedReadTokens ?? m.cachedReadTokens) : m.todayCachedReadTokens;
    const cacheWrite = rangeMode ? (m.rangeCachedWriteTokens ?? m.cachedWriteTokens) : m.todayCachedWriteTokens;
    const totalCacheIn = Math.max(0, Number(cacheIn || 0)) + Math.max(0, Number(cacheRead || 0)) + Math.max(0, Number(cacheWrite || 0));
    const hitPct = calcCacheHitRate(cacheIn, cacheRead, cacheWrite);
    const histIn = rangeMode ? (m.historyInputTokens ?? m.inputTokens) : m.inputTokens;
    const histRead = rangeMode ? (m.historyCachedReadTokens ?? m.cachedReadTokens) : m.cachedReadTokens;
    const histWrite = rangeMode ? (m.historyCachedWriteTokens ?? m.cachedWriteTokens) : m.cachedWriteTokens;
    const histHitPct = calcCacheHitRate(histIn, histRead, histWrite);
    row.title = `${m.displayName || m.rawModel || m.model} · ${firstLabel}缓存命中 ${fmtCacheHitRate(hitPct)} · ${firstLabel} ${fmtTokenExact(firstValue)} · 历史 ${fmtTokenExact(m.totalTokens)}`;
    const leftName = el('span', 'quota-model-name');
    if (window.vendorIconEl) leftName.appendChild(window.vendorIconEl({ id: m.rawId || m.model, name: m.displayName || m.rawModel, providerName: m.providerName }, 'vendor-ico-sm'));
    const nameBlock = el('span', 'token-model-names');
    nameBlock.appendChild(el('span', 'token-model-title', m.displayName || m.rawModel || formatSubModelLabel(m.model)));
    if (m.providerName) nameBlock.appendChild(el('span', 'token-model-provider', m.providerName));
    leftName.appendChild(nameBlock);
    row.appendChild(leftName);
    const vals = el('span', 'token-model-values');
    const cacheEl = el('span', 'token-model-cache' + (hitPct == null ? ' is-empty' : ''), fmtCacheHitRate(hitPct));
    cacheEl.title = `${firstLabel}命中 ${fmtCacheHitRate(hitPct)}（${fmtTokenExact(cacheRead)} / ${fmtTokenExact(totalCacheIn)}）· 历史命中 ${fmtCacheHitRate(histHitPct)}`;
    const today = el('span', 'token-model-today', fmtCount(firstValue || 0));
    today.title = `${firstLabel} ${fmtTokenExact(firstValue)}`;
    const total = el('span', 'token-model-total', fmtCount(m.totalTokens || 0));
    total.title = `历史 ${fmtTokenExact(m.totalTokens)}`;
    vals.appendChild(cacheEl);
    vals.appendChild(today);
    vals.appendChild(total);
    row.appendChild(vals);
    wrap.appendChild(row);
  }
  parent.appendChild(wrap);
}

function appendTokenUsageSummary(parent, stats, opts = {}) {
  const usage = stats || {};
  const block = el('div', 'token-usage-summary');
  const usageHd = el('div', 'quota-sec-hd');
  usageHd.appendChild(el('span', 'quota-sec-title', opts.title || 'Token 消耗'));
  usageHd.appendChild(el('span', 'token-realtime-note', '接口实际上报'));
  block.appendChild(usageHd);
  const grid = el('div', 'quota-grid token-summary-grid');
  const todayCachedRead = Number(usage.todayCachedReadTokens || 0);
  const todayTotalInput = Number(usage.todayInputTokens || 0) + todayCachedRead + Number(usage.todayCachedWriteTokens || 0);
  const todayHitPct = calcCacheHitRate(usage.todayInputTokens, usage.todayCachedReadTokens, usage.todayCachedWriteTokens);
  const totalCachedRead = Number(usage.cachedReadTokens || 0);
  const totalInputAll = Number(usage.inputTokens || 0) + totalCachedRead + Number(usage.cachedWriteTokens || 0);
  const historyHitPct = calcCacheHitRate(usage.inputTokens, usage.cachedReadTokens, usage.cachedWriteTokens);
  for (const [label, displayVal, sub, tip] of [
    ['今日消耗', fmtCount(usage.todayTokens || 0), `${usage.todayTurns || 0} 次有用量记录`, fmtTokenExact(usage.todayTokens)],
    ['历史累计', fmtCount(usage.totalTokens || 0), `${usage.turns || 0} 次有用量记录`, fmtTokenExact(usage.totalTokens)],
    ['今日命中率', fmtCacheHitRate(todayHitPct), '今日全部模型', `今日命中 ${fmtTokenExact(todayCachedRead)} / 今日总输入 ${fmtTokenExact(todayTotalInput)}`],
    ['历史命中率', fmtCacheHitRate(historyHitPct), '历史全部模型', `历史命中 ${fmtTokenExact(totalCachedRead)} / 历史总输入 ${fmtTokenExact(totalInputAll)}`],
  ]) {
    const tile = el('div', 'quota-stat token-summary-stat');
    tile.title = tip;
    tile.appendChild(el('span', 'quota-stat-k', label));
    tile.appendChild(el('span', 'quota-stat-v', displayVal));
    tile.appendChild(el('span', 'token-stat-sub', sub));
    grid.appendChild(tile);
  }
  block.appendChild(grid);
  appendTokenModelRows(block, usage.byModel, opts);
  parent.appendChild(block);
  return block;
}

let tokenDashboardDays = 7;
let tokenDashboardStart = '';
let tokenDashboardEnd = '';
let tokenDashboardCustomData = null;
let tokenDashboardExpandedWeek = '';
let tokenDashboardRequestSeq = 0;
let tokenCalendarMonth = '';
let tokenCalendarPendingStart = '';
let tokenCalendarOpen = false;

function tokenCalendarToday() {
  const serverToday = S.quotaData?.gateway?.todayDate;
  if (serverToday) return serverToday;
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function tokenCalendarDateKey(year, month, day) {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function tokenCalendarMoveMonth(delta) {
  const base = tokenCalendarMonth || tokenDashboardEnd || tokenCalendarToday();
  const [y, m] = base.split('-').map(Number);
  const d = new Date(y || new Date().getFullYear(), (m || 1) - 1 + delta, 1);
  tokenCalendarMonth = tokenCalendarDateKey(d.getFullYear(), d.getMonth(), 1);
}

function tokenCalendarYear(value) {
  const base = tokenCalendarMonth || tokenDashboardEnd || tokenCalendarToday();
  const [, m] = base.split('-').map(Number);
  tokenCalendarMonth = tokenCalendarDateKey(Number(value), (m || 1) - 1, 1);
}

function tokenCalendarInRange(key) {
  const end = tokenCalendarPendingStart || tokenDashboardEnd;
  return Boolean(tokenDashboardStart && end && key >= tokenDashboardStart && key <= end);
}

function tokenCalendarDaySelected(key) {
  return tokenCalendarInRange(key);
}

async function selectTokenCalendarDate(container, key) {
  const today = tokenCalendarToday();
  if (today && key > today) return;
  if (!tokenCalendarPendingStart && tokenCalendarInRange(key)) {
    tokenDashboardStart = '';
    tokenDashboardEnd = '';
    tokenCalendarPendingStart = '';
    tokenDashboardCustomData = null;
    tokenDashboardExpandedWeek = '';
    tokenDashboardRequestSeq += 1;
    renderDailyTokenDashboard(container, S.quotaData);
    return;
  }
  if (!tokenCalendarPendingStart) {
    tokenCalendarPendingStart = key;
    tokenDashboardStart = key;
    tokenDashboardEnd = '';
    tokenDashboardCustomData = null;
    renderDailyTokenDashboard(container, S.quotaData);
    return;
  }
  let start = tokenCalendarPendingStart;
  let end = key;
  if (end < start) [start, end] = [end, start];
  tokenCalendarPendingStart = '';
  const seq = ++tokenDashboardRequestSeq;
  try {
    const result = await api(`/api/token-usage?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
    if (seq !== tokenDashboardRequestSeq) return;
    tokenDashboardStart = start;
    tokenDashboardEnd = end;
    tokenDashboardCustomData = result;
    tokenDashboardExpandedWeek = '';
    tokenCalendarOpen = false;
    renderDailyTokenDashboard(container, S.quotaData);
  } catch (e) { toast(e.message || '读取所选日期失败'); }
}

function renderTokenRangeCalendar(container) {
  const base = tokenCalendarMonth || tokenDashboardEnd || tokenDashboardStart || tokenCalendarToday();
  const [year, month] = base.split('-').map(Number);
  if (!year || !month) return;
  tokenCalendarMonth = tokenCalendarDateKey(year, month - 1, 1);
  const today = tokenCalendarToday();
  const card = el('div', 'token-calendar-card');
  const hd = el('div', 'token-calendar-head');
  const prev = el('button', 'token-cal-nav', '‹');
  prev.type = 'button'; prev.title = '上个月'; prev.setAttribute('aria-label', '上个月');
  prev.addEventListener('click', () => { tokenCalendarMoveMonth(-1); renderDailyTokenDashboard(container, S.quotaData); });
  hd.appendChild(prev);
  const title = el('div', 'token-cal-title');
  const yearSelect = el('select', 'token-cal-year');
  yearSelect.setAttribute('aria-label', '选择年份');
  const currentYear = Number((today || `${year}`).slice(0, 4));
  for (let y = currentYear - 5; y <= currentYear + 1; y++) {
    const opt = el('option', null, `${y} 年`);
    opt.value = String(y); opt.selected = y === year; yearSelect.appendChild(opt);
  }
  yearSelect.addEventListener('change', () => { tokenCalendarYear(yearSelect.value); renderDailyTokenDashboard(container, S.quotaData); });
  title.appendChild(yearSelect);
  title.appendChild(el('strong', null, `${month} 月`));
  hd.appendChild(title);
  const next = el('button', 'token-cal-nav', '›');
  next.type = 'button'; next.title = '下个月'; next.setAttribute('aria-label', '下个月');
  next.addEventListener('click', () => { tokenCalendarMoveMonth(1); renderDailyTokenDashboard(container, S.quotaData); });
  hd.appendChild(next);
  card.appendChild(hd);
  const grid = el('div', 'token-calendar-grid');
  for (const label of ['一', '二', '三', '四', '五', '六', '日']) grid.appendChild(el('span', 'token-cal-weekday', label));
  const first = new Date(year, month - 1, 1);
  const daysInMonth = new Date(year, month, 0).getDate();
  const prevDays = new Date(year, month - 1, 0).getDate();
  const leading = (first.getDay() + 6) % 7;
  for (let cell = 0; cell < 42; cell++) {
    const dayOffset = cell - leading + 1;
    const d = new Date(year, month - 1, dayOffset);
    const key = tokenCalendarDateKey(d.getFullYear(), d.getMonth(), d.getDate());
    const outside = d.getMonth() !== month - 1;
    const future = Boolean(today && key > today);
    const inRange = tokenCalendarDaySelected(key);
    const isStart = key === tokenDashboardStart;
    const isEnd = key === (tokenCalendarPendingStart || tokenDashboardEnd);
    const cls = ['token-cal-day', outside ? 'outside' : '', future ? 'future' : '', inRange ? 'in-range' : '', isStart ? 'range-start' : '', isEnd ? 'range-end' : '', key === today ? 'today' : ''].filter(Boolean).join(' ');
    const btn = el('button', cls, String(d.getDate()));
    btn.type = 'button'; btn.disabled = future; btn.dataset.date = key;
    btn.setAttribute('aria-label', `${key}${isStart ? '，开始日期' : ''}${isEnd && !isStart ? '，结束日期' : ''}`);
    btn.setAttribute('aria-pressed', inRange ? 'true' : 'false');
    btn.addEventListener('click', () => selectTokenCalendarDate(container, key));
    grid.appendChild(btn);
  }
  card.appendChild(grid);
  const foot = el('div', 'token-cal-foot');
  const rangeText = tokenDashboardStart && tokenDashboardEnd
    ? `${tokenDashboardStart} 至 ${tokenDashboardEnd}`
    : (tokenCalendarPendingStart ? `开始：${tokenCalendarPendingStart} · 再点一天作为结束日期` : '先选开始日期，再选结束日期');
  foot.appendChild(el('span', 'token-cal-hint', rangeText));
  const clear = el('button', 'token-cal-clear', '清除选择');
  clear.type = 'button';
  clear.addEventListener('click', () => {
    tokenDashboardStart = ''; tokenDashboardEnd = ''; tokenCalendarPendingStart = ''; tokenDashboardCustomData = null; tokenDashboardExpandedWeek = '';
    tokenDashboardRequestSeq += 1;
    renderDailyTokenDashboard(container, S.quotaData);
  });
  foot.appendChild(clear);
  card.appendChild(foot);
  container.appendChild(card);
}


function emptyTokenDay(date) {
  return { date, turns: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, antigravityTokens: 0, kimiTokens: 0, otherTokens: 0 };
}

function appendTokenDayColumn(chart, day, maxVal) {
  const col = el('div', 'token-day-col');
  const cachedTokens = Number(day.cachedReadTokens || 0) + Number(day.cachedWriteTokens || 0);
  col.title = `${day.date}\n总量 ${fmtTokenExact(day.totalTokens)}\n普通输入 ${fmtTokenExact(day.inputTokens)} · 缓存 ${fmtTokenExact(cachedTokens)} · 输出 ${fmtTokenExact(day.outputTokens)}\nAntigravity ${fmtTokenExact(day.antigravityTokens)} · Kimi ${fmtTokenExact(day.kimiTokens)} · 其他 ${fmtTokenExact(day.otherTokens)}`;
  col.appendChild(el('span', 'token-day-amount', day.totalTokens ? fmtCount(day.totalTokens) : ''));
  const track = el('span', 'token-day-track');
  const bar = el('span', 'token-day-bar');
  bar.style.height = `${day.totalTokens ? Math.max(3, Math.round((day.totalTokens / maxVal) * 100)) : 0}%`;
  for (const cat of ['antigravity', 'kimi', 'other']) {
    const val = Number(day[`${cat}Tokens`] || 0);
    if (!val) continue;
    const seg = el('i', `token-day-seg ${cat}`);
    seg.style.flexGrow = String(val);
    bar.appendChild(seg);
  }
  track.appendChild(bar);
  col.appendChild(track);
  col.appendChild(el('span', 'token-day-label', day.date.slice(5).replace('-', '/')));
  chart.appendChild(col);
}

function appendDailyTokenChart(parent, days, className = '') {
  const chart = el('div', `token-bar-chart ${className}`.trim());
  chart.style.setProperty('--bar-count', String(Math.max(1, days.length)));
  const maxVal = Math.max(1, ...days.map((d) => Number(d.totalTokens || 0)));
  days.forEach((day) => appendTokenDayColumn(chart, day, maxVal));
  parent.appendChild(chart);
}

function appendWeeklyTokenChart(parent, days, expandedWeek) {
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  const sums = weeks.map((week) => week.reduce((sum, d) => sum + Number(d.totalTokens || 0), 0));
  const maxVal = Math.max(1, ...sums);
  const chart = el('div', 'token-week-chart');
  chart.style.setProperty('--week-count', String(Math.min(5, weeks.length)));
  weeks.forEach((week, i) => {
    const total = sums[i];
    const btn = el('button', 'token-week-col');
    btn.type = 'button';
    btn.title = `${week[0].date} 至 ${week[week.length - 1].date}\n本周合计 ${fmtTokenExact(total)}\n点击查看每天明细`;
    btn.setAttribute('aria-label', `查看 ${week[0].date} 至 ${week[week.length - 1].date} 每日用量`);
    btn.appendChild(el('span', 'token-week-amount', total ? fmtCount(total) : '0'));
    const track = el('span', 'token-week-track');
    const bar = el('span', 'token-week-bar');
    bar.style.height = `${total ? Math.max(3, Math.round((total / maxVal) * 100)) : 0}%`;
    for (const cat of ['antigravity', 'kimi', 'other']) {
      const val = week.reduce((sum, d) => sum + Number(d[`${cat}Tokens`] || 0), 0);
      if (!val) continue;
      const seg = el('i', `token-day-seg ${cat}`);
      seg.style.flexGrow = String(val);
      bar.appendChild(seg);
    }
    track.appendChild(bar);
    btn.appendChild(track);
    btn.appendChild(el('span', 'token-week-label', `${week[0].date.slice(5).replace('-', '/')}–${week[week.length - 1].date.slice(5).replace('-', '/')}`));
    btn.addEventListener('click', () => {
      tokenDashboardExpandedWeek = week[0].date;
      const box = parent.closest('.token-dashboard');
      if (box) renderDailyTokenDashboard(box, S.quotaData);
    });
    chart.appendChild(btn);
  });
  parent.appendChild(chart);
}

function shiftLocalDateKey(key, delta) {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, m - 1, d, 12);
  date.setDate(date.getDate() + delta);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

async function selectTokenPresetRange(container, preset) {
  const today = tokenCalendarToday();
  const end = preset === 'yesterday' ? shiftLocalDateKey(today, -1) : today;
  const start = end;
  tokenDashboardDays = preset;
  tokenDashboardStart = start;
  tokenDashboardEnd = end;
  tokenDashboardCustomData = null;
  tokenDashboardExpandedWeek = '';
  tokenCalendarPendingStart = '';
  tokenCalendarOpen = false;
  const seq = ++tokenDashboardRequestSeq;
  renderDailyTokenDashboard(container, S.quotaData);
  try {
    const result = await api('/api/token-usage?start=' + encodeURIComponent(start) + '&end=' + encodeURIComponent(end));
    if (seq !== tokenDashboardRequestSeq) return;
    tokenDashboardCustomData = result;
    renderDailyTokenDashboard(container, S.quotaData);
  } catch (e) {
    if (seq === tokenDashboardRequestSeq) toast(e.message || '读取所选日期失败');
  }
}

function renderDailyTokenDashboard(container, data) {
  if (!container) return;
  container.innerHTML = '';
  const gw = data?.gateway || {};
  const allDaily = Array.isArray(gw.daily) ? gw.daily : [];
  const todayKey = gw.todayDate || tokenCalendarToday();
  const today = allDaily.find((d) => d.date === todayKey) || emptyTokenDay(todayKey);
  const isCustom = tokenDashboardDays === 'custom';
  const isDateRange = isCustom || tokenDashboardDays === 'today' || tokenDashboardDays === 'yesterday';
  const custom = tokenDashboardCustomData;
  const [todayYear, todayMonth, todayDay] = todayKey.split('-').map(Number);
  const weekDay = new Date(todayYear, (todayMonth || 1) - 1, todayDay || 1, 12).getDay();
  const weekStart = shiftLocalDateKey(todayKey, -((weekDay + 6) % 7));
  const monthPrefix = todayKey.slice(0, 7);
  const sumDaily = (predicate) => allDaily.reduce((sum, d) => sum + (predicate(d) ? Number(d.totalTokens || 0) : 0), 0);
  const monthTokens = sumDaily((d) => d.date >= monthPrefix + '-01' && d.date <= todayKey);
  const weekTokens = sumDaily((d) => d.date >= weekStart && d.date <= todayKey);

  const cards = el('div', 'token-dash-cards');
  const cardData = [
    ['历史总消耗', gw.totalTokens, ''],
    ['本月消耗', monthTokens, ''],
    ['本周消耗', weekTokens, ''],
    ['今日消耗', today.totalTokens, 'primary'],
  ];
  for (const [label, value, cls] of cardData) {
    const card = el('div', ('token-dash-stat ' + cls).trim());
    card.title = fmtTokenExact(value);
    card.appendChild(el('span', 'token-dash-stat-label', label));
    card.appendChild(el('strong', 'token-dash-stat-value', fmtCount(value || 0)));
    cards.appendChild(card);
  }
  container.appendChild(cards);

  const head = el('div', 'token-dash-head');
  const controls = el('div', 'token-dash-controls');
  const range = el('div', 'token-range-switch');
  for (const days of ['today', 'yesterday', 7, 30, 'custom']) {
    const label = days === 'today' ? '今天' : days === 'yesterday' ? '昨天' : days === 'custom' ? '自定义' : '近 ' + days + ' 天';
    const active = days === 'custom' ? isCustom && tokenCalendarOpen : tokenDashboardDays === days;
    const btn = el('button', active ? 'on' : '', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (days === 'custom' && custom && tokenDashboardStart && tokenDashboardEnd) {
      btn.title = '已选择 ' + tokenDashboardStart + ' 至 ' + tokenDashboardEnd + '，点击重新选择';
    }
    btn.addEventListener('click', () => {
      if (days === 'today' || days === 'yesterday') {
        selectTokenPresetRange(container, days);
        return;
      }
      tokenDashboardDays = days;
      tokenDashboardExpandedWeek = '';
      tokenCalendarOpen = days === 'custom';
      tokenCalendarPendingStart = '';
      tokenDashboardRequestSeq += 1;
      if (days === 'custom') {
        const monthBase = tokenDashboardEnd || todayKey;
        tokenCalendarMonth = monthBase.slice(0, 7) + '-01';
      }
      tokenDashboardStart = '';
      tokenDashboardEnd = '';
      tokenDashboardCustomData = null;
      renderDailyTokenDashboard(container, data);
    });
    range.appendChild(btn);
  }
  controls.appendChild(range);
  head.appendChild(controls);
  container.appendChild(head);
  if (isCustom && tokenCalendarOpen) renderTokenRangeCalendar(container);

  const chartCard = el('div', 'token-chart-card');
  const chartHead = el('div', 'token-chart-head');
  chartHead.appendChild(el('span', 'token-chart-title', 'Token 消耗趋势'));
  const legend = el('div', 'token-chart-legend');
  for (const [cls, text] of [['antigravity', 'Antigravity'], ['kimi', 'Kimi'], ['other', '其他']]) {
    const item = el('span', 'token-legend-item');
    item.appendChild(el('i', `token-legend-dot ${cls}`));
    item.appendChild(document.createTextNode(text));
    legend.appendChild(item);
  }
  chartHead.appendChild(legend);
  chartCard.appendChild(chartHead);

  const days = isDateRange ? (custom?.daily || []) : allDaily.slice(-Number(tokenDashboardDays));
  const weekly = isDateRange ? days.length > 14 : tokenDashboardDays === 30;
  if (days.length) chartCard.appendChild(el('div', 'token-chart-range-label', `${days[0].date} 至 ${days[days.length - 1].date} · ${days.length} 天`));
  if (weekly && tokenDashboardExpandedWeek) {
    const week = days.filter((d) => d.date >= tokenDashboardExpandedWeek && d.date < shiftLocalDateKey(tokenDashboardExpandedWeek, 7));
    const weekHead = el('div', 'token-expanded-head');
    weekHead.appendChild(el('span', null, `${tokenDashboardExpandedWeek} 起每日明细`));
    const back = el('button', 'token-back-weeks', '返回按周汇总');
    back.type = 'button';
    back.addEventListener('click', () => { tokenDashboardExpandedWeek = ''; renderDailyTokenDashboard(container, data); });
    weekHead.appendChild(back);
    chartCard.appendChild(weekHead);
    appendDailyTokenChart(chartCard, week, 'token-expanded-daily');
  } else if (weekly) {
    chartCard.appendChild(el('div', 'token-grouped-tip', '按周汇总，点击任意一周可展开每日明细。'));
    appendWeeklyTokenChart(chartCard, days, tokenDashboardExpandedWeek);
  } else if (days.length) {
    appendDailyTokenChart(chartCard, days);
  } else {
    chartCard.appendChild(el('div', 'token-empty', isCustom ? '请选择开始日期和结束日期' : '该范围暂无记录'));
  }
  container.appendChild(chartCard);

  const detail = el('div', 'token-dash-detail');
  const detailHead = el('div', 'token-chart-head');
  detailHead.appendChild(el('span', 'token-chart-title', isDateRange ? '所选范围模型明细' : '模型消耗明细'));
  detailHead.appendChild(el('span', 'token-realtime-note', isDateRange ? '范围 / 历史' : '今日 / 历史'));
  detail.appendChild(detailHead);
  if (isDateRange && custom) {
    const historyByModel = new Map((gw.byModel || []).map((m) => [m.model, m]));
    const models = (custom.byModel || []).map((m) => {
      const hm = historyByModel.get(m.model);
      return {
        ...m,
        rangeTokens: m.totalTokens,
        rangeInputTokens: m.inputTokens,
        rangeCachedReadTokens: m.cachedReadTokens,
        rangeCachedWriteTokens: m.cachedWriteTokens,
        totalTokens: hm?.totalTokens || m.totalTokens,
        historyInputTokens: hm?.inputTokens ?? m.inputTokens,
        historyCachedReadTokens: hm?.cachedReadTokens ?? m.cachedReadTokens,
        historyCachedWriteTokens: hm?.cachedWriteTokens ?? m.cachedWriteTokens,
      };
    });
    appendTokenModelRows(detail, models, { range: true });
  } else if (!isDateRange) {
    appendTokenModelRows(detail, gw.byModel || []);
  } else {
    detail.appendChild(el('div', 'token-empty', '选择日期后显示各模型用量'));
  }
  container.appendChild(detail);
  container.appendChild(el('div', 'token-dash-foot', '仅统计模型接口返回的真实 Token 用量；总量包含普通输入、缓存读取/写入和输出，不按文字长度估算。'));
}

function renderQuotaContent(container, data, opts = {}) {
  if (!container) return;
  const prevScrollTop = container.querySelector('.quota-scroll')?.scrollTop || 0;
  container.innerHTML = '';
  const d = data || S.quotaData || {};
  const acc = d.account || accountDisplay();
  const gw = d.gateway || S.gatewayTotals || { sessions: 0, turns: 0, todayTurns: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, todayTokens: 0, byModel: [] };
  const gq = d.googleQuota || { connected: false, groups: [] };
  const kimiList = Array.isArray(d.kimiCode)
    ? d.kimiCode
    : (Array.isArray(S.serverSettings?.kimiCodeAccounts) ? S.serverSettings.kimiCodeAccounts.filter((k) => k.enabled !== false) : []);

  const provList = getQuotaProvidersList(d);
  const standaloneKimiList = getStandaloneLegacyKimiList(d, provList);

  if (!opts.inSettings) {
    const tabs = [
      ...(standaloneKimiList.length
        ? [['kimi', standaloneKimiList.length > 1 ? `Kimi Code (${standaloneKimiList.length})` : 'Kimi Code', 'vendor-kimi']]
        : []),
      ['gateway', 'Antigravity', 'vendor-google'],
      ...provList.map((p) => [`prov:${p.id}`, p.name || p.id, getProviderIconName(p)]),
    ];

    if (!tabs.some((t) => t[0] === quotaFilterTab)) {
      const kimiProv = quotaFilterTab === 'kimi' ? provList.find((p) => p.vendor === 'kimi') : null;
      quotaFilterTab = kimiProv ? `prov:${kimiProv.id}` : tabs[0][0];
      saveQuotaTab(quotaFilterTab);
    }

    const hd = el('div', 'quota-head');
    const tabBar = el('div', 'quota-tabs');
    for (const [id, text, iconName] of tabs) {
      const tb = el('button', 'quota-tab-pill' + (quotaFilterTab === id ? ' on' : ''));
      tb.type = 'button';
      if (iconName && window.kimiIcon) tb.appendChild(window.kimiIcon(iconName, 'vendor-ico-sm'));
      tb.appendChild(document.createTextNode(text));
      tb.addEventListener('click', (e) => {
        e.stopPropagation();
        quotaFilterTab = id;
        saveQuotaTab(id);
        renderQuotaContent(container, d, opts);
        updateUsageFabBadge(d);
      });
      tabBar.appendChild(tb);
    }
    hd.appendChild(tabBar);

    const acts = el('div', 'quota-head-acts');
    if (quotaFilterTab === 'kimi' && standaloneKimiList.length) {
      const addBtn = el('button', 'quota-refresh-btn');
      addBtn.type = 'button';
      addBtn.title = '添加 Kimi Code 额度面板';
      if (window.kimiIcon) addBtn.appendChild(window.kimiIcon('plus'));
      addBtn.appendChild(el('span', null, '新增'));
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openQuotaPanelEditor('add', 'kimi');
      });
      acts.appendChild(addBtn);
    }
    if (acts.childElementCount) hd.appendChild(acts);
    container.appendChild(hd);
  }

  const activeTab = opts.inSettings ? 'all' : quotaFilterTab;
  const scroll = el('div', opts.inSettings ? 'quota-set-wrap' : 'quota-scroll');

  if (!opts.inSettings && quotaEditor) {
    scroll.appendChild(renderQuotaEditorCard(container, opts));
  }

  if ((activeTab === 'all' || activeTab === 'kimi') && standaloneKimiList.length) {
    for (const kAcc of standaloneKimiList) {
      const secK = el('div', 'quota-sec');
      if (opts.inSettings) {
        const hdK = el('div', 'quota-sec-hd');
        const kTitle = el('span', 'quota-sec-title');
        if (window.kimiIcon) kTitle.appendChild(window.kimiIcon('vendor-kimi', 'vendor-ico-sm'));
        const regionSuffix = kAcc.region === 'global'
          ? '.ai'
          : (kAcc.region === 'local' ? '本机' : (kAcc.region === 'custom' ? '自定义' : '.com'));
        kTitle.appendChild(document.createTextNode(`${kAcc.label || 'Kimi Code'} (${regionSuffix})`));
        hdK.appendChild(kTitle);

        const hdBadges = el('span', 'quota-sec-badges');
        if (!kAcc.connected) {
          hdBadges.appendChild(el('span', 'quota-tag off', kAcc.configured ? '同步失败' : '未配置'));
        }
        if (hdBadges.children.length) hdK.appendChild(hdBadges);
        secK.appendChild(hdK);
      }

      const kWins = kAcc.connected ? normalizeKimiUsages(kAcc.usages) : [];
      if (kAcc.connected && kWins.length) {
        appendKimiQuotaCards(secK, kAcc, kWins, opts);
      } else {
        const offBox = el('div', 'quota-offline-box');
        const offTop = el('div', 'quota-offline-title');
        offTop.appendChild(el('span', null, kAcc.configured ? (kAcc.error || 'Kimi Code 额度返回为空') : '尚未填写 API Key'));
        offBox.appendChild(offTop);
        if (!opts.inSettings) {
          const offActs = el('div', 'quota-offline-acts');
          if (kAcc.configured) {
            const retryBtn = el('button', 'sval-sm primary', '重试');
            retryBtn.type = 'button';
            retryBtn.addEventListener('click', (e) => { e.stopPropagation(); refreshQuota(true); });
            offActs.appendChild(retryBtn);
          }
          const cfgBtn = el('button', 'sval-sm' + (kAcc.configured ? '' : ' primary'), '编辑配置');
          cfgBtn.type = 'button';
          cfgBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openQuotaPanelEditor('edit', 'kimi', kAcc);
          });
          offActs.appendChild(cfgBtn);
          const delBtn = el('button', 'sval-sm', '删除此卡片');
          delBtn.type = 'button';
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            deleteQuotaPanelItem('kimi', kAcc.id, kAcc.label);
          });
          offActs.appendChild(delBtn);
          offBox.appendChild(offActs);
        }
        secK.appendChild(offBox);
      }
      scroll.appendChild(secK);
    }
  }

  // Section 2: Antigravity 额度与本机 Token 统计
  if (activeTab === 'all' || activeTab === 'gateway') {
    const secGw = el('div', 'quota-sec');
    if (opts.inSettings) {
      const secGwHd = el('div', 'quota-sec-hd');
      const gTitle = el('span', 'quota-sec-title');
      if (window.kimiIcon) gTitle.appendChild(window.kimiIcon('vendor-google', 'vendor-ico-sm'));
      gTitle.appendChild(document.createTextNode('Antigravity'));
      secGwHd.appendChild(gTitle);
      secGw.appendChild(secGwHd);
    }

    appendGoogleQuotaCards(secGw, gq, opts);

    scroll.appendChild(secGw);
  }

  // Section 3: 自动为已添加的任意自定义模型供应商生成额度与用量面板
  const matchedProvs = activeTab === 'all'
    ? provList
    : provList.filter((p) => (`prov:${p.id}`) === activeTab);
  for (const prov of matchedProvs) {
    const secP = el('div', 'quota-sec');
    appendProviderQuotaCards(secP, prov, opts);
    scroll.appendChild(secP);
  }

  // 额度页签切换套餐信息；自定义供应商标签展示该供应商自身 Token 消耗
  if (!opts.inSettings) {
    const activeProv = activeTab.startsWith('prov:')
      ? provList.find((p) => (`prov:${p.id}`) === activeTab)
      : null;
    const secUsage = el('div', 'quota-sec quota-usage-all');
    if (activeProv) {
      const pUsage = activeProv.tokenUsage || {
        turns: 0, todayTurns: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, todayTokens: 0,
        cachedReadTokens: 0, cachedWriteTokens: 0, todayInputTokens: 0, todayCachedReadTokens: 0, todayCachedWriteTokens: 0, byModel: [],
      };
      appendTokenUsageSummary(secUsage, pUsage, { title: `${activeProv.name || activeProv.id} 本机 Token 消耗` });
    } else {
      appendTokenUsageSummary(secUsage, gw, { title: '本机 Token 消耗（全部模型）' });
    }
    scroll.appendChild(secUsage);
  }

  container.appendChild(scroll);
  if (prevScrollTop > 0) scroll.scrollTop = prevScrollTop;
}

async function refreshQuota(showSpinner = false) {
  if (quotaLoading && !showSpinner) return S.quotaData;
  quotaLoading = true;
  if ($('usagePopover') && !$('usagePopover').hidden) {
    renderQuotaContent($('usagePopover'), S.quotaData);
    clampBarPopoverPosition($('usagePopover'), '--usage-pop-shift');
  }
  if ($('acctPopover') && !$('acctPopover').hidden) renderAcctPopover();
  let modelsOutOfSync = false;
  try {
    const r = await api('/api/quota' + (showSpinner ? '?refresh=1' : ''));
    S.quotaData = r;
    if (r.gateway) S.gatewayTotals = r.gateway;
    const nextPlan = r.googleQuota?.plan || r.google?.plan;
    const nextEmail = r.googleQuota?.email || r.google?.email;
    if ((r.account || nextPlan || nextEmail) && S.serverSettings) {
      S.serverSettings.account = {
        ...(S.serverSettings.account || {}),
        ...(r.account || {}),
        ...(nextPlan ? { plan: nextPlan } : {}),
        ...(nextEmail && !r.activeGoogleAccountId && !r.account?.loggedOut ? { email: nextEmail } : {}),
      };
      paintAccount();
    }
    if (Array.isArray(r.acpModels) && r.acpModels.length) {
      const curIds = new Set((S.models || []).filter((m) => !m.custom).map((m) => m.id));
      modelsOutOfSync = r.acpModels.some((m) => !curIds.has(m.id)) || curIds.size !== r.acpModels.length;
    }
    updateUsageFabBadge(r);
  } catch { /* keep prior data */ } finally {
    quotaLoading = false;
  }
  if (modelsOutOfSync) {
    refreshAccountModelsAndState({ forceRestart: false, silent: true }).catch(() => {});
  }
  if ($('usagePopover') && !$('usagePopover').hidden) {
    renderQuotaContent($('usagePopover'), S.quotaData);
    clampBarPopoverPosition($('usagePopover'), '--usage-pop-shift');
  }
  if ($('acctPopover') && !$('acctPopover').hidden) renderAcctPopover();
  if (settingsCtrl) settingsCtrl.refreshIfOpen('account');
  return S.quotaData;
}

function stopQuotaPolling() {
  if (quotaPollTimer) {
    clearInterval(quotaPollTimer);
    quotaPollTimer = null;
  }
}

function closeUsagePopover() {
  const pop = $('usagePopover');
  const fab = $('usageFab');
  animateOutAndHide(pop, 150, () => {
    if (typeof syncStatusPillsBarVisibility === 'function') syncStatusPillsBarVisibility();
  });
  if (fab) {
    fab.classList.remove('open');
    fab.setAttribute('aria-expanded', 'false');
  }
  quotaEditor = null;
  stopQuotaPolling();
}

function openUsagePopover() {
  if (typeof isGeminiModalOpen === 'function' && isGeminiModalOpen()) return;
  if ($('chatCol')?.classList.contains('is-empty')) {
    if (typeof openSettings === 'function') openSettings('account');
    return;
  }
  const pop = $('usagePopover');
  const fab = $('usageFab');
  if (!pop || !fab) return;
  cancelAnimatedClose(pop);
  closeMenu();
  closeSessionMenu();
  closeAcctPopover();
  if (S.bgAgentsPopOpen) {
    S.bgAgentsPopOpen = false;
    $('bgAgentsBtn')?.setAttribute('aria-expanded', 'false');
    renderBgAgentsBar();
  }
  if (S.stepsExpanded) {
    S.stepsExpanded = false;
    renderStepsDock();
  }
  pop.hidden = false;
  if ($('bgAgentsBar')) $('bgAgentsBar').hidden = false;
  fab.classList.add('open');
  fab.setAttribute('aria-expanded', 'true');
  renderQuotaContent(pop, S.quotaData);
  clampBarPopoverPosition(pop, '--usage-pop-shift');
  refreshQuota(true);
  stopQuotaPolling();
  quotaPollTimer = setInterval(() => {
    if (!pop.hidden) refreshQuota(false);
    else stopQuotaPolling();
  }, 20000);
}

if ($('usageFab')) {
  $('usageFab').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = $('usagePopover');
    if (pop && !pop.hidden) closeUsagePopover();
    else openUsagePopover();
  });
}

