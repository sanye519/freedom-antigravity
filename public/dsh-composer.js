'use strict';

/* ── image & file attachments + rich @mention pills + preview/lightbox (Kimi Code 1:1) ── */
let attSeq = 0;
function nextAttId(prefix = 'att') {
  const nonce = nextAttId._nonce || (nextAttId._nonce = Math.random().toString(36).slice(2, 6));
  return `${prefix}-${nonce}-${++attSeq}`;
}

function fmtFileBytes(n) {
  if (!n || n < 1024) return `${n || 0} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function estBase64Bytes(b64) {
  const s = String(b64 || '');
  return Math.max(0, Math.floor((s.length * 3) / 4));
}

function pillTokenText(pill) {
  return '@' + (pill?.dataset?.attLabel || pill?.dataset?.attName || 'image');
}

function isSentinelBr(node, parent) {
  if (!node || node.nodeName !== 'BR') return false;
  if (node.dataset?.sentinel === '1') return true;
  return node === parent.lastChild && !node.previousSibling;
}

function syncEditorTrailingSentinel(editor) {
  if (!editor) return;
  editor.querySelectorAll('br[data-sentinel="1"]').forEach((br) => {
    if (br.parentNode !== editor || br !== editor.lastChild) br.remove();
  });
  // Clean trailing empty text nodes (e.g. left behind when Range.insertNode splits a Text node at its end)
  const sel = window.getSelection();
  const activeRange = (sel && sel.rangeCount > 0) ? sel.getRangeAt(0) : null;
  let last = editor.lastChild;
  while (last && last.nodeType === 3 && !last.nodeValue) {
    const toRm = last;
    last = last.previousSibling;
    const caretInside = activeRange && (activeRange.startContainer === toRm || activeRange.endContainer === toRm);
    if (caretInside) break;
    toRm.remove();
  }
  if (!last) return;
  const isTrailingSentinel = last.nodeName === 'BR' && last.dataset?.sentinel === '1';
  let prev = isTrailingSentinel ? last.previousSibling : last;
  while (prev && prev.nodeType === 3 && !prev.nodeValue) {
    const toRm = prev;
    prev = prev.previousSibling;
    const caretInside = activeRange && (activeRange.startContainer === toRm || activeRange.endContainer === toRm);
    if (!caretInside) toRm.remove();
  }
  const nodeEndsWithNewline = (n) => {
    if (!n) return false;
    if (n.nodeType === 3) return Boolean(n.nodeValue && n.nodeValue.endsWith('\n'));
    if (n.nodeName === 'BR') return true;
    if (n.nodeType === 1 && (n.nodeName === 'DIV' || n.nodeName === 'P')) {
      let c = n.lastChild;
      while (c && c.nodeType === 3 && !c.nodeValue) c = c.previousSibling;
      return nodeEndsWithNewline(c);
    }
    return false;
  };
  const endsWithNewline = nodeEndsWithNewline(prev);
  if (endsWithNewline && !isTrailingSentinel) {
    const br = document.createElement('br');
    br.dataset.sentinel = '1';
    editor.appendChild(br);
  } else if (!endsWithNewline && isTrailingSentinel) {
    last.remove();
  }
}

function isCaretAtEditorEnd(editor) {
  const r = getSelectionRangeIn(editor);
  if (!r || !r.collapsed) return false;
  const totalLen = serializeEditorValue(editor).length;
  const caretPos = measureEditorPointOffset(editor, r.endContainer, r.endOffset);
  return caretPos >= totalLen;
}

function ensureEditorCaretVisible(editor) {
  if (!editor) return;
  const maxScroll = editor.scrollHeight - editor.clientHeight;
  if (maxScroll <= 1) return;
  const r = getSelectionRangeIn(editor);
  if (!r) return;
  if (isCaretAtEditorEnd(editor)) {
    editor.scrollTop = maxScroll;
    return;
  }
  const cr = r.cloneRange();
  cr.collapse(false);
  let rect = cr.getClientRects?.()[0] || cr.getBoundingClientRect();
  if (!rect || rect.height === 0 || (rect.top === 0 && rect.bottom === 0)) {
    // Measure without mutating DOM so active IME composition is never aborted
    const endNode = r.endContainer;
    const endOff = r.endOffset;
    if (endNode.nodeType === 3 && endOff > 0) {
      const mr = document.createRange();
      mr.setStart(endNode, endOff - 1);
      mr.setEnd(endNode, endOff);
      rect = mr.getClientRects?.()[0] || mr.getBoundingClientRect();
    } else if (endNode === editor && endOff > 0) {
      const prevEl = editor.childNodes[endOff - 1];
      if (prevEl?.nodeType === 1) rect = prevEl.getBoundingClientRect();
      else if (prevEl?.nodeType === 3 && (prevEl.nodeValue || '').length > 0) {
        const mr = document.createRange();
        const len = prevEl.nodeValue.length;
        mr.setStart(prevEl, len - 1);
        mr.setEnd(prevEl, len);
        rect = mr.getClientRects?.()[0] || mr.getBoundingClientRect();
      }
    }
  }
  if (!rect || (rect.top === 0 && rect.bottom === 0)) return;
  const edRect = editor.getBoundingClientRect();
  const pad = 10;
  if (rect.bottom > edRect.bottom - 4) {
    editor.scrollTop += (rect.bottom - edRect.bottom + pad);
  } else if (rect.top < edRect.top + 4) {
    editor.scrollTop -= (edRect.top - rect.top + pad);
  }
}

function syncEditorHeightAndScroll(editor) {
  if (!editor) return;
  const prevScroll = editor.scrollTop;
  const curH = editor.clientHeight;
  const needShrinkOrGrow = curH < 210 || editor.scrollHeight <= 210;
  if (needShrinkOrGrow) {
    editor.style.height = 'auto';
    editor.style.height = Math.min(editor.scrollHeight, 210) + 'px';
    editor.scrollTop = prevScroll;
  } else {
    editor.style.height = '210px';
  }
  ensureEditorCaretVisible(editor);
}

function serializeEditorNode(node, parent) {
  if (!node) return '';
  if (node.nodeType === 3) return node.nodeValue || '';
  if (node.nodeType !== 1) return '';
  if (node.classList?.contains('attachment-pill')) return pillTokenText(node);
  if (node.nodeName === 'BR') return isSentinelBr(node, parent) ? '' : '\n';
  let out = '';
  const isBlock = node.nodeName === 'DIV' || node.nodeName === 'P';
  if (isBlock && node.previousSibling) out += '\n';
  for (const ch of node.childNodes) out += serializeEditorNode(ch, node);
  return out;
}

function serializeEditorValue(editor) {
  if (!editor) return '';
  let out = '';
  for (const ch of editor.childNodes) out += serializeEditorNode(ch, editor);
  return out;
}

function cleanupEmptyEditor(editor) {
  if (!editor) return;
  if (!editor.querySelector('.attachment-pill') && !serializeEditorValue(editor)) {
    if (editor.childNodes.length) editor.innerHTML = '';
  }
}

function getSelectionRangeIn(editor) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const r = sel.getRangeAt(0);
  if (!editor.contains(r.startContainer) || !editor.contains(r.endContainer)) return null;
  return r;
}

function measureEditorPointOffset(editor, targetNode, targetOffset) {
  let off = 0;
  let found = false;
  const walk = (parent) => {
    if (found) return;
    if (parent === targetNode) {
      const lim = Math.min(targetOffset, parent.childNodes.length);
      for (let i = 0; i < lim; i++) off += serializeEditorNode(parent.childNodes[i], parent).length;
      found = true;
      return;
    }
    for (const ch of parent.childNodes) {
      if (found) return;
      if (ch === targetNode) {
        if (ch.nodeType === 3) {
          off += Math.min(targetOffset, (ch.nodeValue || '').length);
        } else {
          const lim = Math.min(targetOffset, ch.childNodes.length);
          for (let i = 0; i < lim; i++) off += serializeEditorNode(ch.childNodes[i], ch).length;
        }
        found = true;
        return;
      }
      if (ch.nodeType === 1 && ch.contains(targetNode)) {
        if (ch.classList?.contains('attachment-pill')) {
          off += pillTokenText(ch).length;
          found = true;
          return;
        }
        walk(ch);
        return;
      }
      off += serializeEditorNode(ch, parent).length;
    }
  };
  walk(editor);
  return off;
}

function resolveEditorCharOffset(editor, charOffset) {
  const target = Math.max(0, Number(charOffset) || 0);
  let pos = 0;
  const walk = (parent) => {
    const kids = [...parent.childNodes];
    for (let i = 0; i < kids.length; i++) {
      const ch = kids[i];
      if (ch.nodeType === 3) {
        const len = (ch.nodeValue || '').length;
        if (target <= pos + len) return { node: ch, offset: target - pos };
        pos += len;
      } else if (ch.nodeType === 1) {
        if (ch.classList?.contains('attachment-pill')) {
          const len = pillTokenText(ch).length;
          if (target <= pos) return { node: parent, offset: i };
          if (target <= pos + len) return { node: parent, offset: i + 1 };
          pos += len;
        } else if (ch.nodeName === 'BR') {
          const len = isSentinelBr(ch, parent) ? 0 : 1;
          if (target <= pos) return { node: parent, offset: i };
          if (target <= pos + len) return { node: parent, offset: i + 1 };
          pos += len;
        } else {
          const isBlock = ch.nodeName === 'DIV' || ch.nodeName === 'P';
          if (isBlock && ch.previousSibling) {
            if (target <= pos) return { node: parent, offset: i };
            pos += 1;
          }
          const inner = walk(ch);
          if (inner) return inner;
        }
      }
    }
    return null;
  };
  return walk(editor) || { node: editor, offset: editor.childNodes.length };
}

function captureEditorSnap(editor, pinned = false) {
  let selStart = 0;
  let selEnd = 0;
  try {
    selStart = editor.selectionStart ?? 0;
    selEnd = editor.selectionEnd ?? selStart;
  } catch { /* ignore */ }
  const nodes = [...editor.childNodes].map((n) => n.cloneNode(true));
  return {
    nodes,
    selStart,
    selEnd,
    sig: editor.innerHTML,
    pinned: Boolean(pinned),
    ts: Date.now(),
  };
}

function resetEditorUndo(editor) {
  if (!editor) return;
  editor._undo = {
    stack: [captureEditorSnap(editor, true)],
    index: 0,
    restoring: false,
    skipNextInputRecord: false,
  };
}

function recordEditorSnap(editor, opts = {}) {
  if (!editor) return;
  if (!editor._undo) {
    resetEditorUndo(editor);
    return;
  }
  const u = editor._undo;
  if (u.restoring) return;
  const pinned = Boolean(opts.pinned);
  const coalesceTyping = Boolean(opts.coalesceTyping);
  if (u.index < u.stack.length - 1) u.stack.length = u.index + 1;
  const snap = captureEditorSnap(editor, pinned);
  const top = u.stack[u.index];
  if (top && top.sig === snap.sig) return;
  const shouldBreakCoalesce = Boolean(opts.breakCoalesce);
  if (coalesceTyping && !shouldBreakCoalesce && top && !top.pinned && (snap.ts - top.ts) < 600) {
    u.stack[u.index] = snap;
    return;
  }
  u.stack.push(snap);
  if (u.stack.length > 80) u.stack.shift();
  u.index = u.stack.length - 1;
}

function performEditorUndo(editor, isRedo = false) {
  const u = editor?._undo;
  if (!u || u.restoring) return false;
  if (!isRedo) {
    const curSig = editor.innerHTML;
    const top = u.stack[u.index];
    if (!top || top.sig !== curSig) {
      recordEditorSnap(editor, { pinned: true });
    }
  }
  const nextIdx = isRedo ? u.index + 1 : u.index - 1;
  if (nextIdx < 0 || nextIdx >= u.stack.length) return false;
  const snap = u.stack[nextIdx];
  u.index = nextIdx;
  u.restoring = true;
  try {
    editor.replaceChildren(...snap.nodes.map((n) => n.cloneNode(true)));
    editor.focus();
    editor.setSelectionRange(snap.selStart, snap.selEnd);
    hideSlash();
    editor.dispatchEvent(new Event('input'));
  } finally {
    u.restoring = false;
  }
  requestAnimationFrame(() => ensureEditorCaretVisible(editor));
  return true;
}

const SESSION_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
let srefArchivedCache = null;
let srefArchivedFetched = false;
let srefArchivedReq = null;

function extractReferencedSessionIds(text) {
  const raw = String(text || '');
  const matches = raw.match(SESSION_UUID_RE);
  if (!matches || !matches.length) return [];
  const curSid = S.sid ? String(S.sid).toLowerCase() : '';
  const seen = new Set();
  const out = [];
  for (const m of matches) {
    const low = m.toLowerCase();
    if ((curSid && low === curSid) || seen.has(low)) continue;
    seen.add(low);
    out.push(low);
  }
  return out;
}

function lookupReferencedSession(idLow) {
  if (!idLow) return null;
  if (typeof lastSessions !== 'undefined' && Array.isArray(lastSessions)) {
    const hit = lastSessions.find((s) => s && String(s.id || '').toLowerCase() === idLow);
    if (hit) return hit;
  }
  if (Array.isArray(srefArchivedCache)) {
    const hit = srefArchivedCache.find((s) => s && String(s.id || '').toLowerCase() === idLow);
    if (hit) return hit;
  }
  return null;
}

function ensureArchivedSessionsForRef() {
  if (srefArchivedFetched || srefArchivedReq) return;
  srefArchivedReq = api('/api/sessions?archived=1')
    .then((r) => {
      srefArchivedCache = Array.isArray(r?.data) ? r.data : [];
      srefArchivedFetched = true;
      renderSessionRefDock();
    })
    .catch(() => {
      srefArchivedFetched = true;
    })
    .finally(() => {
      srefArchivedReq = null;
    });
}

function renderSessionRefDock() {
  const dock = $('sessionRefDock');
  if (!dock) return;
  const inp = $('input');
  const text = inp ? (inp.value || '') : '';
  const ids = extractReferencedSessionIds(text);
  if (!ids.length) {
    dock.hidden = true;
    dock.innerHTML = '';
    return;
  }

  const matched = [];
  let hasUnmatched = false;
  for (const idLow of ids) {
    const ses = lookupReferencedSession(idLow);
    if (ses) matched.push(ses);
    else hasUnmatched = true;
  }
  if (hasUnmatched && !srefArchivedFetched) {
    ensureArchivedSessionsForRef();
  }

  if (!matched.length) {
    dock.hidden = true;
    dock.innerHTML = '';
    return;
  }

  const crossEnabled = S.serverSettings?.crossSessionEnabled !== false;
  dock.innerHTML = '';
  dock.hidden = false;

  for (const ses of matched) {
    const pill = el('div', 'sref-pill' + (crossEnabled ? '' : ' is-disabled'));
    const wsName = ses.cwd
      ? (typeof getWorkspaceDisplayName === 'function'
        ? getWorkspaceDisplayName(ses.cwd)
        : (typeof folderBaseName === 'function' ? folderBaseName(ses.cwd) : ''))
      : '';
    const titleText = ses.title || '新会话';
    pill.title = `${titleText}${wsName ? ' · ' + wsName : ''}${ses.archived ? '（已归档）' : ''}\n${ses.id}`;

    const ico = el('span', 'sref-ico');
    if (window.kimiIcon) ico.appendChild(window.kimiIcon(ses.archived ? 'archive' : 'chat-bubble'));
    else ico.textContent = ses.archived ? '▤' : '💬';
    pill.appendChild(ico);

    pill.appendChild(el('span', 'sref-title', titleText));
    if (wsName) pill.appendChild(el('span', 'sref-ws', wsName));
    if (ses.archived) pill.appendChild(el('span', 'sref-arch', '已归档'));

    if (!crossEnabled) {
      pill.appendChild(el('span', 'sref-warn', '跨会话读取已关闭'));
      const enableBtn = el('button', 'sref-enable-btn', '开启');
      enableBtn.type = 'button';
      enableBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (enableBtn.disabled) return;
        enableBtn.disabled = true;
        try {
          const r = await api('/api/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ crossSessionEnabled: true }),
          });
          if (r?.settings) S.serverSettings = r.settings;
          else {
            if (!S.serverSettings) S.serverSettings = {};
            S.serverSettings.crossSessionEnabled = true;
          }
          toast('已开启跨会话上下文读取');
          renderSessionRefDock();
        } catch (err) {
          enableBtn.disabled = false;
          toast(err?.message || '开启失败');
        }
      });
      pill.appendChild(enableBtn);
    }

    dock.appendChild(pill);
  }
}
window.renderSessionRefDock = renderSessionRefDock;

function setEditorDomValue(editor, val) {
  const str = String(val ?? '');
  editor.innerHTML = '';
  if (str) {
    const images = S.pendingImages.map((im, idx) => ({
      ...im,
      ordinal: im.ordinal || (idx + 1),
      label: im.label || `图片 ${idx + 1}`,
      src: `data:${im.mimeType};base64,${im.data}`,
    }));
    renderRichUserText(editor, str, images);
    editor.querySelectorAll('.attachment-pill').forEach((p) => { p.dataset.attState = '待发送'; });
  }
  if (!editor._undo?.restoring) {
    if (isRestoringDraft || !str) resetEditorUndo(editor);
    else recordEditorSnap(editor, { pinned: true });
  }
  if (editor.id === 'input') renderSessionRefDock();
}

function initComposerEditor(editor) {
  if (!editor || editor._shimReady) return;
  editor._shimReady = true;
  Object.defineProperty(editor, 'value', {
    configurable: true,
    get() { return serializeEditorValue(editor); },
    set(v) { setEditorDomValue(editor, v); },
  });
  Object.defineProperty(editor, 'placeholder', {
    configurable: true,
    get() { return editor.dataset.placeholder || ''; },
    set(v) { editor.dataset.placeholder = String(v || ''); },
  });
  Object.defineProperty(editor, 'selectionStart', {
    configurable: true,
    get() {
      const r = getSelectionRangeIn(editor);
      if (!r) return serializeEditorValue(editor).length;
      return measureEditorPointOffset(editor, r.startContainer, r.startOffset);
    },
  });
  Object.defineProperty(editor, 'selectionEnd', {
    configurable: true,
    get() {
      const r = getSelectionRangeIn(editor);
      if (!r) return serializeEditorValue(editor).length;
      return measureEditorPointOffset(editor, r.endContainer, r.endOffset);
    },
  });
  editor.setSelectionRange = (start, end) => {
    const a = resolveEditorCharOffset(editor, start);
    const b = resolveEditorCharOffset(editor, end ?? start);
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    sel.removeAllRanges();
    sel.addRange(range);
  };
  resetEditorUndo(editor);
  if (editor.id === 'input' && !editor._srefBound) {
    editor._srefBound = true;
    editor.addEventListener('input', () => renderSessionRefDock());
    editor.addEventListener('paste', () => setTimeout(renderSessionRefDock, 0));
    renderSessionRefDock();
  }
}

function insertNodesInEditor(nodes, rangeToReplace) {
  const editor = $('input');
  if (!editor) return;
  recordEditorSnap(editor, { pinned: true });
  editor.focus();
  const sel = window.getSelection();
  let r = rangeToReplace || getSelectionRangeIn(editor);
  if (!r) {
    r = document.createRange();
    r.selectNodeContents(editor);
    r.collapse(false);
  }
  const sentinel = editor.querySelector('br[data-sentinel="1"]');
  if (sentinel && sentinel.parentNode === editor && r.collapsed && r.startContainer === editor) {
    const sIdx = [...editor.childNodes].indexOf(sentinel);
    if (sIdx >= 0 && r.startOffset > sIdx) {
      r = r.cloneRange();
      r.setStart(editor, sIdx);
      r.collapse(true);
    }
  }
  r.deleteContents();
  let lastInserted = null;
  for (const n of nodes) {
    r.insertNode(n);
    r.setStartAfter(n);
    r.collapse(true);
    lastInserted = n;
  }
  // Remove empty split-remnant text nodes adjacent to lastInserted so trailing-newline detection always sees '\n' immediately
  if (lastInserted && lastInserted.parentNode) {
    let nextSib = lastInserted.nextSibling;
    while (nextSib && nextSib.nodeType === 3 && !nextSib.nodeValue) {
      const rm = nextSib;
      nextSib = nextSib.nextSibling;
      rm.remove();
    }
    let prevSib = lastInserted.previousSibling;
    while (prevSib && prevSib.nodeType === 3 && !prevSib.nodeValue) {
      const rm = prevSib;
      prevSib = prevSib.previousSibling;
      rm.remove();
    }
  }
  cleanupEmptyEditor(editor);
  syncEditorTrailingSentinel(editor);
  if (sel && lastInserted && lastInserted.isConnected) {
    const nr = document.createRange();
    nr.setStartAfter(lastInserted);
    nr.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nr);
  }
  recordEditorSnap(editor, { pinned: true });
  if (editor._undo) editor._undo.skipNextInputRecord = true;
  editor.dispatchEvent(new Event('input'));
  requestAnimationFrame(() => ensureEditorCaretVisible(editor));
}

function getAdjacentAttachmentPill(editor, dir) {
  const r = getSelectionRangeIn(editor);
  if (!r || !r.collapsed) return null;
  const { startContainer: node, startOffset: off } = r;
  const direct = node.nodeType === 1 ? node.closest?.('.attachment-pill') : node.parentElement?.closest?.('.attachment-pill');
  if (direct && editor.contains(direct)) return direct;

  if (dir === 'back') {
    let prev = null;
    if (node.nodeType === 3) {
      if (off > 0) return null;
      prev = node.previousSibling;
    } else if (node === editor && off > 0) {
      prev = editor.childNodes[off - 1];
    }
    while (prev && prev.nodeType === 3 && !prev.nodeValue) prev = prev.previousSibling;
    return prev?.nodeType === 1 && prev.classList?.contains('attachment-pill') ? prev : null;
  }

  let next = null;
  if (node.nodeType === 3) {
    if (off < (node.nodeValue || '').length) return null;
    next = node.nextSibling;
  } else if (node === editor && off < editor.childNodes.length) {
    next = editor.childNodes[off];
  }
  while (next && next.nodeType === 3 && !next.nodeValue) next = next.nextSibling;
  return next?.nodeType === 1 && next.classList?.contains('attachment-pill') ? next : null;
}

function handleAtomicPillDelete(e) {
  if (e.key !== 'Backspace' && e.key !== 'Delete') return false;
  const editor = $('input');
  if (!editor) return false;
  const pill = getAdjacentAttachmentPill(editor, e.key === 'Backspace' ? 'back' : 'forward');
  if (!pill) return false;
  e.preventDefault();
  recordEditorSnap(editor, { pinned: true });
  const parent = pill.parentNode;
  const idx = [...parent.childNodes].indexOf(pill);
  pill.remove();
  const sel = window.getSelection();
  if (sel && parent) {
    const r = document.createRange();
    r.setStart(parent, Math.min(idx, parent.childNodes.length));
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }
  cleanupEmptyEditor(editor);
  recordEditorSnap(editor, { pinned: true });
  if (editor._undo) editor._undo.skipNextInputRecord = true;
  editor.dispatchEvent(new Event('input'));
  return true;
}

function syncPendingImageOrdinals() {
  const inp = $('input');
  S.pendingImages.forEach((im, idx) => {
    im.ordinal = idx + 1;
    im.label = `图片 ${im.ordinal}`;
    const src = `data:${im.mimeType};base64,${im.data}`;
    if (inp) {
      inp.querySelectorAll(`.attachment-pill[data-att-id="${im.id}"]`).forEach((pill) => {
        pill.dataset.attOrdinal = String(im.ordinal);
        pill.dataset.attLabel = im.label;
        pill.dataset.attName = im.name || `image-${im.ordinal}.png`;
        if (im.size) pill.dataset.attSize = String(im.size);
        pill.dataset.attSrc = src;
        const nm = pill.querySelector('.attachment-pill-name');
        if (nm) nm.textContent = im.label;
      });
    }
  });
}

function insertImageMentionPill(im) {
  if (!im) return;
  const inp = $('input');
  const cur = inp ? inp.value : '';
  const needSpaceBefore = cur && !/[\s\n]$/.test(cur) && !getSelectionRangeIn(inp);
  const pill = makeAttachmentPill({
    ...im,
    src: `data:${im.mimeType};base64,${im.data}`,
  }, { kind: 'image', state: '待发送' });
  const nodes = [];
  if (needSpaceBefore) nodes.push(document.createTextNode(' '));
  nodes.push(pill, document.createTextNode(' '));
  insertNodesInEditor(nodes);
}

function insertFileMentionPill(f) {
  if (!f) return;
  const inp = $('input');
  const cur = inp ? inp.value : '';
  const needSpaceBefore = cur && !/[\s\n]$/.test(cur) && !getSelectionRangeIn(inp);
  const pill = makeAttachmentPill({
    id: f.id,
    label: f.name,
    name: f.name,
    size: f.size,
  }, { kind: 'file', state: '待发送' });
  const nodes = [];
  if (needSpaceBefore) nodes.push(document.createTextNode(' '));
  nodes.push(pill, document.createTextNode(' '));
  insertNodesInEditor(nodes);
}

function insertSubagentMentionPill(info) {
  if (!info || !info.id) return;
  const inp = $('input');
  if (!inp) return;
  const cur = inp.value || '';
  const needSpaceBefore = cur && !/[\s\n]$/.test(cur) && !getSelectionRangeIn(inp);
  const label = `子代理「${info.label || info.id}」`;
  const pill = makeAttachmentPill({
    id: info.id,
    label,
    name: label,
  }, { kind: 'file', state: '子代理引用' });
  const nodes = [];
  if (needSpaceBefore) nodes.push(document.createTextNode(' '));
  nodes.push(pill, document.createTextNode(' '));
  insertNodesInEditor(nodes);
}

function resolvePillMediaContext(pill) {
  if (!pill) return null;
  const attId = pill.dataset.attId || '';
  const inp = $('input');
  if (inp && inp.contains(pill)) {
    const gallery = S.pendingImages.map((im, idx) => ({
      id: im.id,
      ordinal: im.ordinal || (idx + 1),
      label: im.label || `图片 ${idx + 1}`,
      name: im.name || `image-${idx + 1}.png`,
      mimeType: im.mimeType || 'image/png',
      size: im.size || estBase64Bytes(im.data),
      src: `data:${im.mimeType};base64,${im.data}`,
      state: '待发送',
    }));
    const idx = Math.max(0, gallery.findIndex((g) => g.id === attId || g.label === pill.dataset.attLabel));
    const item = gallery[idx] || (pill.dataset.attSrc ? {
      id: attId,
      label: pill.dataset.attLabel || '图片',
      name: pill.dataset.attName || 'image.png',
      size: Number(pill.dataset.attSize || 0),
      src: pill.dataset.attSrc,
      state: '待发送',
    } : null);
    if (!item || !item.src) return null;
    return { item, gallery: gallery.length ? gallery : [item], index: idx };
  }

  const turn = pill.closest('.u-turn');
  let gallery = [];
  if (turn && Array.isArray(turn._turnImages) && turn._turnImages.length) {
    gallery = turn._turnImages.map((im, idx) => ({
      id: im.id || `turn-${idx + 1}`,
      ordinal: im.ordinal || (idx + 1),
      label: im.label || `图片 ${idx + 1}`,
      name: im.name || `image-${idx + 1}.png`,
      size: im.size || 0,
      src: im.src || im.url || (im.data && im.mimeType ? `data:${im.mimeType};base64,${im.data}` : ''),
      state: '已发送',
    })).filter((g) => g.src);
  }
  if (!gallery.length && turn) {
    const seen = new Set();
    turn.querySelectorAll('.attachment-pill.attachment-image[data-att-src]').forEach((node) => {
      const s = node.dataset.attSrc;
      const key = (node.dataset.attId || '') + '|' + s;
      if (!s || seen.has(key)) return;
      seen.add(key);
      gallery.push({
        id: node.dataset.attId || '',
        ordinal: Number(node.dataset.attOrdinal || gallery.length + 1),
        label: node.dataset.attLabel || '图片',
        name: node.dataset.attName || 'image.png',
        size: Number(node.dataset.attSize || 0),
        src: s,
        state: '已发送',
      });
    });
  }
  const idx = Math.max(0, gallery.findIndex((g) => (
    (attId && g.id === attId)
    || (pill.dataset.attSrc && g.src === pill.dataset.attSrc)
    || (pill.dataset.attOrdinal && Number(g.ordinal) === Number(pill.dataset.attOrdinal))
    || (pill.dataset.attLabel && g.label === pill.dataset.attLabel)
  )));
  const item = gallery[idx] || (pill.dataset.attSrc ? {
    id: attId,
    label: pill.dataset.attLabel || '图片',
    name: pill.dataset.attName || 'image.png',
    size: Number(pill.dataset.attSize || 0),
    src: pill.dataset.attSrc,
    state: '已发送',
  } : null);
  if (!item || !item.src) return null;
  return { item, gallery: gallery.length ? gallery : [item], index: idx };
}

function resolvePillFileContext(pill) {
  if (!pill) return null;
  const attId = String(pill.dataset.attId || '');
  const attName = String(pill.dataset.attName || pill.dataset.attLabel || '');
  const inp = $('input');
  if (inp && inp.contains(pill)) {
    return S.pendingFiles.find((f) => (attId && String(f.id) === attId) || (attName && f.name === attName)) || null;
  }
  const turn = pill.closest('.u-turn');
  if (turn && Array.isArray(turn._turnFiles)) {
    return turn._turnFiles.find((f) => (attId && String(f.id) === attId) || (attName && f.name === attName)) || null;
  }
  return null;
}


let suppressThumbClickUntil = 0;
let railOrderSeq = 0;

function ensurePendingRailOrders(images, files) {
  for (const im of (images || [])) {
    if (im && typeof im._railOrder !== 'number') im._railOrder = ++railOrderSeq;
  }
  for (const f of (files || [])) {
    if (f && typeof f._railOrder !== 'number') f._railOrder = ++railOrderSeq;
  }
}

function getMergedRailEntries(images, files) {
  ensurePendingRailOrders(images, files);
  const entries = [
    ...(images || []).map((item) => ({ kind: 'image', item, order: item._railOrder })),
    ...(files || []).map((item) => ({ kind: 'file', item, order: item._railOrder })),
  ];
  entries.sort((a, b) => a.order - b.order);
  return entries;
}

function syncArraysFromRailEntries(entries, images, files) {
  entries.forEach((en, i) => {
    en.order = i + 1;
    en.item._railOrder = i + 1;
  });
  railOrderSeq = Math.max(railOrderSeq, entries.length);
  const nextImgs = entries.filter((e) => e.kind === 'image').map((e) => e.item);
  const nextFiles = entries.filter((e) => e.kind === 'file').map((e) => e.item);
  images.splice(0, images.length, ...nextImgs);
  files.splice(0, files.length, ...nextFiles);
}

function attachImageThumbReorder(thumb, idx, box, opts = {}) {
  const getEntries = typeof opts.getEntries === 'function' ? opts.getEntries : null;
  const getItems = typeof opts.getItems === 'function' ? opts.getItems : () => S.pendingImages;
  const onOrderChange = typeof opts.onOrderChange === 'function' ? opts.onOrderChange : () => syncPendingImageOrdinals();
  const onFinish = typeof opts.onFinish === 'function' ? opts.onFinish : () => renderAttChips();
  const listLen = getEntries ? getEntries().length : (Array.isArray(getItems()) ? getItems().length : 0);
  if (!thumb || listLen < 2) return;

  thumb.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest?.('.media-thumb-act')) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;
    let curIdx = idx;
    let holdTimer = null;
    let ghost = null;
    let origRect = null;
    let lastClientX = startX;
    let lastClientY = startY;

    const thumbEls = () => [...box.querySelectorAll(':scope > .media-thumb, :scope > .file-thumb')];

    const createFloatingGhost = () => {
      origRect = thumb.getBoundingClientRect();
      const isFileCard = thumb.classList.contains('file-thumb');
      const g = document.createElement('div');
      g.className = 'media-drag-ghost' + (isFileCard ? ' is-file-ghost' : '');
      g.style.left = origRect.left + 'px';
      g.style.top = origRect.top + 'px';
      g.style.width = origRect.width + 'px';
      g.style.height = origRect.height + 'px';
      if (isFileCard) {
        const clone = thumb.cloneNode(true);
        clone.querySelectorAll('.media-thumb-actions').forEach((n) => n.remove());
        while (clone.firstChild) g.appendChild(clone.firstChild);
      } else {
        const srcImg = thumb.querySelector('img');
        if (srcImg) {
          const cloneImg = document.createElement('img');
          cloneImg.src = srcImg.src;
          cloneImg.alt = srcImg.alt || '';
          g.appendChild(cloneImg);
        }
        const ord = el('span', 'media-thumb-ordinal', String(curIdx + 1));
        g.appendChild(ord);
      }
      g.style.transform = 'translate3d(0px, 0px, 0) scale(1.06)';
      document.body.appendChild(g);
      return g;
    };

    const syncLiveOrdinals = () => {
      thumbEls().forEach((n, nIdx) => {
        const ordEl = n.querySelector('.media-thumb-ordinal');
        if (ordEl) ordEl.textContent = String(nIdx + 1);
        const fOrdEl = n.querySelector('.file-thumb-ordinal');
        if (fOrdEl) fOrdEl.textContent = '#' + (nIdx + 1);
      });
      if (ghost) {
        const gOrd = ghost.querySelector('.media-thumb-ordinal');
        if (gOrd) gOrd.textContent = String(curIdx + 1);
        const gfOrd = ghost.querySelector('.file-thumb-ordinal');
        if (gfOrd) gfOrd.textContent = '#' + (curIdx + 1);
      }
    };

    const beginDrag = () => {
      if (active) return;
      active = true;
      ghost = createFloatingGhost();
      box.classList.add('is-reordering');
      document.body.classList.add('is-media-dragging');
      thumb.classList.add('is-drag-placeholder');
      try { thumb.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      updateDragPosition(lastClientX, lastClientY);
    };

    const updateDragPosition = (clientX, clientY) => {
      if (!ghost || !origRect) return;
      const dx = clientX - startX;
      const dy = clientY - startY;
      ghost.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.06)`;

      const ghostCx = origRect.left + origRect.width / 2 + dx;
      const ghostCy = origRect.top + origRect.height / 2 + dy;
      const list = thumbEls();
      let bestIdx = curIdx;
      let bestDist = Infinity;
      for (let i = 0; i < list.length; i++) {
        const r = list[i].getBoundingClientRect();
        const slotCx = r.left + r.width / 2;
        const slotCy = r.top + r.height / 2;
        const dist = Math.hypot(ghostCx - slotCx, ghostCy - slotCy);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      if (bestIdx !== curIdx) {
        if (getEntries) {
          const arr = getEntries();
          const [movedEntry] = arr.splice(curIdx, 1);
          arr.splice(bestIdx, 0, movedEntry);
          if (typeof opts.onEntriesReordered === 'function') opts.onEntriesReordered(arr);
        } else {
          const arr = getItems();
          const [movedImg] = arr.splice(curIdx, 1);
          arr.splice(bestIdx, 0, movedImg);
        }
        const kids = thumbEls();
        const movedEl = kids[curIdx];
        const refEl = bestIdx > curIdx ? kids[bestIdx].nextSibling : kids[bestIdx];
        if (movedEl && movedEl.parentNode === box) {
          box.insertBefore(movedEl, refEl);
        }
        curIdx = bestIdx;
        onOrderChange();
        syncLiveOrdinals();
      }
    };

    holdTimer = setTimeout(beginDrag, 150);

    const onMove = (mv) => {
      lastClientX = mv.clientX;
      lastClientY = mv.clientY;
      const dx = mv.clientX - startX;
      const dy = mv.clientY - startY;
      if (!active) {
        if (Math.hypot(dx, dy) < 6) return;
        clearTimeout(holdTimer);
        beginDrag();
        return;
      }
      updateDragPosition(mv.clientX, mv.clientY);
    };

    const onEnd = (upEv) => {
      clearTimeout(holdTimer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      try { if (thumb.hasPointerCapture?.(e.pointerId)) thumb.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      document.body.classList.remove('is-media-dragging');

      if (!active) {
        box.classList.remove('is-reordering');
        thumb.classList.remove('is-drag-placeholder');
        if (ghost) { ghost.remove(); ghost = null; }
        return;
      }

      suppressThumbClickUntil = Date.now() + 260;
      const targetRect = thumb.getBoundingClientRect();
      const finalize = () => {
        if (ghost) { ghost.remove(); ghost = null; }
        box.classList.remove('is-reordering');
        thumb.classList.remove('is-drag-placeholder');
        onFinish();
      };

      if (ghost && origRect && upEv?.type !== 'pointercancel') {
        const settleDx = targetRect.left - origRect.left;
        const settleDy = targetRect.top - origRect.top;
        ghost.style.transition = 'transform 180ms cubic-bezier(.22, 1, .36, 1), box-shadow 180ms ease';
        ghost.style.boxShadow = '0 4px 12px rgba(0, 0, 0, .14)';
        ghost.style.transform = `translate3d(${settleDx}px, ${settleDy}px, 0) scale(1)`;
        setTimeout(finalize, 185);
      } else {
        finalize();
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  });
}

function renderAttChips() {
  const entries = getMergedRailEntries(S.pendingImages, S.pendingFiles);
  syncArraysFromRailEntries(entries, S.pendingImages, S.pendingFiles);
  syncPendingImageOrdinals();
  const box = $('attChips');
  box.innerHTML = '';
  const total = entries.length;
  box.hidden = !total;
  const gallery = S.pendingImages.map((item, i) => ({
    id: item.id,
    ordinal: i + 1,
    label: item.label || `图片 ${i + 1}`,
    name: item.name || `image-${i + 1}.png`,
    size: item.size || estBase64Bytes(item.data),
    src: `data:${item.mimeType};base64,${item.data}`,
  }));
  const reorderOpts = {
    getEntries: () => entries,
    onEntriesReordered: (nextEntries) => {
      syncArraysFromRailEntries(nextEntries, S.pendingImages, S.pendingFiles);
    },
    onOrderChange: () => syncPendingImageOrdinals(),
    onFinish: () => renderAttChips(),
  };

  entries.forEach((entry, railIdx) => {
    const ordinal = railIdx + 1;
    if (entry.kind === 'image') {
      const im = entry.item;
      const imgIdx = S.pendingImages.indexOf(im);
      const thumb = el('div', 'media-thumb');
      thumb.title = total > 1 ? '点击全屏查看，长按或拖拽可调整顺序' : '点击全屏查看';
      const img = el('img');
      img.src = `data:${im.mimeType};base64,${im.data}`;
      img.alt = im.name || `image-${imgIdx + 1}.png`;
      thumb.appendChild(img);

      thumb.appendChild(el('span', 'media-thumb-ordinal', String(ordinal)));
      thumb.addEventListener('click', () => {
        if (Date.now() < suppressThumbClickUntil) return;
        openMediaLightbox(gallery, Math.max(0, imgIdx));
      });
      attachImageThumbReorder(thumb, railIdx, box, reorderOpts);

      const actions = el('div', 'media-thumb-actions');
      const label = im.label || `图片 ${imgIdx + 1}`;

      const atBtn = el('button', 'media-thumb-act');
      atBtn.type = 'button';
      atBtn.title = `在输入框引用 @${label}`;
      if (window.kimiIcon) atBtn.appendChild(window.kimiIcon('at'));
      else atBtn.textContent = '@';
      atBtn.addEventListener('click', (e) => { e.stopPropagation(); insertImageMentionPill(im); });
      actions.appendChild(atBtn);

      const rmBtn = el('button', 'media-thumb-act del');
      rmBtn.type = 'button';
      rmBtn.title = '移除图片';
      if (window.kimiIcon) rmBtn.appendChild(window.kimiIcon('trash'));
      else rmBtn.textContent = '×';
      rmBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const curI = S.pendingImages.indexOf(im);
        const removed = curI >= 0 ? S.pendingImages.splice(curI, 1)[0] : null;
        const inp = $('input');
        if (inp && removed?.id) {
          inp.querySelectorAll(`.attachment-pill[data-att-id="${removed.id}"]`).forEach((p) => p.remove());
          cleanupEmptyEditor(inp);
        }
        renderAttChips();
      });
      actions.appendChild(rmBtn);

      thumb.appendChild(actions);
      box.appendChild(thumb);
      return;
    }

    const f = entry.item;
    const bi = fileBadgeInfo(f);
    const card = el('div', 'file-thumb' + (f.uploading ? ' is-uploading' : ''));
    card.title = f.savedPath
      ? `${f.name}\n点击预览与编辑${total > 1 ? '，长按拖动可调整顺序' : ''}`
      : `${f.name || '文件'}${total > 1 ? '\n长按拖动可调整顺序' : ''}`;
    card.addEventListener('click', () => {
      if (Date.now() < suppressThumbClickUntil) return;
      if (!f.uploading) openDocPreviewModal(f);
    });
    attachImageThumbReorder(card, railIdx, box, reorderOpts);

    const top = el('div', 'file-thumb-top');
    top.appendChild(el('span', `file-thumb-badge kind-${bi.kind}`, bi.label));
    top.appendChild(el('span', 'file-thumb-ordinal', '#' + ordinal));
    card.appendChild(top);
    card.appendChild(el('div', 'file-thumb-name', f.name));
    const subParts = [];
    if (f.uploading) subParts.push('上传中…');
    else {
      if (f.size) subParts.push(fmtFileBytes(f.size));
      else if (bi.kind === 'folder') subParts.push('文件夹');
      if (Number(f.archiveTotal || 0) > 0) subParts.push(`${f.archiveTotal} 项`);
    }
    card.appendChild(el('div', 'file-thumb-size', subParts.join(' · ') || '已附加'));

    const actions = el('div', 'media-thumb-actions');
    const atBtn = el('button', 'media-thumb-act');
    atBtn.type = 'button';
    atBtn.title = `在输入框插入 @${f.name}`;
    if (window.kimiIcon) atBtn.appendChild(window.kimiIcon('at'));
    else atBtn.textContent = '@';
    atBtn.addEventListener('click', (e) => { e.stopPropagation(); insertFileMentionPill(f); });
    actions.appendChild(atBtn);

    const rmBtn = el('button', 'media-thumb-act del');
    rmBtn.type = 'button';
    rmBtn.title = '移除文件';
    if (window.kimiIcon) rmBtn.appendChild(window.kimiIcon('trash'));
    else rmBtn.textContent = '×';
    rmBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const curF = S.pendingFiles.indexOf(f);
      const removed = curF >= 0 ? S.pendingFiles.splice(curF, 1)[0] : null;
      const inp = $('input');
      if (inp && removed?.id) {
        inp.querySelectorAll(`.attachment-pill[data-att-id="${removed.id}"]`).forEach((p) => p.remove());
        cleanupEmptyEditor(inp);
      }
      renderAttChips();
    });
    actions.appendChild(rmBtn);

    card.appendChild(actions);
    box.appendChild(card);
  });
  syncSendReady();
  if (!isRestoringDraft) saveDraftNow(currentDraftScope());
}

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

