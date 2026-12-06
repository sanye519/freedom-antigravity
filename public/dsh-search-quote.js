'use strict';

/* ── Lightweight Full-Session Search Controller (Ctrl+F) ── */
const CONV_SEARCH_KIND_LABELS = {
  user: '提问',
  ai: '回复',
  thought: '思考',
  tool: '工具',
  notify: '进展',
  ask: '确认',
  error: '提示',
};

const convSearch = {
  open: false,
  listOpen: false,
  searching: false,
  query: '',
  matches: [],
  total: 0,
  truncated: false,
  activeIdx: -1,
  jumpedIdx: -1,
  reqGen: 0,
  jumpGen: 0,
  debounceTimer: null,
  abortCtrl: null,
  marks: [],
  inited: false,
};

function clearSessionSearchMarks() {
  const touched = new Set();
  for (const mk of convSearch.marks) {
    if (!mk || !mk.isConnected || !mk.parentNode) continue;
    const parent = mk.parentNode;
    const txt = document.createTextNode(mk.textContent || '');
    parent.replaceChild(txt, mk);
    touched.add(parent);
  }
  for (const parent of touched) {
    try { parent.normalize(); } catch { /* ignore */ }
  }
  convSearch.marks = [];
}

function isSearchMatchUnloaded(m) {
  if (!m) return false;
  const off = Number(S.historyOffset || 0);
  if (off <= 0) return false;
  return Number(m.turnEventIndex ?? m.eventIndex ?? 0) < off;
}

function searchLoadedThreadFallback(rawQuery) {
  const query = String(rawQuery || '').trim();
  const thr = $('thread');
  if (!query || !thr) return { query: '', total: 0, truncated: false, matches: [] };
  const needle = query.toLowerCase();
  const qLen = needle.length;
  const step = Math.max(1, qLen);
  const offsetBase = Number(S.historyOffset || 0);
  const omitted = Math.max(0, Number(S.omittedUserTurns || 0));

  const slices = [];
  let curSlice = { turnIndex: -1, turnMsgId: '', ts: 0, blocks: [] };
  for (const ch of thr.children) {
    if (ch.id === 'liveTurnStatus' || ch.classList?.contains('history-more-bar')) continue;
    if (ch.classList?.contains('u-turn')) {
      if (curSlice.blocks.length) slices.push(curSlice);
      const tIdx = slices.filter((x) => x.turnIndex >= 0).length + omitted;
      curSlice = {
        turnIndex: tIdx,
        turnMsgId: ch.dataset.msgId || '',
        ts: Number(ch.dataset.ts || 0),
        blocks: [{ kind: 'user', node: ch }],
      };
    } else {
      curSlice.blocks.push({ kind: 'resp', node: ch });
    }
  }
  if (curSlice.blocks.length) slices.push(curSlice);

  const matches = [];
  let total = 0;
  let truncated = false;
  const maxMatches = 200;

  for (const sl of slices) {
    const perTurnOcc = { user: 0, ai: 0, thought: 0, notify: 0, ask: 0, error: 0 };
    const collectBlocks = [];
    for (const b of sl.blocks) {
      if (b.kind === 'user') {
        collectBlocks.push({ kind: 'user', toolId: '', text: b.node.dataset.text || b.node.innerText || '' });
        continue;
      }
      const n = b.node;
      const items = [];
      if (n.classList?.contains('a-msg-wrap')) items.push(...n.querySelectorAll('.msg-ai, .notify-card'));
      else if (n.classList?.contains('think')) items.push(n);
      else if (n.classList?.contains('tool-line')) items.push(n);
      else if (n.classList?.contains('notify-card')) items.push(n);
      else if (n.classList?.contains('ask-settled')) items.push(n);
      else if (n.classList?.contains('turn-notice')) items.push(n);
      else items.push(...n.querySelectorAll('.msg-ai, .think, .tool-line, .notify-card, .ask-settled, .turn-notice'));

      for (const elNode of items) {
        if (elNode.classList.contains('msg-ai')) {
          collectBlocks.push({ kind: 'ai', toolId: '', text: elNode.innerText || elNode.textContent || '' });
        } else if (elNode.classList.contains('think')) {
          collectBlocks.push({ kind: 'thought', toolId: '', text: elNode.querySelector('.think-text')?.textContent || '' });
        } else if (elNode.classList.contains('tool-line')) {
          const ev = elNode._ev || {};
          const diffPaths = Array.isArray(ev.diffs) ? ev.diffs.map((d) => d?.path).filter(Boolean) : [];
          const txt = [ev.title, ...diffPaths, String(ev.rawOutput || '').slice(0, 20000)].filter(Boolean).join('\n');
          collectBlocks.push({ kind: 'tool', toolId: elNode.dataset.id || String(ev.id || ''), text: txt });
        } else if (elNode.classList.contains('notify-card')) {
          collectBlocks.push({ kind: 'notify', toolId: '', text: elNode.innerText || elNode.textContent || '' });
        } else if (elNode.classList.contains('ask-settled')) {
          collectBlocks.push({ kind: 'ask', toolId: '', text: elNode.innerText || elNode.textContent || '' });
        } else if (elNode.classList.contains('turn-notice')) {
          collectBlocks.push({ kind: 'error', toolId: '', text: elNode.innerText || elNode.textContent || '' });
        }
      }
    }

    for (const blk of collectBlocks) {
      if (!blk.text) continue;
      const low = blk.text.toLowerCase();
      let pos = 0;
      let eventHits = 0;
      while (eventHits < 20) {
        const idx = low.indexOf(needle, pos);
        if (idx < 0) break;
        pos = idx + step;
        eventHits += 1;
        total += 1;
        const occInKind = blk.kind === 'tool' ? (eventHits - 1) : (perTurnOcc[blk.kind] || 0);
        if (blk.kind !== 'tool') perTurnOcc[blk.kind] = occInKind + 1;
        if (matches.length < maxMatches) {
          const winStart = Math.max(0, idx - 32);
          const winEnd = Math.min(blk.text.length, idx + qLen + 48);
          const norm = (s) => String(s || '').replace(/\s+/g, ' ');
          const beforePart = (winStart > 0 ? '…' : '') + norm(blk.text.slice(winStart, idx)).replace(/^ +/, '');
          const hitPart = norm(blk.text.slice(idx, idx + qLen));
          const afterPart = norm(blk.text.slice(idx + qLen, winEnd)).replace(/ +$/, '') + (winEnd < blk.text.length ? '…' : '');
          matches.push({
            matchIndex: matches.length,
            turnIndex: sl.turnIndex,
            turnEventIndex: offsetBase,
            turnMsgId: sl.turnMsgId,
            eventIndex: offsetBase,
            kind: blk.kind,
            toolId: blk.toolId,
            occInKind,
            snippet: beforePart + hitPart + afterPart,
            matchStart: beforePart.length,
            matchLen: hitPart.length,
            ts: sl.ts,
          });
        } else {
          truncated = true;
        }
      }
    }
  }
  return { query, total, truncated, matches };
}

