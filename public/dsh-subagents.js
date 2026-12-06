'use strict';

/* ── Kimi Code 1:1 Subagents (Inline Cards, Live Right Inspector & Background Popover) ── */
const SUB_BRANCH_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M6 8.5v2a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4v-2"/><path d="M12 14.5v1"/></svg>';
const SUB_BOT_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7" width="16" height="12" rx="3.5"/><path d="M12 7V4"/><circle cx="12" cy="3" r="1"/><circle cx="9.5" cy="13" r="1.2" fill="currentColor" stroke="none"/><circle cx="14.5" cy="13" r="1.2" fill="currentColor" stroke="none"/><path d="M9.5 16h5"/></svg>';
const SUB_CLOCK_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
let bgAgentsTimer = null;
let subRightLiveCtx = null;

function formatSubModelLabel(modelId) {
  if (!modelId) return S.modelId || '当前模型';
  const found = (S.models || []).find((m) => m.id === modelId);
  return found ? (found.displayName || found.name || modelId) : String(modelId).replace(/^custom:[^:]+:/, '');
}

function fmtElapsedSec(startedAt, endedAt) {
  const sec = Math.max(0, Math.floor(((endedAt || Date.now()) - (startedAt || Date.now())) / 1000));
  if (sec < 60) return `${sec}秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}分${s}秒`;
}

function resetSubagentsState() {
  if (bgAgentsTimer) { clearInterval(bgAgentsTimer); bgAgentsTimer = null; }
  S.subagents.clear();
  S.subagentNodes.clear();
  S.subagentGroupEl = null;
  S.subagentGroupOpen = null;
  S.activeSubagentId = null;
  S.bgAgentsPopOpen = false;
  subRightLiveCtx = null;
  if ($('bgAgentsPopover')) $('bgAgentsPopover').hidden = true;
  renderBgAgentsBar();
  S.rpTabs = S.rpTabs.filter((t) => t.kind !== 'agent' && t.kind !== 'swarm');
  if (S.rightTab === 'agent' || S.rightTab === 'swarm') {
    S.rpActiveId = S.rpTabs[0]?.id || null;
    S.rightTab = S.rpTabs[0]?.kind || 'launcher';
    if ($('rightPanel')) {
      $('rightPanel').hidden = true;
      syncRightPanelIcon();
    }
  }
}

function upsertSubagentRecord(sub, opts = {}) {
  if (!sub || !sub.id) return null;
  const prev = S.subagents.get(sub.id);
  if (opts.preferExisting && prev) {
    const merged = {
      ...sub,
      ...prev,
      events: Array.isArray(prev.events) && prev.events.length ? prev.events : (Array.isArray(sub.events) ? sub.events : []),
    };
    S.subagents.set(sub.id, merged);
    return merged;
  }
  const merged = prev
    ? { ...prev, ...sub, events: Array.isArray(sub.events) && sub.events.length ? sub.events : (prev.events || []) }
    : { ...sub, events: Array.isArray(sub.events) ? sub.events : [] };
  S.subagents.set(sub.id, merged);
  return merged;
}

function buildSubagentSubline(sub) {
  const type = sub.agentType || 'explore';
  const modelTxt = formatSubModelLabel(sub.model);
  const effTxt = sub.thought ? (EFFORT_LABEL[sub.thought] || sub.thought) : '';
  return [type, modelTxt, effTxt, Number(sub.turnCount || 1) > 1 ? `第 ${sub.turnCount} 轮` : ''].filter(Boolean).join(' · ');
}

function syncSubagentCardEl(card, sub) {
  if (!card || !sub) return;
  card.classList.toggle('active', S.activeSubagentId === sub.id && !$('rightPanel')?.hidden && S.rightTab === 'agent');
  card.setAttribute('aria-label', `查看子 Agent「${sub.description || '子代理任务'}」的完整对话`);
  const titleEl = card.querySelector('.agent-card-title');
  if (titleEl) titleEl.textContent = sub.description || '子代理任务';
  const subEl = card.querySelector('.agent-card-sub');
  if (subEl) subEl.textContent = buildSubagentSubline(sub);
}

function makeAgentCardDraggable(card, sub) {
  if (!card || !sub) return;
  card.draggable = true;
  card.addEventListener('dragstart', (e) => {
    if (!e.dataTransfer) return;
    card.classList.add('is-dragging');
    const payload = { id: sub.id, label: sub.description || '子代理任务', model: formatSubModelLabel(sub.model) };
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('application/x-agy-subagent', JSON.stringify(payload));
    e.dataTransfer.setData('text/plain', `@子代理「${payload.label}」`);
  });
  card.addEventListener('dragend', () => card.classList.remove('is-dragging'));
}

