'use strict';

function findOutlineTurnNode(entry, targetGlobalIdx) {
  const thr = $('thread');
  if (!thr) return null;
  if (entry?.msgId) {
    try {
      const byId = thr.querySelector(`.u-turn[data-msg-id="${CSS.escape(String(entry.msgId))}"]`);
      if (byId) return byId;
    } catch { /* ignore */ }
  }
  const domTurns = [...thr.querySelectorAll('.u-turn')];
  if (!domTurns.length) return null;
  const omitted = Math.max(0, Number(S.omittedUserTurns || 0));
  const domIdx = targetGlobalIdx - omitted;
  if (domIdx >= 0 && domIdx < domTurns.length) return domTurns[domIdx];
  if (entry?.ts) {
    const tsStr = String(entry.ts);
    const byTs = domTurns.find((n) => n.dataset.ts === tsStr);
    if (byTs) return byTs;
  }
  return domTurns[0];
}

function highlightJumpTurn(turnNode) {
  if (!turnNode || !turnNode.isConnected) return;
  turnNode.classList.remove('toc-jump-highlight');
  void turnNode.offsetWidth;
  turnNode.classList.add('toc-jump-highlight');
  setTimeout(() => {
    turnNode.classList.remove('toc-jump-highlight');
  }, 1300);
}

async function jumpToOutlineTurn(entry, targetGlobalIdx, triggerBtn) {
  if (!S.sid || S._jumpingOutline) return;
  const targetSid = S.sid;
  const myGen = S._openGen || 0;
  S._jumpingOutline = true;
  if (triggerBtn) triggerBtn.classList.add('is-loading');
  try {
    const needLoad = Number(S.historyOffset || 0) > 0 && (
      entry?.eventIndex == null || Number(S.historyOffset) > Number(entry.eventIndex)
    );
    if (needLoad) {
      await prependHistoryBatch(targetSid, myGen, false, {
        targetEventIndex: entry?.eventIndex != null ? Number(entry.eventIndex) : 0,
        preserveScroll: false,
      });
    }
    if (S.sid !== targetSid || (S._openGen || 0) !== myGen) return;
    const domTurns = [...($('thread')?.querySelectorAll('.u-turn') || [])];
    const totalTurns = Math.max(
      Number(S.omittedUserTurns || 0) + domTurns.length,
      Array.isArray(S.turnOutline) ? S.turnOutline.length : 0,
    );
    if (typeof touchHistoryInteraction === 'function' && (needLoad || (totalTurns > 2 && targetGlobalIdx < totalTurns - 2))) {
      touchHistoryInteraction(true);
    }
    const targetNode = findOutlineTurnNode(entry, targetGlobalIdx);
    if (!targetNode) return;
    const sc = $('scroll');
    if (sc) {
      sc._pinBottom = false;
      sc._programmaticScrollAt = performance.now();
    }
    requestAnimationFrame(() => {
      if (S.sid !== targetSid || (S._openGen || 0) !== myGen || !targetNode.isConnected) return;
      if (sc) {
        sc._pinBottom = false;
        sc._programmaticScrollAt = performance.now();
      }
      targetNode.scrollIntoView({ behavior: 'smooth', block: 'start' });
      highlightJumpTurn(targetNode);
      syncActiveTocTick(targetGlobalIdx);
    });
  } catch (e) {
    toast(e?.message || '定位历史记录失败');
  } finally {
    S._jumpingOutline = false;
    if (triggerBtn && triggerBtn.isConnected) triggerBtn.classList.remove('is-loading');
  }
}

let convTocHoverTimer = 0;
let convTocDirOpen = false;
let convTocLastPointer = { x: NaN, y: NaN };

function setConvTocOpen(nextOpen) {
  convTocDirOpen = Boolean(nextOpen);
  const toc = $('convToc');
  const dir = toc?.querySelector('.toc-directory');
  if (toc) toc.classList.toggle('is-dir-open', convTocDirOpen);
  if (dir) dir.classList.toggle('open', convTocDirOpen);
}

function cancelConvTocClose() {
  if (convTocHoverTimer) {
    clearTimeout(convTocHoverTimer);
    convTocHoverTimer = 0;
  }
}

function isPointerNearConvToc(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const toc = $('convToc');
  if (!toc || toc.hidden) return false;
  const inRect = (r, pad = 0) => (
    r && r.width > 0 && r.height > 0
    && x >= r.left - pad && x <= r.right + pad
    && y >= r.top - pad && y <= r.bottom + pad
  );
  const tr = toc.getBoundingClientRect();
  if (inRect(tr, 3)) return true;
  const dir = toc.querySelector('.toc-directory');
  if (!dir) return false;
  const dr = dir.getBoundingClientRect();
  if (inRect(dr, 2)) return true;
  if (tr.width > 0 && dr.width > 0) {
    const gapL = Math.min(tr.right, dr.right) - 2;
    const gapR = Math.max(tr.left, dr.left) + 2;
    const gapT = Math.min(tr.top, dr.top) - 3;
    const gapB = Math.max(tr.bottom, dr.bottom) + 3;
    if (x >= gapL && x <= gapR && y >= gapT && y <= gapB) return true;
  }
  return false;
}

function scheduleConvTocClose(delayMs = 180) {
  cancelConvTocClose();
  convTocHoverTimer = setTimeout(() => {
    convTocHoverTimer = 0;
    const toc = $('convToc');
    const dir = toc?.querySelector('.toc-directory');
    if (toc?.matches(':hover') || dir?.matches(':hover') || isPointerNearConvToc(convTocLastPointer.x, convTocLastPointer.y)) {
      return;
    }
    setConvTocOpen(false);
  }, delayMs);
}

function updateTurnOutline() {
  const toc = $('convToc');
  if (!toc) return;
  const domTurns = [...$('thread').querySelectorAll('.u-turn')];
  const omitted = Math.max(0, Number(S.omittedUserTurns || 0));
  const outlinePrefix = (omitted > 0 && Array.isArray(S.turnOutline))
    ? S.turnOutline.slice(0, omitted)
    : [];
  const entries = [];
  for (let i = 0; i < outlinePrefix.length; i++) {
    const item = outlinePrefix[i] || {};
    entries.push({
      loaded: false,
      turnIndex: i,
      eventIndex: item.eventIndex != null ? Number(item.eventIndex) : null,
      msgId: item.msgId || '',
      ts: Number(item.ts || 0),
      text: String(item.text || '').trim().replace(/\s+/g, ' '),
      turnNode: null,
    });
  }
  for (let i = 0; i < domTurns.length; i++) {
    const node = domTurns[i];
    entries.push({
      loaded: true,
      turnIndex: entries.length,
      eventIndex: null,
      msgId: node.dataset.msgId || '',
      ts: Number(node.dataset.ts || 0),
      text: (node.dataset.text || '').trim().replace(/\s+/g, ' '),
      turnNode: node,
    });
  }
  if (!entries.length || $('thread').classList.contains('hide')) {
    cancelConvTocClose();
    setConvTocOpen(false);
    toc.hidden = true;
    toc.innerHTML = '';
    return;
  }
  const keepOpen = convTocDirOpen || toc.matches(':hover') || Boolean(toc.querySelector('.toc-directory:hover'));
  toc.hidden = false;
  toc.innerHTML = '';
  const rail = el('div', 'toc-scroll');
  const dir = el('div', 'toc-directory' + (keepOpen ? ' open' : ''));
  dir.addEventListener('mouseenter', () => {
    cancelConvTocClose();
    setConvTocOpen(true);
  });
  dir.addEventListener('mouseleave', () => {
    scheduleConvTocClose(170);
  });
  dir.appendChild(el('div', 'toc-dir-head', `对话历史 (${entries.length})`));
  const dirList = el('div', 'toc-dir-list');
  dir.appendChild(dirList);

  entries.forEach((item, idx) => {
    const label = item.text || `第 ${idx + 1} 轮`;
    const tsLabel = item.ts ? fmtMsgTime(item.ts) : '';

    const tick = el('button', 'toc-row' + (idx === entries.length - 1 ? ' active' : ''));
    tick.type = 'button';
    tick.title = label.slice(0, 60);
    tick.dataset.idx = String(idx);
    tick.appendChild(el('span', 'toc-bar'));

    const entry = el('button', 'toc-entry' + (idx === entries.length - 1 ? ' active' : ''));
    entry.type = 'button';
    entry.dataset.idx = String(idx);
    entry.appendChild(el('span', 'toc-entry-t', label));
    if (tsLabel) entry.appendChild(el('span', 'toc-entry-time', tsLabel));

    const handleJump = () => {
      if (item.loaded && item.turnNode?.isConnected) {
        const sc = $('scroll');
        if (sc) {
          sc._pinBottom = false;
          sc._programmaticScrollAt = performance.now();
        }
        item.turnNode.scrollIntoView({ behavior: 'smooth', block: 'start' });
        highlightJumpTurn(item.turnNode);
        syncActiveTocTick(idx);
      } else {
        jumpToOutlineTurn(item, idx, entry);
      }
    };

    tick.addEventListener('click', (e) => {
      e.currentTarget?.blur?.();
      handleJump();
    });
    tick.addEventListener('mouseenter', () => {
      dir.querySelectorAll('.toc-entry').forEach((n, i) => n.classList.toggle('active', i === idx));
    });
    entry.addEventListener('click', (e) => {
      e.currentTarget?.blur?.();
      handleJump();
    });

    rail.appendChild(tick);
    dirList.appendChild(entry);
  });

  toc.appendChild(rail);
  toc.appendChild(dir);
  const sc = $('scroll');
  if (sc && sc.scrollTop > 0) syncActiveTocTick();
  requestAnimationFrame(() => syncConvTocLayout());
}

function syncConvTocLayout() {
  const toc = $('convToc');
  const chatCol = $('chatCol');
  const thread = $('thread');
  if (!toc || !chatCol || toc.hidden || !thread || thread.classList.contains('hide')) return;
  const chatRect = chatCol.getBoundingClientRect();
  const chatW = chatRect.width;
  if (chatW <= 0) return;

  const narrow = chatW < 880;
  toc.classList.toggle('toc-auto-hidden', narrow);
  toc.classList.toggle('toc-col-narrow', narrow);
  if (narrow) return;

  const dir = toc.querySelector('.toc-directory');
  if (!dir) return;
  const tocRect = toc.getBoundingClientRect();
  const leftSpace = Math.floor(tocRect.left - chatRect.left - 12);
  const rightSpace = Math.floor(chatRect.right - tocRect.right - 12);
  const maxH = Math.max(140, Math.min(360, Math.floor(chatRect.height - 32)));
  dir.style.maxHeight = `${maxH}px`;

  if (rightSpace >= 150) {
    dir.classList.add('flip-right');
    const w = Math.min(248, rightSpace);
    dir.style.width = `${w}px`;
    dir.style.maxWidth = `${rightSpace}px`;
    dir.classList.toggle('is-compact', w < 196);
  } else {
    dir.classList.remove('flip-right');
    const avail = Math.max(140, leftSpace);
    const w = Math.min(248, avail);
    dir.style.width = `${w}px`;
    dir.style.maxWidth = `${avail}px`;
    dir.classList.toggle('is-compact', w < 196);
  }
}

let convTocObserverBound = false;
function initConvTocAdaptive() {
  if (convTocObserverBound) return;
  convTocObserverBound = true;
  const toc = $('convToc');
  const chatCol = $('chatCol');
  if (toc) {
    toc.addEventListener('mouseenter', () => {
      cancelConvTocClose();
      setConvTocOpen(true);
      syncConvTocLayout();
    });
    toc.addEventListener('mouseleave', () => {
      scheduleConvTocClose(170);
    });
    toc.addEventListener('focusin', () => {
      cancelConvTocClose();
      setConvTocOpen(true);
      syncConvTocLayout();
    });
    toc.addEventListener('focusout', () => {
      scheduleConvTocClose(110);
    });
  }
  document.addEventListener('pointermove', (e) => {
    convTocLastPointer = { x: Number(e.clientX), y: Number(e.clientY) };
    if (!convTocDirOpen) return;
    if (isPointerNearConvToc(convTocLastPointer.x, convTocLastPointer.y)) {
      cancelConvTocClose();
    } else if (!convTocHoverTimer) {
      scheduleConvTocClose(90);
    }
  }, { passive: true });
  if (chatCol && typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => syncConvTocLayout());
    ro.observe(chatCol);
  }
  window.addEventListener('resize', syncConvTocLayout, { passive: true });
}