function isImageLikeFile(file) {
  if (!file) return false;
  const mime = String(file.type || '').toLowerCase();
  if (mime.startsWith('image/') && mime !== 'image/svg+xml') return true;
  if (!mime && IMAGE_FILE_EXT_RE.test(String(file.name || ''))) return true;
  return false;
}

function attachImageFile(file) {
  if (!file || !isImageLikeFile(file)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      if (comma < 0) { resolve(false); return; }
      const data = res.slice(comma + 1);
      const ordinal = S.pendingImages.length + 1;
      const mimeFromDataUrl = /^data:([^;]+);base64,/.exec(res)?.[1] || '';
      const item = {
        id: nextAttId('att'),
        ordinal,
        label: `图片 ${ordinal}`,
        name: file.name || `image-${ordinal}.png`,
        mimeType: file.type || mimeFromDataUrl || 'image/png',
        size: file.size || estBase64Bytes(data),
        data,
      };
      S.pendingImages.push(item);
      renderAttChips();
      if (Boolean(UI.pasteImageAutoMention)) {
        insertImageMentionPill(item);
      }
      resolve(true);
    };
    reader.onerror = () => resolve(false);
    reader.readAsDataURL(file);
  });
}

async function uploadAttachmentToServer(file) {
  const res = await fetch('/api/attachments/upload', {
    method: 'POST',
    headers: {
      'x-file-name': encodeURIComponent(file.name || 'file'),
      'x-file-mime': file.type || 'application/octet-stream',
      'content-type': 'application/octet-stream',
    },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok || !data.attachment) {
    throw new Error(data.error || `上传失败 (${res.status})`);
  }
  return data.attachment;
}

async function attachAnyFile(file) {
  if (!file) return false;
  const name = file.name || `file-${S.pendingFiles.length + 1}`;
  if (file.size > 200 * 1024 * 1024) {
    toast(`文件「${name}」超过 200MB 上限`);
    return false;
  }
  if (isImageLikeFile(file) && file.size <= 20 * 1024 * 1024) {
    return attachImageFile(file);
  }
  const bi = fileBadgeInfo({ name });
  const item = {
    id: nextAttId('file'),
    name,
    size: file.size || 0,
    mimeType: file.type || 'application/octet-stream',
    kind: bi.kind,
    content: '',
    uploading: true,
  };
  S.pendingFiles.push(item);
  renderAttChips();

  try {
    const uploaded = await uploadAttachmentToServer(file);
    Object.assign(item, {
      id: uploaded.id || item.id,
      name: uploaded.name || item.name,
      size: uploaded.size ?? item.size,
      mimeType: uploaded.mimeType || item.mimeType,
      kind: uploaded.kind || item.kind,
      savedPath: uploaded.savedPath || '',
      url: uploaded.url || '',
      content: uploaded.content || '',
      archiveEntries: uploaded.archiveEntries || undefined,
      archiveTotal: uploaded.archiveTotal || undefined,
      uploading: false,
    });
    renderAttChips();
    if (Boolean(UI.pasteImageAutoMention)) {
      insertFileMentionPill(item);
    }
    return true;
  } catch (err) {
    // Fallback to text reading for small plain text files if upload endpoint unavailable
    if (file.size <= 250 * 1024 && bi.kind !== 'archive' && bi.kind !== 'pdf' && bi.kind !== 'audio' && bi.kind !== 'video') {
      try {
        const txt = await file.text();
        if (!txt.includes('\u0000')) {
          item.content = txt.slice(0, 200000);
          item.uploading = false;
          renderAttChips();
          return true;
        }
      } catch { /* ignore */ }
    }
    const idx = S.pendingFiles.indexOf(item);
    if (idx >= 0) S.pendingFiles.splice(idx, 1);
    renderAttChips();
    toast(`附加「${name}」失败：${err?.message || '上传出错'}`);
    return false;
  }
}

function attachServerClipboardItem(it) {
  if (!it) return false;
  if (it.isImage && it.data) {
    const ordinal = S.pendingImages.length + 1;
    const item = {
      id: it.id || (nextAttId('att')),
      ordinal,
      label: `图片 ${ordinal}`,
      name: it.name || `image-${ordinal}.png`,
      mimeType: it.mimeType || 'image/png',
      size: it.size || estBase64Bytes(it.data),
      data: it.data,
    };
    S.pendingImages.push(item);
    renderAttChips();
    if (Boolean(UI.pasteImageAutoMention)) insertImageMentionPill(item);
    return true;
  }
  const item = {
    id: it.id || (nextAttId('file')),
    name: it.name || 'file',
    size: Number(it.size || 0),
    mimeType: it.mimeType || 'application/octet-stream',
    kind: it.kind || fileBadgeInfo(it).kind,
    savedPath: it.savedPath || '',
    sourcePath: it.sourcePath || '',
    url: it.url || '',
    content: it.content || '',
    archiveEntries: it.archiveEntries || undefined,
    archiveTotal: it.archiveTotal || undefined,
    uploading: false,
  };
  S.pendingFiles.push(item);
  renderAttChips();
  if (Boolean(UI.pasteImageAutoMention)) insertFileMentionPill(item);
  return true;
}

async function fetchWindowsClipboardFiles(fallbackPaths = []) {
  try {
    const host = String(location.hostname || '').toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return [];
    const payload = Array.isArray(fallbackPaths) && fallbackPaths.length ? { paths: fallbackPaths } : {};
    const r = await api('/api/clipboard/files', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (Array.isArray(r?.warnings) && r.warnings.length) {
      toast(r.warnings[0]);
    }
    return Array.isArray(r?.files) ? r.files : [];
  } catch {
    return [];
  }
}

const WORK_MODE_META = {
  goal: { label: '目标模式', icon: 'target', dismiss: '退出目标模式', placeholder: '让智能体完成什么目标？' },
  plan: { label: '计划模式', icon: 'file-edit', dismiss: '退出计划模式', placeholder: '让智能体先规划什么？' },
  swarm: { label: '蜂群模式', icon: 'sparkles', dismiss: '关闭蜂群模式', placeholder: '描述需要多智能体并行协作的任务…' },
};

function renderWorkModeRow() {
  const row = $('workModeRow');
  const inp = $('input');
  const wm = S.workMode && WORK_MODE_META[S.workMode] ? S.workMode : null;
  if (inp) inp.placeholder = '......';
  if (!row) return;
  row.innerHTML = '';
  row.hidden = !wm;
  if (!wm) return;
  const info = WORK_MODE_META[wm];
  const pill = el('span', 'wm-pill');
  pill.dataset.workMode = wm;
  const ic = el('span', 'wm-icon');
  if (window.kimiIcon) ic.appendChild(window.kimiIcon(info.icon));
  pill.appendChild(ic);
  pill.appendChild(el('span', null, info.label));
  const x = el('button', 'wm-x');
  x.type = 'button';
  x.title = info.dismiss;
  x.setAttribute('aria-label', info.dismiss);
  if (window.kimiIcon) x.appendChild(window.kimiIcon('close'));
  else x.textContent = '×';
  x.addEventListener('click', (e) => {
    e.stopPropagation();
    if (wm === 'plan') togglePlanWorkMode(false);
    else setWorkMode(null);
  });
  pill.appendChild(x);
  row.appendChild(pill);

  if (wm === 'goal') {
    const extra = el('div', 'wm-goal-extra');
    const cInp = el('input', 'wm-goal-inp');
    cInp.placeholder = '完成标准（可选，如：测试全部通过）';
    cInp.value = S.goalDraft.criteria || '';
    cInp.addEventListener('input', () => { S.goalDraft.criteria = cInp.value; });
    extra.appendChild(cInp);

    const caps = [10, 30, 50, 100, 200, 500];
    const capBtn = el('button', 'wm-goal-cap', `上限 ${S.goalDraft.maxTurns || 100} 轮 ▾`);
    capBtn.type = 'button';
    capBtn.title = '连续自动推进轮次硬性封顶';
    capBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openPicker(capBtn, caps.map((n) => ({ value: n, label: `最多自动 ${n} 轮` })), S.goalDraft.maxTurns || 100, (v) => {
        S.goalDraft.maxTurns = Number(v) || 100;
        renderWorkModeRow();
      });
    });
    extra.appendChild(capBtn);
    extra.appendChild(el('span', 'wm-goal-warn', '自动推进持续耗额度'));
    row.appendChild(extra);
  }
}

