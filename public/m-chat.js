'use strict';

let currentTurnBox = null;
let liveAiNode = null;
let liveAiText = '';
let liveThoughtCard = null;
let liveToolGroup = null;
let liveElapsedTimer = null;
let liveStartedAt = 0;

function syncTopStatusUI() {
  const cur = S.sessions.find((x) => x.id === S.sid);
  if ($('mTitleText')) $('mTitleText').textContent = cur?.title || '新会话';
  if ($('mWsTag')) {
    const cwd = activeWorkspaceCwd();
    $('mWsTag').textContent = S.workspaceNames?.[cwd] || folderBaseName(cwd);
  }
  const dot = $('mStatusDot');
  if (dot) {
    dot.classList.toggle('busy', Boolean(S.busy || S.turnBusy));
    dot.classList.toggle('ok', !S.busy && !S.turnBusy && Boolean(S.sid));
  }
  const sendBtn = $('mSendBtn');
  if (sendBtn) {
    const hasInput = Boolean(($('mPrompt')?.value || '').trim() || S.pendingAtts.length);
    if (S.turnBusy && !hasInput) {
      sendBtn.classList.add('stop');
      sendBtn.disabled = false;
      sendBtn.setAttribute('aria-label', '停止生成');
      if (window.kimiIcon) {
        sendBtn.innerHTML = '';
        sendBtn.appendChild(window.kimiIcon('stop'));
      }
    } else {
      sendBtn.classList.remove('stop');
      sendBtn.disabled = !hasInput;
      sendBtn.setAttribute('aria-label', S.turnBusy ? '加入队列' : '发送');
      if (window.kimiIcon) {
        sendBtn.innerHTML = '';
        sendBtn.appendChild(window.kimiIcon('send'));
      }
    }
  }
  const hasRunSub = [...S.subagents.values()].some((x) => x?.status === 'running');
  if ($('mAgentsDot')) $('mAgentsDot').hidden = !hasRunSub && !S.swarm?.active;
  const hasRunBrowser = (S.browserOps || []).some((x) => x.status === 'running' || x.status === 'in_progress');
  if ($('mBrowserDot')) $('mBrowserDot').hidden = !hasRunBrowser;
}

function setLiveStatus(show, label = '思考中…', startedAt = 0) {
  const box = $('mLiveStatus');
  if (!box) return;
  if (!show) {
    box.hidden = true;
    clearInterval(liveElapsedTimer);
    liveElapsedTimer = null;
    return;
  }
  box.hidden = false;
  if ($('mLiveLabel')) $('mLiveLabel').textContent = label;
  liveStartedAt = startedAt || liveStartedAt || Date.now();
  const updateElapsed = () => {
    if (!$('mLiveElapsed')) return;
    const sec = Math.max(0, Math.round((Date.now() - liveStartedAt) / 1000));
    $('mLiveElapsed').textContent = sec >= 60 ? `${Math.floor(sec / 60)}m${sec % 60}s` : `${sec}s`;
  };
  updateElapsed();
  clearInterval(liveElapsedTimer);
  liveElapsedTimer = setInterval(updateElapsed, 1000);
}

function scrollChatBottom(force = false) {
  const sc = $('mChatScroll');
  if (!sc) return;
  const nearBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 140;
  if (force || nearBottom) {
    sc.scrollTop = sc.scrollHeight;
  }
}

function toggleEmptyHero() {
  const hasContent = Boolean($('mThread')?.childElementCount);
  if ($('mEmptyHero')) $('mEmptyHero').hidden = hasContent;
  if ($('mHeroWs')) $('mHeroWs').textContent = S.workspaceNames?.[activeWorkspaceCwd()] || folderBaseName(activeWorkspaceCwd());
}

/* ── Event Rendering ── */
function appendUserTurn(ev) {
  liveAiNode = null;
  liveAiText = '';
  liveThoughtCard = null;
  liveToolGroup = null;
  const wrap = el('div', 'm-u-turn');
  if (ev.msgId) wrap.dataset.msgId = ev.msgId;
  if (Array.isArray(ev.images) && ev.images.length) {
    const atts = el('div', 'm-u-atts');
    for (const im of ev.images) {
      const img = el('img', 'm-att-thumb');
      img.src = im.url || (im.data ? `data:${im.mimeType || 'image/png'};base64,${im.data}` : '');
      img.alt = im.name || 'image';
      img.addEventListener('click', () => openMediaLightbox([{ src: img.src, name: im.name || 'image.png' }], 0));
      atts.appendChild(img);
    }
    wrap.appendChild(atts);
  }
  if (Array.isArray(ev.files) && ev.files.length) {
    const atts = el('div', 'm-u-atts');
    for (const f of ev.files) {
      atts.appendChild(el('span', 'm-att-badge', '📄 ' + (f.name || f.path || '附件')));
    }
    wrap.appendChild(atts);
  }
  if (ev.text) {
    wrap.appendChild(el('div', 'm-u-bubble', ev.text));
  }
  $('mThread').appendChild(wrap);
  currentTurnBox = wrap;
  toggleEmptyHero();
}

function ensureThoughtCard() {
  if (liveThoughtCard && liveThoughtCard.card.isConnected) return liveThoughtCard;
  const card = el('div', 'm-fold-card');
  const hd = el('button', 'm-fold-hd');
  hd.type = 'button';
  const left = el('span', 'm-fold-hd-left');
  left.appendChild(el('span', null, '💭'));
  const ttl = el('span', 'm-fold-title', '思考过程');
  left.appendChild(ttl);
  hd.appendChild(left);
  const arrow = el('span', null, '▾');
  hd.appendChild(arrow);

  const body = el('div', 'm-fold-body');
  body.hidden = true;
  const textEl = el('div', 'm-think-text', '');
  const acts = el('div', 'm-think-acts');
  const trBtn = el('button', 'm-chip-btn', '译成中文');
  trBtn.type = 'button';
  acts.appendChild(trBtn);
  body.append(textEl, acts);

  hd.addEventListener('click', () => {
    body.hidden = !body.hidden;
    arrow.textContent = body.hidden ? '▾' : '▴';
  });

  const rec = { card, ttl, textEl, trBtn, raw: '', zh: '', translated: false };
  trBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!rec.raw.trim()) return;
    if (rec.translated) {
      rec.translated = false;
      rec.textEl.textContent = rec.raw;
      rec.trBtn.textContent = '译成中文';
      return;
    }
    if (rec.zh) {
      rec.translated = true;
      rec.textEl.textContent = rec.zh;
      rec.trBtn.textContent = '查看原文';
      return;
    }
    rec.trBtn.disabled = true;
    rec.trBtn.textContent = '翻译中…';
    try {
      const r = await api('/api/translate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: rec.raw }),
      });
      rec.zh = r?.translated || r?.translation || r?.text || rec.raw;
      rec.translated = true;
      rec.textEl.textContent = rec.zh;
      rec.trBtn.textContent = '查看原文';
    } catch (ex) {
      toast(ex.message || '翻译失败');
      rec.trBtn.textContent = '译成中文';
    } finally {
      rec.trBtn.disabled = false;
    }
  });

  card.append(hd, body);
  $('mThread').appendChild(card);
  liveThoughtCard = rec;
  toggleEmptyHero();
  return rec;
}