function syncActiveTocTick(forceIdx) {
  const toc = $('convToc');
  if (!toc || toc.hidden) return;
  const rows = toc.querySelectorAll('.toc-row');
  if (!rows.length) return;
  let activeIdx = forceIdx;
  if (activeIdx == null) {
    const turns = [...$('thread').querySelectorAll('.u-turn')];
    if (!turns.length) return;
    const scrollBox = $('scroll');
    const topEdge = scrollBox.getBoundingClientRect().top + 80;
    let domActiveIdx = 0;
    for (let i = 0; i < turns.length; i++) {
      if (turns[i].getBoundingClientRect().top <= topEdge) domActiveIdx = i;
    }
    const omitted = Math.max(0, Number(S.omittedUserTurns || 0));
    const offset = Math.max(0, rows.length - turns.length);
    activeIdx = Math.min(rows.length - 1, (omitted > 0 ? offset : 0) + domActiveIdx);
  }
  rows.forEach((n, i) => n.classList.toggle('active', i === activeIdx));
  toc.querySelectorAll('.toc-entry').forEach((n, i) => n.classList.toggle('active', i === activeIdx));
  const activeRow = rows[activeIdx];
  if (activeRow) activeRow.scrollIntoView({ block: 'nearest' });
}

async function revertTurn(turnNode) {
  if (!S.sid || !turnNode || S._reverting) return;
  const turns = [...$('thread').querySelectorAll('.u-turn')];
  const turnIdx = turns.indexOf(turnNode);
  if (turnIdx < 0) return;
  const fromEndIndex = Math.max(0, turns.length - 1 - turnIdx);
  const ok = await openConfirmDialog({
    title: '撤销',
    message: '撤销后，这条消息及之后的会话内容会从上下文中移除，这条消息的原文会放回输入框；已修改的文件和代码不受影响。',
    confirmText: '确认',
    cancelText: '取消',
    danger: false,
  });
  if (!ok) return;
  const targetSid = S.sid;
  const fallbackText = turnNode.dataset.text || '';
  const payload = {
    turnIndex: turnIdx + Number(S.omittedUserTurns || 0),
    fromEndIndex,
    msgId: turnNode.dataset.msgId || '',
    ts: Number(turnNode.dataset.ts || 0),
    text: fallbackText,
  };
  S._reverting = true;
  try {
    const r = await api('/api/session/' + targetSid + '/revert', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (S.sid !== targetSid) return;
    S._openGen = (S._openGen || 0) + 1;
    if (r.session?.eventSeq != null) {
      S.lastServerEventSeq = Number(r.session.eventSeq);
    }
    if (thoughtFrame) { cancelAnimationFrame(thoughtFrame); thoughtFrame = null; }
    if (aiFrame) { cancelAnimationFrame(aiFrame); aiFrame = null; }
    cancelActiveThoughtTimer();
    finalizeActivityRun();
    S.thought = null;
    S.ai = null;
    S.lastAiEl = null;
    S.tools.clear();
    clearLiveStatus();
    clearAskDock();
    setBusy(false);

    const serverEvents = Array.isArray(r.events) ? r.events : [];
    const serverUserCount = serverEvents.filter((ev) => ev?.t === 'user').length;
    const isSessionEmpty = Boolean(r.deleted || serverEvents.length === 0);

    if (turnNode.isConnected && $('thread').contains(turnNode)) {
      while (turnNode.nextSibling) turnNode.nextSibling.remove();
      turnNode.remove();
    }

    const domUserCountAfter = $('thread').querySelectorAll('.u-turn').length + Number(S.omittedUserTurns || 0);
    if (!isSessionEmpty && ($('thread').children.length === 0 || domUserCountAfter !== serverUserCount)) {
      // Re-sync thread cleanly from authoritative server events without losing the restored draft
      S.historyOffset = 0;
      S.omittedUserTurns = 0;
      S.turnOutline = [];
      $('thread').innerHTML = '';
      const frag = document.createDocumentFragment();
      S._replaying = true;
      S._replayHost = frag;
      S._replayLastTs = 0;
      try {
        for (let i = 0; i < serverEvents.length; i++) {
          let ev = serverEvents[i];
          if (ev?.t === 'thought' && !ev.durationMs && ev.ts && serverEvents[i + 1]?.ts && serverEvents[i + 1]?.t !== 'user') {
            const d = Number(serverEvents[i + 1].ts) - Number(ev.ts);
            if (d > 0 && d < 120000) ev = { ...ev, durationMs: d };
          }
          onEvent(ev, true);
        }
        finalizeActivityRun(S._replayLastTs);
        $('thread').appendChild(frag);
      } finally {
        S._replayHost = null;
        S._replaying = false;
        S._replayLastTs = 0;
      }
    }

    if (isSessionEmpty) {
      $('thread').innerHTML = '';
      clearMascotFall();
      showThread(false);
    } else {
      showThread(true);
      finishLiveStatusIdle();
    }
    if (r.deleted) {
      if (S.es) { S.es.close(); S.es = null; }
      S.sid = null;
      try { localStorage.removeItem(ACTIVE_SID_KEY); } catch { /* ignore */ }
      S.activeUsageTotals = null;
      setWsName('新会话', S.draftCwd);
      document.querySelectorAll('.session, .pin-card').forEach((n) => n.classList.remove('on'));
    }
    const survivedUsage = [...serverEvents].reverse().find((ev) => ev?.t === 'usage' && ev.raw);
    setCtxUsage(survivedUsage ? survivedUsage.raw : null);
    S.queue = [];
    S.queuePaused = false;
    renderQueueBar();
    S.goal = r.session?.goal || null;
    renderGoalBar();
    if (r.session?.usageTotals) S.activeUsageTotals = { ...r.session.usageTotals };
    updateTurnOutline();
    const inp = $('input');
    const restoredImgs = [];
    if (Array.isArray(r.restoredImages) && r.restoredImages.length) {
      r.restoredImages.forEach((im, idx) => {
        if (!im?.data || !im?.mimeType) return;
        const ordinal = idx + 1;
        restoredImgs.push({
          id: nextAttId('att'),
          ordinal,
          label: im.label || `图片 ${ordinal}`,
          name: im.name || `image-${ordinal}.png`,
          mimeType: im.mimeType,
          size: im.size || estBase64Bytes(im.data),
          data: im.data,
        });
      });
    } else if (Array.isArray(turnNode._turnImages) && turnNode._turnImages.length) {
      turnNode._turnImages.forEach((im, idx) => {
        const rawSrc = im?.src || (im?.data && im?.mimeType ? `data:${im.mimeType};base64,${im.data}` : '');
        const m = /^data:([^;]+);base64,(.+)$/.exec(rawSrc);
        if (!m) return;
        const ordinal = idx + 1;
        restoredImgs.push({
          id: nextAttId('att'),
          ordinal,
          label: im.label || `图片 ${ordinal}`,
          name: im.name || `image-${ordinal}.png`,
          mimeType: m[1],
          size: im.size || estBase64Bytes(m[2]),
          data: m[2],
        });
      });
    }
    const restoredFiles = Array.isArray(r.restoredFiles) && r.restoredFiles.length
      ? r.restoredFiles.map((f) => ({ ...f }))
      : (Array.isArray(turnNode._turnFiles) ? turnNode._turnFiles.map((f) => ({ ...f })) : []);
    S.pendingImages = restoredImgs;
    S.pendingFiles = restoredFiles;
    isRestoringDraft = true;
    try {
      renderAttChips();
      const restoredVal = r.restoredText != null ? r.restoredText : fallbackText;
      const isPlaceholderOnly = (restoredVal === '[图片]' && restoredImgs.length)
        || (/^\[附带 \d+ 个文件\]$/.test(restoredVal) && restoredFiles.length);
      inp.value = isPlaceholderOnly ? '' : restoredVal;
      syncEditorTrailingSentinel(inp);
      syncEditorHeightAndScroll(inp);
      syncSendReady();
    } finally {
      isRestoringDraft = false;
    }
    saveDraftNow(currentDraftScope());
    inp.focus();
    setStatus('已撤回消息');
    toast('已撤回，原文已放回输入框');
    refreshSessions().catch(() => {});
  } catch (err) {
    toast('撤回失败：' + err.message);
  } finally {
    S._reverting = false;
  }
}

function makeAttachmentPill(att, opts = {}) {
  const kind = opts.kind === 'file' ? 'file' : 'image';
  const label = String(att?.label || att?.name || (kind === 'image' ? '图片' : '文件'));
  const pill = el('span', `attachment-pill attachment-${kind}`);
  pill.contentEditable = 'false';
  pill.tabIndex = 0;
  if (att?.id) pill.dataset.attId = String(att.id);
  if (att?.ordinal) pill.dataset.attOrdinal = String(att.ordinal);
  pill.dataset.attLabel = label;
  pill.dataset.attName = String(att?.name || label);
  if (att?.size) pill.dataset.attSize = String(att.size);
  const src = att?.src || att?.url || (att?.data && att?.mimeType ? `data:${att.mimeType};base64,${att.data}` : '');
  if (src) pill.dataset.attSrc = src;
  pill.dataset.attState = opts.state || 'sent';

  const ico = el('span', 'attachment-pill-icon');
  ico.setAttribute('aria-hidden', 'true');
  if (window.kimiIcon) ico.appendChild(window.kimiIcon(kind === 'image' ? 'image' : 'file'));
  pill.appendChild(ico);

  const nm = el('span', 'attachment-pill-name', label);
  pill.appendChild(nm);
  return pill;
}

function makeInlineThumbPill(att, gallery) {
  const src = att?.src || att?.url || (att?.data && att?.mimeType ? `data:${att.mimeType};base64,${att.data}` : '');
  const pill = el('span', 'u-inline-img-pill');
  pill.title = '点击查看原图';
  if (src) {
    const img = document.createElement('img');
    img.src = src;
    img.alt = att?.name || att?.label || 'image';
    pill.appendChild(img);
  }
  const idx = Math.max(0, (gallery || []).findIndex((g) => (att?.id && g.id === att.id) || g.src === src));
  pill.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openMediaLightbox(gallery && gallery.length ? gallery : [{ ...att, src }], idx);
  });
  return pill;
}

function buildUserImageGallery(images) {
  return (Array.isArray(images) ? images : []).map((im, idx) => {
    const ordinal = Number(im.ordinal) || (idx + 1);
    const src = im.src || im.url || (im.data && im.mimeType ? `data:${im.mimeType};base64,${im.data}` : '');
    return {
      id: im.id || `turn-${ordinal}`,
      ordinal,
      label: im.label || `图片 ${ordinal}`,
      name: im.name || `image-${ordinal}.png`,
      size: im.size || 0,
      src,
    };
  }).filter((g) => g.src);
}

function stripEdgeImageMentions(raw, images) {
  let out = String(raw || '');
  const list = Array.isArray(images) ? images : [];
  if (!list.length) return out;
  if (out.trim() === '[图片]') return '';
  const tokens = [];
  list.forEach((im, idx) => {
    const ordinal = Number(im.ordinal) || (idx + 1);
    const label = im.label || `图片 ${ordinal}`;
    tokens.push(`@${label}`);
    if (im.name) tokens.push(`@${im.name}`);
  });
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const unique = [...new Set(tokens)].sort((a, b) => b.length - a.length);
  if (!unique.length) return out;
  const tokPat = unique.map(escRe).join('|');
  const onlyTokensRe = new RegExp(`^(?:\\s*(?:${tokPat}))+\\s*$`);
  if (onlyTokensRe.test(out)) return '';
  const leadRe = new RegExp(`^(?:\\s*(?:${tokPat}))+(?:\\s+|$)`);
  out = out.replace(leadRe, '');
  return out;
}