function buildSubagentCardNode(sub) {
  const card = el('button', 'agent-card');
  card.type = 'button';
  card.dataset.subId = sub.id;
  card.title = '点击查看完整对话，也可以拖到输入框中引用';
  const bot = el('span', 'agent-card-ico');
  bot.innerHTML = SUB_BOT_SVG;
  card.appendChild(bot);

  const main = el('span', 'agent-card-main');
  main.appendChild(el('span', 'agent-card-title', sub.description || '子代理任务'));
  main.appendChild(el('span', 'agent-card-sub', buildSubagentSubline(sub)));
  card.appendChild(main);

  card.addEventListener('click', () => openSubagentInspector(sub.id));
  makeAgentCardDraggable(card, sub);
  syncSubagentCardEl(card, sub);
  return card;
}

function findTrailingSubagentGroup(host) {
  if (!host) return null;
  let node = host.lastElementChild;
  if (node && node === liveStatusEl) node = node.previousElementSibling;
  return node && node.classList?.contains('subagent-group') ? node : null;
}

function populateSubagentGroupEl(grp) {
  if (!grp) return;
  const ids = Array.isArray(grp._subIds) ? grp._subIds : [];
  const subs = ids
    .map((id) => S.subagents.get(id))
    .filter(Boolean)
    .sort((a, b) => (a.seq || 0) - (b.seq || 0) || (a.startedAt || 0) - (b.startedAt || 0));
  if (!subs.length) return;

  const isOpen = grp._isOpen !== undefined ? Boolean(grp._isOpen) : true;
  grp._isOpen = isOpen;
  grp.classList.toggle('open', isOpen);
  grp.innerHTML = '';

  const hd = el('button', 'sg-head');
  hd.type = 'button';
  hd.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  hd.title = isOpen ? '收起子 Agent' : '展开子 Agent';
  const ico = el('span', 'subagent-head-ico');
  ico.innerHTML = SUB_BRANCH_SVG;
  hd.appendChild(ico);
  hd.appendChild(el('span', 'sg-title', `Agent ${subs.length}`));
  const chev = el('span', 'sg-chev');
  if (window.kimiIcon) chev.appendChild(window.kimiIcon('chevron-right'));
  else chev.textContent = '›';
  hd.appendChild(chev);
  hd.addEventListener('click', () => {
    grp._isOpen = !grp.classList.contains('open');
    grp.classList.toggle('open', grp._isOpen);
    hd.setAttribute('aria-expanded', grp._isOpen ? 'true' : 'false');
    hd.title = grp._isOpen ? '收起子 Agent' : '展开子 Agent';
  });
  grp.appendChild(hd);

  const body = el('div', 'sg-body');
  const listWrap = el('div', 'sg-cat-list');
  for (const sub of subs) {
    const card = buildSubagentCardNode(sub);
    S.subagentNodes.set(sub.id, card);
    listWrap.appendChild(card);
  }
  body.appendChild(listWrap);
  grp.appendChild(body);
}

function renderSubagentCard(sub, isReplay = false) {
  if (!sub || !sub.id) return;
  const record = upsertSubagentRecord(sub, { preferExisting: Boolean(isReplay) }) || sub;
  const existing = S.subagentNodes.get(record.id);
  if (existing && (existing.isConnected || (S._replayHost && S._replayHost.contains(existing)))) {
    syncSubagentCardEl(existing, record);
    return;
  }
  breakAi(isReplay);
  const inRun = typeof isActRunActive === 'function' && isActRunActive();
  const host = inRun ? S.actRun.body : threadHost();
  let grp = findTrailingSubagentGroup(host);
  if (!grp) {
    grp = el('div', 'subagent-group');
    grp._subIds = [];
    grp._isOpen = true;
    if (inRun) host.appendChild(grp);
    else appendToThreadHost(grp);
  }
  if (!grp._subIds.includes(record.id)) grp._subIds.push(record.id);
  populateSubagentGroupEl(grp);
  if (!isReplay) scrollBottom();
}

function updateSubagentCard(sub) {
  if (!sub || !sub.id) return;
  const record = upsertSubagentRecord(sub) || sub;
  const card = S.subagentNodes.get(record.id);
  if (card && (card.isConnected || (S._replayHost && S._replayHost.contains(card)))) {
    syncSubagentCardEl(card, record);
  }
}