const QB_MAIL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 7 8.5 6 8.5-6"/></svg>';
const QB_UP_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
const QB_DOWN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>';
const QB_GRIP_SVG = '<svg viewBox="0 0 16 16" fill="currentColor"><circle cx="5.5" cy="3.5" r="1.2"/><circle cx="10.5" cy="3.5" r="1.2"/><circle cx="5.5" cy="8" r="1.2"/><circle cx="10.5" cy="8" r="1.2"/><circle cx="5.5" cy="12.5" r="1.2"/><circle cx="10.5" cy="12.5" r="1.2"/></svg>';

function persistQueueOrder(nextQueue) {
  if (!S.sid || !Array.isArray(nextQueue)) return;
  api('/api/session/' + S.sid + '/queue', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'reorder', itemIds: nextQueue.map((x) => x.id) }),
  }).catch((e) => toast(e.message));
}

function renderQueueBar() {
  const bar = $('queueBar');
  if (!bar) return;
  bar.innerHTML = '';
  const q = Array.isArray(S.queue) ? S.queue : [];
  bar.hidden = !q.length;
  if (!q.length) return;

  const hd = el('div', 'qb-head');
  const ico = el('span', 'qb-mail-ico');
  ico.innerHTML = QB_MAIL_SVG;
  hd.appendChild(ico);
  const pausedNow = Boolean(!isSessionWorking() && (S.queuePaused || q.length > 0));
  hd.appendChild(el('span', null, pausedNow ? '队列已暂停 · ' : '队列 · '));
  hd.appendChild(el('span', 'qb-count-accent', `${q.length} 个任务等待发送`));
  const waitInfo = formatQueueWaitingText();
  if (waitInfo) {
    const wt = el('span', 'qb-wait-tag', waitInfo);
    wt.title = waitInfo;
    hd.appendChild(wt);
  }
  if (pausedNow) {
    const resumeBtn = el('button', 'qb-resume-link', '继续发送');
    resumeBtn.type = 'button';
    resumeBtn.addEventListener('click', () => {
      if (!S.sid) return;
      api('/api/session/' + S.sid + '/queue', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'flush' }),
      }).catch((e) => toast(e.message));
    });
    hd.appendChild(resumeBtn);
  }
  if (q.length > 1) {
    const clrBtn = el('button', 'qb-clear-link', '清空');
    clrBtn.type = 'button';
    clrBtn.addEventListener('click', () => {
      if (!S.sid) { S.queue = []; renderQueueBar(); return; }
      api('/api/session/' + S.sid + '/queue', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'clear' }),
      }).catch((e) => toast(e.message));
    });
    hd.appendChild(clrBtn);
  }
  bar.appendChild(hd);

  const list = el('div', 'qb-list');
  q.forEach((item, idx) => {
    const row = el('div', 'qb-row' + (item.pending ? ' is-pending' : ''));

    const sendNow = el('button', 'qb-send-now');
    sendNow.type = 'button';
    sendNow.disabled = Boolean(item.pending);
    sendNow.title = item.pending
      ? '正在加入排队…'
      : (S.busy ? '打断当前生成并立即发送此任务' : '立即发送此任务');
    sendNow.innerHTML = QB_UP_SVG;
    sendNow.addEventListener('click', () => {
      if (!S.sid || item.pending) return;
      api('/api/session/' + S.sid + '/queue', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'steer', itemId: item.id }),
      }).catch((e) => toast(e.message));
    });
    row.appendChild(sendNow);

    const pill = el('div', 'qb-pill' + (item.pending ? ' is-pending' : ''));
    const grip = el('span', 'qb-grip');
    grip.innerHTML = QB_GRIP_SVG;
    grip.title = q.length > 1 ? '按住拖动可调整发送顺序' : '等待发送';
    pill.appendChild(grip);

    if (q.length > 1) {
      grip.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        let curIdx = idx;
        let targetIdx = idx;
        pill.classList.add('is-dragging');
        const rows = () => [...list.querySelectorAll('.qb-row')];
        const onMove = (mv) => {
          const rList = rows();
          let nextTarget = curIdx;
          for (let i = 0; i < rList.length; i++) {
            const box = rList[i].getBoundingClientRect();
            const inRowY = mv.clientY >= box.top - 10 && mv.clientY <= box.bottom + 10;
            if (!inRowY) continue;
            const midX = box.left + box.width / 2;
            if ((i < curIdx && mv.clientX < midX) || (i > curIdx && mv.clientX > midX)) {
              nextTarget = i;
            }
          }
          rList.forEach((n, i) => n.querySelector('.qb-pill')?.classList.toggle('is-drag-target', i === nextTarget && i !== curIdx));
          targetIdx = nextTarget;
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          pill.classList.remove('is-dragging');
          rows().forEach((n) => n.querySelector('.qb-pill')?.classList.remove('is-drag-target'));
          if (targetIdx !== curIdx) {
            const nextQ = q.slice();
            const [moved] = nextQ.splice(curIdx, 1);
            nextQ.splice(targetIdx, 0, moved);
            S.queue = nextQ;
            renderQueueBar();
            persistQueueOrder(nextQ);
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });
    }

    const txt = item.text || (item.filesCount ? `[附带 ${item.filesCount} 个文件]` : '[图片]');
    const txtEl = el('span', 'qb-txt', txt);
    txtEl.title = txt;
    pill.appendChild(txtEl);

    const extraBadges = [];
    if (item.pending) extraBadges.push('加入中…');
    if (item.imagesCount) extraBadges.push(`${item.imagesCount}图`);
    if (item.filesCount && item.text) extraBadges.push(`${item.filesCount}文件`);
    if (extraBadges.length) pill.appendChild(el('span', 'qb-meta', extraBadges.join('·')));

    const recallBtn = el('button', 'qb-recall');
    recallBtn.type = 'button';
    recallBtn.disabled = Boolean(item.pending);
    recallBtn.title = item.pending ? '正在加入排队…' : '撤回到输入框重新编辑';
    recallBtn.innerHTML = QB_DOWN_SVG;
    recallBtn.addEventListener('click', async () => {
      const targetSid = S.sid;
      if (!targetSid || item.pending || recallBtn.disabled) return;
      const targetScope = `s:${targetSid}`;
      recallBtn.disabled = true;
      try {
        const r = await api('/api/session/' + targetSid + '/queue', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'recall', itemId: item.id }),
        });
        const picked = r.item || item;
        const recalledText = String(picked.text || '');
        const recalledImages = Array.isArray(picked.images)
          ? picked.images.filter((im) => im?.data && im?.mimeType).map((im, i) => ({
            id: nextAttId('att'),
            ordinal: i + 1,
            label: im.label || `图片 ${i + 1}`,
            name: im.name || `image-${i + 1}.png`,
            mimeType: im.mimeType,
            size: im.size || estBase64Bytes(im.data),
            data: im.data,
          }))
          : [];
        const recalledFiles = Array.isArray(picked.files) ? picked.files.map((f) => ({ ...f })) : [];
        const recalledQuote = (picked.quote && typeof picked.quote === 'object' && picked.quote.text)
          ? { text: String(picked.quote.text), sourceMsgId: String(picked.quote.sourceMsgId || '') }
          : null;

        if (S.sid !== targetSid) {
          // User switched away while recall was in flight: save into original session's draft instead of polluting current session
          let prevRec = null;
          try {
            const raw = localStorage.getItem(DRAFT_TXT_PREFIX + targetScope);
            if (raw) prevRec = JSON.parse(raw);
          } catch { /* ignore */ }
          const idbPrev = await idbGetDraft(targetScope).catch(() => null);
          const base = (prevRec && idbPrev)
            ? (Number(prevRec.updatedAt || 0) >= Number(idbPrev.updatedAt || 0) ? { ...idbPrev, ...prevRec } : idbPrev)
            : (prevRec || idbPrev || {});
          const prevText = String(base.text || '');
          const mergedText = prevText && recalledText ? `${prevText}\n${recalledText}` : (recalledText || prevText);
          const mergedImages = [...(Array.isArray(base.images) ? base.images : []), ...recalledImages];
          const mergedFiles = [...(Array.isArray(base.files) ? base.files : []), ...recalledFiles];
          writeDraftRecord(targetScope, {
            text: mergedText,
            images: mergedImages,
            files: mergedFiles,
            quote: base.quote || recalledQuote,
            workMode: base.workMode || null,
            updatedAt: Date.now(),
          });
          toast('已撤回并保存到原会话草稿');
          return;
        }

        if (Array.isArray(r.queue)) {
          const pendingLocal = (Array.isArray(S.queue) ? S.queue : []).filter((x) => x && x.pending);
          S.queue = [...r.queue, ...pendingLocal];
          renderQueueBar();
        }
        const inp = $('input');
        if (inp) {
          if (typeof isCurrentComposerHidden === 'function' && isCurrentComposerHidden() && typeof toggleComposerHidden === 'function') {
            toggleComposerHidden();
          }
          const existing = String(inp.value || '');
          const combinedText = existing && recalledText
            ? `${existing}\n${recalledText}`
            : (recalledText || existing);
          for (const im of recalledImages) {
            im.ordinal = S.pendingImages.length + 1;
            im.label = im.label || `图片 ${im.ordinal}`;
            S.pendingImages.push(im);
          }
          for (const f of recalledFiles) S.pendingFiles.push(f);
          if (recalledQuote && !S.pendingQuote) S.pendingQuote = recalledQuote;
          isRestoringDraft = true;
          try {
            renderQuoteDock();
            renderAttChips();
            inp.value = combinedText;
            syncEditorTrailingSentinel(inp);
            syncEditorHeightAndScroll(inp);
            syncSendReady();
          } finally {
            isRestoringDraft = false;
          }
          saveDraftNow(targetScope);
          inp.focus();
        }
      } catch (e) {
        recallBtn.disabled = false;
        toast(e.message);
      }
    });
    pill.appendChild(recallBtn);
    row.appendChild(pill);
    list.appendChild(row);
  });
  bar.appendChild(list);
  syncQueueCountdownTimer();
}