function ensureToolGroup() {
  if (liveToolGroup && liveToolGroup.card.isConnected) return liveToolGroup;
  const card = el('div', 'm-fold-card');
  const hd = el('button', 'm-fold-hd');
  hd.type = 'button';
  const left = el('span', 'm-fold-hd-left');
  left.appendChild(el('span', null, '⚙️'));
  const ttl = el('span', 'm-fold-title', '工作过程');
  left.appendChild(ttl);
  hd.appendChild(left);
  const arrow = el('span', null, '▾');
  hd.appendChild(arrow);
  const body = el('div', 'm-fold-body');
  body.hidden = UI.autoFoldProcess !== false;
  arrow.textContent = body.hidden ? '▾' : '▴';
  hd.addEventListener('click', () => {
    body.hidden = !body.hidden;
    arrow.textContent = body.hidden ? '▾' : '▴';
  });
  card.append(hd, body);
  $('mThread').appendChild(card);
  liveToolGroup = { card, ttl, body, items: new Map(), count: 0 };
  toggleEmptyHero();
  return liveToolGroup;
}

function upsertToolEvent(ev) {
  const g = ensureToolGroup();
  const id = String(ev.id || 't-' + g.count);
  let row = g.items.get(id);
  const st = String(ev.status || 'running').toLowerCase();
  const stLabel = st === 'completed' ? '完成' : (st === 'failed' || st === 'error' ? '失败' : (st === 'cancelled' ? '已停' : '执行中'));
  const stCls = 'm-tool-badge' + (st === 'completed' ? '' : (st === 'failed' || st === 'error' ? ' err' : ' run'));
  if (!row) {
    g.count += 1;
    const node = el('div', 'm-tool-row-item');
    const nameEl = el('span', null, ev.title || ev.kind || '工具调用');
    nameEl.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    const badge = el('span', stCls, stLabel);
    node.append(nameEl, badge);
    node.addEventListener('click', () => {
      openSheet(ev.title || '工具详情', (sb) => {
        const meta = el('div', 'm-card', `状态：${stLabel}`);
        sb.appendChild(meta);
        if (ev.rawInput) {
          const inp = typeof ev.rawInput === 'string' ? ev.rawInput : JSON.stringify(ev.rawInput, null, 2);
          sb.appendChild(el('pre', 'm-preview-code', inp.slice(0, 8000)));
        }
        if (ev.rawOutput) {
          const out = typeof ev.rawOutput === 'string' ? ev.rawOutput : JSON.stringify(ev.rawOutput, null, 2);
          sb.appendChild(el('pre', 'm-preview-code', out.slice(0, 12000)));
        }
      });
    });
    g.body.appendChild(node);
    row = { node, nameEl, badge, ev };
    g.items.set(id, row);
  } else {
    row.ev = { ...row.ev, ...ev };
    if (ev.title) row.nameEl.textContent = ev.title;
    row.badge.className = stCls;
    row.badge.textContent = stLabel;
  }
  g.ttl.textContent = `工作过程 · ${g.count} 步`;
}

function ensureAiWrap() {
  if (liveAiNode && liveAiNode.wrap.isConnected) return liveAiNode;
  const wrap = el('div', 'm-a-wrap');
  const body = el('div', 'm-a-body');
  const foot = el('div', 'm-a-foot');
  wrap.append(body, foot);
  $('mThread').appendChild(wrap);
  liveAiNode = { wrap, body, foot, raw: '' };
  toggleEmptyHero();
  return liveAiNode;
}

function renderAiText(text) {
  const n = ensureAiWrap();
  n.raw = String(text || '');
  n.body.innerHTML = typeof md === 'function' ? md(n.raw) : n.raw;
}

function finalizeAiTurn(ev) {
  if (!liveAiNode && !ev?.text) return;
  const n = ensureAiWrap();
  const foot = n.foot;
  foot.innerHTML = '';
  const copyBtn = el('button', 'm-a-copy', '复制');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', () => {
    navigator.clipboard?.writeText(n.raw || '').then(() => toast('已复制回复'), () => toast('复制失败'));
  });
  foot.appendChild(copyBtn);
  const meta = ev?.meta;
  const parts = [];
  if (meta?.ttftMs != null) parts.push(`TTFT ${(meta.ttftMs / 1000).toFixed(1)}s`);
  if (meta?.tps != null) parts.push(`${Math.round(meta.tps)} tok/s`);
  if (meta?.totalMs != null) parts.push(`耗时 ${(meta.totalMs / 1000).toFixed(1)}s`);
  if (ev?.ts) parts.push(fmtTime(ev.ts));
  if (parts.length) foot.appendChild(el('span', null, parts.join(' · ')));
  liveAiNode = null;
  liveAiText = '';
  liveThoughtCard = null;
  liveToolGroup = null;
}

function appendNotifyEvent(ev) {
  liveAiNode = null;
  const card = el('div', 'm-notify-card');
  card.appendChild(el('div', 'm-notify-title', ev.title || '进展同步'));
  if (ev.message) card.appendChild(el('div', 'm-notify-msg', ev.message));
  $('mThread').appendChild(card);
  toggleEmptyHero();
}