async function stopSubagentFromUi(subId) {
  if (!S.sid || !subId) return;
  try {
    await api('/api/session/' + S.sid + '/subagent/' + encodeURIComponent(subId) + '/stop', { method: 'POST' });
  } catch (e) {
    toast(e.message);
  }
}

function subagentOverviewStatus(sub) {
  if (sub.status === 'running') return { key: 'running', label: '运行中' };
  if (sub.status === 'failed') return { key: 'failed', label: '失败' };
  if (sub.status === 'cancelled') return { key: 'cancelled', label: '已停止' };
  if (sub.status === 'closed') return { key: 'closed', label: '已释放' };
  return { key: 'completed', label: '已完成' };
}

function subagentResultPreview(sub) {
  const raw = sub.error || sub.resultText || '';
  return String(raw).replace(/\s+/g, ' ').trim().slice(0, 260);
}

function renderBgAgentsPopover(allSubs = [...S.subagents.values()]) {
  const pop = $('bgAgentsPopover');
  if (!pop) return;
  if (!S.bgAgentsPopOpen) {
    pop.hidden = true;
    return;
  }
  const listScroll = pop.querySelector('.sa-list')?.scrollTop || 0;
  pop.innerHTML = '';

  const running = allSubs.filter((x) => x.status === 'running');
  const hd = el('div', 'sa-hd');
  const titleWrap = el('div', 'sa-title-wrap');
  const ico = el('span', 'bga-ico');
  ico.innerHTML = SUB_BRANCH_SVG;
  titleWrap.appendChild(ico);
  titleWrap.appendChild(el('span', 'sa-title', running.length
    ? `后台 Agent ${running.length} 运行中`
    : `子 Agent ${allSubs.length}`));
  hd.appendChild(titleWrap);
  pop.appendChild(hd);

  const visible = allSubs.slice()
    .sort((a, b) => (a.seq || 0) - (b.seq || 0) || (a.startedAt || 0) - (b.startedAt || 0));
  const list = el('div', 'sa-list');
  if (!visible.length) {
    list.appendChild(el('div', 'sa-empty', '当前会话还没有调用子 Agent。'));
  }
  for (const sub of visible) {
    const status = subagentOverviewStatus(sub);
    const item = el('article', 'sa-item' + (sub.status === 'running' ? ' has-stop' : ''));
    item.dataset.status = status.key;
    const main = el('button', 'sa-main');
    main.type = 'button';
    main.setAttribute('aria-label', `查看子 Agent「${sub.description || '子代理任务'}」的完整对话`);

    const top = el('span', 'sa-item-top');
    top.appendChild(el('span', 'sa-seq', String(sub.seq || 1).padStart(2, '0')));
    top.appendChild(el('span', 'sa-item-title', sub.description || '子代理任务'));
    main.appendChild(top);

    const preview = sub.status === 'running' ? sub.prompt : (subagentResultPreview(sub) || sub.prompt);
    if (preview) main.appendChild(el('span', 'sa-prompt', preview));

    const meta = el('span', 'sa-meta');
    const bot = el('span', 'sa-bot');
    bot.innerHTML = SUB_BOT_SVG;
    meta.appendChild(bot);
    const effort = sub.thought ? (EFFORT_LABEL[sub.thought] || sub.thought) : '';
    meta.appendChild(el('span', 'sa-model', [formatSubModelLabel(sub.model), effort].filter(Boolean).join(' · ')));
    main.appendChild(meta);

    const timing = el('span', 'sa-timing');
    const footStatus = el('span', `sa-foot-status ${status.key}`);
    footStatus.appendChild(el('span', 'sa-status-dot'));
    footStatus.appendChild(el('span', null, status.label));
    timing.appendChild(footStatus);
    const elapsed = el('span', 'sa-elapsed');
    elapsed.dataset.subId = sub.id;
    const clock = el('span', 'sa-clock');
    clock.innerHTML = SUB_CLOCK_SVG;
    elapsed.appendChild(clock);
    elapsed.appendChild(el('span', null, sub.status === 'running'
      ? fmtElapsedSec(sub.startedAt, 0)
      : (sub.endedAt && sub.startedAt ? fmtElapsedSec(sub.startedAt, sub.endedAt) : '已结束')));
    timing.appendChild(elapsed);
    main.appendChild(timing);

    main.addEventListener('click', () => {
      S.bgAgentsPopOpen = false;
      $('bgAgentsBtn')?.setAttribute('aria-expanded', 'false');
      renderBgAgentsBar();
      openSubagentInspector(sub.id);
    });
    item.appendChild(main);

    if (sub.status === 'running') {
      const stopBtn = el('button', 'sa-stop', '×');
      stopBtn.type = 'button';
      stopBtn.title = `停止「${sub.description || '子代理任务'}」`;
      stopBtn.setAttribute('aria-label', `停止「${sub.description || '子代理任务'}」`);
      stopBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        stopSubagentFromUi(sub.id);
      });
      item.appendChild(stopBtn);
    }
    list.appendChild(item);
  }
  pop.appendChild(list);
  list.scrollTop = listScroll;
  pop.hidden = false;
}