function renderSessionSearchUI(opts = {}) {
  const countEl = $('convSearchCount');
  const prevBtn = $('convSearchPrev');
  const nextBtn = $('convSearchNext');
  const listEl = $('convSearchList');
  const len = convSearch.matches.length;

  if (countEl) {
    countEl.classList.remove('is-empty');
    if (opts.loadingHistory) {
      countEl.textContent = '加载中…';
    } else if (!convSearch.query) {
      countEl.textContent = '';
    } else if (convSearch.searching) {
      countEl.textContent = '搜索中…';
    } else if (!len) {
      countEl.textContent = '0/0';
      countEl.classList.add('is-empty');
    } else {
      const idxDisp = convSearch.activeIdx >= 0 ? convSearch.activeIdx + 1 : 0;
      countEl.textContent = `${idxDisp}/${len}${convSearch.truncated ? '+' : ''}`;
    }
  }
  if (prevBtn) prevBtn.disabled = len === 0;
  if (nextBtn) nextBtn.disabled = len === 0;

  if (!listEl) return;
  if (!convSearch.open || !convSearch.listOpen || !len) {
    listEl.hidden = true;
    listEl.innerHTML = '';
    return;
  }

  listEl.hidden = false;
  const frag = document.createDocumentFragment();
  convSearch.matches.forEach((m, idx) => {
    const item = el('button', 'cs-item' + (idx === convSearch.activeIdx ? ' active' : ''));
    item.type = 'button';
    item.dataset.idx = String(idx);

    const meta = el('div', 'cs-item-meta');
    meta.appendChild(el('span', null, m.turnIndex >= 0 ? `第 ${m.turnIndex + 1} 轮` : '对话前段'));
    meta.appendChild(el('span', 'cs-tag', CONV_SEARCH_KIND_LABELS[m.kind] || '内容'));
    if (isSearchMatchUnloaded(m)) {
      meta.appendChild(el('span', 'cs-tag-hist', '更早历史'));
    }
    item.appendChild(meta);

    const snipEl = el('div', 'cs-item-snip');
    const snip = String(m.snippet || '');
    const mStart = Math.max(0, Math.min(snip.length, Number(m.matchStart || 0)));
    const mLen = Math.max(0, Math.min(snip.length - mStart, Number(m.matchLen || 0)));
    if (mLen > 0) {
      if (mStart > 0) snipEl.appendChild(document.createTextNode(snip.slice(0, mStart)));
      const mk = document.createElement('mark');
      mk.textContent = snip.slice(mStart, mStart + mLen);
      snipEl.appendChild(mk);
      if (mStart + mLen < snip.length) snipEl.appendChild(document.createTextNode(snip.slice(mStart + mLen)));
    } else {
      snipEl.textContent = snip;
    }
    item.appendChild(snipEl);

    item.addEventListener('click', () => {
      jumpToSessionSearchMatch(idx, { allowBackfill: true });
    });
    frag.appendChild(item);
  });

  if (convSearch.truncated) {
    frag.appendChild(el('div', 'cs-list-more', `仅展示前 ${len} 条（共 ${convSearch.total} 处匹配）`));
  }
  listEl.replaceChildren(frag);
  const activeRow = listEl.querySelector('.cs-item.active');
  if (activeRow) activeRow.scrollIntoView({ block: 'nearest' });
}

function collectTurnSliceElements(turnIndex, turnMsgId, ts) {
  const thr = $('thread');
  if (!thr) return { turnNode: null, nodes: [] };
  if (turnIndex < 0) {
    const nodes = [];
    for (const ch of thr.children) {
      if (ch.classList?.contains('u-turn')) break;
      if (ch.id === 'liveTurnStatus' || ch.classList?.contains('history-more-bar')) continue;
      nodes.push(ch);
    }
    return { turnNode: null, nodes };
  }
  const turnNode = findOutlineTurnNode({ msgId: turnMsgId, ts }, turnIndex);
  if (!turnNode) return { turnNode: null, nodes: [] };
  const nodes = [];
  let cur = turnNode.nextElementSibling;
  while (cur) {
    if (cur.classList?.contains('u-turn')) break;
    if (cur.id !== 'liveTurnStatus') nodes.push(cur);
    cur = cur.nextElementSibling;
  }
  return { turnNode, nodes };
}

function collectSearchKindRoots(slice, kind, toolId) {
  const roots = [];
  if (kind === 'user') {
    if (slice.turnNode) roots.push(slice.turnNode);
    return roots;
  }
  const collectMatching = (selector) => {
    for (const node of slice.nodes) {
      if (node.matches?.(selector)) roots.push(node);
      else if (node.querySelectorAll) roots.push(...node.querySelectorAll(selector));
    }
  };
  if (kind === 'tool') {
    if (toolId) {
      const escId = CSS.escape(String(toolId));
      collectMatching(`.tool-line[data-id="${escId}"]`);
    }
    if (!roots.length) collectMatching('.tool-line');
    for (const line of roots) {
      if (line._bodyDirty && typeof populateToolBody === 'function') {
        populateToolBody(line, line.querySelector('.tl-body'));
      }
    }
    return roots;
  }
  if (kind === 'ai') collectMatching('.msg-ai');
  else if (kind === 'thought') collectMatching('.think');
  else if (kind === 'notify') collectMatching('.notify-card');
  else if (kind === 'ask') collectMatching('.ask-settled');
  else if (kind === 'error') collectMatching('.turn-notice');
  return roots;
}