function appendSubagentEventCard(sub) {
  if (!sub?.id) return;
  S.subagents.set(sub.id, sub);
  let card = $('mThread').querySelector(`[data-sub-id="${sub.id}"]`);
  const stText = sub.status === 'running' ? '运行中' : (sub.status === 'completed' ? '已完成' : (sub.status || '已结束'));
  if (!card) {
    card = el('div', 'm-subagent-pill');
    card.dataset.subId = sub.id;
    const left = el('span', null, `🤖 ${sub.description || sub.role || '子代理'}`);
    left.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;';
    const st = el('span', 'm-tool-badge' + (sub.status === 'running' ? ' run' : ''), stText);
    card.append(left, st);
    card.addEventListener('click', () => {
      if (typeof switchMobileView === 'function') switchMobileView('agents');
    });
    $('mThread').appendChild(card);
  } else {
    const st = card.querySelector('.m-tool-badge');
    if (st) {
      st.className = 'm-tool-badge' + (sub.status === 'running' ? ' run' : '');
      st.textContent = stText;
    }
  }
  toggleEmptyHero();
}

function applySessionEvent(ev, isReplay = false) {
  if (!ev || !ev.t) return;
  switch (ev.t) {
    case 'user':
      appendUserTurn(ev);
      break;
    case 'thought': {
      const c = ensureThoughtCard();
      c.raw += String(ev.text || '');
      if (!c.translated) c.textEl.textContent = c.raw;
      break;
    }
    case 'chunk':
      liveAiText += String(ev.text || '');
      renderAiText(liveAiText);
      break;
    case 'tool':
    case 'tool_update':
      upsertToolEvent(ev);
      if (!isReplay && /chrome-devtools|browser|navigate_page|click|fill/i.test(String(ev.title || ''))) {
        const idx = S.browserOps.findIndex((x) => x.id === ev.id);
        if (idx >= 0) S.browserOps[idx] = { ...S.browserOps[idx], ...ev };
        else S.browserOps.push(ev);
        syncTopStatusUI();
      }
      break;
    case 'notify':
      appendNotifyEvent(ev);
      break;
    case 'subagent':
    case 'subagent_update':
      if (ev.subagent) appendSubagentEventCard(ev.subagent);
      syncTopStatusUI();
      break;
    case 'subagent_event':
      if (ev.agentId && ev.ev) {
        const sub = S.subagents.get(ev.agentId);
        if (sub) {
          if (!Array.isArray(sub.events)) sub.events = [];
          sub.events.push(ev.ev);
        }
        if (typeof renderMobileAgentsView === 'function' && S.activeView === 'agents') renderMobileAgentsView();
      }
      break;
    case 'swarm':
      S.swarm = ev.swarm || S.swarm;
      syncTopStatusUI();
      if (typeof renderMobileAgentsView === 'function' && S.activeView === 'agents') renderMobileAgentsView();
      break;
    case 'goal':
      S.goal = ev.goal || null;
      break;
    case 'ask':
      if (ev.chosenAnswer == null) {
        if (!S.asks.some((x) => x.askId === ev.askId)) S.asks.push(ev);
        renderAskDock();
      }
      break;
    case 'ask_dismiss':
      S.asks = S.asks.filter((x) => x.askId !== ev.askId);
      renderAskDock();
      break;
    case 'perm':
      if (ev.chosenOptionId === undefined) {
        if (!S.perms.some((x) => x.permId === ev.permId)) S.perms.push(ev);
        renderAskDock();
      }
      break;
    case 'plan_approval':
      if (ev.status === 'pending') {
        if (!S.planApprovals.some((x) => x.approvalId === ev.approvalId)) S.planApprovals.push(ev);
        renderAskDock();
      }
      break;
    case 'plan_approval_update':
      if (ev.status && ev.status !== 'pending') {
        S.planApprovals = S.planApprovals.filter((x) => x.approvalId !== ev.approvalId);
        renderAskDock();
      }
      break;
    case 'queue':
      S.queue = Array.isArray(ev.queue) ? ev.queue : [];
      renderQueueBar();
      break;
    case 'usage':
      if (ev.raw) {
        const used = Number(ev.raw.used ?? ev.raw.inputTokens ?? 0);
        if (Number.isFinite(used)) {
          S.ctxUsage = { used, size: resolveModelMaxContext(S.modelId) };
          renderCtxRing();
        }
      }
      break;
    case 'mode':
      if (ev.modeId) { S.modeId = ev.modeId; paintComposerSelectors(); }
      break;
    case 'config':
      if (ev.model && !String(S.modelId || '').startsWith('custom:')) {
        S.modelId = ev.model;
        if (ev.thought) S.effort = ev.thought;
        paintComposerSelectors();
      }
      break;
    case 'title': {
      const cur = S.sessions.find((x) => x.id === S.sid);
      if (cur && ev.title) cur.title = ev.title;
      syncTopStatusUI();
      break;
    }
    case 'done':
      S.turnBusy = false;
      S.busy = [...S.subagents.values()].some((x) => x?.status === 'running');
      S.browserOps = [];
      finalizeAiTurn(ev);
      if (!isReplay) setLiveStatus(false);
      syncTopStatusUI();
      break;
    case 'error':
      S.turnBusy = false;
      S.busy = false;
      if (ev.message) {
        const errCard = el('div', 'm-notify-card');
        errCard.style.borderLeftColor = 'var(--err)';
        errCard.appendChild(el('div', 'm-notify-title', '执行出错'));
        errCard.appendChild(el('div', 'm-notify-msg', ev.message));
        $('mThread').appendChild(errCard);
      }
      if (!isReplay) setLiveStatus(false);
      syncTopStatusUI();
      break;
    case 'closed':
      S.turnBusy = false;
      S.busy = false;
      if (!isReplay) setLiveStatus(false);
      syncTopStatusUI();
      break;
    default: break;
  }
  if (!isReplay) scrollChatBottom();
}