function renderRichUserText(bub, text, images, opts = {}) {
  const raw = String(text || '');
  const list = Array.isArray(images) ? images : [];
  const usedIds = new Set();
  if (!list.length) {
    bub.textContent = raw;
    return usedIds;
  }
  const byToken = new Map();
  list.forEach((im, idx) => {
    const ordinal = Number(im.ordinal) || (idx + 1);
    const label = im.label || `图片 ${ordinal}`;
    const entry = { ...im, ordinal, label };
    byToken.set(`@${label}`, entry);
    if (im.name && !byToken.has(`@${im.name}`)) byToken.set(`@${im.name}`, entry);
  });
  const tokens = [...byToken.keys()].sort((a, b) => b.length - a.length);
  if (!tokens.length) {
    bub.textContent = raw;
    return usedIds;
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${tokens.map(esc).join('|')})(?=$|\\s|[，。！？、,.!?:;；：)）\\]】])`, 'g');
  let last = 0;
  let m;
  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) bub.appendChild(document.createTextNode(raw.slice(last, m.index)));
    const im = byToken.get(m[1]);
    if (im) {
      usedIds.add(String(im.id || im.ordinal));
      if (opts.inlineThumbs) {
        bub.appendChild(makeInlineThumbPill(im, opts.gallery));
      } else {
        bub.appendChild(makeAttachmentPill(im, { kind: 'image', state: '已发送' }));
      }
    } else {
      bub.appendChild(document.createTextNode(m[0]));
    }
    last = m.index + m[0].length;
  }
  if (last < raw.length) bub.appendChild(document.createTextNode(raw.slice(last)));
  return usedIds;
}

function fileBadgeInfo(f) {
  const name = String(f?.name || 'file');
  const ext = (name.includes('.') ? name.split('.').pop() : '').toUpperCase().slice(0, 5);
  const kind = String(f?.kind || '').toLowerCase()
    || (/\.(zip|rar|7z|tar|gz|tgz|bz2|xz|iso)$/i.test(name) ? 'archive'
      : /\.pdf$/i.test(name) ? 'pdf'
        : /\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(name) ? 'audio'
          : /\.(mp4|mov|mkv|webm|avi)$/i.test(name) ? 'video'
            : /\.(js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|cpp|h|cs|php|sh|ps1|sql|json|ya?ml|xml|html?|css|scss|vue)$/i.test(name) ? 'code'
              : /\.(docx?|xlsx?|pptx?|csv|txt|md|rtf)$/i.test(name) ? 'doc' : 'file');
  const label = kind === 'folder' ? 'DIR' : (ext || (kind === 'archive' ? 'ZIP' : 'FILE'));
  return { kind, label };
}

function makeUserTurn(text, ts, rawCopyText, opts = {}) {
  const wrap = el('div', 'u-turn' + (opts.isGoalAuto ? ' goal-auto' : ''));
  const display = String(text || '');
  const copyVal = rawCopyText != null ? rawCopyText : display;
  const timestamp = Number(ts) || Date.now();
  const images = Array.isArray(opts.images) ? opts.images : [];
  const files = Array.isArray(opts.files) ? opts.files : [];
  wrap.dataset.text = copyVal;
  wrap.dataset.ts = String(timestamp);
  if (opts.msgId) wrap.dataset.msgId = String(opts.msgId);
  if (opts.pending) wrap.dataset.pending = '1';
  if (images.length) wrap._turnImages = images;
  if (files.length) wrap._turnFiles = files;

  const gallery = buildUserImageGallery(images);
  if (gallery.length) {
    const grid = el('div', 'u-media-grid');
    gallery.forEach((item, idx) => {
      const btn = el('button', 'u-media-thumb');
      btn.type = 'button';
      btn.title = '点击查看原图';
      const img = document.createElement('img');
      img.src = item.src;
      img.alt = item.name || item.label || `image-${idx + 1}`;
      img.loading = 'lazy';
      btn.appendChild(img);
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openMediaLightbox(gallery, idx);
      });
      grid.appendChild(btn);
    });
    wrap.appendChild(grid);
  }

  if (files.length) {
    const fGrid = el('div', 'u-file-grid');
    files.forEach((f) => {
      const bi = fileBadgeInfo(f);
      const chip = el('button', 'u-file-chip');
      chip.type = 'button';
      chip.title = f.savedPath ? `${f.name}\n点击预览完整内容` : `${f.name}（点击预览）`;
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const latest = (wrap._turnFiles || []).find((item) => String(item.id) === String(f.id));
        openDocPreviewModal(latest || f);
      });
      chip.appendChild(el('span', `file-thumb-badge kind-${bi.kind}`, bi.label));
      chip.appendChild(el('span', 'u-file-name', f.name || '文件'));
      const subBits = [];
      if (f.size) subBits.push(fmtFileBytes(f.size));
      if (Number(f.archiveTotal || 0) > 0) subBits.push(`${f.archiveTotal} 项`);
      if (subBits.length) chip.appendChild(el('span', 'u-file-size', subBits.join(' · ')));
      fGrid.appendChild(chip);
    });
    wrap.appendChild(fGrid);
  }

  let bubbleText = gallery.length ? stripEdgeImageMentions(display, images) : display;
  if (files.length && /^\[附带 \d+ 个文件(?::[^\]]*)?\]$/.test(bubbleText.trim())) {
    bubbleText = '';
  }
  if (opts.quote?.text) {
    const qBtn = el('button', 'u-quote-card', String(opts.quote.text));
    qBtn.type = 'button';
    qBtn.title = '点击定位到引用的原始回复';
    qBtn.addEventListener('click', () => {
      jumpToQuotedPassage(opts.quote);
    });
    wrap.appendChild(qBtn);
  }
  if (bubbleText.trim() || (!gallery.length && !files.length)) {
    const bub = el('div', 'msg-user');
    renderRichUserText(bub, bubbleText, images, { inlineThumbs: true, gallery });
    wrap.appendChild(bub);
  }

  const meta = el('div', 'u-meta');
  if (!opts.isGoalAuto) meta.appendChild(makeCopyBtn(() => wrap.dataset.text || display));
  meta.appendChild(makeIconBtn('undo', '↶', '撤回消息', () => revertTurn(wrap)));
  const tsStr = fmtMsgTime(timestamp);
  if (tsStr) meta.appendChild(el('span', 'msg-time', tsStr));
  wrap.appendChild(meta);
  return wrap;
}

function cancelActiveThoughtTimer() {
  if (S.thought && S.thought.timer) {
    clearInterval(S.thought.timer);
    S.thought.timer = null;
  }
}

function breakAi(isReplay) {
  if (S.ai) renderAi(true);
  finishThoughtPhase(Boolean(isReplay));
  S.ai = null;
}

let thoughtFrame = null;
let thoughtTimer = null;
let thoughtLastAt = 0;

const THINK_SLICE_MAX_CHARS = 1800;
const THINK_RETRY_DELAYS = [1000, 2000, 4000, 6000, 10000, 15000];

function isMostlyChineseText(s) {
  const clean = String(s || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?:[A-Za-z]:)?(?:[\\/][A-Za-z0-9._-]+)+/g, ' ');
  const words = clean.match(/[a-zA-Z]{2,}/g) || [];
  if (words.length === 0) return true;
  const cjk = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
  if (cjk === 0) return false;
  if (cjk >= 8 && words.length <= 2) return true;
  const latin = (clean.match(/[a-zA-Z]/g) || []).length;
  if (cjk >= 12 && cjk >= latin * 1.5 && words.length <= 4) return true;
  if (cjk >= 30 && latin <= cjk * 0.4) return true;
  return false;
}

function renderThinkingText(rec) {
  if (!rec || !rec.el) return;
  const raw = rec.raw || '';
  if (!raw) {
    if (rec.streaming) {
      rec.el.classList.add('empty-wait');
      rec.el.textContent = '正在接收思考内容…';
    }
    return;
  }
  rec.el.classList.remove('empty-wait');
  const chineseNative = isMostlyChineseText(raw);
  const trOn = UI.translateThinking !== false;
  if (!chineseNative && trOn && rec.translatedPrefix) {
    const tail = raw.slice(rec.committedOffset || 0).trimStart();
    rec.el.textContent = tail ? `${rec.translatedPrefix}\n${tail}` : rec.translatedPrefix;
  } else {
    rec.el.textContent = raw;
  }
}

function pickThoughtSliceEnd(raw, fromOffset, flushAll) {
  const remain = raw.slice(fromOffset);
  if (!remain) return fromOffset;
  if (flushAll) {
    if (remain.length <= THINK_SLICE_MAX_CHARS) return raw.length;
    const win = remain.slice(0, THINK_SLICE_MAX_CHARS);
    // Avoid splitting inside an unclosed fenced code block if a boundary exists before it
    const fenceStarts = [...win.matchAll(/```/g)];
    let limit = win.length;
    if (fenceStarts.length % 2 === 1) {
      const lastFence = fenceStarts[fenceStarts.length - 1].index;
      if (lastFence >= 200) limit = lastFence;
    }
    const sub = win.slice(0, limit);
    let cut = sub.lastIndexOf('\n\n');
    if (cut >= 120) return fromOffset + cut + 2;
    cut = sub.lastIndexOf('\n');
    if (cut >= 120) return fromOffset + cut + 1;
    const m = [...sub.matchAll(/[.!?。！？;；]\s+/g)].pop();
    if (m && m.index + m[0].length >= 120) return fromOffset + m.index + m[0].length;
    const sp = sub.lastIndexOf(' ');
    if (sp >= 120) return fromOffset + sp + 1;
    return fromOffset + Math.max(1, limit);
  }
  if (remain.length < 60) return fromOffset;
  const win = remain.slice(0, THINK_SLICE_MAX_CHARS);
  let bestCut = -1;
  const boundaryRe = /(?:\r?\n+|[.!?。！？;；]\s+)/g;
  let m;
  while ((m = boundaryRe.exec(win)) !== null) {
    const end = m.index + m[0].length;
    if (end >= 48) bestCut = end;
  }
  if (bestCut > 0) return fromOffset + bestCut;
  if (win.length >= 260) {
    const sp = win.lastIndexOf(' ', Math.min(220, win.length));
    return fromOffset + (sp > 60 ? sp + 1 : Math.min(220, win.length));
  }
  return fromOffset;
}

const thinkQueue = [];
let thinkQueueActive = 0;
let thinkTranslationEpoch = 0;
let historyThinkObserver = null;

function observeHistoryThought(rec) {
  if (!rec?.box?.isConnected) return;
  if (typeof IntersectionObserver !== 'function') {
    enqueueThinkTranslate(rec, true);
    return;
  }
  if (!historyThinkObserver) {
    historyThinkObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        historyThinkObserver?.unobserve(entry.target);
        const targetRec = entry.target._thinkRec;
        if (targetRec) enqueueThinkTranslate(targetRec, true);
      }
    }, { root: null, rootMargin: '240px 0px', threshold: 0 });
  }
  historyThinkObserver.observe(rec.box);
}

function enqueueThinkTranslate(rec, flushAll = true) {
  if (!rec || !rec.box || !rec.box.isConnected) return;
  if (UI.translateThinking === false || rec.showOriginal || isMostlyChineseText(rec.raw)) return;
  if ((rec.committedOffset || 0) >= (rec.raw || '').length) return;
  if (thinkQueue.some((x) => x.rec === rec)) return;
  thinkQueue.push({ rec, flushAll: Boolean(flushAll) });
  runNextQueuedThought();
}

function runNextQueuedThought() {
  while (thinkQueueActive < 2 && thinkQueue.length > 0) {
    const item = thinkQueue.shift();
    if (!item || !item.rec || !item.rec.box || !item.rec.box.isConnected) continue;
    thinkQueueActive++;
    pumpThoughtTranslation(item.rec, item.flushAll)
      .catch(() => {})
      .finally(() => {
        thinkQueueActive = Math.max(0, thinkQueueActive - 1);
        runNextQueuedThought();
      });
  }
}

function queueHistoryThinkTranslations() {
  if (UI.translateThinking === false) return;
  thinkQueue.length = 0;
  historyThinkObserver?.disconnect();
  // Do not rewrite hundreds of historical thoughts at once: their changing heights make
  // the whole conversation appear to wobble. Translate only what enters the viewport;
  // collapsed blocks are still translated on demand by their existing click handler.
  const boxes = [...document.querySelectorAll('#thread .think, #rpBody .think')].reverse();
  for (const box of boxes) {
    const rec = box._thinkRec;
    if (!rec || rec.showOriginal || isMostlyChineseText(rec.raw)) continue;
    if ((rec.committedOffset || 0) >= (rec.raw || '').length) continue;
    rec.trRetryCount = 0;
    observeHistoryThought(rec);
  }
}