function wrapQueryInRoots(roots, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return [];
  const qLen = needle.length;
  const step = Math.max(1, qLen);
  const textNodes = [];
  const seen = new Set();

  for (const root of roots) {
    if (!root) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || node.nodeValue.length < qLen) return NodeFilter.FILTER_REJECT;
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest('script, style, textarea, input, .u-meta, .a-meta, .msg-meta-pop, .thinking-hdr, .tl-chev')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = walker.nextNode())) {
      if (!seen.has(n)) {
        seen.add(n);
        textNodes.push(n);
      }
    }
  }

  const marks = [];
  for (const tn of textNodes) {
    const raw = tn.nodeValue || '';
    const low = raw.toLowerCase();
    const spans = [];
    let pos = 0;
    while (spans.length < 40) {
      const idx = low.indexOf(needle, pos);
      if (idx < 0) break;
      spans.push([idx, idx + qLen]);
      pos = idx + step;
    }
    if (!spans.length) continue;
    const frag = document.createDocumentFragment();
    let cursor = 0;
    for (const [s, e] of spans) {
      if (s > cursor) frag.appendChild(document.createTextNode(raw.slice(cursor, s)));
      const mk = document.createElement('mark');
      mk.className = 'conv-search-hit';
      mk.textContent = raw.slice(s, e);
      frag.appendChild(mk);
      marks.push(mk);
      cursor = e;
    }
    if (cursor < raw.length) frag.appendChild(document.createTextNode(raw.slice(cursor)));
    tn.parentNode?.replaceChild(frag, tn);
  }
  return marks;
}

function expandCollapsedAncestors(node) {
  const thr = $('thread');
  let cur = node && node.nodeType === 1 ? node : node?.parentElement;
  while (cur && cur !== thr) {
    if (cur.tagName === 'DETAILS') {
      cur.open = true;
    } else if (cur.classList?.contains('think') && !cur.classList.contains('open')) {
      cur.classList.add('open');
      cur.querySelector('.think-head')?.setAttribute('aria-expanded', 'true');
      const bd = cur.querySelector('.think-body');
      if (bd) bd.inert = false;
    } else if (cur.classList?.contains('tool-line')) {
      if (cur._bodyDirty && typeof populateToolBody === 'function') {
        populateToolBody(cur, cur.querySelector('.tl-body'));
      }
      cur.classList.add('open');
    } else if (cur.classList?.contains('notify-card') && !cur.classList.contains('open')) {
      if (typeof setNotifyCardOpen === 'function') setNotifyCardOpen(cur, true);
      else cur.classList.add('open');
    } else if (cur.classList?.contains('tsm-panel')) {
      const summary = cur.closest('.turn-summary');
      if (summary && typeof setTurnSummaryTab === 'function') {
        setTurnSummaryTab(summary, cur.dataset.panel || 'notify', { expandIfCollapsed: true });
      }
    }
    cur = cur.parentElement;
  }
}

async function jumpToSessionSearchMatch(idx, opts = {}) {
  const allowBackfill = opts.allowBackfill !== false;
  const m = convSearch.matches[idx];
  if (!m || !S.sid) return;
  const targetSid = S.sid;
  const myGen = S._openGen || 0;
  const myJumpGen = (convSearch.jumpGen += 1);
  convSearch.activeIdx = idx;

  const needBackfill = isSearchMatchUnloaded(m);
  if (needBackfill && !allowBackfill) {
    convSearch.jumpedIdx = -1;
    renderSessionSearchUI();
    return;
  }

  renderSessionSearchUI({ loadingHistory: needBackfill });
  if (needBackfill) {
    try {
      await prependHistoryBatch(targetSid, myGen, false, {
        targetEventIndex: Math.max(0, Number(m.turnEventIndex ?? m.eventIndex ?? 0)),
        preserveScroll: false,
      });
    } catch (e) {
      toast(e?.message || '加载历史记录失败');
      renderSessionSearchUI();
      return;
    }
    if (S.sid !== targetSid || (S._openGen || 0) !== myGen || convSearch.jumpGen !== myJumpGen || !convSearch.open) return;
  }

  const domTurnCnt = $('thread')?.querySelectorAll('.u-turn').length || 0;
  const totalSearchTurns = Math.max(
    Number(S.omittedUserTurns || 0) + domTurnCnt,
    Array.isArray(S.turnOutline) ? S.turnOutline.length : 0,
  );
  if (typeof touchHistoryInteraction === 'function' && (needBackfill || (totalSearchTurns > 2 && Number(m.turnIndex) < totalSearchTurns - 2))) {
    touchHistoryInteraction(true);
  }

  clearSessionSearchMarks();
  renderSessionSearchUI();

  const slice = collectTurnSliceElements(m.turnIndex, m.turnMsgId, m.ts);
  let roots = collectSearchKindRoots(slice, m.kind, m.toolId);
  let marks = wrapQueryInRoots(roots, convSearch.query);

  if (!marks.length) {
    const broadRoots = [slice.turnNode, ...slice.nodes].filter(Boolean);
    for (const r of broadRoots) {
      const tls = r.classList?.contains('tool-line') ? [r] : [...(r.querySelectorAll?.('.tool-line') || [])];
      for (const tl of tls) {
        if (tl._bodyDirty && typeof populateToolBody === 'function') populateToolBody(tl, tl.querySelector('.tl-body'));
      }
    }
    marks = wrapQueryInRoots(broadRoots, convSearch.query);
  }

  convSearch.marks = marks;
  let scrollTarget = null;
  if (marks.length) {
    const hitIdx = Math.min(Math.max(0, Number(m.occInKind || 0)), marks.length - 1);
    const activeMark = marks[hitIdx];
    activeMark.classList.add('is-active');
    expandCollapsedAncestors(activeMark);
    scrollTarget = activeMark;
  } else {
    scrollTarget = roots[0] || slice.turnNode || slice.nodes[0] || null;
    if (scrollTarget) expandCollapsedAncestors(scrollTarget);
  }

  convSearch.jumpedIdx = idx;
  if (scrollTarget && scrollTarget.isConnected) {
    const sc = $('scroll');
    if (sc) {
      sc._pinBottom = false;
      sc._programmaticScrollAt = performance.now();
    }
    requestAnimationFrame(() => {
      if (S.sid !== targetSid || (S._openGen || 0) !== myGen || convSearch.jumpGen !== myJumpGen || !scrollTarget.isConnected) return;
      if (sc) {
        sc._pinBottom = false;
        sc._programmaticScrollAt = performance.now();
      }
      scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (!marks.length) highlightJumpTurn(scrollTarget);
      if (m.turnIndex >= 0) syncActiveTocTick(m.turnIndex);
    });
  }
}