/* ── Docked Decisions (Ask / Plan / Perm) ── */
function renderAskDock() {
  const dock = $('mAskDock');
  if (!dock) return;
  dock.innerHTML = '';
  const hasAny = S.perms.length || S.planApprovals.length || S.asks.length;
  dock.hidden = !hasAny;
  if (!hasAny) return;

  for (const pm of S.perms) {
    const card = el('div', 'm-dock-card');
    card.appendChild(el('div', 'm-dock-title', '工具授权确认'));
    if (pm.title) card.appendChild(el('div', 'm-dock-body', pm.title));
    const opts = el('div', 'm-dock-opts');
    for (const o of (pm.options || [])) {
      const b = el('button', 'm-dock-opt', o.name || o.optionId);
      b.type = 'button';
      b.addEventListener('click', async () => {
        try {
          await api(`/api/session/${S.sid}/answer`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ permId: pm.permId, optionId: o.optionId }),
          });
          S.perms = S.perms.filter((x) => x.permId !== pm.permId);
          renderAskDock();
        } catch (ex) { toast(ex.message || '提交失败'); }
      });
      opts.appendChild(b);
    }
    card.appendChild(opts);
    dock.appendChild(card);
  }

  for (const pl of S.planApprovals) {
    const card = el('div', 'm-dock-card');
    card.appendChild(el('div', 'm-dock-title', pl.title || '执行计划待审批'));
    if (pl.plan) {
      const body = el('div', 'm-dock-body m-a-body');
      body.innerHTML = typeof md === 'function' ? md(pl.plan) : pl.plan;
      card.appendChild(body);
    }
    const acts = el('div', 'm-dock-acts');
    const approveBtn = el('button', 'm-btn-primary m-btn-sm', '批准并执行');
    approveBtn.type = 'button';
    approveBtn.addEventListener('click', async () => {
      try {
        await api(`/api/session/${S.sid}/plan_decision`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ approvalId: pl.approvalId, decision: 'approve' }),
        });
        S.planApprovals = S.planApprovals.filter((x) => x.approvalId !== pl.approvalId);
        renderAskDock();
      } catch (ex) { toast(ex.message || '审批失败'); }
    });
    const revBtn = el('button', 'm-chip-btn', '提修改意见');
    revBtn.type = 'button';
    revBtn.addEventListener('click', async () => {
      const fb = await openMobilePromptSheet({
        title: '提出修改意见',
        placeholder: '输入希望调整的内容或补充要求…',
        confirmText: '提交意见',
        multiline: true,
      });
      if (!fb || !fb.trim()) return;
      api(`/api/session/${S.sid}/plan_decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ approvalId: pl.approvalId, decision: 'revise', feedback: fb.trim() }),
      }).then(() => {
        S.planApprovals = S.planApprovals.filter((x) => x.approvalId !== pl.approvalId);
        renderAskDock();
      }).catch((ex) => toast(ex.message || '提交失败'));
    });
    const cancelBtn = el('button', 'm-chip-btn', '暂不执行');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', async () => {
      await api(`/api/session/${S.sid}/plan_decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ approvalId: pl.approvalId, decision: 'cancel', exitPlan: true }),
      }).catch(() => {});
      S.planApprovals = S.planApprovals.filter((x) => x.approvalId !== pl.approvalId);
      renderAskDock();
    });
    acts.append(approveBtn, revBtn, cancelBtn);
    card.appendChild(acts);
    dock.appendChild(card);
  }

  for (const q of S.asks) {
    const card = el('div', 'm-dock-card');
    card.appendChild(el('div', 'm-dock-title', q.header || '需要确认'));
    if (q.question) card.appendChild(el('div', 'm-dock-body', q.question));
    const opts = el('div', 'm-dock-opts');
    for (const o of (q.options || [])) {
      const label = typeof o === 'string' ? o : (o.label || o.value || '');
      const b = el('button', 'm-dock-opt', label);
      b.type = 'button';
      b.addEventListener('click', async () => {
        try {
          await api(`/api/session/${S.sid}/ask_answer`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ askId: q.askId, answer: label, question: q.question, header: q.header }),
          });
          S.asks = S.asks.filter((x) => x.askId !== q.askId);
          renderAskDock();
        } catch (ex) { toast(ex.message || '提交失败'); }
      });
      opts.appendChild(b);
    }
    const customRow = el('div', 'm-browser-input-row');
    const inp = el('input', 'm-search-input');
    inp.placeholder = '或输入自定义回答…';
    const send = el('button', 'm-btn-primary m-btn-sm', '发送');
    send.type = 'button';
    send.addEventListener('click', async () => {
      const ans = inp.value.trim();
      if (!ans) return;
      try {
        await api(`/api/session/${S.sid}/ask_answer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ askId: q.askId, answer: ans, question: q.question, header: q.header }),
        });
        S.asks = S.asks.filter((x) => x.askId !== q.askId);
        renderAskDock();
      } catch (ex) { toast(ex.message || '提交失败'); }
    });
    customRow.append(inp, send);
    card.append(opts, customRow);
    dock.appendChild(card);
  }
}

/* ── Queue Bar ── */
function renderQueueBar() {
  const bar = $('mQueueBar');
  if (!bar) return;
  bar.innerHTML = '';
  if (!S.queue.length) { bar.hidden = true; return; }
  bar.hidden = false;
  for (const item of S.queue) {
    const row = el('div', 'm-queue-item');
    row.appendChild(el('span', 'm-queue-txt', item.text || '附件消息'));
    const steerBtn = el('button', 'm-chip-btn', '插队');
    steerBtn.type = 'button';
    steerBtn.addEventListener('click', () => {
      api(`/api/session/${S.sid}/queue`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'steer', itemId: item.id }),
      }).catch((ex) => toast(ex.message || '插队失败'));
    });
    const recallBtn = el('button', 'm-chip-btn', '撤回');
    recallBtn.type = 'button';
    recallBtn.addEventListener('click', async () => {
      try {
        const r = await api(`/api/session/${S.sid}/queue`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'recall', itemId: item.id }),
        });
        if (r?.item?.text && $('mPrompt')) {
          $('mPrompt').value = r.item.text;
          autoSizePrompt();
          syncTopStatusUI();
        }
      } catch (ex) { toast(ex.message || '撤回失败'); }
    });
    row.append(steerBtn, recallBtn);
    bar.appendChild(row);
  }
}

/* ── Session Lifecycle ── */
async function refreshMobileSessions() {
  const r = await api('/api/sessions');
  S.sessions = Array.isArray(r.data) ? r.data : (Array.isArray(r.sessions) ? r.sessions : []);
  if (Array.isArray(r.workspaces)) S.workspaces = r.workspaces;
  if (r.workspaceNames) S.workspaceNames = r.workspaceNames;
  if (!$('mDrawer')?.hidden) renderDrawer();
  syncTopStatusUI();
}

function connectSessionStream(id) {
  if (S.sse) { try { S.sse.close(); } catch { /* ignore */ } S.sse = null; }
  const es = new EventSource(`/api/session/${id}/stream`);
  S.sse = es;
  es.onmessage = (e) => {
    if (S.sse !== es) return;
    let ev;
    try { ev = JSON.parse(e.data); } catch { return; }
    if (ev.t === 'sync' || ev.t === 'heartbeat') {
      S.turnBusy = Boolean(ev.turnBusy);
      S.busy = Boolean(ev.busy);
      S.queue = Array.isArray(ev.queue) ? ev.queue : S.queue;
      renderQueueBar();
      setLiveStatus(S.turnBusy || S.busy, ev.livePhase?.detail || (S.turnBusy ? '思考中…' : '后台子代理运行中…'), ev.livePhase?.startedAt);
      syncTopStatusUI();
      return;
    }
    applySessionEvent(ev, false);
  };
}

async function openMobileSession(id, { tailTurns = 4 } = {}) {
  if (!id) return;
  const detail = await api(`/api/session/${id}?tailTurns=${tailTurns}`);
  S.sid = id;
  try { localStorage.setItem(LAST_SID_KEY, id); } catch { /* ignore */ }
  const sess = (detail && typeof detail.session === 'object' && detail.session) ? detail.session : detail;
  S.cwd = sess.cwd || detail.cwd || S.cwd;
  S.modelId = sess.model || detail.model || S.modelId;
  S.effort = sess.thought ?? detail.thought ?? S.effort;
  S.modeId = sess.mode || detail.mode || S.modeId;
  S.turnBusy = Boolean(detail.turnBusy ?? sess.turnBusy ?? sess.busy);
  S.busy = Boolean(detail.busy ?? sess.busy ?? S.turnBusy);
  S.queue = Array.isArray(detail.queue) ? detail.queue : (Array.isArray(sess.queue) ? sess.queue : []);
  S.swarm = detail.swarm || sess.swarm || null;
  S.goal = detail.goal || sess.goal || null;
  S.hasMoreTurns = Boolean(detail.hasMoreHistory ?? detail.hasMoreTurns);
  S.totalTurns = Number(detail.totalUserTurns ?? detail.totalTurns ?? sess.turns ?? 0);
  S.subagents.clear();
  for (const sub of (Array.isArray(detail.subagents) ? detail.subagents : [])) {
    if (sub && sub.id) S.subagents.set(sub.id, sub);
  }
  S.asks = [];
  S.perms = [];
  S.planApprovals = [];
  S.browserOps = [];
  if (detail.ctxUsage) {
    S.ctxUsage = detail.ctxUsage;
  } else if (Number(sess.lastCtxUsed || 0) > 0) {
    S.ctxUsage = { used: Number(sess.lastCtxUsed), size: resolveModelMaxContext(S.modelId) };
  } else {
    S.ctxUsage = null;
  }

  $('mThread').innerHTML = '';
  liveAiNode = null;
  liveAiText = '';
  liveThoughtCard = null;
  liveToolGroup = null;
  for (const ev of (detail.events || [])) {
    applySessionEvent(ev, true);
  }
  if ($('mLoadMoreWrap')) $('mLoadMoreWrap').hidden = !S.hasMoreTurns;
  paintComposerSelectors();
  renderCtxRing();
  renderAskDock();
  renderQueueBar();
  toggleEmptyHero();
  setLiveStatus(S.turnBusy || S.busy, detail.livePhase?.detail || '思考中…', detail.livePhase?.startedAt);
  syncTopStatusUI();
  connectSessionStream(id);
  scrollChatBottom(true);
}

async function createAndOpenSession(cwd) {
  const r = await api('/api/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cwd: cwd || activeWorkspaceCwd(), model: S.modelId, level: S.effort, modeId: S.modeId }),
  });
  await refreshMobileSessions();
  if (r?.session?.id) await openMobileSession(r.session.id);
}

function resetMobileToEmptySession() {
  if (S.sse) { try { S.sse.close(); } catch { /* ignore */ } S.sse = null; }
  S.sid = null;
  try { localStorage.removeItem(LAST_SID_KEY); } catch { /* ignore */ }
  S.turnBusy = false;
  S.busy = false;
  S.queue = [];
  S.asks = [];
  S.perms = [];
  S.planApprovals = [];
  S.subagents.clear();
  S.swarm = null;
  S.goal = null;
  S.browserOps = [];
  S.ctxUsage = null;
  S.hasMoreTurns = false;
  S.totalTurns = 0;
  if ($('mThread')) $('mThread').innerHTML = '';
  if ($('mLoadMoreWrap')) $('mLoadMoreWrap').hidden = true;
  liveAiNode = null;
  liveAiText = '';
  liveThoughtCard = null;
  liveToolGroup = null;
  setLiveStatus(false);
  renderAskDock();
  renderQueueBar();
  renderCtxRing();
  toggleEmptyHero();
  syncTopStatusUI();
}

/* ── Drawer ── */
function closeDrawer() {
  if ($('mDrawer')) $('mDrawer').hidden = true;
  if ($('mDrawerBackdrop')) $('mDrawerBackdrop').hidden = true;
}

function openDrawer() {
  renderDrawer();
  if ($('mDrawerBackdrop')) $('mDrawerBackdrop').hidden = false;
  if ($('mDrawer')) $('mDrawer').hidden = false;
}

function renderDrawer() {
  const body = $('mDrawerBody');
  if (!body) return;
  body.innerHTML = '';
  const q = ($('mDrawerSearch')?.value || '').trim().toLowerCase();
  const list = S.sessions.filter((s) => !s.archived).filter((s) => {
    if (!q) return true;
    const ws = (S.workspaceNames?.[s.cwd] || folderBaseName(s.cwd)).toLowerCase();
    return String(s.title || '').toLowerCase().includes(q) || ws.includes(q);
  });

  const pinned = list.filter((s) => s.pinned).sort((a, b) => (a.pinOrder ?? 9999) - (b.pinOrder ?? 9999));
  const unpinned = list.filter((s) => !s.pinned);

  const openMobileSessionActions = (s) => {
    openSheet(s.title || '会话操作', (sb, close) => {
      const addAction = (lbl, fn, cls = '') => {
        const b = el('button', 'm-row-btn' + (cls ? ' ' + cls : ''), lbl);
        b.type = 'button';
        b.addEventListener('click', async () => { close(); await fn(); });
        sb.appendChild(b);
      };
      addAction(s.pinned ? '取消置顶' : '置顶会话', async () => {
        await api(`/api/session/${s.id}/pin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pinned: !s.pinned }) });
        await refreshMobileSessions();
      });
      addAction('重命名', async () => {
        const next = await openMobilePromptSheet({
          title: '重命名会话',
          placeholder: '输入新的会话名称…',
          defaultValue: s.title || '',
          confirmText: '保存',
        });
        if (!next || !next.trim()) return;
        await api(`/api/session/${s.id}/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: next.trim() }) });
        await refreshMobileSessions();
      });
      addAction('分叉出新会话', async () => {
        const r = await api(`/api/session/${s.id}/fork`, { method: 'POST' });
        await refreshMobileSessions();
        if (r?.session?.id) { closeDrawer(); await openMobileSession(r.session.id); }
      });
      addAction('导出 Markdown', async () => {
        try {
          const resp = await fetch(`/api/session/${s.id}/export`);
          if (resp.status === 401) { showMobileAuthGate(); throw new Error('请先输入访问口令'); }
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const blob = await resp.blob();
          const url = URL.createObjectURL(blob);
          const safeName = String(s.title || 'session').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || 'session';
          const a = document.createElement('a');
          a.href = url;
          a.download = `${safeName}.md`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
          toast('已导出 Markdown');
        } catch (ex) {
          toast(ex.message || '导出失败');
        }
      });
      addAction('归档隐藏', async () => {
        await api(`/api/session/${s.id}/archive`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ archived: true }) });
        await refreshMobileSessions();
      });
      addAction('删除会话', async () => {
        const title = s.title || '新会话';
        const ok = await openMobileConfirmSheet({
          title: '删除会话',
          message: `将永久删除「${title}」的全部对话记录，无法恢复。工作区文件不受影响。`,
          confirmText: '永久删除',
          danger: true,
        });
        if (!ok) return;
        try {
          const wasCurrent = s.id === S.sid;
          await api(`/api/session/${s.id}`, { method: 'DELETE' });
          await refreshMobileSessions();
          if (wasCurrent) {
            const nextSess = S.sessions.find((x) => !x.archived);
            if (nextSess) {
              closeDrawer();
              await openMobileSession(nextSess.id);
            } else {
              resetMobileToEmptySession();
            }
          }
          toast('已删除会话');
        } catch (ex) {
          toast(ex.message || '删除失败');
        }
      }, 'danger');
    });
  };

  const appendSessionRow = (s) => {
    const row = el('div', 'm-sess-row' + (s.id === S.sid ? ' on' : ''));
    const main = el('div', 'm-sess-main');
    main.appendChild(el('div', 'm-sess-title', (s.emoji ? s.emoji + ' ' : '') + (s.title || '新会话')));
    const subParts = [S.workspaceNames?.[s.cwd] || folderBaseName(s.cwd), fmtRelTime(s.updatedAt)];
    if (s.awaitingKind === 'answer') subParts.unshift('待回答');
    else if (s.awaitingKind === 'approve') subParts.unshift('待审批');
    else if (s.busy) subParts.unshift('运行中');
    main.appendChild(el('div', 'm-sess-sub', subParts.filter(Boolean).join(' · ')));
    row.appendChild(main);

    const more = el('button', 'm-icon-btn', '⋯');
    more.type = 'button';
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      openMobileSessionActions(s);
    });
    row.appendChild(more);

    let lpTimer = 0;
    let lpX = 0;
    let lpY = 0;
    const clearLp = () => {
      if (lpTimer) {
        clearTimeout(lpTimer);
        lpTimer = 0;
      }
    };
    row.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || e.target?.closest?.('.m-icon-btn')) { clearLp(); return; }
      const t = e.touches[0];
      lpX = t.clientX;
      lpY = t.clientY;
      clearLp();
      lpTimer = setTimeout(() => {
        lpTimer = 0;
        row._suppressClickUntil = Date.now() + 750;
        try { navigator.vibrate?.(12); } catch { /* ignore */ }
        openMobileSessionActions(s);
      }, 420);
    }, { passive: true });
    row.addEventListener('touchmove', (e) => {
      if (!lpTimer || !e.touches?.[0]) return;
      const t = e.touches[0];
      if (Math.hypot(t.clientX - lpX, t.clientY - lpY) > 10) clearLp();
    }, { passive: true });
    row.addEventListener('touchend', clearLp, { passive: true });
    row.addEventListener('touchcancel', clearLp, { passive: true });
    row.addEventListener('contextmenu', (e) => {
      if (e.target?.closest?.('.m-icon-btn')) return;
      e.preventDefault();
      e.stopPropagation();
      clearLp();
      openMobileSessionActions(s);
    });
    row.addEventListener('click', async (e) => {
      if (Date.now() < (row._suppressClickUntil || 0)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      closeDrawer();
      await openMobileSession(s.id);
    });
    body.appendChild(row);
  };

  if (pinned.length) {
    body.appendChild(el('div', 'm-drawer-sec', '置顶会话'));
    pinned.forEach(appendSessionRow);
  }
  const byWs = new Map();
  for (const s of unpinned) {
    const key = s.cwd || '';
    if (!byWs.has(key)) byWs.set(key, []);
    byWs.get(key).push(s);
  }
  for (const [cwd, arr] of byWs) {
    body.appendChild(el('div', 'm-drawer-sec', S.workspaceNames?.[cwd] || folderBaseName(cwd)));
    arr.forEach(appendSessionRow);
  }
  if (!list.length) body.appendChild(el('div', 'm-card', '没有匹配的会话'));
}

/* ── Composer Actions & Pickers ── */
function autoSizePrompt() {
  const ta = $('mPrompt');
  if (!ta) return;
  ta.style.height = 'auto';
  ta.style.height = Math.min(132, Math.max(24, ta.scrollHeight)) + 'px';
}

function renderAttChips() {
  const box = $('mAttChips');
  if (!box) return;
  box.innerHTML = '';
  box.hidden = !S.pendingAtts.length;
  for (const att of S.pendingAtts) {
    const chip = el('span', 'm-att-chip');
    chip.appendChild(el('span', null, att.name || '附件'));
    const rm = el('button', null, '×');
    rm.type = 'button';
    rm.addEventListener('click', () => {
      S.pendingAtts = S.pendingAtts.filter((x) => x !== att);
      renderAttChips();
      syncTopStatusUI();
    });
    chip.appendChild(rm);
    box.appendChild(chip);
  }
}

async function handleFileUpload(files) {
  for (const file of Array.from(files || [])) {
    try {
      const r = await api('/api/attachments/upload', {
        method: 'POST',
        headers: {
          'x-file-name': encodeURIComponent(file.name || 'file'),
          'x-file-mime': file.type || 'application/octet-stream',
        },
        body: file,
      });
      if (r?.attachment) {
        S.pendingAtts.push(r.attachment);
        renderAttChips();
        syncTopStatusUI();
      }
    } catch (ex) {
      toast(`${file.name} 上传失败：${ex.message}`);
    }
  }
}

async function sendOrQueueMessage() {
  const ta = $('mPrompt');
  const text = (ta?.value || '').trim();
  if (S.turnBusy && !text && !S.pendingAtts.length) {
    if (S.sid) await api(`/api/session/${S.sid}/cancel`, { method: 'POST' }).catch(() => {});
    return;
  }
  if (!text && !S.pendingAtts.length) return;
  if (!S.sid) await createAndOpenSession();

  const images = S.pendingAtts.filter((a) => a.kind === 'image');
  const files = S.pendingAtts.filter((a) => a.kind !== 'image');
  const payload = {
    text,
    images,
    files,
    ...(S.workMode === 'goal' ? { goalConfig: { enabled: true, objective: text, maxTurns: S.goalDraft.maxTurns || 100 } } : {}),
  };

  ta.value = '';
  autoSizePrompt();
  S.pendingAtts = [];
  renderAttChips();
  syncTopStatusUI();

  try {
    if (S.turnBusy || S.busy) {
      await api(`/api/session/${S.sid}/queue`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'add', ...payload }),
      });
      toast('已加入发送队列');
    } else {
      if (S.workMode === 'swarm' && text && !text.startsWith('/swarm')) {
        payload.text = '/swarm ' + text;
      }
      await api(`/api/session/${S.sid}/prompt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, autoQueueIfBusy: true }),
      });
      setLiveStatus(true, '思考中…', Date.now());
    }
  } catch (ex) {
    toast(ex.message || '发送失败');
    ta.value = text;
    autoSizePrompt();
    syncTopStatusUI();
  }
}