let barPopoverObserver = null;
let barPopoverResizeBound = false;

function syncSingleBarPopover(pop) {
  const bar = $('bgAgentsBar');
  if (!pop || !bar || bar.hidden) return;
  const barRect = bar.getBoundingClientRect();
  if (!barRect.width) return;
  const pad = 12;
  const targetWidth = Math.max(180, Math.min(barRect.width, window.innerWidth - pad * 2));
  const targetLeftViewport = Math.max(pad, Math.min(barRect.left, window.innerWidth - pad - targetWidth));
  const parentEl = pop.offsetParent || pop.parentElement || bar;
  const parentRect = parentEl.getBoundingClientRect();
  const relLeft = targetLeftViewport - (parentRect.left + (parentEl.clientLeft || 0));
  pop.style.left = `${relLeft.toFixed(1)}px`;
  pop.style.right = 'auto';
  pop.style.width = `${targetWidth.toFixed(1)}px`;
  pop.style.maxWidth = `${targetWidth.toFixed(1)}px`;
  pop.classList.toggle('is-narrow', targetWidth < 460);
  pop.classList.toggle('is-compact', targetWidth < 340);
}

function syncBarPopoversGeometry() {
  const usagePop = $('usagePopover');
  if (usagePop && !usagePop.hidden) syncSingleBarPopover(usagePop);
  const bgaPop = $('bgAgentsPopover');
  if (bgaPop && !bgaPop.hidden) syncSingleBarPopover(bgaPop);
  const dock = $('stepsDock');
  const stepsList = $('stepsList');
  if (dock && !dock.hidden && dock.classList.contains('open') && stepsList) {
    stepsList.style.width = '';
    stepsList.style.maxWidth = '';
    stepsList.style.right = 'auto';
    const pad = 12;
    const dockRect = dock.getBoundingClientRect();
    const listW = Math.min(stepsList.offsetWidth || 240, window.innerWidth - pad * 2);
    const targetLeftViewport = Math.max(pad, Math.min(dockRect.left, window.innerWidth - pad - listW));
    const parentEl = stepsList.offsetParent || dock;
    const parentRect = parentEl.getBoundingClientRect();
    stepsList.style.left = `${(targetLeftViewport - (parentRect.left + (parentEl.clientLeft || 0))).toFixed(1)}px`;
  }
}

function ensureBarPopoverObserver() {
  const bar = $('bgAgentsBar');
  if (!bar) return;
  if (!barPopoverObserver && typeof ResizeObserver === 'function') {
    barPopoverObserver = new ResizeObserver(() => {
      syncBarPopoversGeometry();
    });
    barPopoverObserver.observe(bar);
  }
  if (!barPopoverResizeBound) {
    barPopoverResizeBound = true;
    window.addEventListener('resize', () => {
      syncBarPopoversGeometry();
    }, { passive: true });
  }
}

function clampBarPopoverPosition(pop) {
  ensureBarPopoverObserver();
  if (!pop) {
    syncBarPopoversGeometry();
    return;
  }
  syncSingleBarPopover(pop);
}