function openGoalReplaceModal(curGoal) {
  openWorkspaceFormDialog({
    title: '替换当前目标',
    nameValue: curGoal?.objective || '',
    showPath: false,
    confirmText: '替换并重启目标模式',
    onSave: async ({ name }) => {
      if (!name) { toast('请输入目标内容'); return false; }
      const crit = prompt('完成标准（可选，留空则沿用默认）', curGoal?.criteria || '') ?? (curGoal?.criteria || '');
      const r = await api('/api/session/' + S.sid + '/goal', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'replace', objective: name, criteria: crit }),
      });
      if (r.goal) { S.goal = r.goal; renderGoalBar(); }
    },
  });
}

function renderGoalBar() {
  const bar = $('goalBar');
  if (!bar) return;
  bar.innerHTML = '';
  const g = S.goal;
  bar.hidden = !g;
  if (!g) return;

  const statusText = {
    running: '进行中',
    paused: '已暂停',
    stuck: '卡住',
    completed: '已完成',
    cancelled: '已取消',
  }[g.status] || g.status;

  bar.appendChild(el('span', 'gb-badge ' + (g.status || 'paused'), `目标模式 · ${statusText}`));

  const main = el('div', 'gb-main');
  main.appendChild(el('div', 'gb-obj', g.objective || '自动目标'));
  const subParts = [];
  if (g.criteria) subParts.push(`标准：${g.criteria}`);
  if (g.conclusion) subParts.push(`结论：${g.conclusion}`);
  else if (g.lastReason) subParts.push(g.lastReason);
  if (subParts.length) main.appendChild(el('div', 'gb-sub', subParts.join(' · ')));
  bar.appendChild(main);

  const tokStr = g.tokens > 0 ? ` · ${fmtCount(g.tokens)} tok` : '';
  bar.appendChild(el('span', 'gb-stats', `第 ${g.turns || 0}/${g.maxTurns || 100} 轮${tokStr}`));

  const acts = el('div', 'gb-acts');
  const postGoal = (action) => {
    if (action === 'pause' || action === 'cancel') {
      markLocalTurnStopped(action === 'pause' ? 'pause' : 'user');
    } else if (action === 'resume') {
      S.userStoppedAt = 0;
      S.userStoppedSid = null;
      S.userStoppedMode = null;
    }
    return api('/api/session/' + S.sid + '/goal', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    }).then((r) => {
      S.goal = r.goal ?? null;
      renderGoalBar();
    }).catch((e) => toast(e.message));
  };

  if (g.status === 'running') {
    const pBtn = el('button', 'sval-sm', '暂停'); pBtn.type = 'button';
    pBtn.addEventListener('click', () => postGoal('pause'));
    const cBtn = el('button', 'sval-sm danger', '取消'); cBtn.type = 'button';
    cBtn.addEventListener('click', () => postGoal('cancel'));
    acts.appendChild(pBtn);
    acts.appendChild(cBtn);
  } else if (g.status === 'paused' || g.status === 'stuck') {
    const rBtn = el('button', 'sval-sm primary', '继续'); rBtn.type = 'button';
    rBtn.addEventListener('click', () => postGoal('resume'));
    const repBtn = el('button', 'sval-sm', '替换'); repBtn.type = 'button';
    repBtn.addEventListener('click', () => openGoalReplaceModal(g));
    const cBtn = el('button', 'sval-sm danger', '取消'); cBtn.type = 'button';
    cBtn.addEventListener('click', () => postGoal('cancel'));
    acts.appendChild(rBtn);
    acts.appendChild(repBtn);
    acts.appendChild(cBtn);
  } else {
    const dBtn = el('button', 'sval-sm', '收起'); dBtn.type = 'button';
    dBtn.addEventListener('click', () => postGoal('dismiss'));
    acts.appendChild(dBtn);
  }
  bar.appendChild(acts);
}