function openModelPickerSheet() {
  openSheet('选择模型与思考强度', (sb, close) => {
    for (const g of S.bases) {
      const card = el('div', 'm-card');
      const head = el('div', null);
      head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;';
      head.appendChild(el('strong', null, g.name));
      head.appendChild(el('span', 'm-tool-badge', `${g.providerName} · ${fmtCount(resolveModelMaxContext(g.efforts[0]?.id || g.base))}`));
      card.appendChild(head);

      const effWrap = el('div', null);
      effWrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
      for (const e of g.efforts) {
        const isOn = S.modelId === e.id && (!e.effort || S.effort === e.effort);
        const btn = el('button', 'm-chip-btn', e.effort ? (EFFORT_LABEL[e.effort] || e.effort) : '选择');
        if (isOn) {
          btn.style.background = 'var(--text)';
          btn.style.color = 'var(--bg)';
          btn.style.borderColor = 'var(--text)';
        }
        btn.type = 'button';
        btn.addEventListener('click', async () => {
          S.modelId = e.id;
          S.effort = e.effort || null;
          paintComposerSelectors();
          renderCtxRing();
          close();
          if (S.sid) {
            await api(`/api/session/${S.sid}/model`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ model: e.id, level: e.effort || '' }),
            }).catch((ex) => toast(ex.message || '切换模型失败'));
          }
        });
        effWrap.appendChild(btn);
      }
      card.appendChild(effWrap);
      sb.appendChild(card);
    }
  });
}