async function runSessionSearch(rawQuery, opts = {}) {
  const autoJumpUnloaded = Boolean(opts.autoJumpUnloaded);
  const q = String(rawQuery || '').trim();
  convSearch.query = q;
  convSearch.reqGen += 1;
  const myReqGen = convSearch.reqGen;
  if (convSearch.abortCtrl) {
    try { convSearch.abortCtrl.abort(); } catch { /* ignore */ }
    convSearch.abortCtrl = null;
  }
  clearSessionSearchMarks();
  convSearch.jumpedIdx = -1;

  if (!q || !S.sid) {
    convSearch.searching = false;
    convSearch.matches = [];
    convSearch.total = 0;
    convSearch.truncated = false;
    convSearch.activeIdx = -1;
    convSearch.listOpen = false;
    renderSessionSearchUI();
    return;
  }

  const targetSid = S.sid;
  const ac = new AbortController();
  convSearch.abortCtrl = ac;
  convSearch.searching = true;
  convSearch.listOpen = true;
  renderSessionSearchUI();

  try {
    let data;
    try {
      data = await api(`/api/session/${targetSid}/search?q=${encodeURIComponent(q)}&limit=200`, { signal: ac.signal });
    } catch (err) {
      if (err?.name === 'AbortError' || ac.signal.aborted) return;
      if (/404|not found/i.test(String(err?.message || ''))) {
        data = searchLoadedThreadFallback(q);
      } else {
        throw err;
      }
    }
    if (convSearch.reqGen !== myReqGen || S.sid !== targetSid || !convSearch.open) return;
    convSearch.searching = false;
    convSearch.matches = Array.isArray(data?.matches) ? data.matches : [];
    convSearch.total = Number(data?.total || convSearch.matches.length || 0);
    convSearch.truncated = Boolean(data?.truncated);
    convSearch.listOpen = convSearch.matches.length > 0;

    if (!convSearch.matches.length) {
      convSearch.activeIdx = -1;
      renderSessionSearchUI();
      return;
    }

    const loadedIdx = convSearch.matches.findIndex((item) => !isSearchMatchUnloaded(item));
    if (loadedIdx >= 0) {
      await jumpToSessionSearchMatch(loadedIdx, { allowBackfill: false });
    } else if (autoJumpUnloaded) {
      await jumpToSessionSearchMatch(0, { allowBackfill: true });
    } else {
      convSearch.activeIdx = 0;
      convSearch.jumpedIdx = -1;
      renderSessionSearchUI();
    }
  } catch (err) {
    if (err?.name === 'AbortError' || ac.signal.aborted) return;
    if (convSearch.reqGen !== myReqGen) return;
    convSearch.searching = false;
    toast(err?.message || '搜索对话失败');
    renderSessionSearchUI();
  }
}

function stepSessionSearch(delta) {
  const len = convSearch.matches.length;
  if (!len) return;
  let nextIdx;
  if (convSearch.jumpedIdx === -1) {
    nextIdx = delta >= 0 ? Math.max(0, convSearch.activeIdx) : (len - 1);
  } else {
    const base = convSearch.activeIdx >= 0 ? convSearch.activeIdx : 0;
    nextIdx = (base + delta + len) % len;
  }
  jumpToSessionSearchMatch(nextIdx, { allowBackfill: true });
}

function openSessionSearch() {
  if (!S.sid || ($('chatCol') && $('chatCol').classList.contains('is-empty'))) return;
  const bar = $('convSearchBar');
  const inp = $('convSearchInput');
  if (!bar || !inp) return;
  convSearch.open = true;
  if (convSearch.matches.length) convSearch.listOpen = true;
  bar.hidden = false;
  renderSessionSearchUI();
  requestAnimationFrame(() => {
    if (!convSearch.open || !inp.isConnected) return;
    inp.focus({ preventScroll: true });
    inp.select();
  });
}

function closeSessionSearch(opts = {}) {
  if (convSearch.debounceTimer) {
    clearTimeout(convSearch.debounceTimer);
    convSearch.debounceTimer = null;
  }
  if (convSearch.abortCtrl) {
    try { convSearch.abortCtrl.abort(); } catch { /* ignore */ }
    convSearch.abortCtrl = null;
  }
  convSearch.reqGen += 1;
  convSearch.jumpGen += 1;
  convSearch.open = false;
  convSearch.listOpen = false;
  convSearch.searching = false;
  clearSessionSearchMarks();

  if (opts.resetQuery) {
    convSearch.query = '';
    convSearch.matches = [];
    convSearch.total = 0;
    convSearch.truncated = false;
    convSearch.activeIdx = -1;
    convSearch.jumpedIdx = -1;
    if ($('convSearchInput')) $('convSearchInput').value = '';
  }

  const bar = $('convSearchBar');
  const inp = $('convSearchInput');
  if (inp && document.activeElement === inp) inp.blur();
  if (bar) bar.hidden = true;
  renderSessionSearchUI();
}