function setWorkMode(mode) {
  const next = S.workMode === mode ? null : mode;
  if (S.modeId === 'plan' && next !== 'plan') {
    togglePlanWorkMode(false);
  }
  S.workMode = next;
  renderWorkModeRow();
  scheduleSaveDraft();
  $('input')?.focus();
}

function togglePlanWorkMode(forceOn) {
  const wantOn = typeof forceOn === 'boolean' ? forceOn : (S.workMode !== 'plan' && S.modeId !== 'plan');
  if (wantOn) {
    if (S.modeId && modeKeyNorm(S.modeId) !== 'plan') S._prePlanModeId = S.modeId;
    S.workMode = 'plan';
    const planMode = S.modes.find((x) => x.id === 'plan' || /plan/i.test(x.id));
    const nextId = planMode ? planMode.id : 'plan';
    S.modeId = nextId;
    DEF.modeId = nextId;
    saveDEF();
    paintMode();
    if (S.sid) {
      api('/api/session/' + S.sid + '/mode', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modeId: nextId }),
      }).catch(() => {});
    }
  } else {
    if (S.workMode === 'plan') S.workMode = null;
    if (S.modeId === 'plan') {
      const prevMode = S._prePlanModeId && S.modes.find((x) => x.id === S._prePlanModeId && modeKeyNorm(x.id) !== 'plan');
      const defMode = prevMode || S.modes.find((x) => x.id === 'default' || x.id === 'auto') || S.modes.find((x) => modeKeyNorm(x.id) !== 'plan');
      const nextId = defMode ? defMode.id : 'default';
      S.modeId = nextId;
      DEF.modeId = nextId;
      saveDEF();
      paintMode();
      if (S.sid) {
        api('/api/session/' + S.sid + '/mode', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ modeId: nextId }),
        }).catch(() => {});
      }
    }
  }
  renderWorkModeRow();
  $('input')?.focus();
}