function renderComposerBarCustomFields() {
  const bar = $('bgAgentsBar');
  if (!bar) return;
  for (const old of bar.querySelectorAll('.composer-bar-custom-item')) old.remove();
  if (!window.AgyComposerBar || typeof window.AgyComposerBar.listFields !== 'function') return;
  const defs = window.AgyComposerBar.listFields();
  if (!defs.length) return;
  const hasConversation = !$('chatCol')?.classList.contains('is-empty');
  const ctx = { S, UI, hasConversation };
  const anchor = $('usageFabWrap');
  for (const def of defs) {
    try {
      const isVis = typeof def.visible === 'function' ? Boolean(def.visible(ctx)) : def.visible !== false;
      if (!isVis) continue;
      let content = null;
      if (typeof def.render === 'function') content = def.render(ctx);
      else if (typeof def.getText === 'function') content = def.getText(ctx);
      if (content === null || content === undefined || content === '' || content === false) continue;

      const node = document.createElement(typeof def.onClick === 'function' ? 'button' : 'span');
      if (node.tagName === 'BUTTON') node.type = 'button';
      node.className = 'composer-bar-custom-item' + (node.tagName === 'BUTTON' ? ' is-clickable' : '') + (def.className ? ` ${def.className}` : '');
      node.dataset.customFieldId = def.id;
      const tip = typeof def.title === 'function' ? String(def.title(ctx) || '') : String(def.title || '');
      if (tip) node.title = tip;
      if (content instanceof Node) node.appendChild(content);
      else node.textContent = String(content);
      if (typeof def.onClick === 'function') {
        node.addEventListener('click', (ev) => {
          ev.stopPropagation();
          try { def.onClick(ctx, ev); } catch { /* ignore custom field handler error */ }
        });
      }
      if (anchor && anchor.parentElement === bar) bar.insertBefore(node, anchor);
      else bar.appendChild(node);
    } catch { /* isolate custom field rendering errors */ }
  }
}

function initComposerBarContextMenu() {
  const bar = $('bgAgentsBar');
  if (!bar || bar.dataset.ctxBound === '1') return;
  bar.dataset.ctxBound = '1';
  bar.addEventListener('contextmenu', (e) => {
    if (e.target && e.target.closest('#bgAgentsPopover, #usagePopover, #stepsList')) return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof openKimiPopup !== 'function') return;
    const x = Number(e.clientX) || 0;
    const y = Number(e.clientY) || 0;
    const virtualAnchor = {
      getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y, width: 0, height: 0 }),
      contains: () => false,
    };
    const fields = [
      { key: 'steps', label: '执行进度' },
      { key: 'turns', label: '对话轮次' },
      { key: 'ttft', label: '首字耗时' },
      { key: 'tps', label: '生成速度' },
      { key: 'subagents', label: '子代理' },
      { key: 'quota', label: '实时额度' },
    ];
    openKimiPopup(virtualAnchor, (menu) => {
      menu.appendChild(el('div', 'kmenu-sec', '信息栏显示字段'));
      for (const f of fields) {
        const isOn = () => (typeof getComposerBarFieldEnabled === 'function' ? getComposerBarFieldEnabled(f.key) : true);
        const row = el('button', 'kmenu-row' + (isOn() ? ' on' : ''));
        row.type = 'button';
        const chk = el('span', 'km-chk', isOn() ? '✓' : '');
        chk.style.width = '14px';
        chk.style.textAlign = 'center';
        chk.style.flex = '0 0 14px';
        chk.style.fontWeight = '600';
        const main = el('span', 'km-main');
        main.appendChild(el('span', 'km-title', f.label));
        row.appendChild(chk);
        row.appendChild(main);
        row.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (!UI.composerBarFields || typeof UI.composerBarFields !== 'object') {
            UI.composerBarFields = { ...DEFAULT_COMPOSER_BAR_FIELDS };
          }
          const next = !isOn();
          UI.composerBarFields[f.key] = next;
          if (typeof saveUI === 'function') saveUI();
          row.classList.toggle('on', next);
          chk.textContent = next ? '✓' : '';
          if (typeof renderStepsDock === 'function') renderStepsDock();
          if (typeof renderStatsLine === 'function') renderStatsLine();
          if (typeof renderBgAgentsBar === 'function') renderBgAgentsBar();
          if (typeof syncStatusPillsBarVisibility === 'function') syncStatusPillsBarVisibility();
        });
        menu.appendChild(row);
      }
    }, 'composer-bar-ctx-menu');
  });
}

function syncStatusPillsBarVisibility() {
  const bar = $('bgAgentsBar');
  if (!bar) return;
  initComposerBarContextMenu();
  ensureBarPopoverObserver();
  renderComposerBarCustomFields();
  const usageWrap = $('usageFabWrap');
  const usagePopOpen = Boolean($('usagePopover') && !$('usagePopover').hidden);
  const hasConversation = !$('chatCol')?.classList.contains('is-empty');
  const quotaEnabled = typeof getComposerBarFieldEnabled === 'function' ? getComposerBarFieldEnabled('quota') : true;
  if (usageWrap) {
    const showQuota = hasConversation && quotaEnabled;
    usageWrap.hidden = !showQuota;
  }
  const customNodes = [...bar.querySelectorAll('.composer-bar-custom-item')];
  const segs = [
    $('stepsDock'),
    $('statsLine'),
    $('bgAgentsBtn'),
    ...customNodes,
    usageWrap,
  ].filter(Boolean);
  const visible = segs.filter((node) => !node.hidden);
  for (const node of segs) {
    node.classList.remove('seg-first', 'seg-last', 'seg-has-prev');
  }
  visible.forEach((node, idx) => {
    if (idx === 0) node.classList.add('seg-first');
    if (idx === visible.length - 1) node.classList.add('seg-last');
    if (idx > 0) node.classList.add('seg-has-prev');
  });
  bar.hidden = visible.length === 0 && !usagePopOpen;
  syncBarPopoversGeometry();
}