async function pumpThoughtTranslation(rec, flushAll) {
  const translationEpoch = thinkTranslationEpoch;
  if (!rec || !rec.box || !rec.box.isConnected) return;
  if (rec.trTimer) { clearTimeout(rec.trTimer); rec.trTimer = null; }
  if (UI.translateThinking === false || rec.showOriginal) {
    renderThinkingText(rec);
    return;
  }
  const raw = rec.raw || '';
  if (!raw.trim() || isMostlyChineseText(raw)) {
    renderThinkingText(rec);
    return;
  }
  if (rec.trInFlight) {
    if (flushAll) rec.pendingFlush = true;
    return;
  }
  const from = rec.committedOffset || 0;
  if (from >= raw.length) {
    rec.trStatus = rec.translatedPrefix ? 'ready' : rec.trStatus;
    renderThinkingText(rec);
    return;
  }
  const targetEnd = pickThoughtSliceEnd(raw, from, Boolean(flushAll));
  if (targetEnd <= from) return;
  const slice = raw.slice(from, targetEnd);
  if (!slice.trim()) {
    rec.committedOffset = targetEnd;
    rec.trStatus = 'ready';
    renderThinkingText(rec);
    if (rec.committedOffset < raw.length && (!rec.streaming || rec.pendingFlush)) {
      await pumpThoughtTranslation(rec, true);
    }
    return;
  }

  rec.trInFlight = true;
  rec.trStatus = rec.translatedPrefix ? 'translating' : 'preparing';
  renderThinkingText(rec);
  let succeeded = false;
  try {
    const r = await api('/api/translate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: slice, to: 'zh-CN' }),
    });
    if (!rec.box.isConnected || translationEpoch !== thinkTranslationEpoch) return;
    if (r?.ok && typeof r.translated === 'string') {
      const part = r.translated.trim();
      const hadNl = slice.startsWith('\n') || rec.translatedPrefix.endsWith('\n') || /\n\s*$/.test(slice);
      if (part) {
        rec.translatedPrefix = rec.translatedPrefix
          ? `${rec.translatedPrefix}${hadNl ? '\n' : ' '}${part}`
          : part;
      }
      rec.committedOffset = targetEnd;
      rec.trStatus = 'ready';
      rec.trRetryCount = 0;
      succeeded = true;
    } else {
      rec.trStatus = 'error';
    }
  } catch {
    if (!rec.box.isConnected || translationEpoch !== thinkTranslationEpoch) return;
    rec.trStatus = 'error';
  } finally {
    if (translationEpoch !== thinkTranslationEpoch) return;
    rec.trInFlight = false;
    renderThinkingText(rec);
    // Historical translation must never take over the scrollbar when it resolves later.
    if (rec.streaming && !rec.isReplay) scrollBottom();
    if (succeeded) {
      const wantMore = rec.pendingFlush || (rec.committedOffset < (rec.raw || '').length && !rec.streaming);
      if (wantMore && rec.box.isConnected && UI.translateThinking !== false && !rec.showOriginal) {
        rec.pendingFlush = false;
        await pumpThoughtTranslation(rec, true);
      } else if (rec.streaming && rec.committedOffset < (rec.raw || '').length) {
        const nextEnd = pickThoughtSliceEnd(rec.raw || '', rec.committedOffset, false);
        if (nextEnd > rec.committedOffset) await pumpThoughtTranslation(rec, false);
      }
    } else if (rec.box.isConnected && UI.translateThinking !== false && !rec.showOriginal) {
      const retryIdx = rec.trRetryCount || 0;
      if (retryIdx >= THINK_RETRY_DELAYS.length) {
        rec.trStatus = 'failed';
        rec.box.classList.add('open');
        rec.body.inert = false;
        renderThinkingText(rec);
      } else {
        const delay = THINK_RETRY_DELAYS[retryIdx] || 10000;
        rec.trRetryCount = retryIdx + 1;
        rec.trTimer = setTimeout(() => {
          rec.trTimer = null;
          if (rec.box.isConnected && !rec.trInFlight && UI.translateThinking !== false && !rec.showOriginal) {
            pumpThoughtTranslation(rec, !rec.streaming || Boolean(rec.pendingFlush));
          }
        }, delay);
      }
    }
  }
}

function scheduleThoughtTranslate(rec) {
  if (!rec || UI.translateThinking === false || rec.showOriginal) return;
  if (!rec.raw || isMostlyChineseText(rec.raw)) return;
  const nextEnd = pickThoughtSliceEnd(rec.raw, rec.committedOffset || 0, false);
  if (nextEnd > (rec.committedOffset || 0) && !rec.trInFlight) {
    rec.trRetryCount = 0;
    pumpThoughtTranslation(rec, false);
    return;
  }
  if (rec.trTimer) return;
  rec.trTimer = setTimeout(() => {
    rec.trTimer = null;
    if (rec.box.isConnected && !rec.trInFlight && UI.translateThinking !== false && !rec.showOriginal) {
      pumpThoughtTranslation(rec, !rec.streaming);
    }
  }, 600);
}

function refreshThinkingTranslation(reset = false) {
  if (reset) {
    thinkTranslationEpoch += 1;
    thinkQueue.length = 0;
    historyThinkObserver?.disconnect();
    const records = new Set();
    document.querySelectorAll('#thread .think, #rpBody .think').forEach((box) => {
      if (box._thinkRec) records.add(box._thinkRec);
    });
    if (S.thought) records.add(S.thought);
    for (const rec of records) {
      if (rec.trTimer) clearTimeout(rec.trTimer);
      rec.trTimer = null;
      rec.trInFlight = false;
      rec.translatedPrefix = '';
      rec.committedOffset = 0;
      rec.trStatus = 'idle';
      rec.trRetryCount = 0;
      rec.pendingFlush = false;
      renderThinkingText(rec);
    }
  }
  if (UI.translateThinking !== false) {
    queueHistoryThinkTranslations();
    document.querySelectorAll('#thread .think, #rpBody .think').forEach((box) => {
      const rec = box._thinkRec;
      if (rec) {
        rec.trRetryCount = 0;
        if (!rec.streaming && !isMostlyChineseText(rec.raw) && (rec.committedOffset || 0) < (rec.raw || '').length) {
          enqueueThinkTranslate(rec, true);
        }
        renderThinkingText(rec);
      }
    });
  } else {
    thinkQueue.length = 0;
    document.querySelectorAll('#thread .think, #rpBody .think').forEach((box) => {
      const rec = box._thinkRec;
      if (rec) renderThinkingText(rec);
    });
  }
}

function flushThought(force) {
  if (!S.thought) return;
  const paint = () => {
    thoughtFrame = null;
    thoughtTimer = null;
    if (!S.thought) return;
    thoughtLastAt = performance.now();
    renderThinkingText(S.thought);
    if (S.thought.streaming && (S.thought.raw || '').trim()) {
      scheduleThoughtTranslate(S.thought);
    }
    scrollBottom();
  };
  if (force) {
    if (thoughtTimer) { clearTimeout(thoughtTimer); thoughtTimer = null; }
    if (thoughtFrame) cancelAnimationFrame(thoughtFrame);
    thoughtFrame = null;
    paint();
    return;
  }
  if (thoughtFrame || thoughtTimer) return;
  const minGap = typeof window.__agyGetFrameIntervalMs === 'function' ? window.__agyGetFrameIntervalMs() : (1000 / 120);
  const waitMs = Math.max(0, minGap - (performance.now() - thoughtLastAt));
  if (waitMs > 1.5) {
    thoughtTimer = setTimeout(() => { thoughtTimer = null; thoughtFrame = requestAnimationFrame(paint); }, waitMs);
  } else {
    thoughtFrame = requestAnimationFrame(paint);
  }
}