let liveStatusEl = null;
let liveStatusState = { phase: 'preparing', startedAt: 0, detail: '' };
let stepsHideTimer = null;
let queueCountdownTimer = null;

function fmtTimerCountdown(deadlineAt) {
  const leftSec = Math.max(0, Math.ceil((Number(deadlineAt) - Date.now()) / 1000));
  const h = Math.floor(leftSec / 3600);
  const m = Math.floor((leftSec % 3600) / 60);
  const s = leftSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatQueueWaitingText() {
  const wo = S.waitingOn || {};
  const parts = [];
  const subCnt = Number(wo.runningSubagents || 0);
  if (subCnt > 0) {
    const names = Array.isArray(wo.subagentTitles) && wo.subagentTitles.length
      ? `(${wo.subagentTitles.slice(0, 2).join('、')}${subCnt > 2 ? '…' : ''})`
      : '';
    parts.push(`${subCnt} 个子代理${names}`);
  }
  const tasks = Array.isArray(wo.bgTasks) ? wo.bgTasks : [];
  for (const t of tasks.slice(0, 2)) {
    if (t.kind === 'timer' && t.deadlineAt) {
      parts.push(`定时「${t.title}」剩余 ${fmtTimerCountdown(t.deadlineAt)}`);
    } else {
      parts.push(`后台「${t.title}」`);
    }
  }
  if (!parts.length) return '';
  return `等待 ${parts.join(' · ')} 后自动发送`;
}

function syncQueueCountdownTimer() {
  const tasks = S.waitingOn?.bgTasks || [];
  const hasTimer = Boolean((S.queue || []).length && tasks.some((t) => t.kind === 'timer' && t.deadlineAt > Date.now()));
  if (hasTimer && !queueCountdownTimer) {
    queueCountdownTimer = setInterval(() => {
      if (!(S.queue || []).length) {
        clearInterval(queueCountdownTimer);
        queueCountdownTimer = null;
        return;
      }
      renderQueueBar();
    }, 1000);
  } else if (!hasTimer && queueCountdownTimer) {
    clearInterval(queueCountdownTimer);
    queueCountdownTimer = null;
  }
}

function renderStepsDock() {
  renderSessionRefDock();
  const dock = $('stepsDock');
  if (!dock) return;
  if (stepsHideTimer) { clearTimeout(stepsHideTimer); stepsHideTimer = null; }
  const stepsEnabled = typeof getComposerBarFieldEnabled === 'function' ? getComposerBarFieldEnabled('steps') : true;
  const steps = Array.isArray(S.steps) ? S.steps : [];
  if (!stepsEnabled || !steps.length) {
    if (!stepsEnabled) S.stepsExpanded = false;
    dock.hidden = true;
    dock.classList.remove('open');
    dock.innerHTML = '';
    if (typeof syncStatusPillsBarVisibility === 'function') syncStatusPillsBarVisibility();
    return;
  }
  const doneCnt = steps.filter((x) => x.status === 'done').length;
  const skipCnt = steps.filter((x) => x.status === 'skipped').length;
  const failCnt = steps.filter((x) => x.status === 'failed').length;
  const activeCnt = steps.filter((x) => x.status === 'in_progress' || x.status === 'pending').length;
  const allDone = activeCnt === 0 && steps.length > 0;

  dock.innerHTML = '';
  dock.hidden = false;
  dock.classList.toggle('open', Boolean(S.stepsExpanded));
  if (typeof syncStatusPillsBarVisibility === 'function') syncStatusPillsBarVisibility();

  const hd = el('button', 'steps-head');
  hd.type = 'button';
  hd.title = `当前进度 ${doneCnt}/${steps.length}，点击查看执行步骤`;
  hd.setAttribute('aria-label', hd.title);
  hd.setAttribute('aria-expanded', S.stepsExpanded ? 'true' : 'false');
  hd.setAttribute('aria-controls', 'stepsList');
  hd.appendChild(el('span', 'steps-title', '进度'));
  hd.appendChild(el('span', 'steps-progress', `${doneCnt}/${steps.length}`));
  const badges = el('span', 'steps-badges');
  if (skipCnt > 0) badges.appendChild(el('span', 'steps-pill', `跳过 ${skipCnt}`));
  if (failCnt > 0) badges.appendChild(el('span', 'steps-pill err', `失败 ${failCnt}`));
  if (badges.childNodes.length) hd.appendChild(badges);
  const chev = el('span', 'steps-chev');
  if (window.kimiIcon) chev.appendChild(window.kimiIcon('chevron-right'));
  else chev.textContent = '›';
  hd.appendChild(chev);
  hd.addEventListener('click', (e) => {
    e.stopPropagation();
    S.stepsExpanded = !S.stepsExpanded;
    if (S.stepsExpanded) {
      closeUsagePopover();
      if (S.bgAgentsPopOpen) {
        S.bgAgentsPopOpen = false;
        $('bgAgentsBtn')?.setAttribute('aria-expanded', 'false');
        renderBgAgentsBar();
      }
    }
    dock.classList.toggle('open', S.stepsExpanded);
    hd.setAttribute('aria-expanded', S.stepsExpanded ? 'true' : 'false');
    if (S.stepsExpanded && typeof syncBarPopoversGeometry === 'function') {
      syncBarPopoversGeometry();
      requestAnimationFrame(() => syncBarPopoversGeometry());
    }
  });
  dock.appendChild(hd);

  const list = el('div', 'steps-list');
  list.id = 'stepsList';
  const ICO_MAP = { done: '✓', in_progress: '●', pending: '○', skipped: '⊘', failed: '✕' };
  for (const st of steps) {
    const row = el('div', 'step-row');
    row.dataset.s = st.status || 'pending';
    row.appendChild(el('span', 'step-ico', ICO_MAP[st.status] || '○'));
    row.appendChild(el('span', null, st.title || ''));
    list.appendChild(row);
  }
  dock.appendChild(list);
  if (S.stepsExpanded && typeof syncBarPopoversGeometry === 'function') {
    syncBarPopoversGeometry();
    requestAnimationFrame(() => syncBarPopoversGeometry());
  }

  if (allDone && !S.busy) {
    stepsHideTimer = setTimeout(() => {
      if (Array.isArray(S.steps) && S.steps.every((x) => x.status !== 'pending' && x.status !== 'in_progress') && !S.busy) {
        dock.hidden = true;
        if (typeof syncStatusPillsBarVisibility === 'function') syncStatusPillsBarVisibility();
      }
    }, 3800);
  }
}

function appendToThreadHost(node) {
  const host = threadHost();
  if (!host || !node) return;
  if (!S._replayHost && host === $('thread') && liveStatusEl && liveStatusEl.parentElement === host) {
    host.insertBefore(node, liveStatusEl);
  } else {
    host.appendChild(node);
  }
}

function keepLiveStatusAtBottom() {
  if (!liveStatusEl) return;
  const thread = $('thread');
  if (!thread) return;
  if (liveStatusEl.parentElement !== thread || thread.lastElementChild !== liveStatusEl) {
    thread.appendChild(liveStatusEl);
  }
}

function createLiveStatusEl(idle) {
  const box = el('div', 'working-indicator' + (idle ? ' idle' : ''));
  box.id = 'liveTurnStatus';
  const face = el('div', 'wi-face');
  face.setAttribute('aria-hidden', 'true');
  const eyes = el('div', 'wi-eyes');
  eyes.appendChild(el('span', 'wi-eye'));
  eyes.appendChild(el('span', 'wi-eye'));
  face.appendChild(eyes);
  box.appendChild(face);
  box.appendChild(el('span', 'working-indicator-label', idle ? '' : '工作中…'));
  return box;
}

function formatLiveStatusText() {
  // 任务进行中固定显示，不随阶段与秒数变化
  return '工作中…';
}

function setLiveStatusPhase(phase, detail, startedAt) {
  if (!liveStatusEl) startLiveStatus(phase);
  const nextPhase = phase || 'waiting';
  const nextDetail = detail !== undefined ? String(detail || '') : '';
  const changed = liveStatusState.phase !== nextPhase || liveStatusState.detail !== nextDetail;
  liveStatusState.phase = nextPhase;
  liveStatusState.detail = nextDetail;
  if (startedAt && Number(startedAt) > 0) liveStatusState.startedAt = Number(startedAt);
  else if (changed || !liveStatusState.startedAt) liveStatusState.startedAt = Date.now();
  if (liveStatusEl) {
    liveStatusEl.classList.remove('idle');
    liveStatusEl.classList.toggle('retrying', liveStatusState.phase === 'retrying');
  }
  const lbl = liveStatusEl?.querySelector('.working-indicator-label');
  if (lbl) {
    const nextText = formatLiveStatusText();
    if (lbl.textContent !== nextText) lbl.textContent = nextText;
  }
  keepLiveStatusAtBottom();
}

function clearLiveStatus() {
  if (liveStatusEl) {
    liveStatusEl.remove();
    liveStatusEl = null;
  }
}

function finishLiveStatusIdle() {
  const thread = $('thread');
  if (!thread || !thread.children.length) {
    clearLiveStatus();
    return;
  }
  if (!liveStatusEl || !liveStatusEl.isConnected) {
    liveStatusEl = createLiveStatusEl(true);
    thread.appendChild(liveStatusEl);
  }
  liveStatusEl.classList.remove('retrying');
  liveStatusEl.classList.add('idle');
  const lbl = liveStatusEl.querySelector('.working-indicator-label');
  if (lbl) lbl.textContent = '';
  keepLiveStatusAtBottom();
}

function startLiveStatus(initialPhase) {
  if (liveStatusEl && liveStatusEl.isConnected) {
    liveStatusEl.classList.remove('idle');
    setLiveStatusPhase(initialPhase || liveStatusState.phase);
    return;
  }
  liveStatusState = {
    phase: initialPhase || 'waiting',
    startedAt: Date.now(),
    detail: '',
  };
  const box = createLiveStatusEl(false);
  $('thread').appendChild(box);
  liveStatusEl = box;
  setLiveStatusPhase(liveStatusState.phase, '', liveStatusState.startedAt);
  scrollBottom(true);
}

function restoreFailedDraft(scopeKey, snap, errMsg) {
  const { textRaw, images, files, quote, workMode } = snap;
  writeDraftRecord(scopeKey, {
    text: textRaw,
    images,
    files,
    quote,
    workMode,
    updatedAt: Date.now(),
  });
  const inp = $('input');
  const canRestoreIntoEditor = Boolean(
    inp
    && currentDraftScope() === scopeKey
    && !inp.value
    && !S.pendingImages.length
    && !S.pendingFiles.length
    && !S.pendingQuote
  );
  if (canRestoreIntoEditor) {
    isRestoringDraft = true;
    try {
      S.pendingImages = images;
      S.pendingFiles = files;
      S.pendingQuote = quote;
      if (workMode && S.workMode !== workMode) {
        S.workMode = workMode;
        renderWorkModeRow();
      }
      renderQuoteDock();
      renderAttChips();
      inp.value = textRaw;
      syncEditorTrailingSentinel(inp);
      syncEditorHeightAndScroll(inp);
      syncSendReady();
    } finally {
      isRestoringDraft = false;
    }
    setStatus(errMsg, true);
  } else {
    setStatus(`发送失败，原消息已保留在草稿箱：${errMsg}`, true);
  }
}

function finalizeSentDraftScope(scopeKey) {
  inFlightSendScopes.delete(scopeKey);
  const inp = $('input');
  const hasNewDraftInSameScope = currentDraftScope() === scopeKey && Boolean(
    (inp?.value || '').trim() || S.pendingImages.length || S.pendingFiles.length || S.pendingQuote
  );
  if (!hasNewDraftInSameScope) clearDraftScope(scopeKey);
}

async function send(deliveryMode = 'normal') {
  if (S._sending) return;
  const input = $('input');
  if (S.pendingFiles.some((f) => f && f.uploading)) {
    toast('附件正在上传，请稍候片刻再发送…');
    return;
  }
  if (docPreviewDirtyKeys.size || docPreviewSaveTimers.size) flushDocPreviewSaves();
  await docPreviewSaveChain.catch(() => {});
  const textRaw = input.value.trim();
  const pendingQuote = S.pendingQuote ? { ...S.pendingQuote } : null;
  const text = pendingQuote
    ? (`> ${pendingQuote.text.replace(/\r?\n/g, '\n> ')}${textRaw ? `\n\n${textRaw}` : ''}`)
    : textRaw;
  const images = S.pendingImages.slice();
  const files = S.pendingFiles.slice();
  if (!text && !images.length && !files.length) return;
  hideSlash();
  playUiSound('send');

  if (!isSessionWorking() && !images.length && !files.length && !pendingQuote && await runBuiltinSlash(textRaw)) {
    const sc = currentDraftScope();
    input.value = '';
    input.style.height = 'auto';
    clearDraftScope(sc);
    syncSendReady();
    return;
  }

  let effectiveText = text;
  const inlineSlashMatch = textRaw.trim().match(/^\/(swarm|plan)\s+([\s\S]+)$/i);
  if (inlineSlashMatch) {
    const modeCmd = inlineSlashMatch[1].toLowerCase();
    const bodyTxt = inlineSlashMatch[2].trim();
    if (modeCmd === 'plan') togglePlanWorkMode(true);
    else if (modeCmd === 'swarm' && S.workMode !== 'swarm') setWorkMode('swarm');
    effectiveText = bodyTxt;
  }

  const wm = S.workMode || (S.modeId === 'plan' ? 'plan' : null);
  const directiveMap = {
    plan: '[计划模式：请先进行只读调研，给出详细实施方案并调用 exit_plan_mode 提交审批，未获批准前不要修改代码或执行写入命令]',
    swarm: '/swarm\n[蜂群模式：用户已显式开启多智能体蜂群协作。请优先调用原生 swarm 工具（先 title 再 add 按任务分片并行执行，status/send_message 汇总后 kill 清理）；若需指定跨渠道第三方模型或当前无原生 swarm 工具，请用 swarm / subagent_run 工具并行协作并汇总验证]',
  };
  const modelDirective = wm && directiveMap[wm] ? directiveMap[wm] : '';

  const sentScopeKey = currentDraftScope();
  const draftSnap = { textRaw, images, files, quote: pendingQuote, workMode: wm };
  writeDraftRecord(sentScopeKey, { ...draftSnap, updatedAt: Date.now() });
  inFlightSendScopes.add(sentScopeKey);
  S._sending = true;

  // 输出中或后台子代理运行中发送：默认排队（queue），若设置开启立即插入或显式指定 steer 则打断当前轮立即发送
  if (isSessionWorking() && S.sid) {
    const mode = (deliveryMode === 'steer' || (deliveryMode === 'normal' && UI.steerOnSend)) ? 'steer' : 'queue';
    const targetSid = S.sid;
    const tempQueueId = mode === 'queue' ? ('pending-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)) : '';
    input.value = '';
    input.style.height = 'auto';
    S.pendingImages = [];
    S.pendingFiles = [];
    S.pendingQuote = null;
    renderQuoteDock();
    renderAttChips();
    renderSessionRefDock();
    syncSendReady();
    if (tempQueueId) {
      S.queue = [...(Array.isArray(S.queue) ? S.queue : []), {
        id: tempQueueId,
        text: effectiveText,
        imagesCount: images.length,
        filesCount: files.length,
        queuedAt: Date.now(),
        pending: true,
      }];
      renderQueueBar();
    }
    try {
      const ep = mode === 'steer' ? '/steer' : '/queue';
      const r = await api('/api/session/' + targetSid + ep, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: effectiveText, images, files, modelDirective, quote: pendingQuote }),
      });
      finalizeSentDraftScope(sentScopeKey);
      if (S.sid === targetSid) {
        if (tempQueueId) {
          S.queue = (Array.isArray(S.queue) ? S.queue : []).filter((x) => x && x.id !== tempQueueId);
        }
        if (Array.isArray(r.queue)) {
          const otherPending = (Array.isArray(S.queue) ? S.queue : []).filter((x) => x && x.pending);
          S.queue = [...r.queue, ...otherPending];
          renderQueueBar();
        } else if (tempQueueId) {
          renderQueueBar();
        }
        if (r.launched) {
          // Server wasn't busy anymore and immediately started the turn — ensure user bubble & working state show even if SSE lagged
          const uEv = r.userEvent || {
            t: 'user',
            msgId: r.itemId || '',
            text: text || (files.length ? `[附带 ${files.length} 个文件]` : '[图片]'),
            rawText: text,
            ts: Date.now(),
            images: images.map((im, idx) => ({
              id: im.id,
              ordinal: im.ordinal || (idx + 1),
              label: im.label || `图片 ${idx + 1}`,
              name: im.name || `image-${idx + 1}.png`,
              mimeType: im.mimeType || 'image/png',
              size: im.size || estBase64Bytes(im.data),
              src: `data:${im.mimeType};base64,${im.data}`,
            })),
            files,
          };
          onEvent(uEv, false);
          refreshSessions().catch(() => {});
        }
      }
      if (mode === 'steer') toast('已打断当前输出，正在立即重发');
    } catch (err) {
      if (S.sid === targetSid && tempQueueId) {
        S.queue = (Array.isArray(S.queue) ? S.queue : []).filter((x) => x && x.id !== tempQueueId);
        renderQueueBar();
      }
      inFlightSendScopes.delete(sentScopeKey);
      restoreFailedDraft(sentScopeKey, draftSnap, err.message);
    } finally {
      S._sending = false;
    }
    return;
  }

  const goalConfig = wm === 'goal'
    ? {
      enabled: true,
      objective: effectiveText || '完成当前目标任务',
      criteria: (S.goalDraft.criteria || '').trim(),
      maxTurns: Number(S.goalDraft.maxTurns || 100) || 100,
    }
    : null;
  if (wm === 'goal') {
    S.workMode = null;
    renderWorkModeRow();
  }

  // 零延迟乐观上屏：立刻展示用户气泡并清空输入框，不让用户等后端建会才看到反应
  const wasEmptyStage = Boolean($('chatCol')?.classList.contains('is-empty'));
  const beforeCompTop = wasEmptyStage && $('composer') ? $('composer').getBoundingClientRect().top : 0;
  const displayText = effectiveText;
  const optimisticImages = images.map((im, idx) => ({
    id: im.id,
    ordinal: im.ordinal || (idx + 1),
    label: im.label || `图片 ${idx + 1}`,
    name: im.name || `image-${idx + 1}.png`,
    mimeType: im.mimeType || 'image/png',
    size: im.size || estBase64Bytes(im.data),
    src: `data:${im.mimeType};base64,${im.data}`,
  }));
  const optimisticFiles = files.map((f) => ({
    id: f.id,
    name: f.name,
    size: f.size,
    mimeType: f.mimeType,
    kind: f.kind,
    savedPath: f.savedPath,
    sourcePath: f.sourcePath,
    url: f.url,
    ...(!f.url && f.content ? { content: String(f.content).slice(0, 200000) } : {}),
    archiveTotal: f.archiveTotal,
  }));
  const turnNode = makeUserTurn(displayText, Date.now(), text, { pending: true, quote: pendingQuote, images: optimisticImages, files: optimisticFiles });
  $('thread').appendChild(turnNode);
  showThread(true, { willFall: wasEmptyStage });
  if (wasEmptyStage && $('composer')) {
    const afterCompTop = $('composer').getBoundingClientRect().top;
    triggerMascotFall(beforeCompTop - afterCompTop);
  }
  updateTurnOutline();
  input.value = '';
  input.style.height = 'auto';
  S.pendingImages = [];
  S.pendingFiles = [];
  S.pendingQuote = null;
  renderQuoteDock();
  S.browserActiveInTurn = false;
  S.browserAutoOpenSuppressedInTurn = false;
  renderAttChips();
  renderSessionRefDock();
  setBusy(true);
  setStatus(S.sid ? '运行中…' : '正在创建会话…');
  startLiveStatus();
  S.tSend = performance.now();
  S.tPromptSent = 0;
  S.firstAt = 0;
  S.doneAt = 0;
  S.doneUsage = null;
  S.ai = null;
  S.lastAiEl = null;
  cancelActiveThoughtTimer();
  S.thought = null;
  beginLiveTurnMetric();
  scrollBottom(true);

  if (!S.sid) {
    try { await createBackendSession(S.draftCwd, true); } catch (err) {
      inFlightSendScopes.delete(sentScopeKey);
      S._sending = false;
      clearLiveStatus();
      clearMascotFall();
      turnNode.remove();
      if ($('thread').children.length === 0) showThread(false);
      updateTurnOutline();
      clearLiveTurnMetric();
      setBusy(false);
      renderStatsLine();
      restoreFailedDraft(sentScopeKey, draftSnap, err.message);
      return;
    }
    S.tSend = performance.now();
  }
  const targetSid = S.sid;
  const activeScopeKey = targetSid ? `s:${targetSid}` : sentScopeKey;
  if (activeScopeKey !== sentScopeKey) {
    inFlightSendScopes.add(activeScopeKey);
  }
  setStatus('运行中…');
  S.tPromptSent = performance.now();
  if (S.liveTurnMetric && S.liveTurnMetric.ttftMs == null) {
    S.liveTurnMetric.startedAt = S.tPromptSent;
  }
  try {
    const r = await api('/api/session/' + targetSid + '/prompt', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, images, files, modelDirective, goalConfig, quote: pendingQuote, autoQueueIfBusy: true }),
    });
    finalizeSentDraftScope(sentScopeKey);
    if (activeScopeKey !== sentScopeKey) finalizeSentDraftScope(activeScopeKey);
    if (S.sid === targetSid) {
      if (r.queued) {
        // Backend was still busy (frontend state was stale) — cleanly convert optimistic bubble into queue item without losing prompt
        turnNode.remove();
        updateTurnOutline();
        S.queue = Array.isArray(r.queue) ? r.queue : S.queue;
        renderQueueBar();
        setBusy(true);
        startLiveStatus('waiting');
        toast('当前任务仍在运行，已自动加入排队');
        syncActiveSessionSnapshot(targetSid).catch(() => {});
        return;
      }
      if (r.goal) {
        S.goal = r.goal;
        renderGoalBar();
      }
    }
    refreshSessions().catch(() => {});
  } catch (err) {
    // Never swallow the prompt or falsely clear backend busy state on request failure
    inFlightSendScopes.delete(sentScopeKey);
    inFlightSendScopes.delete(activeScopeKey);
    if (sentScopeKey !== activeScopeKey) clearDraftScope(sentScopeKey);
    if (turnNode.isConnected) {
      turnNode.remove();
      if ($('thread').children.length === 0) showThread(false);
      updateTurnOutline();
    }
    restoreFailedDraft(activeScopeKey, draftSnap, err.message);
    if (/已退出反重力 CLI 账号/.test(String(err?.message || '')) && typeof startAgyCliLoginFlow === 'function') {
      startAgyCliLoginFlow();
    }
    if (S.sid) syncActiveSessionSnapshot(S.sid).catch(() => {});
    else setBusy(false);
  } finally {
    S._sending = false;
  }
}