function initSessionSearch() {
  if (convSearch.inited) return;
  convSearch.inited = true;

  const bar = $('convSearchBar');
  const inp = $('convSearchInput');
  const prevBtn = $('convSearchPrev');
  const nextBtn = $('convSearchNext');
  const closeBtn = $('convSearchClose');

  prevBtn?.addEventListener('click', () => stepSessionSearch(-1));
  nextBtn?.addEventListener('click', () => stepSessionSearch(1));
  closeBtn?.addEventListener('click', () => closeSessionSearch({ resetQuery: true }));

  inp?.addEventListener('input', () => {
    if (convSearch.debounceTimer) clearTimeout(convSearch.debounceTimer);
    const val = inp.value;
    convSearch.debounceTimer = setTimeout(() => {
      convSearch.debounceTimer = null;
      runSessionSearch(val);
    }, 200);
  });

  inp?.addEventListener('focus', () => {
    if (convSearch.open && convSearch.matches.length && !convSearch.listOpen) {
      convSearch.listOpen = true;
      renderSessionSearchUI();
    }
  });

  inp?.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeSessionSearch();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (convSearch.debounceTimer) {
        clearTimeout(convSearch.debounceTimer);
        convSearch.debounceTimer = null;
        runSessionSearch(inp.value, { autoJumpUnloaded: true });
        return;
      }
      if (inp.value.trim() !== convSearch.query) {
        runSessionSearch(inp.value, { autoJumpUnloaded: true });
        return;
      }
      stepSessionSearch(e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === 'ArrowDown' && convSearch.matches.length) {
      e.preventDefault();
      stepSessionSearch(1);
    } else if (e.key === 'ArrowUp' && convSearch.matches.length) {
      e.preventDefault();
      stepSessionSearch(-1);
    }
  });

  document.addEventListener('mousedown', (e) => {
    if (!convSearch.open || !convSearch.listOpen) return;
    if (bar && bar.contains(e.target)) return;
    convSearch.listOpen = false;
    renderSessionSearchUI();
  });
}

/* ── Lightweight Offline Translation Popover & Shared Selection Bar ── */
function hasSignificantEnglish(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  const enLetters = (s.match(/[A-Za-z]/g) || []).length;
  return enLetters >= 8;
}

function resolveOfflineEngineLabel(engineVal) {
  const e = String(engineVal || S.serverSettings?.translateEngine || UI.translateEngine || 'hunyuan').toLowerCase();
  return e === 'argos' ? 'Argos' : '混元 HY';
}

let selTranslatePop = null;
let selTranslateSeq = 0;
let selTranslateAbortCtrl = null;
let selTranslateOutsideBound = false;

function closeOfflineTranslatePop() {
  selTranslateSeq += 1;
  if (selTranslateAbortCtrl) {
    try { selTranslateAbortCtrl.abort(); } catch { /* ignore */ }
    selTranslateAbortCtrl = null;
  }
  if (selTranslatePop) {
    selTranslatePop.remove();
    selTranslatePop = null;
  }
}

function positionTranslatePop(pop, anchorRect) {
  if (!pop || !pop.isConnected) return;
  const pw = pop.offsetWidth || 340;
  const ph = pop.offsetHeight || 130;
  const fallbackRect = {
    left: Math.round(window.innerWidth / 2 - pw / 2),
    top: Math.round(window.innerHeight / 2 - 40),
    bottom: Math.round(window.innerHeight / 2),
    width: 120,
    height: 24,
  };
  const r = anchorRect && Number.isFinite(anchorRect.left) ? anchorRect : fallbackRect;
  const left = Math.min(window.innerWidth - pw - 12, Math.max(12, Math.round(r.left)));
  const rBottom = Number.isFinite(r.bottom) ? r.bottom : (r.top + (r.height || 0));
  let top = Math.round(rBottom + 8);
  if (top + ph > window.innerHeight - 12) {
    const above = Math.round((r.top || 0) - ph - 8);
    top = above >= 12 ? above : Math.max(12, window.innerHeight - ph - 12);
  }
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function ensureTranslatePopGlobalListeners() {
  if (selTranslateOutsideBound) return;
  selTranslateOutsideBound = true;
  document.addEventListener('mousedown', (e) => {
    if (selTranslatePop && !selTranslatePop.contains(e.target)) {
      closeOfflineTranslatePop();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && selTranslatePop && selTranslatePop.isConnected) {
      e.preventDefault();
      e.stopPropagation();
      closeOfflineTranslatePop();
    }
  }, true);
}

window.__agyShowOfflineTranslate = async function (rawText, anchorRect) {
  const cleanText = String(rawText || '').trim();
  if (!cleanText) return;
  ensureTranslatePopGlobalListeners();

  const mySeq = ++selTranslateSeq;
  if (selTranslateAbortCtrl) {
    try { selTranslateAbortCtrl.abort(); } catch { /* ignore */ }
  }
  const ac = new AbortController();
  selTranslateAbortCtrl = ac;

  let pop = selTranslatePop;
  if (!pop || !pop.isConnected) {
    pop = el('div', 'sel-translate-pop');
    pop.style.position = 'fixed';
    pop.style.zIndex = '9600';
    document.body.appendChild(pop);
    selTranslatePop = pop;
  }
  pop.innerHTML = '';

  const head = el('div', 'sel-tr-head');
  const titleEl = el('span', 'sel-tr-title', `离线翻译 · ${resolveOfflineEngineLabel()}`);
  const acts = el('div', 'sel-tr-acts');

  let translatedText = '';
  const copyBtn = el('button', 'sel-tr-copy', '复制');
  copyBtn.type = 'button';
  copyBtn.disabled = true;
  copyBtn.title = '复制译文';
  copyBtn.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!translatedText) return;
    const ok = typeof copyTextSafe === 'function' ? await copyTextSafe(translatedText) : false;
    if (ok) toast('已复制译文');
  });

  const closeBtn = el('button', 'sel-tr-close', '×');
  closeBtn.type = 'button';
  closeBtn.title = '关闭 (Esc)';
  closeBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeOfflineTranslatePop();
  });

  acts.append(copyBtn, closeBtn);
  head.append(titleEl, acts);

  const body = el('div', 'sel-tr-body', '正在离线翻译…');
  pop.append(head, body);
  positionTranslatePop(pop, anchorRect);

  try {
    const r = await api('/api/translate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: ac.signal,
      body: JSON.stringify({ text: cleanText.slice(0, 4000) }),
    });
    if (mySeq !== selTranslateSeq || !pop.isConnected) return;
    if (r?.ok && typeof r.translated === 'string' && r.translated.trim()) {
      translatedText = r.translated.trim();
      titleEl.textContent = `离线翻译 · ${resolveOfflineEngineLabel(r.engine)}`;
      body.classList.remove('is-error');
      body.textContent = translatedText;
      copyBtn.disabled = false;
    } else {
      body.classList.add('is-error');
      body.textContent = r?.error || '离线翻译失败，请确认本地翻译模型已启动';
    }
    positionTranslatePop(pop, anchorRect);
  } catch (err) {
    if (err?.name === 'AbortError' || ac.signal.aborted) return;
    if (mySeq !== selTranslateSeq || !pop.isConnected) return;
    body.classList.add('is-error');
    body.textContent = err?.message || '离线翻译请求失败';
    positionTranslatePop(pop, anchorRect);
  } finally {
    if (selTranslateAbortCtrl === ac) selTranslateAbortCtrl = null;
  }
};