function renderBgAgentsBar() {
  const bar = $('bgAgentsBar');
  const btn = $('bgAgentsBtn');
  const cnt = $('bgAgentsCount');
  if (!bar || !cnt) return;
  const subagentsEnabled = typeof getComposerBarFieldEnabled === 'function' ? getComposerBarFieldEnabled('subagents') : true;
  const subs = [...S.subagents.values()];
  const running = subs.filter((x) => x.status === 'running');
  const hasSubagents = subagentsEnabled && subs.length > 0;
  if (btn) btn.hidden = !hasSubagents;
  if (!hasSubagents) {
    S.bgAgentsPopOpen = false;
    btn?.setAttribute('aria-expanded', 'false');
  }
  cnt.textContent = String(subs.length);
  btn?.classList.toggle('has-running', running.length > 0);
  const dot = bar.querySelector('.bga-dot');
  if (dot) dot.hidden = running.length === 0;
  btn?.setAttribute('aria-label', `子 Agent，本次会话共 ${subs.length} 次调用${running.length ? `，${running.length} 个运行中` : ''}`);
  renderBgAgentsPopover(subs);
  syncStatusPillsBarVisibility();
  if (S.bgAgentsPopOpen) {
    syncBarPopoversGeometry();
    requestAnimationFrame(() => syncBarPopoversGeometry());
  }

  if (bgAgentsTimer) { clearInterval(bgAgentsTimer); bgAgentsTimer = null; }
  if (running.length) {
    bgAgentsTimer = setInterval(() => {
      for (const node of $('bgAgentsPopover')?.querySelectorAll('.sa-elapsed') || []) {
        const sub = S.subagents.get(node.dataset.subId);
        const label = node.querySelector('span:last-child');
        if (sub?.status === 'running' && label) label.textContent = fmtElapsedSec(sub.startedAt, 0);
      }
    }, 1000);
  }
}

function closeSubagentThought(ctx) {
  if (!ctx?.thought) return;
  if (ctx.thought.timer) { clearInterval(ctx.thought.timer); ctx.thought.timer = null; }
  if (ctx.thought.trTimer) { clearTimeout(ctx.thought.trTimer); ctx.thought.trTimer = null; }
  ctx.thought.streaming = false;
  ctx.thought.box.classList.remove('streaming');
  ctx.thought.title.textContent = '思考过程';
  if (ctx.thought.durationMs > 0) ctx.thought.time.textContent = `· ${fmtThinkDur(ctx.thought.durationMs)}`;
  if (UI.translateThinking !== false && !ctx.thought.showOriginal && !isMostlyChineseText(ctx.thought.raw) && (ctx.thought.committedOffset || 0) < (ctx.thought.raw || '').length) {
    ctx.thought.trRetryCount = 0;
    pumpThoughtTranslation(ctx.thought, true);
  }
  ctx.thought = null;
}