/* ── slash commands & @ mention autocomplete ── */
const BUILTIN_SLASH = [
  { name: 'compact', description: '压缩早期上下文并保留摘要', action: true },
  { name: 'model', description: '打开模型切换列表', action: true },
  { name: 'new', description: '新建会话', action: true },
  { name: 'plan', description: '开启/退出计划模式', action: true },
  { name: 'goal', description: '开启目标模式（持续自动推进）', action: true },
  { name: 'swarm', description: '开启蜂群模式（多智能体协作）', action: true },
  { name: 'files', description: '在右侧面板浏览工作区文件', action: true },
  { name: 'browser', description: '打开右侧内置浏览器预览', action: true },
  { name: 'settings', description: '打开设置中心', action: true },
];

async function runBuiltinSlash(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed.startsWith('/') || /[\r\n]/.test(trimmed)) return false;
  const rest = trimmed.replace(/^\/+/, '');
  if (!rest || /\s/.test(rest)) return false;
  const cmd = rest.toLowerCase();
  if (cmd === 'compact') {
    if (!S.sid) { toast('请先发送消息建立会话后再压缩上下文'); return true; }
    try {
      const r = await api('/api/session/' + S.sid + '/compact', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      toast(r.compacted ? '已手动压缩早期上下文' : (r.message || '当前上下文较短，无需压缩'));
    } catch (err) { toast('压缩失败：' + err.message); }
    return true;
  }
  if (cmd === 'model') { openModelSwitchModal(); return true; }
  if (cmd === 'new') { newSession().catch((e) => setStatus(e.message, true)); return true; }
  if (cmd === 'plan') { togglePlanWorkMode(); return true; }
  if (cmd === 'goal') { setWorkMode('goal'); return true; }
  if (cmd === 'swarm') { setWorkMode('swarm'); return true; }
  if (cmd === 'files' || cmd === 'browser') { openRightPanel(cmd); return true; }
  if (cmd === 'settings') { openSettings(); return true; }
  return false;
}