function openModePickerSheet() {
  openSheet('权限模式', (sb, close) => {
    for (const [id, info] of Object.entries(MODE_META)) {
      const b = el('button', 'm-row-btn');
      b.type = 'button';
      const left = el('div', null);
      left.appendChild(el('div', null, info.label));
      const sub = el('div', null, info.desc);
      sub.style.cssText = 'font-size:11.5px;color:var(--muted);';
      left.appendChild(sub);
      b.appendChild(left);
      if (S.modeId === id) b.appendChild(el('span', null, '✓'));
      b.addEventListener('click', async () => {
        S.modeId = id;
        paintComposerSelectors();
        close();
        if (S.sid) {
          await api(`/api/session/${S.sid}/mode`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ modeId: id }),
          }).catch((ex) => toast(ex.message || '切换失败'));
        }
      });
      sb.appendChild(b);
    }
  });
}

function openWorkModePickerSheet() {
  openSheet('协作工作模式', (sb, close) => {
    for (const [id, info] of Object.entries(WORK_MODE_META)) {
      const b = el('button', 'm-row-btn');
      b.type = 'button';
      const left = el('div', null);
      left.appendChild(el('div', null, info.label));
      const sub = el('div', null, info.desc);
      sub.style.cssText = 'font-size:11.5px;color:var(--muted);';
      left.appendChild(sub);
      b.appendChild(left);
      if (S.workMode === id) b.appendChild(el('span', null, '✓'));
      b.addEventListener('click', async () => {
        S.workMode = id;
        if (id === 'plan' && S.modeId !== 'plan') {
          S.modeId = 'plan';
          if (S.sid) {
            await api(`/api/session/${S.sid}/mode`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ modeId: 'plan' }),
            }).catch(() => {});
          }
        }
        paintComposerSelectors();
        close();
      });
      sb.appendChild(b);
    }
  });
}