function appendSubagentInspectorEvent(ctx, ev) {
  if (!ctx || !ctx.thread) return;
  const th = ctx.thread;
  const appendSubNode = (node) => {
    if (ctx.wi && ctx.wi.parentElement === th) th.insertBefore(node, ctx.wi);
    else th.appendChild(node);
  };
  if (ev.t === 'thought') {
    if (!ctx.thought) {
      const rec = createThinkingBlock(ctx.live && ev.durationMs == null, ev.ts || Date.now());
      if (ev.durationMs != null) rec.durationMs = Number(ev.durationMs);
      rec.box.classList.add('open');
      rec.head.setAttribute('aria-expanded', 'true');
      rec.body.inert = false;
      appendSubNode(rec.box);
      ctx.thought = rec;
    }
    ctx.thought.raw += (ev.text || '');
    ctx.thought.trRetryCount = 0;
    renderThinkingText(ctx.thought);
    if (UI.translateThinking !== false && !isMostlyChineseText(ctx.thought.raw)) {
      if (ctx.live) scheduleThoughtTranslate(ctx.thought);
    }
    return;
  }
  closeSubagentThought(ctx);
  if (ev.t === 'user') {
    ctx.ai = null;
    const box = el('div', 'turn-notice');
    box.appendChild(el('span', 'tn-msg', `第 ${Number(ev.turn || 1)} 轮任务：${ev.text || ''}`));
    appendSubNode(box);
    return;
  }
  if (ev.t === 'chunk') {
    if (!ctx.ai) {
      const wrap = el('div', 'a-msg-wrap');
      const box = el('div', 'msg-ai');
      wrap.appendChild(box);
      appendSubNode(wrap);
      ctx.ai = { el: box, wrap, raw: '' };
    }
    ctx.ai.raw += (ev.text || '');
    ctx.ai.el.innerHTML = md(ctx.ai.raw);
    return;
  }
  ctx.ai = null;
  if (ev.t === 'tool') {
    const line = el('div', 'tool-line');
    line._ev = { ...ev };
    line._bodyDirty = true;
    const head = el('div', 'tl-head');
    const ti = el('span', 'ti');
    const svg = toolKindIcon(ev.kind);
    if (svg) ti.appendChild(svg);
    else ti.textContent = KIND_ICON[ev.kind] || KIND_ICON.other;
    head.appendChild(ti);
    const lead = el('span', 'tl-lead');
    paintToolLead(lead, line._ev);
    head.appendChild(lead);
    const st = el('span', 'ts', ev.status === 'completed' || ev.status === 'ok' ? '' : (STATUS_LABEL[ev.status] || ev.status || ''));
    head.appendChild(st);
    const body = el('div', 'tl-body');
    head.addEventListener('click', () => {
      const opening = !line.classList.contains('open');
      if (opening && line._bodyDirty) populateToolBody(line, body);
      line.classList.toggle('open', opening);
    });
    line.appendChild(head);
    line.appendChild(body);
    appendSubNode(line);
    ctx.tools.set(ev.id, line);
    return;
  }
  if (ev.t === 'tool_update') {
    const line = ctx.tools.get(ev.id);
    if (line) {
      line._ev = { ...(line._ev || {}), ...ev, diffs: ev.diffs?.length ? ev.diffs : line._ev?.diffs };
      const lead = line.querySelector('.tl-lead');
      if (lead) paintToolLead(lead, line._ev);
      const st = line.querySelector('.ts');
      if (st) st.textContent = (ev.status === 'completed' || ev.status === 'ok') ? '' : (STATUS_LABEL[ev.status] || ev.status || '');
      if (line.classList.contains('open')) populateToolBody(line, line.querySelector('.tl-body'));
      else line._bodyDirty = true;
    }
    return;
  }
  if (ev.t === 'plan' && Array.isArray(ev.entries)) {
    const box = el('div', 'planbox');
    box.appendChild(el('div', 'ph', '执行计划'));
    const ol = el('ol');
    for (const e of ev.entries) {
      const li = el('li', null, e.content || e.title || '');
      li.dataset.s = e.status || '';
      ol.appendChild(li);
    }
    box.appendChild(ol);
    appendSubNode(box);
    return;
  }
  if (ev.t === 'error') {
    const errBox = el('div', 'turn-notice err');
    errBox.appendChild(el('span', 'tn-msg', ev.message || '子代理执行异常'));
    appendSubNode(errBox);
    return;
  }
  if (ev.t === 'done') {
    if (ctx.wi) { ctx.wi.remove(); ctx.wi = null; }
    if (ev.meta && (ev.meta.ttftMs != null || ev.meta.tps != null)) {
      const ft = el('div', 'a-msg-ft');
      const segs = [];
      if (ev.meta.ttftMs != null) segs.push(`TTFT ${fmtDurationMs(ev.meta.ttftMs)}`);
      if (ev.meta.tps != null) segs.push(`${ev.meta.tps} tok/s`);
      if (ev.usage?.outputTokens) segs.push(`out ${ev.usage.outputTokens}`);
      ft.textContent = segs.join(' · ');
      th.appendChild(ft);
    }
  }
}

function syncRightSubagentHeader(sub) {
  if (!sub) return;
  const metaSt = $('rpSubStatus');
  if (metaSt) {
    metaSt.textContent = sub.status === 'running' ? '运行中'
      : (sub.status === 'failed' ? '失败' : (sub.status === 'cancelled' ? '已停止' : (sub.status === 'closed' ? '已释放' : '已完成')));
  }
  const stopBtn = $('rpSubStopBtn');
  if (stopBtn) stopBtn.hidden = sub.status !== 'running';
  if (sub.status !== 'running') {
    closeSubagentThought(subRightLiveCtx);
    if (subRightLiveCtx?.wi) {
      subRightLiveCtx.wi.remove();
      subRightLiveCtx.wi = null;
    }
  }
}