function cmdName(c) { return c.name || c.command || c.id || String(c); }

function showSlash(query) {
  const box = $('slash');
  cancelAnimatedClose(box);
  const q = query.toLowerCase();
  const seen = new Set();
  const merged = [];
  for (const c of [...BUILTIN_SLASH, ...(S.commands || [])]) {
    const nm = cmdName(c);
    if (!nm || seen.has(nm.toLowerCase())) continue;
    seen.add(nm.toLowerCase());
    merged.push(c);
  }
  S.slashMode = 'slash';
  S.slashItems = merged.filter((c) => cmdName(c).toLowerCase().includes(q) || String(c.description || '').toLowerCase().includes(q)).slice(0, 12);
  if (!S.slashItems.length) { hideSlash(); return; }
  S.slashIndex = 0;
  box.innerHTML = '';
  S.slashItems.forEach((c, i) => {
    const b = el('button', 'cmd' + (i === 0 ? ' on' : ''));
    b.appendChild(el('span', null, '/' + cmdName(c)));
    if (c.description) b.appendChild(el('span', 'cd', String(c.description).slice(0, 60)));
    b.addEventListener('mousedown', (e) => { e.preventDefault(); pickSlash(i); });
    box.appendChild(b);
  });
  box.hidden = false;
}

const atCache = { cwd: '', at: 0, entries: [], skillsAt: 0, skillsCwd: '', skills: [], pending: 0, menuSeq: 0 };
async function showAtMenu(query, startIdx, endIdx) {
  const q = String(query || '').toLowerCase();
  const cwd = activeWorkspaceCwd() || '';
  const now = Date.now();
  const menuSeq = ++atCache.menuSeq;
  S.slashMode = 'at';
  S.atRange = { start: startIdx, end: endIdx };
  if (cwd && (atCache.cwd !== cwd || now - atCache.at > 8000)) {
    atCache.cwd = cwd;
    atCache.at = now;
    atCache.pending += 1;
    api('/api/fs/list?sub=&cwd=' + encodeURIComponent(cwd))
      .then((r) => {
        if (atCache.cwd === cwd) atCache.entries = r.entries || [];
      })
      .catch(() => {})
      .finally(() => {
        atCache.pending = Math.max(0, atCache.pending - 1);
        if (S.slashMode === 'at' && menuSeq === atCache.menuSeq) renderAtList();
      });
  }
  if (now - atCache.skillsAt > 20000 || atCache.skillsCwd !== cwd) {
    atCache.skillsAt = now;
    atCache.skillsCwd = cwd;
    atCache.pending += 1;
    api('/api/skills?cwd=' + encodeURIComponent(cwd))
      .then((r) => {
        if (atCache.skillsCwd === cwd) atCache.skills = (r.skills || []).filter((sk) => sk.enabled !== false);
      })
      .catch(() => {})
      .finally(() => {
        atCache.pending = Math.max(0, atCache.pending - 1);
        if (S.slashMode === 'at' && menuSeq === atCache.menuSeq) renderAtList();
      });
  }
  const renderAtList = () => {
    if (S.slashMode !== 'at' || menuSeq !== atCache.menuSeq) return;
    const box = $('slash');
    const cands = [];
    for (const im of S.pendingImages) {
      const lbl = im.label || `图片 ${im.ordinal || 1}`;
      cands.push({
        insert: lbl,
        label: `@${lbl}`,
        desc: `${im.name || 'image.png'}${im.size ? ` · ${fmtFileBytes(im.size)}` : ''} · 已附加图片`,
        attImage: im,
      });
    }
    for (const f of S.pendingFiles) {
      cands.push({ insert: f.name, label: '@' + f.name, desc: '已附加文件', attFile: f });
    }
    for (const ent of atCache.entries) {
      cands.push({ insert: ent.rel || ent.name, label: (ent.dir ? '📁 ' : '📄 ') + ent.name, desc: ent.dir ? '项目目录' : '项目文件' });
    }
    for (const sk of atCache.skills) {
      cands.push({ insert: sk.name, label: '@' + sk.name, desc: sk.description ? String(sk.description).slice(0, 48) : '技能' });
    }
    S.slashItems = cands.filter((c) => c.insert.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q)).slice(0, 12);
    if (!S.slashItems.length && atCache.pending > 0) {
      box.innerHTML = '';
      box.appendChild(el('div', 'cmd at-loading', '正在加载文件与技能…'));
      box.hidden = false;
      return;
    }
    if (!S.slashItems.length) { hideSlash(); return; }
    S.slashIndex = 0;
    box.innerHTML = '';
    S.slashItems.forEach((c, i) => {
      const b = el('button', 'cmd' + (i === 0 ? ' on' : ''));
      b.appendChild(el('span', null, c.label));
      if (c.desc) b.appendChild(el('span', 'cd', c.desc));
      b.addEventListener('mousedown', (e) => { e.preventDefault(); pickSlash(i); });
      box.appendChild(b);
    });
    box.hidden = false;
  };
  renderAtList();
}

function hideSlash() {
  animateOutAndHide($('slash'), 140);
  S.slashItems = [];
  S.slashMode = null;
  S.atRange = null;
  atCache.menuSeq += 1;
}

function pickSlash(i) {
  const c = S.slashItems[i];
  if (!c) return;
  const input = $('input');
  if (S.slashMode === 'at' && S.atRange) {
    const a = resolveEditorCharOffset(input, S.atRange.start);
    const b = resolveEditorCharOffset(input, S.atRange.end);
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    hideSlash();
    if (c.attImage) {
      const im = c.attImage;
      const pill = makeAttachmentPill({
        ...im,
        src: `data:${im.mimeType};base64,${im.data}`,
      }, { kind: 'image', state: '待发送' });
      insertNodesInEditor([pill, document.createTextNode(' ')], range);
    } else if (c.attFile) {
      const f = c.attFile;
      const pill = makeAttachmentPill({ id: f.id, label: f.name, name: f.name, size: f.size }, { kind: 'file', state: '待发送' });
      insertNodesInEditor([pill, document.createTextNode(' ')], range);
    } else {
      insertNodesInEditor([document.createTextNode('@' + c.insert + ' ')], range);
    }
    syncSendReady();
    return;
  }
  hideSlash();
  if (c.action) {
    input.value = '';
    input.style.height = 'auto';
    syncSendReady();
    runBuiltinSlash(cmdName(c));
    return;
  }
  input.value = '/' + cmdName(c) + ' ';
  input.focus();
  syncSendReady();
}

function moveSlash(delta) {
  if (!S.slashItems.length) return;
  S.slashIndex = (S.slashIndex + delta + S.slashItems.length) % S.slashItems.length;
  const nodes = $('slash').querySelectorAll('.cmd');
  nodes.forEach((n, i) => {
    n.classList.toggle('on', i === S.slashIndex);
    if (i === S.slashIndex) n.scrollIntoView({ block: 'nearest' });
  });
}