function initComposerInputPickups() {
  const ta = $('mPrompt');
  const pop = $('mPickPopup');
  if (!ta || !pop) return;

  const SLASH_CMDS = [
    ['/compact', '压缩早期历史'],
    ['/model', '切换模型与思考档位'],
    ['/new', '新建会话'],
    ['/plan', '切换计划模式'],
    ['/goal', '切换目标持续推进'],
    ['/swarm', '切换蜂群多智能体模式'],
    ['/files', '查看工作区文件'],
    ['/browser', '查看模型实时浏览器'],
  ];

  const hidePick = () => { pop.hidden = true; pop.innerHTML = ''; };

  ta.addEventListener('input', async () => {
    autoSizePrompt();
    syncTopStatusUI();
    const val = ta.value;
    if (val.startsWith('/') && !val.includes(' ') && !val.includes('\n')) {
      const q = val.toLowerCase();
      const hits = SLASH_CMDS.filter(([c]) => c.startsWith(q));
      if (!hits.length) return hidePick();
      pop.innerHTML = '';
      for (const [cmd, desc] of hits) {
        const row = el('button', 'm-pick-row');
        row.type = 'button';
        row.appendChild(el('span', null, cmd));
        row.appendChild(el('span', 'm-pick-desc', desc));
        row.addEventListener('click', async () => {
          hidePick();
          ta.value = '';
          autoSizePrompt();
          syncTopStatusUI();
          if (cmd === '/model') openModelPickerSheet();
          else if (cmd === '/new') await createAndOpenSession();
          else if (cmd === '/plan') {
            S.workMode = 'plan';
            S.modeId = 'plan';
            paintComposerSelectors();
            if (S.sid) {
              api(`/api/session/${S.sid}/mode`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modeId: 'plan' }) }).catch(() => {});
            }
          }
          else if (cmd === '/goal') { S.workMode = 'goal'; paintComposerSelectors(); }
          else if (cmd === '/swarm') { S.workMode = 'swarm'; paintComposerSelectors(); }
          else if (cmd === '/files' && typeof switchMobileView === 'function') switchMobileView('files');
          else if (cmd === '/browser' && typeof switchMobileView === 'function') switchMobileView('browser');
          else if (cmd === '/compact' && S.sid) {
            const r = await api(`/api/session/${S.sid}/compact`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keepTail: 4 }) });
            toast(r?.compacted ? '已压缩早期对话' : (r?.message || '暂无需压缩'));
          }
        });
        pop.appendChild(row);
      }
      pop.hidden = false;
      return;
    }

    const atMatch = val.match(/(?:^|\s)@([^\s@]{0,30})$/);
    if (atMatch) {
      const kw = atMatch[1].toLowerCase();
      try {
        const cwd = activeWorkspaceCwd();
        const [fsRes, skRes] = await Promise.all([
          cwd ? api(`/api/fs/tree?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(kw)}`).catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
          api('/api/skills').catch(() => ({ skills: [] })),
        ]);
        const items = [];
        const fsEntries = Array.isArray(fsRes.items) ? fsRes.items : (Array.isArray(fsRes.entries) ? fsRes.entries : []);
        for (const ent of fsEntries.slice(0, 8)) {
          const rel = typeof ent === 'string' ? ent : (ent.rel || ent.path || ent.name);
          if (rel) items.push({ insert: rel, desc: ent?.dir ? '目录' : '文件' });
        }
        for (const sk of (skRes.skills || []).filter((x) => x.enabled !== false)) {
          if (!kw || String(sk.name || '').toLowerCase().includes(kw)) {
            items.push({ insert: sk.name, desc: '技能' });
          }
        }
        if (!items.length) return hidePick();
        pop.innerHTML = '';
        for (const it of items.slice(0, 10)) {
          const row = el('button', 'm-pick-row');
          row.type = 'button';
          row.appendChild(el('span', null, '@' + it.insert));
          row.appendChild(el('span', 'm-pick-desc', it.desc));
          row.addEventListener('click', () => {
            ta.value = val.replace(/@([^\s@]{0,30})$/, '@' + it.insert + ' ');
            hidePick();
            ta.focus();
            autoSizePrompt();
            syncTopStatusUI();
          });
          pop.appendChild(row);
        }
        pop.hidden = false;
      } catch { hidePick(); }
      return;
    }
    hidePick();
  });
}