function onSubagentLiveEvent(agentId, ev) {
  const sub = S.subagents.get(agentId);
  if (!sub) return;
  if (!Array.isArray(sub.events)) sub.events = [];
  const last = sub.events[sub.events.length - 1];
  if (ev.t === 'chunk' || ev.t === 'thought') {
    if (last && last.t === ev.t) last.text += (ev.text || '');
    else sub.events.push({ t: ev.t, text: ev.text || '', ts: ev.ts || Date.now() });
  } else if (ev.t === 'tool_update') {
    const hit = sub.events.find((x) => x.t === 'tool' && x.id === ev.id);
    if (hit) Object.assign(hit, ev, { t: 'tool' });
  } else {
    sub.events.push(ev);
  }
  if (S.rightTab === 'agent' && S.activeSubagentId === agentId && subRightLiveCtx) {
    subRightLiveCtx.live = true;
    appendSubagentInspectorEvent(subRightLiveCtx, ev);
    scrollElBottom(subRightLiveCtx.scrollEl || $('rpBody'), false);
  }
}

async function openSubagentInspector(subId) {
  if (!subId) return;
  S.activeSubagentId = subId;
  for (const [id, node] of S.subagentNodes) {
    node.classList.toggle('active', id === subId);
  }
  if (S.sid) {
    try {
      const r = await api('/api/session/' + S.sid + '/subagent/' + encodeURIComponent(subId));
      if (r?.subagent) {
        upsertSubagentRecord({ ...r.subagent, events: r.events || r.subagent.events || [] });
      }
    } catch { /* fallback to in-memory copy */ }
  }
  openRightPanel('agent');
}

function renderRightSubagentInspector(body) {
  const sub = S.subagents.get(S.activeSubagentId);
  if (!sub) {
    body.appendChild(el('div', 'uload', '未选择子代理'));
    return;
  }
  const wrap = el('div', 'rp-sub-wrap');

  const meta = el('div', 'rp-sub-meta');
  const left = el('div', 'rp-sub-meta-left');
  left.appendChild(el('span', 'rp-sub-model', formatSubModelLabel(sub.model)));
  const st = el('span', 'rp-sub-st', sub.status === 'running' ? '运行中' : (sub.status === 'failed' ? '失败' : (sub.status === 'cancelled' ? '已停止' : '已完成')));
  st.id = 'rpSubStatus';
  left.appendChild(st);
  meta.appendChild(left);

  const stopBtn = el('button', 'sval-sm', '停止子代理');
  stopBtn.type = 'button';
  stopBtn.id = 'rpSubStopBtn';
  stopBtn.hidden = sub.status !== 'running';
  stopBtn.addEventListener('click', () => stopSubagentFromUi(sub.id));
  meta.appendChild(stopBtn);
  wrap.appendChild(meta);

  const scrollBox = el('div', 'rp-sub-scroll');
  if (sub.prompt) {
    scrollBox.appendChild(el('div', 'rp-sub-prompt', sub.prompt));
  }

  const th = el('div', 'rp-sub-thread');
  scrollBox.appendChild(th);
  wrap.appendChild(scrollBox);

  let wi = null;
  if (sub.status === 'running') {
    wi = el('div', 'working-indicator');
    const face = el('div', 'wi-face');
    const eyes = el('div', 'wi-eyes');
    eyes.appendChild(el('span', 'wi-eye'));
    eyes.appendChild(el('span', 'wi-eye'));
    face.appendChild(eyes);
    wi.appendChild(face);
    wi.appendChild(el('span', 'working-indicator-label', '工作中…'));
    th.appendChild(wi);
  }

  const ctx = { thread: th, scrollEl: scrollBox, thought: null, ai: null, tools: new Map(), wi, live: false };
  subRightLiveCtx = ctx;
  body.appendChild(wrap);
  for (const ev of (sub.events || [])) {
    appendSubagentInspectorEvent(ctx, ev);
  }
  if (sub.status !== 'running') {
    closeSubagentThought(ctx);
  } else if (ctx.thought && UI.translateThinking !== false && !ctx.thought.showOriginal && !isMostlyChineseText(ctx.thought.raw)) {
    pumpThoughtTranslation(ctx.thought, true);
  }
  scrollElBottom(scrollBox, true);
}

initComposerBarContextMenu();