/* ── Shared Preview Selection Floating Bar (Right Panel & Doc Modal) ── */
let previewSelBar = null;
let previewSelContainer = null;
let previewSelGlobalBound = false;

function hidePreviewSelectionBar() {
  if (previewSelBar) {
    previewSelBar.remove();
    previewSelBar = null;
  }
  previewSelContainer = null;
}
window.__agyHidePreviewSelectionBar = hidePreviewSelectionBar;

function computePreSelectionLines(containerEl, range) {
  if (!containerEl || !range) return null;
  const anc = range.commonAncestorContainer?.nodeType === 1
    ? range.commonAncestorContainer
    : range.commonAncestorContainer?.parentElement;
  const pre = containerEl.tagName === 'PRE'
    ? containerEl
    : (anc?.closest?.('pre') && containerEl.contains(anc.closest('pre')) ? anc.closest('pre') : null);
  if (!pre) return null;
  try {
    const rStart = document.createRange();
    rStart.setStart(pre, 0);
    rStart.setEnd(range.startContainer, range.startOffset);
    const startLine = (rStart.toString().match(/\n/g) || []).length + 1;

    const rEnd = document.createRange();
    rEnd.setStart(pre, 0);
    rEnd.setEnd(range.endContainer, range.endOffset);
    let endLine = (rEnd.toString().match(/\n/g) || []).length + 1;
    if (endLine > startLine && range.toString().endsWith('\n')) {
      endLine -= 1;
    }
    return { startLine, endLine: Math.max(startLine, endLine) };
  } catch {
    return null;
  }
}

function getPreviewSelectionSnapshot(containerEl, lastMousePt) {
  if (!containerEl || !containerEl.isConnected) return null;
  const active = document.activeElement;
  if (active && active.tagName === 'TEXTAREA' && containerEl.contains(active)) {
    const st = active.selectionStart ?? 0;
    const ed = active.selectionEnd ?? 0;
    if (ed <= st) return null;
    const rawSel = active.value.slice(st, ed);
    const text = rawSel.trim();
    if (text.length < 2) return null;
    const startLine = (active.value.slice(0, st).match(/\n/g) || []).length + 1;
    let endLine = (active.value.slice(0, ed).match(/\n/g) || []).length + 1;
    if (endLine > startLine && rawSel.endsWith('\n')) endLine -= 1;
    const taRect = active.getBoundingClientRect();
    let rect;
    if (lastMousePt && (Date.now() - lastMousePt.at) < 400) {
      rect = {
        left: Math.max(taRect.left, Math.min(taRect.right, lastMousePt.x - 30)),
        top: Math.max(taRect.top, Math.min(taRect.bottom, lastMousePt.y - 14)),
        bottom: Math.max(taRect.top, Math.min(taRect.bottom, lastMousePt.y + 10)),
        width: 60,
        height: 24,
      };
    } else {
      rect = {
        left: taRect.left + taRect.width / 2 - 40,
        top: taRect.top + 18,
        bottom: taRect.top + 42,
        width: 80,
        height: 24,
      };
    }
    return { text, rect, lineRange: { startLine, endLine: Math.max(startLine, endLine) }, textarea: active };
  }

  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!containerEl.contains(range.startContainer) || !containerEl.contains(range.endContainer)) return null;
  const text = String(sel.toString() || '').trim();
  if (text.length < 2) return null;
  let rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    const firstClientRect = range.getClientRects?.()[0];
    if (firstClientRect) rect = firstClientRect;
  }
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;
  return {
    text,
    rect,
    lineRange: computePreSelectionLines(containerEl, range),
    selection: sel,
  };
}

function ensurePreviewSelectionGlobalListeners() {
  if (previewSelGlobalBound) return;
  previewSelGlobalBound = true;
  document.addEventListener('mousedown', (e) => {
    if (previewSelBar && !previewSelBar.contains(e.target)) {
      hidePreviewSelectionBar();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && previewSelBar) {
      e.preventDefault();
      e.stopPropagation();
      hidePreviewSelectionBar();
    }
  }, true);
  document.addEventListener('selectionchange', () => {
    if (!previewSelBar || !previewSelContainer) return;
    if (!previewSelContainer.isConnected) {
      hidePreviewSelectionBar();
      return;
    }
    const active = document.activeElement;
    if (active && active.tagName === 'TEXTAREA' && previewSelContainer.contains(active)) {
      if ((active.selectionEnd ?? 0) - (active.selectionStart ?? 0) < 2) {
        hidePreviewSelectionBar();
      }
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      hidePreviewSelectionBar();
      return;
    }
    const r = sel.getRangeAt(0);
    if (!previewSelContainer.contains(r.startContainer) || !previewSelContainer.contains(r.endContainer)) {
      hidePreviewSelectionBar();
      return;
    }
    if (String(sel.toString() || '').trim().length < 2) {
      hidePreviewSelectionBar();
    }
  });
  window.addEventListener('resize', hidePreviewSelectionBar, { passive: true });
}