/* ── Search In Session ── */
function initMobileSearch() {
  let hits = [];
  let idx = 0;
  const jump = () => {
    for (const n of $('mThread').querySelectorAll('.m-search-hit')) n.classList.remove('m-search-hit');
    if (!hits.length) {
      $('mSearchCount').textContent = '0 条';
      return;
    }
    $('mSearchCount').textContent = `${idx + 1}/${hits.length}`;
    const target = hits[idx];
    const node = $('mThread').children[Math.min(target.domIdx ?? 0, Math.max(0, $('mThread').children.length - 1))];
    if (node) {
      node.classList.add('m-search-hit');
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  $('mSearchBtn')?.addEventListener('click', () => {
    const bar = $('mSearchBar');
    bar.hidden = !bar.hidden;
    if (!bar.hidden) $('mSearchInput')?.focus();
  });
  $('mSearchClose')?.addEventListener('click', () => {
    $('mSearchBar').hidden = true;
    for (const n of $('mThread').querySelectorAll('.m-search-hit')) n.classList.remove('m-search-hit');
  });
  $('mSearchInput')?.addEventListener('input', async () => {
    const q = $('mSearchInput').value.trim();
    if (!q || !S.sid) { hits = []; $('mSearchCount').textContent = ''; return; }
    try {
      const r = await api(`/api/session/${S.sid}/search?q=${encodeURIComponent(q)}`);
      const qLow = q.toLowerCase();
      const children = [...($('mThread')?.children || [])];
      const matchedNodes = [];
      children.forEach((node, cIdx) => {
        if (String(node.textContent || '').toLowerCase().includes(qLow)) matchedNodes.push(cIdx);
      });
      const srvMatches = Array.isArray(r.matches) ? r.matches : [];
      if (matchedNodes.length) {
        hits = matchedNodes.map((domIdx) => ({ domIdx }));
      } else {
        hits = srvMatches.map((m, i) => ({ ...m, domIdx: Math.min(i, Math.max(0, children.length - 1)) }));
      }
      idx = 0;
      jump();
    } catch { /* ignore */ }
  });
  $('mSearchPrev')?.addEventListener('click', () => { if (hits.length) { idx = (idx - 1 + hits.length) % hits.length; jump(); } });
  $('mSearchNext')?.addEventListener('click', () => { if (hits.length) { idx = (idx + 1) % hits.length; jump(); } });
}