function fmtThinkDur(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 1) return '';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m${s}s`;
}

function createThinkingBlock(streaming, startTs) {
  const box = el('div', 'think' + (streaming ? ' streaming' : ''));
  const head = el('button', 'think-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', 'false');

  const title = el('span', 'think-title', streaming ? '思考中…' : '思考过程');
  head.appendChild(title);

  const time = el('span', 'think-time', '');
  head.appendChild(time);

  const car = el('span', 'think-car');
  if (window.kimiIcon) car.appendChild(window.kimiIcon('chevron-right'));
  head.appendChild(car);

  const body = el('div', 'think-body');
  body.inert = true;
  const inner = el('div', 'think-body-inner');
  const tx = el('pre', 'think-text' + (streaming ? ' empty-wait' : ''), streaming ? '正在接收思考内容…' : '');
  inner.appendChild(tx);
  body.appendChild(inner);

  box.appendChild(head);
  box.appendChild(body);

  const rec = {
    box, head, title, time, body, el: tx,
    raw: '',
    streaming: Boolean(streaming),
    isReplay: !streaming,
    durationMs: 0,
    startedAt: startTs || Date.now(),
    timer: null,
    trTimer: null,
    userOpened: false,
    showOriginal: false,
    translatedPrefix: '',
    committedOffset: 0,
    trInFlight: false,
    pendingFlush: false,
    trRetryCount: 0,
    trStatus: 'idle',
  };
  box._thinkRec = rec;

  head.addEventListener('click', () => {
    const willOpen = !box.classList.contains('open');
    box.classList.toggle('open', willOpen);
    head.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    body.inert = !willOpen;
    if (S.thought && S.thought.box === box) S.thought.userOpened = willOpen;
    if (willOpen) {
      if (UI.translateThinking !== false && !rec.showOriginal && !isMostlyChineseText(rec.raw) && ((rec.committedOffset || 0) < (rec.raw || '').length || rec.trStatus === 'failed')) {
        rec.trRetryCount = 0;
        pumpThoughtTranslation(rec, !rec.streaming);
      }
      scrollBottom();
    }
  });

  if (streaming) {
    const tick = () => {
      if (!rec.streaming) return;
      const d = fmtThinkDur(Date.now() - rec.startedAt);
      rec.time.textContent = d || '';
    };
    tick();
    rec.timer = setInterval(tick, 1000);
  }
  return rec;
}

function ensureStreamingThinkingBlock() {
  if (S.thought && S.thought.streaming) {
    const thEl = $('thread');
    if (thEl && S.thought.box.parentElement === thEl) {
      const next = S.thought.box.nextElementSibling;
      if (next && next !== liveStatusEl) {
        appendToThreadHost(S.thought.box);
      }
    }
    return S.thought;
  }
  if (S.thought) finishThoughtPhase(false);
  const rec = createThinkingBlock(true, Date.now());
  appendThoughtHost(rec.box);
  S.thought = rec;
  scrollBottom();
  return rec;
}

function finishThoughtPhase(isReplay) {
  const th = S.thought;
  if (!th) return;
  if (th.timer) { clearInterval(th.timer); th.timer = null; }
  if (th.trTimer) { clearTimeout(th.trTimer); th.trTimer = null; }
  th.streaming = false;
  flushThought(true);
  if (!String(th.raw || '').trim()) {
    th.box.remove();
    S.thought = null;
    return;
  }
  th.box.classList.remove('streaming');
  th.title.textContent = '思考过程';
  const durMs = (isReplay || th.isReplay) ? Number(th.durationMs || 0) : (Date.now() - (th.startedAt || Date.now()));
  const dur = (durMs > 0 && durMs < 1800000) ? fmtThinkDur(durMs) : '';
  th.time.textContent = dur ? `· ${dur}` : '';
  if (!isReplay && UI.translateThinking !== false && !th.showOriginal && !isMostlyChineseText(th.raw) && (th.committedOffset || 0) < (th.raw || '').length) {
    th.trRetryCount = 0;
    pumpThoughtTranslation(th, true);
  }
  if (!isReplay && !th.isReplay && (UI.autoFoldProcess !== false || UI.turnFolding)) {
    th.box.classList.remove('open');
    th.head.setAttribute('aria-expanded', 'false');
    th.body.inert = true;
  }
  S.thought = null;
}

let aiFrame = null;
let aiTimer = null;
let aiFrameLastAt = 0;

function renderAi(force) {
  if ((aiFrame || aiTimer) && !force) return;
  const paint = () => {
    aiFrame = null;
    aiTimer = null;
    if (!S.ai) return;
    aiFrameLastAt = performance.now();
    S.ai.el.innerHTML = md(S.ai.raw);
    scrollBottom();
  };
  if (force) {
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    if (aiFrame) { cancelAnimationFrame(aiFrame); aiFrame = null; }
    paint();
    return;
  }
  const minGap = typeof window.__agyGetFrameIntervalMs === 'function' ? window.__agyGetFrameIntervalMs() : (1000 / 120);
  const waitMs = Math.max(0, minGap - (performance.now() - aiFrameLastAt));
  if (waitMs > 2) {
    aiTimer = setTimeout(() => { aiTimer = null; aiFrame = requestAnimationFrame(paint); }, waitMs);
  } else {
    aiFrame = requestAnimationFrame(paint);
  }
}

function ensureAi(ts) {
  if (S.ai) return S.ai;
  const wrap = el('div', 'a-msg-wrap');
  const aiMsgId = 'ai-' + (++attSeq) + '-' + Date.now().toString(36);
  wrap.dataset.aiMsgId = aiMsgId;
  const box = el('div', 'msg-ai');
  wrap.appendChild(box);
  appendToThreadHost(wrap);
  const rec = { el: box, wrap, raw: '', ts: Number(ts) || Date.now() };
  S.ai = rec;
  S.lastAiEl = wrap;
  return S.ai;
}

/* ── live activity run（工具调用汇总，对齐 Kimi Code） ── */
// 仅在出现明确边界（进度汇报 / 阻塞等待 / 会话结束 / 出错）或输出正文回复前收口当前汇总块
const ACT_RUN_BREAKERS = new Set(['ask', 'perm', 'notify', 'user', 'done', 'error', 'closed']);

function isActRunActive() {
  const run = S.actRun;
  if (!run || !run.box) return false;
  if (run.box.isConnected) return true;
  return Boolean(S._replayHost && S._replayHost.contains(run.box));
}

function appendToActRunOrThread(node) {
  if (!node) return;
  if (isActRunActive()) S.actRun.body.appendChild(node);
  else appendToThreadHost(node);
}

function summarizeToolRunItems(items) {
  const c = { read: 0, glob: 0, ls: 0, search: 0, execute: 0, fetch: 0, edit: 0, write: 0, skill: 0, browser: 0, other: 0 };
  let failed = 0;
  for (const it of items) {
    const k = it.kind;
    if (k === 'read') c.read += 1;
    else if (k === 'glob') c.glob += 1;
    else if (k === 'ls') c.ls += 1;
    else if (k === 'search' || k === 'grep') c.search += 1;
    else if (k === 'execute' || k === 'bash') c.execute += 1;
    else if (k === 'fetch') c.fetch += 1;
    else if (k === 'edit') c.edit += 1;
    else if (k === 'write' || k === 'create' || k === 'delete') c.write += 1;
    else if (k === 'skill') c.skill += 1;
    else if (k === 'browser') c.browser += 1;
    else c.other += 1;
    if (it.failed) failed += 1;
  }
  const parts = [];
  if (c.skill) parts.push(`调用了 ${c.skill} 个 Skill`);
  if (c.read) parts.push(`读取了 ${c.read} 个文件`);
  if (c.glob) parts.push(`查找了 ${c.glob} 次文件`);
  if (c.ls) parts.push(`列出了 ${c.ls} 个目录`);
  if (c.search) parts.push(`搜索了 ${c.search} 次`);
  if (c.execute) parts.push(`运行了 ${c.execute} 条命令`);
  if (c.browser) parts.push(`执行了 ${c.browser} 次浏览器操作`);
  if (c.fetch) parts.push(`抓取了 ${c.fetch} 个页面`);
  if (c.edit) parts.push(`编辑了 ${c.edit} 处`);
  if (c.write) parts.push(`写入了 ${c.write} 个文件`);
  if (c.other) parts.push(`执行了 ${c.other} 次工具调用`);
  return { parts, failed };
}

function actRunSummaryText(run) {
  const { parts, failed } = summarizeToolRunItems(run.items);
  let txt = parts.join(' · ') || '工具调用';
  if (failed) txt += `（${failed} 失败）`;
  const endTs = run.endedAt || (S._replaying ? (run.lastEventTs || S._replayLastTs || run.startedAt) : Date.now());
  const dur = fmtThinkDur(endTs - run.startedAt);
  if (dur) txt += ` · ${dur}`;
  return txt;
}

function paintActRunSummary(run) {
  if (!run || !run.sumTxt) return;
  run.sumTxt.textContent = actRunSummaryText(run);
}

function resumeActivityRunTimer() {
  const run = S.actRun;
  if (!run || run.endedAt || run.timer || S._replaying) return;
  run.timer = setInterval(() => { if (!run.endedAt) paintActRunSummary(run); }, 1000);
}

function ensureActivityRun(ts) {
  if (isActRunActive()) return S.actRun;
  finalizeActivityRun(ts);
  const box = el('details', 'tool-group act-run');
  const sum = el('summary');
  if (window.kimiIcon) {
    const ic = window.kimiIcon('list');
    if (ic) { ic.classList.add('tg-ic'); sum.appendChild(ic); }
  }
  const txt = el('span', 'tg-txt', '正在执行…');
  sum.appendChild(txt);
  if (window.kimiIcon) {
    const car = window.kimiIcon('chevron-right');
    if (car) { car.classList.add('tg-car'); sum.appendChild(car); }
  }
  const body = el('div', 'tl-grp-body');
  box.appendChild(sum);
  box.appendChild(body);
  appendToThreadHost(box);
  const startTs = Number(ts) || (S._replaying ? Number(S._replayLastTs || 0) : 0) || Date.now();
  const run = {
    box, sumTxt: txt, body,
    items: [],
    startedAt: startTs,
    lastEventTs: startTs,
    endedAt: 0,
    timer: null,
    userToggled: false,
  };
  sum.addEventListener('click', () => { run.userToggled = true; });
  box.open = true;
  if (!S._replaying) {
    run.timer = setInterval(() => { if (!run.endedAt) paintActRunSummary(run); }, 1000);
  }
  S.actRun = run;
  return run;
}

function addToActivityRun(line, ev) {
  const run = ensureActivityRun(ev?.ts);
  const cat = classifyToolCategory(ev);
  const item = { kind: cat, failed: false, line };
  run.items.push(item);
  line._run = run;
  line._runItem = item;
  run.body.appendChild(line);
  if (S._replaying && Number(ev?.ts) > 0) run.lastEventTs = Number(ev.ts);
  paintActRunSummary(run);
  scrollBottom();
}

function finalizeActivityRun(endTs) {
  const run = S.actRun;
  if (!run) return;
  S.actRun = null;
  if (run.timer) { clearInterval(run.timer); run.timer = null; }
  if (S._replaying) {
    const resolvedEnd = Number(endTs) || Number(run.lastEventTs || 0) || Number(S._replayLastTs || 0) || run.startedAt;
    run.endedAt = Math.max(run.startedAt || 0, resolvedEnd);
  } else {
    run.endedAt = Date.now();
  }
  if (!run.items.length) { run.box.remove(); return; }
  paintActRunSummary(run);
  if (!run.userToggled && (UI.autoFoldProcess !== false || UI.turnFolding)) run.box.open = false;
}

function appendThoughtHost(node) {
  appendToActRunOrThread(node);
}

/* ── 进展汇报卡片（notify_user，对齐 Kimi Code NotifyUser） ── */
function setNotifyCardOpen(card, open) {
  card.classList.toggle('open', open);
  const head = card.querySelector('.nc-head');
  const body = card.querySelector('.nc-body');
  if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (body) body.inert = !open;
}

function renderNotifyCard(ev, isReplay) {
  breakAi(Boolean(isReplay));
  const card = el('div', 'notify-card');
  const head = el('div', 'nc-head');
  head.tabIndex = 0;
  head.setAttribute('role', 'button');
  head.appendChild(el('span', 'nc-dot'));
  head.appendChild(el('span', 'nc-title', String(ev.title || '进展更新')));
  if (ev.ts) head.appendChild(el('span', 'nc-time', fmtMsgTime(ev.ts)));
  if (window.kimiIcon) {
    const ch = el('span', 'nc-chev');
    ch.appendChild(window.kimiIcon('chevron-right'));
    head.appendChild(ch);
  }
  const body = el('div', 'nc-body');
  const inner = el('div', 'nc-md');
  inner.innerHTML = md(ev.message || '');
  body.appendChild(inner);
  card.appendChild(head);
  card.appendChild(body);
  card.dataset.pendingFold = isReplay ? 'false' : 'true';
  setNotifyCardOpen(card, !isReplay || (UI.autoFoldProcess === false && !UI.turnFolding));
  head.addEventListener('click', () => setNotifyCardOpen(card, !card.classList.contains('open')));
  head.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    setNotifyCardOpen(card, !card.classList.contains('open'));
  });
  appendToThreadHost(card);
  scrollBottom();
}

/* ── 回合改动文件汇总（对齐 Kimi Code TurnFilesSummary） ── */
const TURN_FILES_PREVIEW = 3;

function collectTurnFileChanges(host) {
  const { scope } = getCurrentTurnScope(host);
  if (!scope.length) return [];
  const byPath = new Map();
  for (const n of scope) {
    if (n.classList?.contains('turn-files') || n.classList?.contains('turn-summary')) continue;
    const lines = n.classList?.contains('tool-line')
      ? [n]
      : (typeof n.querySelectorAll === 'function' ? [...n.querySelectorAll('.tool-line')] : []);
    for (const line of lines) {
      const ev = line._ev || {};
      const kind = String(ev.kind || '').toLowerCase();
      if (kind !== 'edit' && kind !== 'write' && kind !== 'create' && kind !== 'delete') continue;
      const diffs = Array.isArray(ev.diffs) ? ev.diffs : [];
      for (const d of diffs) {
        const p = String(d?.path || ev.path || '').trim();
        if (!p) continue;
        const st = countDiffStats([d]) || { added: 0, removed: 0 };
        const cur = byPath.get(p) || { path: p, added: 0, removed: 0 };
        cur.added += st.added;
        cur.removed += st.removed;
        byPath.set(p, cur);
      }
    }
  }
  return [...byPath.values()];
}

function createDiffStatsNode(added, removed, includeBar = false) {
  const stats = el('span', 'tf-stats');
  if (added > 0) stats.appendChild(el('span', 'tf-add', `+${added}`));
  if (removed > 0) stats.appendChild(el('span', 'tf-del', `−${removed}`));
  if (includeBar && (added > 0 || removed > 0)) {
    const bar = el('span', 'diffbar');
    const segA = el('span', 'seg-add');
    segA.style.flexGrow = String(added);
    const segD = el('span', 'seg-del');
    segD.style.flexGrow = String(removed);
    bar.appendChild(segA);
    bar.appendChild(segD);
    stats.appendChild(bar);
  }
  return stats;
}

function populateTurnFilesContainer(container, changes) {
  const list = el('ul', 'tf-list');
  const paintRows = (expanded) => {
    list.innerHTML = '';
    for (const c of (expanded ? changes : changes.slice(0, TURN_FILES_PREVIEW))) {
      const li = el('li', 'tf-row');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tf-file';
      btn.title = c.path;
      const parts = splitKimiPath(c.path);
      if (parts.dir) btn.appendChild(el('span', 'tf-dir', parts.dir + '/'));
      btn.appendChild(el('span', 'tf-base', parts.file || c.path));
      btn.addEventListener('click', () => openMarkdownFileLink(c.path));
      li.appendChild(btn);
      if (c.added || c.removed) {
        li.appendChild(createDiffStatsNode(c.added, c.removed, false));
      }
      list.appendChild(li);
    }
  };
  paintRows(false);
  container.appendChild(list);
  if (changes.length > TURN_FILES_PREVIEW) {
    const hidden = changes.length - TURN_FILES_PREVIEW;
    const more = el('button', 'tf-more', `还有 ${hidden} 个文件`);
    more.type = 'button';
    let expanded = false;
    more.addEventListener('click', () => {
      expanded = !expanded;
      paintRows(expanded);
      more.textContent = expanded ? '收起' : `还有 ${hidden} 个文件`;
    });
    container.appendChild(more);
  }
}

function buildFilesOnlyCard(changes) {
  const totalAdd = changes.reduce((a, c) => a + c.added, 0);
  const totalDel = changes.reduce((a, c) => a + c.removed, 0);
  const card = el('div', 'turn-files');
  const head = el('div', 'tf-head');
  const ic = el('span', 'tf-ic');
  if (window.kimiIcon) {
    const svg = window.kimiIcon('pencil');
    if (svg) ic.appendChild(svg);
  }
  head.appendChild(ic);
  head.appendChild(el('span', 'tf-title', `${changes.length} 个文件已修改`));
  head.appendChild(createDiffStatsNode(totalAdd, totalDel, true));
  card.appendChild(head);
  populateTurnFilesContainer(card, changes);
  return card;
}

function buildNotifyOnlyBundle(cards) {
  const bundle = el('details', 'notify-bundle');
  bundle.open = true;
  const head = el('summary', 'nb-head');
  head.appendChild(el('span', 'nb-dot'));
  head.appendChild(el('span', 'nb-title', '阶段汇报'));
  head.appendChild(el('span', 'nb-count', `${cards.length} 项`));
  if (window.kimiIcon) {
    const ch = el('span', 'nb-chev');
    ch.appendChild(window.kimiIcon('chevron-right'));
    head.appendChild(ch);
  }
  const list = el('div', 'nb-list' + (cards.length <= 1 ? ' single' : ''));
  for (const c of cards) list.appendChild(c);
  bundle.append(head, list);
  return bundle;
}

function setTurnSummaryTab(summaryEl, tabName, { expandIfCollapsed = true } = {}) {
  if (!summaryEl) return;
  const targetTab = tabName === 'files' ? 'files' : 'notify';
  summaryEl.dataset.activeTab = targetTab;
  if (expandIfCollapsed) {
    summaryEl.classList.remove('collapsed');
    const toggleBtn = summaryEl.querySelector('.tsm-toggle');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');
  }
  summaryEl.querySelectorAll('.tsm-tab').forEach((btn) => {
    const active = btn.dataset.tab === targetTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  summaryEl.querySelectorAll('.tsm-panel').forEach((panel) => {
    panel.hidden = panel.dataset.panel !== targetTab;
  });
}

function buildFusedTurnSummaryCard(cards, changes) {
  const totalAdd = changes.reduce((a, c) => a + c.added, 0);
  const totalDel = changes.reduce((a, c) => a + c.removed, 0);
  const card = el('div', 'turn-summary');

  const head = el('div', 'tsm-head');
  const tabs = el('div', 'tsm-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '本轮汇报与文件改动');

  const notifyTab = el('button', 'tsm-tab active');
  notifyTab.type = 'button';
  notifyTab.dataset.tab = 'notify';
  notifyTab.setAttribute('role', 'tab');
  notifyTab.setAttribute('aria-selected', 'true');
  notifyTab.appendChild(el('span', 'nb-dot'));
  notifyTab.appendChild(el('span', 'tsm-tab-label', '阶段汇报'));
  notifyTab.appendChild(el('span', 'nb-count', `${cards.length} 项`));

  const filesTab = el('button', 'tsm-tab');
  filesTab.type = 'button';
  filesTab.dataset.tab = 'files';
  filesTab.setAttribute('role', 'tab');
  filesTab.setAttribute('aria-selected', 'false');
  const ic = el('span', 'tf-ic');
  if (window.kimiIcon) {
    const svg = window.kimiIcon('pencil');
    if (svg) ic.appendChild(svg);
  }
  filesTab.appendChild(ic);
  filesTab.appendChild(el('span', 'tsm-tab-label', `文件修改 · ${changes.length}`));
  if (totalAdd > 0 || totalDel > 0) {
    filesTab.appendChild(createDiffStatsNode(totalAdd, totalDel, true));
  }

  tabs.append(notifyTab, filesTab);
  head.appendChild(tabs);

  const toggleBtn = el('button', 'tsm-toggle');
  toggleBtn.type = 'button';
  toggleBtn.title = '收起或展开';
  toggleBtn.setAttribute('aria-expanded', 'true');
  if (window.kimiIcon) {
    toggleBtn.appendChild(window.kimiIcon('chevron-right'));
  }
  head.appendChild(toggleBtn);

  const body = el('div', 'tsm-body');
  const notifyPanel = el('div', 'tsm-panel');
  notifyPanel.dataset.panel = 'notify';
  const nbList = el('div', 'nb-list' + (cards.length <= 1 ? ' single' : ''));
  for (const c of cards) nbList.appendChild(c);
  notifyPanel.appendChild(nbList);

  const filesPanel = el('div', 'tsm-panel');
  filesPanel.dataset.panel = 'files';
  filesPanel.hidden = true;
  populateTurnFilesContainer(filesPanel, changes);

  body.append(notifyPanel, filesPanel);
  card.append(head, body);

  notifyTab.addEventListener('click', () => setTurnSummaryTab(card, 'notify'));
  filesTab.addEventListener('click', () => setTurnSummaryTab(card, 'files'));
  toggleBtn.addEventListener('click', () => {
    const collapsed = card.classList.toggle('collapsed');
    toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  });

  setTurnSummaryTab(card, 'notify', { expandIfCollapsed: true });
  return card;
}

function renderTurnSummaryCard(host) {
  if (!host) return;
  const { scope } = getCurrentTurnScope(host);
  if (!scope.length) return;
  const shouldFoldNotify = UI.autoFoldProcess !== false || Boolean(UI.turnFolding);
  const cards = [];
  const staleSummaries = [];
  let lastAiWrap = null;
  for (const n of scope) {
    if (n.classList?.contains('a-msg-wrap')) {
      lastAiWrap = n;
      for (const child of [...n.children]) {
        if (child.classList?.contains('notify-bundle') || child.classList?.contains('turn-summary') || child.classList?.contains('turn-files')) {
          cards.push(...child.querySelectorAll('.notify-card'));
          staleSummaries.push(child);
        }
      }
      continue;
    }
    if (n.classList?.contains('notify-card')) cards.push(n);
    else if (n.classList?.contains('notify-bundle') || n.classList?.contains('turn-summary')) {
      cards.push(...n.querySelectorAll('.notify-card'));
      staleSummaries.push(n);
    } else if (n.classList?.contains('turn-files')) {
      staleSummaries.push(n);
    }
  }
  for (const card of cards) {
    if (shouldFoldNotify) setNotifyCardOpen(card, false);
    card.dataset.pendingFold = 'false';
  }
  const changes = collectTurnFileChanges(host);

  for (const stale of staleSummaries) stale.remove();

  let summaryNode = null;
  if (cards.length >= 1 && changes.length >= 1) {
    summaryNode = buildFusedTurnSummaryCard(cards, changes);
  } else if (cards.length >= 1) {
    summaryNode = buildNotifyOnlyBundle(cards);
  } else if (changes.length >= 1) {
    summaryNode = buildFilesOnlyCard(changes);
  }
  if (!summaryNode) return;

  if (lastAiWrap && lastAiWrap.parentNode === host) {
    const ft = lastAiWrap.querySelector(':scope > .a-msg-ft');
    if (ft) lastAiWrap.insertBefore(summaryNode, ft);
    else lastAiWrap.appendChild(summaryNode);
  } else {
    appendToThreadHost(summaryNode);
  }
}

/* ── folding helpers (turnFolding & activityRunFolding) & stage report bundling ── */
function formatTurnHms(ms) {
  const val = Number(ms);
  if (!Number.isFinite(val) || val <= 0) return '';
  if (val < 1000) return `${Math.max(0.1, Number((val / 1000).toFixed(1)))}s`;
  const totalSec = Math.round(val / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h${m}m${s}s`;
  if (m > 0) return `${m}m${s}s`;
  return `${s}s`;
}