window.__agyBindPreviewSelectionBar = function (containerEl, getMetaFn) {
  if (!containerEl) return;
  containerEl._agySelMetaFn = typeof getMetaFn === 'function' ? getMetaFn : () => ({});
  if (containerEl._agySelBarBound) return;
  containerEl._agySelBarBound = true;
  ensurePreviewSelectionGlobalListeners();

  let lastMousePt = null;
  let timer = null;

  const showBar = () => {
    const snap = getPreviewSelectionSnapshot(containerEl, lastMousePt);
    if (!snap) {
      if (previewSelContainer === containerEl) hidePreviewSelectionBar();
      return;
    }
    const meta = containerEl._agySelMetaFn ? (containerEl._agySelMetaFn() || {}) : {};
    const relPath = String(meta.relPath || '').replace(/\\/g, '/').trim();
    const lineRange = snap.lineRange;
    const lineTag = lineRange
      ? (lineRange.endLine > lineRange.startLine ? `#L${lineRange.startLine}-L${lineRange.endLine}` : `#L${lineRange.startLine}`)
      : '';
    const refHeader = relPath ? `@${relPath}${lineTag}` : '';
    const quotedBody = snap.text.slice(0, 2000).split(/\r?\n/).map((line) => `> ${line}`).join('\n');
    const composerSnippet = refHeader ? `${refHeader}\n${quotedBody}\n` : `${quotedBody}\n`;
    const sideChatSnippet = refHeader ? `关于 ${refHeader}：\n${quotedBody}\n\n` : `${quotedBody}\n\n`;

    hidePreviewSelectionBar();
    const bar = el('div', 'sel-float-bar');
    bar.style.position = 'fixed';
    bar.style.zIndex = '9550';
    bar.addEventListener('mousedown', (e) => e.preventDefault());
    bar.addEventListener('mouseup', (e) => e.stopPropagation());

    const clearCurSel = () => {
      try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
      if (snap.textarea) {
        try { snap.textarea.setSelectionRange(snap.textarea.selectionEnd, snap.textarea.selectionEnd); } catch { /* ignore */ }
      }
    };

    const quoteBtn = el('button', 'sel-float-btn', '引用到输入框');
    quoteBtn.type = 'button';
    quoteBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hidePreviewSelectionBar();
      clearCurSel();
      if (meta.isModal && typeof closeDocPreviewModal === 'function') {
        closeDocPreviewModal();
      }
      if (typeof isCurrentComposerHidden === 'function' && isCurrentComposerHidden() && typeof toggleComposerHidden === 'function') {
        toggleComposerHidden();
      }
      const inp = $('input');
      if (inp) {
        const cur = inp.value || '';
        const prefix = cur && !/\n$/.test(cur) ? '\n' : '';
        inp.focus();
        if (typeof insertText === 'function') {
          insertText(prefix + composerSnippet);
        } else {
          inp.value = cur + prefix + composerSnippet;
          inp.dispatchEvent(new Event('input'));
        }
        inp.focus();
      }
    });
    bar.appendChild(quoteBtn);

    const sideBtn = el('button', 'sel-float-btn', '问侧边快问');
    sideBtn.type = 'button';
    sideBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hidePreviewSelectionBar();
      clearCurSel();
      if (meta.isModal && typeof closeDocPreviewModal === 'function') {
        closeDocPreviewModal();
      }
      if (typeof window.__agyOpenSideChatWithQuote === 'function') {
        window.__agyOpenSideChatWithQuote(sideChatSnippet);
      } else if (typeof openRightPanel === 'function') {
        openRightPanel('sidechat');
        requestAnimationFrame(() => {
          const scInp = $('rpBody')?.querySelector('.rp-sc-input');
          if (scInp) {
            scInp.value = (scInp.value ? `${scInp.value.trim()}\n\n` : '') + sideChatSnippet;
            scInp.dispatchEvent(new Event('input'));
            scInp.focus();
          }
        });
      }
    });
    bar.appendChild(sideBtn);

    if (hasSignificantEnglish(snap.text)) {
      const trBtn = el('button', 'sel-float-btn', '离线译');
      trBtn.type = 'button';
      trBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hidePreviewSelectionBar();
        if (typeof window.__agyShowOfflineTranslate === 'function') {
          window.__agyShowOfflineTranslate(snap.text, snap.rect);
        }
      });
      bar.appendChild(trBtn);
    }

    document.body.appendChild(bar);
    const bw = bar.offsetWidth || 240;
    const bh = bar.offsetHeight || 34;
    const left = Math.min(window.innerWidth - bw - 10, Math.max(10, Math.round(snap.rect.left + snap.rect.width / 2 - bw / 2)));
    let top = Math.round(snap.rect.top - bh - 8);
    if (top < 10) {
      const rBottom = Number.isFinite(snap.rect.bottom) ? snap.rect.bottom : (snap.rect.top + (snap.rect.height || 20));
      top = Math.min(window.innerHeight - bh - 10, Math.round(rBottom + 8));
    }
    bar.style.left = `${left}px`;
    bar.style.top = `${top}px`;

    previewSelBar = bar;
    previewSelContainer = containerEl;
  };

  const scheduleShow = () => {
    clearTimeout(timer);
    timer = setTimeout(showBar, 12);
  };

  containerEl.addEventListener('mouseup', (e) => {
    lastMousePt = { x: e.clientX, y: e.clientY, at: Date.now() };
    scheduleShow();
  });
  containerEl.addEventListener('keyup', scheduleShow);
  containerEl.addEventListener('scroll', () => {
    if (previewSelContainer === containerEl) hidePreviewSelectionBar();
  }, { passive: true });
};