function getCurrentTurnScope(host) {
  const kids = [...host.children];
  let turnNode = null;
  let startIdx = -1;
  for (let i = kids.length - 1; i >= 0; i -= 1) {
    if (kids[i].classList?.contains('u-turn')) {
      turnNode = kids[i];
      startIdx = i + 1;
      break;
    }
  }
  return { turnNode, startIdx, scope: startIdx >= 0 ? kids.slice(startIdx).filter((n) => n.id !== 'liveTurnStatus') : [] };
}

function resolveTurnDurationMs(turnNode, endTs, doneEv) {
  const serverMs = Number(doneEv?.meta?.turnDurationMs || 0);
  if (serverMs > 0) return serverMs;
  const startTs = Number(turnNode?.dataset?.ts || 0);
  const finishTs = Number(doneEv?.ts || endTs || 0);
  if (startTs > 0 && finishTs > startTs) return finishTs - startTs;
  const perfStart = Number(S.tSend || S.tPromptSent || 0);
  if (!S._replaying && perfStart > 0) {
    const perfEnd = Number(S.doneAt || performance.now());
    if (perfEnd > perfStart) return perfEnd - perfStart;
  }
  return 0;
}

function attachTurnDurationLabel(host, endTs, doneEv) {
  const { turnNode, scope } = getCurrentTurnScope(host);
  if (!turnNode || !scope.length) return;
  if (scope.some((n) => n.classList?.contains('turn-dur-bar') || n.querySelector?.('.turn-dur-pill'))) return;
  const durMs = resolveTurnDurationMs(turnNode, endTs, doneEv);
  const durText = formatTurnHms(durMs);
  if (!durText) return;
  const pillText = `本轮任务耗时是 ${durText}`;
  const foldSum = scope.find((n) => n.classList?.contains('turn-fold'))?.querySelector('summary');
  if (foldSum) {
    const pill = el('span', 'turn-dur-pill in-fold', pillText);
    foldSum.appendChild(pill);
    return;
  }
  const bar = el('div', 'turn-dur-bar');
  bar.appendChild(el('span', 'turn-dur-pill', pillText));
  const firstChild = scope[0];
  if (firstChild && firstChild.parentNode === host) host.insertBefore(bar, firstChild);
  else host.appendChild(bar);
}

function foldTurnProcess(host) {
  const { scope } = getCurrentTurnScope(host);
  if (!scope.length) return;
  let lastAiIdx = -1;
  for (let i = scope.length - 1; i >= 0; i -= 1) {
    if (scope[i].classList?.contains('a-msg-wrap')) { lastAiIdx = i; break; }
  }
  if (lastAiIdx < 0) return;
  const foldable = scope.filter((n, i) => i !== lastAiIdx
    && !n.classList?.contains('notify-card')
    && !n.classList?.contains('notify-bundle')
    && !n.classList?.contains('turn-dur-bar')
    && !n.classList?.contains('turn-files')
    && !n.classList?.contains('turn-summary')
    && !n.classList?.contains('turn-notice')
    && !n.classList?.contains('turn-fold'));
  if (!foldable.length) return;
  const grp = el('details', 'tool-group turn-fold');
  const sum = el('summary');
  if (window.kimiIcon) {
    const ic = window.kimiIcon('list');
    if (ic) { ic.classList.add('tg-ic'); sum.appendChild(ic); }
  }
  sum.appendChild(el('span', 'tg-txt', `工作过程 · ${foldable.length} 项`));
  if (window.kimiIcon) {
    const car = window.kimiIcon('chevron-right');
    if (car) { car.classList.add('tg-car'); sum.appendChild(car); }
  }
  const body = el('div', 'tl-grp-body');
  grp.appendChild(sum);
  host.insertBefore(grp, foldable[0]);
  for (const n of foldable) body.appendChild(n);
  grp.appendChild(body);
}

function applyFoldingAtDone(endTs, doneEv) {
  finalizeActivityRun(endTs);
  const thread = threadHost();
  if (UI.activityRunFolding) {
    const kids = [...thread.children];
    let run = [];
    const flush = () => {
      if (run.length >= 2) {
        const grp = el('details', 'tool-group');
        const sum = el('summary');
        if (window.kimiIcon) {
          const ic = window.kimiIcon('list');
          ic.classList.add('tg-ic');
          sum.appendChild(ic);
        }
        const fallbackItems = run.map((card) => ({
          kind: classifyToolCategory(card._ev || {}),
          failed: card.querySelector('.ts')?.dataset?.s === 'failed' || card.querySelector('.ts')?.dataset?.s === 'error',
        }));
        const fallbackSum = summarizeToolRunItems(fallbackItems);
        let fallbackTxt = fallbackSum.parts.join(' · ') || `执行了 ${run.length} 次工具调用`;
        if (fallbackSum.failed) fallbackTxt += `（${fallbackSum.failed} 失败）`;
        sum.appendChild(el('span', null, fallbackTxt));
        if (window.kimiIcon) {
          const car = window.kimiIcon('chevron-right');
          car.classList.add('tg-car');
          sum.appendChild(car);
        }
        grp.appendChild(sum);
        const grpBody = el('div', 'tl-grp-body');
        thread.insertBefore(grp, run[0]);
        for (const card of run) {
          card.classList.remove('open');
          grpBody.appendChild(card);
        }
        grp.appendChild(grpBody);
      }
      run = [];
    };
    for (const node of kids) {
      if (node.classList.contains('tool-line')) run.push(node);
      else flush();
    }
    flush();
  }
  if (UI.turnFolding) {
    thread.querySelectorAll('.think.open').forEach((d) => {
      d.classList.remove('open');
      const hd = d.querySelector('.think-head');
      const bd = d.querySelector('.think-body');
      if (hd) hd.setAttribute('aria-expanded', 'false');
      if (bd) bd.inert = true;
    });
    thread.querySelectorAll('.tool-line.open').forEach((c) => { c.classList.remove('open'); });
    thread.querySelectorAll('details.tool-group:not(.notify-bundle)').forEach((g) => { g.open = false; });
    foldTurnProcess(thread);
  }
  attachTurnDurationLabel(thread, endTs, doneEv);
}

function summarizeErrorNotice(raw) {
  const s = String(raw || '').trim();
  if (/usage limit|quota|exhausted|资源耗尽|额度.*(?:耗尽|用尽)|rate.?limit/i.test(s)) return '当前模型额度已用尽或触发限流，请查看右下角额度面板；这不是工作区断线';
  if (/ACP connection closed|进程已退出/i.test(s)) return '会话连接已断开，历史已保留；重新发送会自动恢复会话';
  if (/API error.*EOF|ECONNRESET|socket hang up/i.test(s)) return '模型网络连接中断；未开始的安全请求会自动重试，已有内容会保留';
  if (/401|403|unauthorized|auth/i.test(s)) return '鉴权失败，请检查账号登录或模型 API Key';
  if (/timeout|timed out/i.test(s)) return '请求超时，请检查网络或代理设置后重试';
  if (s.length > 72) return s.slice(0, 72) + '…';
  return s || '请求发生异常';
}

function renderTurnNotice(kind, rawMsg, simpleOnly) {
  const box = el('div', 'turn-notice ' + (kind || 'err'));
  const head = el('div', 'tn-head');
  const ico = el('span', 'tn-ico');
  if (window.kimiIcon) ico.appendChild(window.kimiIcon('info'));
  else ico.textContent = '!';
  head.appendChild(ico);
  head.appendChild(el('span', 'tn-msg', simpleOnly ? String(rawMsg || '') : summarizeErrorNotice(rawMsg)));

  const rawText = simpleOnly ? '' : String(rawMsg || '').trim();
  const detBtn = el('button', 'tn-det-btn', '详情');
  detBtn.type = 'button';
  const pre = el('pre', 'tn-raw', rawText);
  pre.hidden = true;
  detBtn.addEventListener('click', () => {
    pre.hidden = !pre.hidden;
    detBtn.textContent = pre.hidden ? '详情' : '收起';
  });
  if (rawText) head.appendChild(detBtn);
  box.appendChild(head);
  if (rawText) box.appendChild(pre);
  if (kind === 'err') appendToThreadHost(box);
  else appendToActRunOrThread(box);
  scrollBottom();
}

function ensureLiveWorkingUi(phase) {
  S.lastLiveEventAt = performance.now();
  if (!S.busy) {
    setBusy(true);
    startLiveStatus(phase || 'waiting');
  } else {
    if (!liveStatusEl || !liveStatusEl.isConnected || liveStatusEl.classList.contains('idle')) {
      startLiveStatus(phase || 'waiting');
    }
    if (S.sid) {
      const row = lastSessions.find((x) => x.id === S.sid);
      if (row && !row.busy) syncSidebarSessionStatus(S.sid, { busy: true });
    }
  }
  keepLiveStatusAtBottom();
}

// Unified visual + SSE health watchdog:
// 1. Keeps bottom working indicator and sidebar spinner mounted while busy.
// 2. Auto-heals closed or zombie/half-open SSE streams (server heartbeats every 5s; >13s silence = zombie).
// 3. Falls back to HTTP snapshot sync while SSE is degraded so output never freezes until user sends a message.
setInterval(() => {
  const now = performance.now();
  if (S.listEs && S.lastListSseAt && (now - S.lastListSseAt) > 25000) {
    connectSessionsStream();
    refreshSessions().catch(() => {});
  }
  if (!S.sid) return;
  if (S.busy) {
    if (!liveStatusEl || !liveStatusEl.isConnected || liveStatusEl.classList.contains('idle')) {
      startLiveStatus(liveStatusState?.phase || 'waiting');
    } else {
      keepLiveStatusAtBottom();
    }
    const row = lastSessions.find((x) => x.id === S.sid);
    if (row && !row.busy) syncSidebarSessionStatus(S.sid, { busy: true });
  } else if (hasRunningBgSubagents()) {
    if (!liveStatusEl || !liveStatusEl.isConnected || liveStatusEl.classList.contains('idle')) {
      setLiveStatusPhase('bg_subagent');
    } else {
      keepLiveStatusAtBottom();
    }
    const row = lastSessions.find((x) => x.id === S.sid);
    if (row && !row.busy) syncSidebarSessionStatus(S.sid, { busy: true });
  }
  const esDead = !S.es || S.es.readyState === EventSource.CLOSED;
  const esZombie = Boolean(S.lastSseMsgAt && (now - S.lastSseMsgAt) > 13000);
  if (esDead || esZombie) {
    connectStream(S.sid, { isReconnect: true }).catch(() => {});
    syncActiveSessionSnapshot(S.sid).catch(() => {});
  } else if ((!S.sseConnected || (S.lastSseMsgAt && (now - S.lastSseMsgAt) > 7500)) && (S.busy || hasRunningBgSubagents())) {
    syncActiveSessionSnapshot(S.sid).catch(() => {});
  }
}, 2500);