/* ── Select-Text-to-Quote & Jump Back ── */
let quoteFloatBtn = null;

function hideQuoteFloatBtn() {
  if (quoteFloatBtn) {
    quoteFloatBtn.remove();
    quoteFloatBtn = null;
  }
}

function renderQuoteDock() {
  const dock = $('quoteDock');
  if (!dock) return;
  dock.innerHTML = '';
  const q = S.pendingQuote;
  if (!q || !q.text) {
    dock.hidden = true;
    syncSendReady();
    return;
  }
  dock.hidden = false;
  dock.appendChild(el('span', 'quote-dock-txt', `引用：${q.text}`));
  const rm = el('button', 'quote-dock-x', '×');
  rm.type = 'button';
  rm.title = '取消引用';
  rm.addEventListener('click', () => {
    S.pendingQuote = null;
    renderQuoteDock();
  });
  dock.appendChild(rm);
  syncSendReady();
}

function jumpToQuotedPassage(quote) {
  if (!quote) return;
  const thread = $('thread');
  if (!thread) return;
  let target = quote.sourceMsgId
    ? thread.querySelector(`.a-msg-wrap[data-ai-msg-id="${CSS.escape(String(quote.sourceMsgId))}"]`)
    : null;
  if (!target && quote.text) {
    const snippet = String(quote.text).trim().slice(0, 40);
    target = [...thread.querySelectorAll('.a-msg-wrap, .u-turn')].find((node) => (node.textContent || '').includes(snippet)) || null;
  }
  if (!target) {
    toast('未在当前已加载内容中找到原文');
    return;
  }
  const domTurns = [...thread.querySelectorAll('.u-turn')];
  if (domTurns.length > 2 && typeof touchHistoryInteraction === 'function') {
    let cur = target.closest('.u-turn');
    if (!cur) {
      let top = target;
      while (top && top.parentElement !== thread) top = top.parentElement;
      while (top && !top.classList?.contains('u-turn')) top = top.previousElementSibling;
      cur = top;
    }
    const idx = cur ? domTurns.indexOf(cur) : -1;
    if (idx >= 0 && idx < domTurns.length - 2) touchHistoryInteraction(true);
  }
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('quote-highlight-flash');
  void target.offsetWidth;
  target.classList.add('quote-highlight-flash');
  setTimeout(() => target.classList.remove('quote-highlight-flash'), 1900);
}

function initSelectToQuote() {
  const showForSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      hideQuoteFloatBtn();
      return;
    }
    const text = String(sel.toString() || '').trim();
    if (text.length < 2) {
      hideQuoteFloatBtn();
      return;
    }
    const range = sel.getRangeAt(0);
    const anc = range.commonAncestorContainer?.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer?.parentElement;
    const msgBox = anc?.closest?.('.msg-ai');
    if (!msgBox || !$('thread')?.contains(msgBox)) {
      hideQuoteFloatBtn();
      return;
    }
    const aiWrap = msgBox.closest('.a-msg-wrap');
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      hideQuoteFloatBtn();
      return;
    }
    hideQuoteFloatBtn();
    const showTranslate = hasSignificantEnglish(text);
    const quoteBtn = el('button', 'quote-float-btn', '❝ 引用');
    quoteBtn.type = 'button';
    quoteBtn.addEventListener('mousedown', (e) => e.preventDefault());
    quoteBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      S.pendingQuote = {
        text: text.slice(0, 1200),
        sourceMsgId: aiWrap?.dataset?.aiMsgId || '',
      };
      renderQuoteDock();
      try { sel.removeAllRanges(); } catch { /* ignore */ }
      hideQuoteFloatBtn();
      $('input')?.focus();
    });

    if (showTranslate) {
      const bar = el('div', 'quote-float-bar');
      bar.style.cssText = 'position:fixed;z-index:9500;display:inline-flex;align-items:center;gap:6px;';
      quoteBtn.style.position = 'static';
      const trBtn = el('button', 'quote-float-btn quote-tr-btn', '离线译');
      trBtn.type = 'button';
      trBtn.style.position = 'static';
      trBtn.addEventListener('mousedown', (e) => e.preventDefault());
      trBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideQuoteFloatBtn();
        window.__agyShowOfflineTranslate(text, rect);
      });
      bar.addEventListener('mousedown', (e) => e.preventDefault());
      bar.addEventListener('mouseup', (e) => e.stopPropagation());
      bar.append(quoteBtn, trBtn);
      document.body.appendChild(bar);
      const bw = bar.offsetWidth || 156;
      const bh = bar.offsetHeight || 30;
      bar.style.left = `${Math.min(window.innerWidth - bw - 12, Math.max(12, Math.round(rect.left + rect.width / 2 - bw / 2)))}px`;
      bar.style.top = `${Math.max(12, Math.round(rect.top - bh - 6))}px`;
      quoteFloatBtn = bar;
    } else {
      quoteBtn.style.left = `${Math.min(window.innerWidth - 96, Math.max(12, Math.round(rect.left + rect.width / 2 - 34)))}px`;
      quoteBtn.style.top = `${Math.max(12, Math.round(rect.top - 36))}px`;
      quoteBtn.addEventListener('mouseup', (e) => e.stopPropagation());
      document.body.appendChild(quoteBtn);
      quoteFloatBtn = quoteBtn;
    }
  };

  document.addEventListener('mouseup', () => setTimeout(showForSelection, 10));
  document.addEventListener('mousedown', (e) => {
    if (quoteFloatBtn && !quoteFloatBtn.contains(e.target)) hideQuoteFloatBtn();
  });
  $('scroll')?.addEventListener('scroll', hideQuoteFloatBtn, { passive: true });
}