function onEvent(ev, isReplay) {
  if (!isReplay && ev && Number.isFinite(Number(ev._seq)) && Number(ev._seq) > 0) {
    S.lastServerEventSeq = Math.max(Number(S.lastServerEventSeq || 0), Number(ev._seq));
  }
  if (!isReplay && ev && (ev.t === 'chunk' || ev.t === 'thought' || ev.t === 'tool' || ev.t === 'tool_update' || ev.t === 'plan' || ev.t === 'phase' || ev.t === 'subagent_event' || ev.t === 'notify')) {
    S.lastLiveEventAt = performance.now();
  }
  const evTs = Number(ev?.ts || 0);
  if (isReplay && evTs > 0) {
    S._replayLastTs = evTs;
    if (S.actRun && !S.actRun.endedAt) S.actRun.lastEventTs = evTs;
  }
  if (S.actRun && ev && ACT_RUN_BREAKERS.has(ev.t)) finalizeActivityRun(evTs);
  switch (ev.t) {
    case 'sync':
    case 'heartbeat': {
      if (isReplay) break;
      if (ev.bootId) {
        if (S.bootId && S.bootId !== ev.bootId) {
          S.bootId = ev.bootId;
          loadState({ preserveModel: true }).catch(() => {});
        } else if (!S.bootId) {
          S.bootId = ev.bootId;
        }
      }
      if (Array.isArray(ev.queue)) {
        S.queue = ev.queue;
        if (ev.queuePaused !== undefined) S.queuePaused = Boolean(ev.queuePaused);
        if (ev.waitingOn) S.waitingOn = ev.waitingOn;
        renderQueueBar();
      }
      if (ev.livePhase && S.busy && !isReplay && ev.livePhase.phase) {
        setLiveStatusPhase(ev.livePhase.phase, ev.livePhase.detail || '', ev.livePhase.startedAt);
      }
      const nowPerf = performance.now();
      const stopHold = isLocalStopHeld(S.sid, nowPerf);
      const inGrace = Boolean(
        S.busy && !stopHold && (
          (S.tSend && (nowPerf - S.tSend) < 5000)
          || (S.lastLiveEventAt && (nowPerf - S.lastLiveEventAt) < 6000)
        ),
      );
      const srvBusy = Boolean(ev.turnBusy);
      const srvSubCnt = Number(ev.runningSubagents || 0);
      const srvAnyBusy = Boolean(ev.busy || srvBusy || srvSubCnt > 0);
      if (S.sid) {
        const { keepBgBusy, heldSubCnt } = stopHold ? localStopHeldState() : { keepBgBusy: false, heldSubCnt: 0 };
        syncSidebarSessionStatus(S.sid, {
          busy: stopHold ? keepBgBusy : (inGrace ? true : srvAnyBusy),
          runningSubagents: stopHold ? heldSubCnt : srvSubCnt,
          awaitingKind: stopHold ? null : (ev.awaitingKind || null),
        });
      }
      if (srvBusy && !stopHold) {
        if (!S.busy) setBusy(true);
        if (!liveStatusEl || !liveStatusEl.isConnected || liveStatusEl.classList.contains('idle')) {
          startLiveStatus('waiting');
        } else {
          keepLiveStatusAtBottom();
        }
      } else if (stopHold) {
        if (S.busy) setBusy(false);
      } else if (srvSubCnt > 0) {
        if (S.busy && !inGrace) setBusy(false);
        setLiveStatusPhase('bg_subagent');
      } else if (!srvBusy && S.busy && !inGrace) {
        // Server finished while we missed `done` — catch up immediately
        syncActiveSessionSnapshot(S.sid).catch(() => {});
        break;
      }
      const srvSeq = Number(ev.eventSeq || 0);
      const locSeq = Number(S.lastServerEventSeq || 0);
      const srvEvCnt = Number(ev.eventCount || 0);
      const locEvCnt = Number(S.lastServerEventCount || 0);
      if ((srvSeq > 0 && srvSeq > locSeq) || (srvEvCnt > 0 && srvEvCnt > locEvCnt && ev.t === 'sync')) {
        // Authoritative sequence or event count gap detected — catch up immediately instead of fast-forwarding over missed events!
        syncActiveSessionSnapshot(S.sid).catch(() => {});
      } else if (ev.eventDigest) {
        S.lastServerEventDigest = String(ev.eventDigest);
      }
      break;
    }
    case 'user':
      if (isReplay) {
        breakAi(true);
        threadHost().appendChild(makeUserTurn(ev.text || '', ev.ts, ev.rawText !== undefined ? ev.rawText : (ev.text || ''), {
          msgId: ev.msgId || '',
          isGoalAuto: Boolean(ev.isGoalAuto),
          quote: ev.quote || null,
          images: Array.isArray(ev.images) ? ev.images : [],
          files: Array.isArray(ev.files) ? ev.files : [],
        }));
        scrollBottom(true);
      } else {
        S.browserAutoOpenSuppressedInTurn = false;
        const existingById = ev.msgId
          ? $('thread').querySelector(`.u-turn[data-msg-id="${CSS.escape(String(ev.msgId))}"]`)
          : null;
        if (existingById) {
          delete existingById.dataset.pending;
          if (ev.ts) existingById.dataset.ts = String(ev.ts);
          ensureLiveWorkingUi('waiting');
          break;
        }
        const pendingTurns = $('thread').querySelectorAll('.u-turn[data-pending="1"]');
        const lastTurn = pendingTurns.length ? pendingTurns[pendingTurns.length - 1] : null;
        if (lastTurn) {
          delete lastTurn.dataset.pending;
          if (ev.msgId) lastTurn.dataset.msgId = String(ev.msgId);
          if (Array.isArray(ev.images) && ev.images.length) lastTurn._turnImages = ev.images;
          if (Array.isArray(ev.files) && ev.files.length) lastTurn._turnFiles = ev.files;
          if (ev.ts) {
            lastTurn.dataset.ts = String(ev.ts);
            const mt = lastTurn.querySelector('.msg-time');
            if (mt) mt.textContent = fmtMsgTime(ev.ts);
            else {
              const um = lastTurn.querySelector('.u-meta');
              if (um) um.appendChild(el('span', 'msg-time', fmtMsgTime(ev.ts)));
            }
          }
          ensureLiveWorkingUi('waiting');
        } else {
          breakAi(false);
          clearLiveStatus();
          const node = makeUserTurn(ev.text || '', ev.ts, ev.rawText !== undefined ? ev.rawText : (ev.text || ''), {
            msgId: ev.msgId || '',
            isGoalAuto: Boolean(ev.isGoalAuto),
            quote: ev.quote || null,
            images: Array.isArray(ev.images) ? ev.images : [],
            files: Array.isArray(ev.files) ? ev.files : [],
          });
          $('thread').appendChild(node);
          showThread(true);
          S.ai = null;
          S.lastAiEl = null;
          cancelActiveThoughtTimer();
          S.thought = null;
          S.tSend = performance.now();
          S.tPromptSent = S.tSend;
          S.firstAt = 0;
          S.doneAt = 0;
          S.doneUsage = null;
          setBusy(true);
          beginLiveTurnMetric();
          startLiveStatus('waiting');
          scrollBottom(true);
        }
        updateTurnOutline();
      }
      break;
    case 'ctx_compacted': {
      const b = fmtCount(ev.before || 0);
      const a = fmtCount(ev.after || 0);
      renderTurnNotice('info compact', `上下文已自动压缩：${b} → ${a} tokens`, true);
      if (!isReplay && S.busy) keepLiveStatusAtBottom();
      break;
    }
    case 'queue': {
      const incomingQ = Array.isArray(ev.queue) ? ev.queue : [];
      const pendingLocal = (Array.isArray(S.queue) ? S.queue : []).filter((x) => x && x.pending);
      S.queue = pendingLocal.length ? [...incomingQ, ...pendingLocal] : incomingQ;
      if (ev.paused !== undefined) S.queuePaused = Boolean(ev.paused);
      else if (!S.queue.length) S.queuePaused = false;
      if (ev.waitingOn) S.waitingOn = ev.waitingOn;
      renderQueueBar();
      break;
    }
    case 'steps':
      S.steps = Array.isArray(ev.steps) ? ev.steps : [];
      if (!isReplay) renderStepsDock();
      break;
    case 'swarm':
      S.swarm = ev.swarm || null;
      if (!isReplay) {
        syncRightSwarmTab();
      }
      break;
    case 'quota_hint':
      if (!isReplay) refreshQuota(false).catch(() => {});
      break;
    case 'goal':
      S.goal = ev.goal || null;
      renderGoalBar();
      break;
    case 'phase':
      if (!isReplay) {
        if (!S.busy) setBusy(true);
        setLiveStatusPhase(ev.phase, ev.detail, ev.startedAt);
      }
      break;
    case 'thinking_start':
      if (!isReplay) {
        if (!S.busy) setBusy(true);
        setLiveStatusPhase('waiting');
      }
      break;
    case 'awaiting':
      if (!isReplay && S.sid) {
        syncSidebarSessionStatus(S.sid, { awaitingKind: ev.awaitingKind || null });
      }
      break;
    case 'chunk': {
      const txt = String(ev.text || '');
      const trimmed = txt.trim();
      if (!S.ai && !trimmed) break;
      if (!S.ai && /^(?:⚠️\s*)?API error\s*\(attempt/i.test(trimmed)) {
        finishThoughtPhase(Boolean(isReplay));
        renderTurnNotice('warn', trimmed.replace(/^⚠️\s*/, ''));
        if (!isReplay) ensureLiveWorkingUi('retrying');
        break;
      }
      finalizeActivityRun(ev.ts);
      finishThoughtPhase(Boolean(isReplay));
      if (!isReplay) {
        const now = performance.now();
        if (!S.firstAt) S.firstAt = now;
        recordLiveStreamSample(txt);
      }
      ensureAi(ev.ts).raw += txt;
      renderAi(isReplay);
      if (!isReplay) {
        ensureLiveWorkingUi('waiting');
      }
      break;
    }
    case 'thought': {
      if (isReplay) {
        if (!S.thought || S.thought.streaming) {
          breakAi(true);
          const rec = createThinkingBlock(false, ev.ts || Date.now());
          rec.durationMs = Number(ev.durationMs || 0);
          if (!UI.turnFolding) {
            rec.box.classList.add('open');
            rec.head.setAttribute('aria-expanded', 'true');
            rec.body.inert = false;
          }
          appendThoughtHost(rec.box);
          S.thought = rec;
        }
        S.thought.raw += ev.text;
        if (ev.durationMs) S.thought.durationMs = Number(ev.durationMs);
        flushThought(true);
      } else {
        const th = ensureStreamingThinkingBlock();
        th.raw += ev.text;
        th.trRetryCount = 0;
        flushThought(false);
        recordLiveStreamSample(ev.text);
        ensureLiveWorkingUi('waiting');
      }
      break;
    }
    case 'tool':
      finishThoughtPhase(Boolean(isReplay));
      renderTool(ev);
      trackBrowserToolEvent(ev, Boolean(isReplay));
      if (!isReplay) {
        const st = String(ev.status || 'running').toLowerCase();
        const isRunningTool = st !== 'completed' && st !== 'failed' && st !== 'error' && st !== 'cancelled';
        if (isRunningTool || S.busy) ensureLiveWorkingUi('waiting');
      }
      break;
    case 'tool_update':
      updateTool(ev);
      trackBrowserToolEvent(ev, Boolean(isReplay));
      if (!isReplay) {
        const st = String(ev.status || '').toLowerCase();
        const isRunningTool = st === 'running' || st === 'in_progress' || st === 'pending';
        if (isRunningTool || S.busy) ensureLiveWorkingUi('waiting');
      }
      break;
    case 'step_meta':
      renderStepMeta(ev);
      if (!isReplay) {
        recordLiveStepMeta(ev.meta);
        if (S.busy) keepLiveStatusAtBottom();
      }
      break;
    case 'plan':
      finishThoughtPhase(Boolean(isReplay));
      renderPlan(ev.entries || []);
      if (!isReplay && S.busy) keepLiveStatusAtBottom();
      break;
    case 'perm':
      finishThoughtPhase(Boolean(isReplay));
      if (!isReplay) {
        if (ev.chosenOptionId === undefined && S.sid) syncSidebarSessionStatus(S.sid, { awaitingKind: 'approve' });
        sendSystemNotify('反重力 · 等待审批', ev.title || '有工具等待你的授权');
      }
      renderPerm(ev);
      if (!isReplay && S.busy) keepLiveStatusAtBottom();
      break;
    case 'ask':
      finishThoughtPhase(Boolean(isReplay));
      if (!isReplay) {
        if (ev.chosenAnswer == null && S.sid) syncSidebarSessionStatus(S.sid, { awaitingKind: 'answer' });
        sendSystemNotify('反重力 · 待回答', ev.question || '有提问等待你的回答');
      }
      renderAsk(ev, isReplay);
      if (!isReplay && S.busy) keepLiveStatusAtBottom();
      break;
    case 'plan_approval':
      finishThoughtPhase(Boolean(isReplay));
      if (!isReplay && ev.status === 'pending') {
        if (S.sid) syncSidebarSessionStatus(S.sid, { awaitingKind: 'approve' });
        sendSystemNotify('反重力 · 计划待批准', ev.title || '实施计划已生成，等待你批准执行');
      }
      if (typeof renderPlanApprovalEvent === 'function') renderPlanApprovalEvent(ev, Boolean(isReplay));
      if (!isReplay && S.busy) keepLiveStatusAtBottom();
      break;
    case 'plan_approval_update':
      if (typeof handlePlanApprovalUpdate === 'function') handlePlanApprovalUpdate(ev);
      break;
    case 'notify':
      finishThoughtPhase(Boolean(isReplay));
      renderNotifyCard(ev, isReplay);
      if (!isReplay && S.busy) keepLiveStatusAtBottom();
      break;
    case 'notice':
      finishThoughtPhase(Boolean(isReplay));
      renderTurnNotice(ev.kind || 'info', ev.message || ev.text || '');
      if (!isReplay && S.busy) keepLiveStatusAtBottom();
      break;
    case 'ask_dismiss':
      if (ev.askId) {
        const idx = askQueue.findIndex((x) => x.askId === ev.askId);
        if (idx >= 0) {
          askQueue.splice(idx, 1);
          askUiDrafts.delete(ev.askId);
          scheduleAskDockRender();
          if (!askQueue.length && S.sid) syncSidebarSessionStatus(S.sid, { awaitingKind: null });
        }
      }
      break;
    case 'subagent':
      finishThoughtPhase(Boolean(isReplay));
      if (ev.subagent) {
        upsertSubagentRecord(ev.subagent, { preferExisting: Boolean(isReplay) });
        renderSubagentCard(ev.subagent, Boolean(isReplay));
        renderBgAgentsBar();
        if (!isReplay && S.sid) {
          syncSidebarSessionStatus(S.sid, { busy: true, runningSubagents: [...S.subagents.values()].filter((x) => x.status === 'running').length });
        }
      }
      if (!isReplay && S.busy) keepLiveStatusAtBottom();
      break;
    case 'subagent_update':
      if (ev.subagent) {
        upsertSubagentRecord(ev.subagent);
        updateSubagentCard(ev.subagent);
        renderBgAgentsBar();
        if (!isReplay && S.sid) {
          const runCnt = [...S.subagents.values()].filter((x) => x.status === 'running').length;
          syncSidebarSessionStatus(S.sid, { busy: Boolean(S.busy || runCnt > 0), runningSubagents: runCnt });
          if (!S.busy) {
            if (hasRunningBgSubagents()) setLiveStatusPhase('bg_subagent');
            else if (liveStatusEl && !liveStatusEl.classList.contains('idle')) finishLiveStatusIdle();
          }
          if (ev.subagent.status !== 'running' && typeof settleBrowserOps === 'function') {
            settleBrowserOps({ subId: ev.subagent.id, status: ev.subagent.status || 'completed' });
          }
          if (!S.busy) {
            if (runCnt === 0 && typeof handleBrowserTaskEnded === 'function') handleBrowserTaskEnded();
            else {
              updateBrowserLiveDomInPlace();
              if (runCnt === 0) scheduleBrowserPanelAutoClose(1200);
            }
          }
          syncSendReady();
          if (Array.isArray(S.queue) && S.queue.length > 0) renderQueueBar();
        }
        if (!isReplay && ev.subagent.background && ev.subagent.status === 'completed') {
          toast(`后台子代理「${ev.subagent.description}」已完成`);
        }
        if (S.rightTab === 'agent' && S.activeSubagentId === ev.subagent.id && !$('rightPanel').hidden) {
          syncRightSubagentHeader(ev.subagent);
        }
      }
      break;
    case 'subagent_event':
      if (ev.agentId && ev.ev) {
        onSubagentLiveEvent(ev.agentId, ev.ev);
        if (ev.ev.t === 'tool' || ev.ev.t === 'tool_update') {
          trackBrowserToolEvent(ev.ev, false, ev.agentId);
        }
      }
      break;
    case 'usage': setCtxUsage(ev.raw); break;
    case 'mode':
      if (ev.modeId) { S.modeId = ev.modeId; paintMode(); }
      break;
    case 'config':
      // 自定义渠道（DeepSeek/Kimi 等）会话不跟随内核回执，避免中途被切成 gemini-4-hydrogen
      if (ev.model && !String(S.modelId || '').startsWith('custom:')) {
        syncModelFromId(ev.model, ev.thought || undefined);
      }
      break;
    case 'title':
      setWsName(ev.title);
      refreshSessions().catch(() => {});
      break;
    case 'done':
      S.doneUsage = ev.usage || null;
      S.lastDoneEv = ev;
      if (!isReplay) clearLiveTurnMetric();
      if ((!isReplay || !S.serverMetricTurnsLoaded) && !S._skipMetricPush && ev.meta && (ev.meta.ttftMs != null || ev.meta.decodeTokens > 0 || ev.meta.outTokens > 0)) {
        S.metricTurns.push(ev.meta);
      }
      renderStatsLine();
      finish(isReplay, ev);
      break;
    case 'error':
      breakAi(isReplay);
      renderTurnNotice('err', ev.message);
      if (!isReplay && !S.busy) {
        S.browserActiveInTurn = false;
        if (typeof settleBrowserOps === 'function') settleBrowserOps({ mainOnly: true, status: 'failed' });
        if (typeof handleBrowserTaskEnded === 'function') handleBrowserTaskEnded();
        clearLiveTurnMetric();
        renderStatsLine();
        if (!hasRunningBgSubagents()) finishLiveStatusIdle();
      }
      break;
    case 'closed':
      finishThoughtPhase(Boolean(isReplay));
      S.lastLiveEventAt = 0;
      S.tSend = 0;
      clearLiveTurnMetric();
      setBusy(false);
      S.browserActiveInTurn = false;
      if (!isReplay) {
        if (typeof settleBrowserOps === 'function') settleBrowserOps({ mainOnly: true, status: 'cancelled' });
        if (typeof handleBrowserTaskEnded === 'function') handleBrowserTaskEnded();
      }
      renderStatsLine();
      if (!isReplay && S.sid) {
        const keepAwait = typeof currentAwaitingKindFromUi === 'function' ? currentAwaitingKindFromUi() : null;
        syncSidebarSessionStatus(S.sid, { busy: false, turnBusy: false, runningSubagents: 0, awaitingKind: keepAwait });
      }
      setStatus('会话已关闭', true);
      break;
    default: break;
  }
}
