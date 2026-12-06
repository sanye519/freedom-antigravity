'use strict';

/* ── Complete Document & Spreadsheet Preview & Inline Editor (#docPreviewModal) ── */
let docPreviewReqSeq = 0;
let docPreviewModalBound = false;
let docPreviewSaveChain = Promise.resolve();
let docPreviewInFlightSaves = 0;
const docPreviewSaveTimers = new Map();
const docPreviewDirtyKeys = new Map();

const DOC_SCROLL_STORAGE_KEY = 'agy_docprev_scroll_v1';
let docScrollMemory = null;
let docScrollSaveTimer = 0;
let activeDocScrollKey = '';
let activeDocSheetIdx = 0;

function loadDocScrollMemory() {
  if (docScrollMemory) return docScrollMemory;
  docScrollMemory = new Map();
  try {
    const raw = localStorage.getItem(DOC_SCROLL_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item[0] === 'string' && item[1] && typeof item[1] === 'object') {
          docScrollMemory.set(item[0], item[1]);
        }
      }
    }
  } catch { /* ignore */ }
  return docScrollMemory;
}

function flushDocScrollStorage() {
  if (!docScrollMemory) return;
  try {
    const entries = [...docScrollMemory.entries()].slice(-120);
    localStorage.setItem(DOC_SCROLL_STORAGE_KEY, JSON.stringify(entries));
  } catch { /* ignore */ }
}

function scheduleDocScrollStorage() {
  clearTimeout(docScrollSaveTimer);
  docScrollSaveTimer = setTimeout(flushDocScrollStorage, 250);
}

function resolveDocScrollKey(fileItem) {
  if (!fileItem) return '';
  const p = String(fileItem.savedPath || fileItem.sourcePath || fileItem.localPath || '').trim();
  if (p) return 'path:' + p.replace(/\\/g, '/').toLowerCase();
  const prevUrl = String(fileItem.previewUrl || '').trim();
  if (prevUrl) return 'url:' + prevUrl;
  const u = String(fileItem.url || '').trim();
  if (u) return 'url:' + u;
  const id = String(fileItem.id || '').trim();
  if (id) return 'id:' + id;
  const name = String(fileItem.name || '').trim();
  return name ? 'name:' + name : '';
}

function captureActiveDocScroll(immediate = false) {
  if (!activeDocScrollKey) return;
  const body = $('docprevBody');
  if (!body) return;
  const wrap = body.querySelector('.docprev-table-wrap');
  const editor = body.querySelector('.docprev-text-editor');
  const mem = loadDocScrollMemory();
  const prev = mem.get(activeDocScrollKey) || {};
  const snap = {
    bodyTop: Math.round(body.scrollTop || 0),
    bodyLeft: Math.round(body.scrollLeft || 0),
    wrapTop: wrap ? Math.round(wrap.scrollTop || 0) : 0,
    wrapLeft: wrap ? Math.round(wrap.scrollLeft || 0) : 0,
    editorTop: editor ? Math.round(editor.scrollTop || 0) : 0,
    editorLeft: editor ? Math.round(editor.scrollLeft || 0) : 0,
  };
  const next = {
    ...prev,
    ...snap,
    sheetIndex: activeDocSheetIdx,
    sheets: {
      ...(prev.sheets || {}),
      [String(activeDocSheetIdx)]: snap,
    },
    at: Date.now(),
  };
  mem.delete(activeDocScrollKey);
  mem.set(activeDocScrollKey, next);
  while (mem.size > 120) {
    const oldest = mem.keys().next().value;
    if (oldest) mem.delete(oldest);
    else break;
  }
  if (immediate) flushDocScrollStorage();
  else scheduleDocScrollStorage();
}

function restoreDocScrollForKey(key, sheetIdx = 0) {
  if (!key) return;
  const mem = loadDocScrollMemory();
  const saved = mem.get(key);
  if (!saved) return;
  const target = (saved.sheets && saved.sheets[String(sheetIdx)]) || saved;
  const apply = () => {
    const body = $('docprevBody');
    if (!body || activeDocScrollKey !== key) return;
    const wrap = body.querySelector('.docprev-table-wrap');
    const editor = body.querySelector('.docprev-text-editor');
    if (Number.isFinite(target.bodyTop)) body.scrollTop = target.bodyTop;
    if (Number.isFinite(target.bodyLeft)) body.scrollLeft = target.bodyLeft;
    if (wrap) {
      if (Number.isFinite(target.wrapTop)) wrap.scrollTop = target.wrapTop;
      if (Number.isFinite(target.wrapLeft)) wrap.scrollLeft = target.wrapLeft;
    }
    if (editor) {
      if (Number.isFinite(target.editorTop)) editor.scrollTop = target.editorTop;
      if (Number.isFinite(target.editorLeft)) editor.scrollLeft = target.editorLeft;
    }
  };
  requestAnimationFrame(() => requestAnimationFrame(apply));
}

function bindDocScrollListeners() {
  const body = $('docprevBody');
  if (!body) return;
  if (!body.dataset.scrollTracked) {
    body.dataset.scrollTracked = '1';
    body.addEventListener('scroll', () => captureActiveDocScroll(false), { passive: true });
  }
  const wrap = body.querySelector('.docprev-table-wrap');
  if (wrap && !wrap.dataset.scrollTracked) {
    wrap.dataset.scrollTracked = '1';
    wrap.addEventListener('scroll', () => captureActiveDocScroll(false), { passive: true });
  }
  const editor = body.querySelector('.docprev-text-editor');
  if (editor && !editor.dataset.scrollTracked) {
    editor.dataset.scrollTracked = '1';
    editor.addEventListener('scroll', () => captureActiveDocScroll(false), { passive: true });
  }
}

function setDocPreviewSaveState(text, state = '') {
  const node = $('docprevSaveState');
  if (!node) return;
  node.textContent = text || '';
  node.dataset.state = state;
}

function isDocPreviewOpen() {
  const m = $('docPreviewModal');
  return Boolean(m && !m.hidden);
}

const DOC_MD_MODE_KEY = 'agy.docprev.mdMode.v1';

function getPreferredDocMdMode() {
  try {
    const saved = localStorage.getItem(DOC_MD_MODE_KEY);
    if (saved === 'preview' || saved === 'edit' || saved === 'split') return saved;
  } catch { /* ignore */ }
  return window.innerWidth >= 760 ? 'split' : 'preview';
}

function setPreferredDocMdMode(mode) {
  try { localStorage.setItem(DOC_MD_MODE_KEY, mode); } catch { /* ignore */ }
}

function resolveLocalContentPath(fileItem, data) {
  const fromUrl = (raw) => {
    const u = String(raw || '');
    if (!u.startsWith('/api/fs/local-file')) return '';
    try {
      const parsed = new URL(u, window.location.origin);
      return String(parsed.searchParams.get('path') || '').trim();
    } catch { return ''; }
  };
  return String(
    fileItem?._resolvedLocalPath
    || fileItem?.localPath
    || fileItem?.savedPath
    || fileItem?.sourcePath
    || fromUrl(fileItem?.url)
    || fromUrl(data?.url)
    || '',
  ).trim();
}

const EDITABLE_LOCAL_KINDS = new Set(['text', 'xlsx', 'docx']);

function attachmentContentApi(fileItem, data) {
  const url = String(fileItem?.url || '');
  if (url.startsWith('/api/attachments/')) return url + '/content';
  const localPath = resolveLocalContentPath(fileItem, data);
  if (localPath && (!data || EDITABLE_LOCAL_KINDS.has(data.kind))) return '/api/fs/local-content';
  return '';
}

function enqueueDocPreviewSave(fileItem, payload, key) {
  const endpoint = attachmentContentApi(fileItem, payload?.kind ? { kind: payload.kind } : null);
  if (!endpoint) {
    setDocPreviewSaveState('此附件只能预览', 'error');
    return;
  }
  const isLocalWrite = endpoint === '/api/fs/local-content';
  const localPath = isLocalWrite ? resolveLocalContentPath(fileItem) : '';
  if (isLocalWrite && !localPath) {
    setDocPreviewSaveState('找不到本地路径', 'error');
    return;
  }
  const reqBody = !isLocalWrite
    ? payload
    : payload?.kind === 'text'
      ? { path: localPath, content: String(payload.text ?? '') }
      : { ...payload, path: localPath };
  docPreviewInFlightSaves++;
  setDocPreviewSaveState('正在保存…', 'saving');
  docPreviewSaveChain = docPreviewSaveChain.then(async () => {
    try {
      const result = await api(endpoint, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(reqBody),
      });
      if (result?.attachment) {
        Object.assign(fileItem, {
          size: Number(result.attachment.size || fileItem.size || 0),
          ...(typeof result.attachment.content === 'string' ? { content: result.attachment.content } : {}),
        });
      } else if (result?.size != null) {
        fileItem.size = Number(result.size);
        const metaEl = $('docprevMeta');
        if (metaEl && typeof fmtFileBytes === 'function') {
          metaEl.textContent = fmtFileBytes(fileItem.size);
        }
      }
      if (payload.kind === 'text') fileItem.content = String(payload.text || '');
      docPreviewInFlightSaves = Math.max(0, docPreviewInFlightSaves - 1);
      if (!docPreviewDirtyKeys.size && docPreviewInFlightSaves === 0) setDocPreviewSaveState('已自动保存', 'saved');
      if (!isRestoringDraft && S.pendingFiles.includes(fileItem)) saveDraftNow(currentDraftScope());
    } catch (err) {
      docPreviewInFlightSaves = Math.max(0, docPreviewInFlightSaves - 1);
      setDocPreviewSaveState('保存失败，点击此处重试', 'error');
      const state = $('docprevSaveState');
      if (state) {
        state.onclick = () => {
          state.onclick = null;
          scheduleDocPreviewSave(fileItem, payload, key, 0);
        };
      }
      toast('文件保存失败：' + (err?.message || '请重试'));
    }
  });
}

function scheduleDocPreviewSave(fileItem, payload, key, delay = 500) {
  if (!attachmentContentApi(fileItem, payload?.kind ? { kind: payload.kind } : null)) {
    setDocPreviewSaveState('此附件只能预览', 'error');
    return;
  }
  docPreviewDirtyKeys.set(key, { fileItem, payload, key });
  setDocPreviewSaveState('有修改待保存', 'dirty');
  clearTimeout(docPreviewSaveTimers.get(key));
  docPreviewSaveTimers.set(key, setTimeout(() => {
    docPreviewSaveTimers.delete(key);
    const pending = docPreviewDirtyKeys.get(key);
    if (!pending) return;
    docPreviewDirtyKeys.delete(key);
    enqueueDocPreviewSave(pending.fileItem, pending.payload, pending.key);
  }, Math.max(0, delay)));
}

function flushDocPreviewSaveKey(key) {
  const timer = docPreviewSaveTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    docPreviewSaveTimers.delete(key);
  }
  const pending = docPreviewDirtyKeys.get(key);
  if (!pending) return;
  docPreviewDirtyKeys.delete(key);
  enqueueDocPreviewSave(pending.fileItem, pending.payload, pending.key);
}

function flushDocPreviewSaves() {
  for (const timer of docPreviewSaveTimers.values()) clearTimeout(timer);
  docPreviewSaveTimers.clear();
  for (const [key, pending] of [...docPreviewDirtyKeys]) {
    docPreviewDirtyKeys.delete(key);
    enqueueDocPreviewSave(pending.fileItem, pending.payload, pending.key);
  }
}

function closeDocPreviewModal() {
  if (typeof window.__agyHidePreviewSelectionBar === 'function') window.__agyHidePreviewSelectionBar();
  captureActiveDocScroll(true);
  activeDocScrollKey = '';
  flushDocPreviewSaves();
  docPreviewReqSeq++;
  const m = $('docPreviewModal');
  animateOutAndHide(m, 170);
}

function bindPlainTextEditing(node, { singleLine = false } = {}) {
  node.contentEditable = 'true';
  node.spellcheck = false;
  node.addEventListener('paste', (e) => {
    e.preventDefault();
    let text = e.clipboardData?.getData('text/plain') || '';
    if (singleLine) text = text.replace(/[\r\n]+/g, ' ');
    if (document.queryCommandSupported?.('insertText')) {
      document.execCommand('insertText', false, text);
      return;
    }
    const sel = window.getSelection();
    if (!sel?.rangeCount) return;
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const textNode = document.createTextNode(text);
    range.insertNode(textNode);
    range.setStartAfter(textNode);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
  if (singleLine) {
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); node.blur(); }
    });
  }
}

function colIndexToLetters(idx) {
  let n = idx + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s || 'A';
}

function renderDocPreviewSheetTable(body, sheet, fileItem, sheetIndex = 0) {
  body.innerHTML = '';
  const editable = Boolean(attachmentContentApi(fileItem, { kind: 'xlsx' }));
  if (!sheet || !Array.isArray(sheet.rows)) {
    body.appendChild(el('div', 'docprev-empty', '当前工作表为空'));
    return;
  }
  if (!sheet.rows.length) {
    if (!editable) {
      body.appendChild(el('div', 'docprev-empty', '当前工作表为空'));
      return;
    }
    // 空白可编辑工作表：提供初始可填网格，点击 A1 即可直接录入并自动落盘
    const starterCols = Math.max(6, Number(sheet.cols || 0));
    sheet.cols = starterCols;
    sheet.rows = Array.from({ length: 12 }, () => Array(starterCols).fill(''));
    sheet.rowRefs = Array.from({ length: 12 }, (_, idx) => idx + 1);
  }
  const wrap = el('div', 'docprev-table-wrap');
  const tbl = el('table', 'docprev-table');
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  htr.appendChild(el('th', 'row-num', ''));
  const colCount = Math.max(1, Number(sheet.cols || sheet.rows[0]?.length || 1));
  for (let c = 0; c < colCount; c++) htr.appendChild(el('th', null, colIndexToLetters(c)));
  thead.appendChild(htr);
  tbl.appendChild(thead);

  const tbody = document.createElement('tbody');
  const cellNodes = [];
  sheet.rows.forEach((r, rIdx) => {
    const tr = document.createElement('tr');
    const rowCells = [];
    tr.appendChild(el('td', 'row-num', String(sheet.rowRefs?.[rIdx] || rIdx + 1)));
    for (let c = 0; c < colCount; c++) {
      const td = el('td', editable ? 'is-editable' : null, r[c] != null ? String(r[c]) : '');
      rowCells.push(td);
      if (editable) {
        td.title = '点击编辑，Enter 完成、Tab 切格，停止输入后自动保存';
        bindPlainTextEditing(td, { singleLine: true });
        let composing = false;
        const cellKey = `cell:${sheetIndex}:${rIdx}:${c}`;
        const emitSave = (delay = 450) => {
          const value = td.textContent || '';
          while (sheet.rows[rIdx].length < colCount) sheet.rows[rIdx].push('');
          sheet.rows[rIdx][c] = value;
          scheduleDocPreviewSave(fileItem, {
            kind: 'xlsx',
            sheetIndex,
            sheetName: sheet.name || '',
            row: Number(sheet.rowRefs?.[rIdx] || rIdx + 1),
            col: c + 1,
            value,
          }, cellKey, delay);
        };
        td.addEventListener('compositionstart', () => { composing = true; });
        td.addEventListener('compositionend', () => {
          composing = false;
          emitSave(450);
        });
        td.addEventListener('input', () => {
          if (composing) return;
          emitSave(450);
        });
        td.addEventListener('blur', () => {
          composing = false;
          flushDocPreviewSaveKey(cellKey);
        });
        td.addEventListener('keydown', (e) => {
          if (e.key === 'Tab') {
            e.preventDefault();
            const nextC = e.shiftKey ? c - 1 : c + 1;
            const nextR = nextC < 0 ? rIdx - 1 : (nextC >= colCount ? rIdx + 1 : rIdx);
            const targetC = nextC < 0 ? colCount - 1 : (nextC >= colCount ? 0 : nextC);
            const target = cellNodes[nextR]?.[targetC];
            if (target) target.focus();
          }
        });
      }
      tr.appendChild(td);
    }
    cellNodes.push(rowCells);
    tbody.appendChild(tr);
  });
  tbl.appendChild(tbody);
  wrap.appendChild(tbl);
  body.appendChild(wrap);
  if (sheet.truncated) body.appendChild(el('div', 'docprev-note', `共 ${sheet.totalRows} 行，当前显示前 ${sheet.rows.length} 行；已显示单元格仍可编辑保存`));
  bindDocScrollListeners();
}

function computeDocPreviewRelPath(fileItem, data) {
  const localPath = resolveLocalContentPath(fileItem, data);
  const name = String(fileItem?.name || data?.name || '').trim();
  if (localPath) {
    const normPath = localPath.replace(/\\/g, '/');
    const wsCwd = typeof activeWorkspaceCwd === 'function' ? String(activeWorkspaceCwd() || '') : '';
    const normWs = wsCwd.replace(/\\/g, '/').replace(/\/+$/, '');
    if (normWs && normPath.toLowerCase().startsWith(normWs.toLowerCase() + '/')) {
      return normPath.slice(normWs.length + 1);
    }
    return name || normPath;
  }
  return name;
}

function renderDocPreviewPayload(data, fileItem) {
  if (typeof window.__agyHidePreviewSelectionBar === 'function') window.__agyHidePreviewSelectionBar();
  const tabsEl = $('docprevTabs');
  const body = $('docprevBody');
  if (!body || !tabsEl) return;
  tabsEl.innerHTML = '';
  tabsEl.hidden = true;
  body.innerHTML = '';
  const scrollKey = resolveDocScrollKey(fileItem);
  activeDocScrollKey = scrollKey;
  activeDocSheetIdx = 0;
  const resolvedLocal = resolveLocalContentPath(fileItem, data);
  if (resolvedLocal && fileItem && typeof fileItem === 'object') {
    fileItem._resolvedLocalPath = resolvedLocal;
  }
  const editable = Boolean(attachmentContentApi(fileItem, data));
  setDocPreviewSaveState(editable ? '修改后自动保存' : '只读预览', editable ? '' : 'muted');

  if (!data || data.ok === false) {
    body.appendChild(el('div', 'docprev-empty', data?.error || '暂无法预览此文件'));
    return;
  }

  if (typeof window.__agyBindPreviewSelectionBar === 'function') {
    window.__agyBindPreviewSelectionBar(body, () => ({
      relPath: computeDocPreviewRelPath(fileItem, data),
      isModal: true,
    }));
  }

  if (data.kind === 'xlsx' && Array.isArray(data.sheets) && data.sheets.length) {
    const mem = loadDocScrollMemory();
    const saved = scrollKey ? mem.get(scrollKey) : null;
    let activeIdx = (saved && Number.isInteger(saved.sheetIndex) && saved.sheetIndex >= 0 && saved.sheetIndex < data.sheets.length)
      ? saved.sheetIndex
      : 0;
    activeDocSheetIdx = activeIdx;
    if (data.sheets.length > 1) {
      tabsEl.hidden = false;
      data.sheets.forEach((sh, idx) => {
        const tb = el('button', 'docprev-tab' + (idx === activeIdx ? ' on' : ''), sh.name || `Sheet ${idx + 1}`);
        tb.type = 'button';
        tb.addEventListener('click', () => {
          flushDocPreviewSaves();
          captureActiveDocScroll(true);
          activeIdx = idx;
          activeDocSheetIdx = idx;
          tabsEl.querySelectorAll('.docprev-tab').forEach((n, i) => n.classList.toggle('on', i === activeIdx));
          renderDocPreviewSheetTable(body, data.sheets[activeIdx], fileItem, activeIdx);
          restoreDocScrollForKey(scrollKey, activeIdx);
        });
        tabsEl.appendChild(tb);
      });
    }
    renderDocPreviewSheetTable(body, data.sheets[activeIdx], fileItem, activeIdx);
    restoreDocScrollForKey(scrollKey, activeIdx);
    return;
  }

  if (data.kind === 'docx') {
    const paper = el('div', 'docprev-docx');
    const blocks = Array.isArray(data.blocks) ? data.blocks : [];
    if (!blocks.length) {
      paper.appendChild(el('div', 'docprev-empty', '文档内容为空'));
    } else {
      blocks.forEach((blk, blockIndex) => {
        if (blk.type === 'table' && Array.isArray(blk.rows)) {
          const tbl = document.createElement('table');
          const tbody = document.createElement('tbody');
          blk.rows.forEach((r, rowIndex) => {
            const tr = document.createElement('tr');
            r.forEach((cell, colIndex) => {
              const td = el('td', editable ? 'is-editable' : null, cell || '');
              if (editable) {
                bindPlainTextEditing(td);
                td.addEventListener('input', () => {
                  const value = td.textContent || '';
                  blk.rows[rowIndex][colIndex] = value;
                  scheduleDocPreviewSave(fileItem, {
                    kind: 'docx', blockIndex, rowIndex, colIndex, value,
                  }, `doc:${blockIndex}:${rowIndex}:${colIndex}`, 650);
                });
              }
              tr.appendChild(td);
            });
            tbody.appendChild(tr);
          });
          tbl.appendChild(tbody);
          paper.appendChild(tbl);
        } else if (blk.text || editable) {
          const tag = blk.heading === 1 ? 'h1' : (blk.heading === 2 ? 'h2' : (blk.heading === 3 ? 'h3' : 'p'));
          const cls = [tag === 'p' && blk.isBold ? 'is-bold' : '', tag === 'p' && blk.isList ? 'is-list' : '', editable ? 'is-editable' : ''].filter(Boolean).join(' ');
          const node = el(tag, cls || null, blk.text || '');
          if (editable) {
            bindPlainTextEditing(node);
            node.addEventListener('input', () => {
              blk.text = node.textContent || '';
              scheduleDocPreviewSave(fileItem, {
                kind: 'docx', blockIndex, value: blk.text,
              }, `doc:${blockIndex}`, 650);
            });
          }
          paper.appendChild(node);
        }
      });
    }
    body.appendChild(paper);
    bindDocScrollListeners();
    restoreDocScrollForKey(scrollKey, 0);
    return;
  }

  if (data.kind === 'image' && data.url) {
    const imgWrap = el('div', 'docprev-img-wrap');
    const img = document.createElement('img');
    img.className = 'docprev-img';
    img.src = data.url;
    img.alt = fileItem?.name || data.name || '';
    imgWrap.appendChild(img);
    body.appendChild(imgWrap);
    return;
  }

  if (data.kind === 'pdf' && data.url) {
    const iframe = document.createElement('iframe');
    iframe.className = 'docprev-pdf';
    iframe.src = data.url;
    body.appendChild(iframe);
    return;
  }

  if (data.kind === 'text') {
    const wireTextEditor = (editor, previewPane = null) => {
      editor.value = data.text || '';
      editor.spellcheck = false;
      editor.setAttribute('aria-label', '文件内容编辑器');
      let rafId = 0;
      editor.addEventListener('input', () => {
        data.text = editor.value;
        scheduleDocPreviewSave(fileItem, { kind: 'text', text: editor.value }, 'text', 650);
        if (previewPane && !rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            previewPane.innerHTML = data.text ? md(data.text) : '<div class="docprev-empty">（空文档，在左侧输入 Markdown 内容即可实时预览）</div>';
          });
        }
      });
      editor.addEventListener('keydown', (ev) => {
        if (ev.key === 'Tab') {
          ev.preventDefault();
          const st = editor.selectionStart ?? 0;
          const ed = editor.selectionEnd ?? st;
          editor.value = editor.value.slice(0, st) + '  ' + editor.value.slice(ed);
          editor.selectionStart = editor.selectionEnd = st + 2;
          editor.dispatchEvent(new Event('input'));
        }
      });
    };

    if (editable && !data.truncated && data.isMarkdown) {
      let mdMode = getPreferredDocMdMode();
      const modes = [
        { id: 'preview', label: '预览' },
        { id: 'edit', label: '编辑' },
        { id: 'split', label: '分栏' },
      ];
      tabsEl.hidden = false;
      const paintMdMode = () => {
        captureActiveDocScroll(true);
        body.innerHTML = '';
        tabsEl.querySelectorAll('.docprev-tab').forEach((n) => n.classList.toggle('on', n.dataset.mdMode === mdMode));
        if (mdMode === 'preview') {
          const mdBox = el('div', 'docprev-docx md');
          mdBox.innerHTML = data.text ? md(data.text) : '<div class="docprev-empty">（空 Markdown 文档，可切换到「编辑」或「分栏」模式撰写）</div>';
          body.appendChild(mdBox);
        } else if (mdMode === 'edit') {
          const editor = el('textarea', 'docprev-text-editor');
          wireTextEditor(editor);
          body.appendChild(editor);
          requestAnimationFrame(() => editor.focus());
        } else {
          const split = el('div', 'docprev-md-split');
          const ed = el('textarea', 'docprev-text-editor docprev-md-editor-pane');
          const pv = el('div', 'docprev-docx md docprev-md-preview-pane');
          pv.innerHTML = data.text ? md(data.text) : '<div class="docprev-empty">（空文档，在左侧输入 Markdown 内容即可实时预览）</div>';
          wireTextEditor(ed, pv);
          split.append(ed, pv);
          body.appendChild(split);
          requestAnimationFrame(() => ed.focus());
        }
        bindDocScrollListeners();
        restoreDocScrollForKey(scrollKey, 0);
      };
      for (const m of modes) {
        const tb = el('button', 'docprev-tab' + (m.id === mdMode ? ' on' : ''), m.label);
        tb.type = 'button';
        tb.dataset.mdMode = m.id;
        tb.addEventListener('click', () => {
          if (mdMode === m.id) return;
          mdMode = m.id;
          setPreferredDocMdMode(mdMode);
          paintMdMode();
        });
        tabsEl.appendChild(tb);
      }
      paintMdMode();
    } else if (editable && !data.truncated) {
      const editor = el('textarea', 'docprev-text-editor');
      wireTextEditor(editor);
      body.appendChild(editor);
    } else if (data.isMarkdown) {
      const mdBox = el('div', 'docprev-docx md');
      mdBox.innerHTML = md(data.text || '');
      body.appendChild(mdBox);
    } else {
      body.appendChild(el('pre', 'docprev-code', data.text || '(空文件)'));
    }
    if (data.truncated) body.appendChild(el('div', 'docprev-note', '文件较长，仅展示前 150,000 字；为避免覆盖未加载内容，本次只读'));
    bindDocScrollListeners();
    restoreDocScrollForKey(scrollKey, 0);
    return;
  }

  if (data.kind === 'archive') {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const list = el('div', 'docprev-archive-list');
    if (!entries.length) list.appendChild(el('div', 'docprev-empty', '压缩包内容为空或为非 ZIP 格式'));
    else for (const name of entries) list.appendChild(el('div', 'docprev-archive-row', name));
    body.appendChild(list);
    if (Number(data.total || 0) > entries.length) body.appendChild(el('div', 'docprev-note', `共 ${data.total} 个条目，当前展示前 ${entries.length} 项`));
    bindDocScrollListeners();
    restoreDocScrollForKey(scrollKey, 0);
    return;
  }

  const empty = el('div', 'docprev-empty');
  empty.appendChild(el('div', null, data.previewSkippedReason || `暂不支持直接在线渲染「${fileItem?.name || data.name || '该文件'}」`));
  if (data.url) {
    const a = el('a', 'docprev-open-link', '点击下载 / 本地打开 ↗');
    a.href = data.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    empty.appendChild(a);
  }
  body.appendChild(empty);
}

function resolveFilePreviewUrl(fileItem) {
  if (fileItem?.previewUrl) return String(fileItem.previewUrl);
  const url = String(fileItem?.url || '');
  if (url.startsWith('/api/attachments/')) return url + '/preview';
  const localPath = String(fileItem?.savedPath || fileItem?.sourcePath || fileItem?.localPath || '');
  if (localPath && fileItem?.kind !== 'folder') return '/api/fs/local-preview?path=' + encodeURIComponent(localPath);
  return '';
}

async function openDocPreviewModal(fileItem) {
  if (!fileItem || fileItem.uploading) return;
  const modal = $('docPreviewModal');
  if (!modal) return;
  if (!docPreviewModalBound) {
    docPreviewModalBound = true;
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeDocPreviewModal();
    });
    $('docprevClose')?.addEventListener('click', () => closeDocPreviewModal());
  }

  const bi = fileBadgeInfo(fileItem);
  const badge = $('docprevBadge');
  if (badge) {
    badge.className = `docprev-badge file-thumb-badge kind-${bi.kind}`;
    badge.textContent = bi.label;
  }
  if ($('docprevTitle')) $('docprevTitle').textContent = fileItem.name || '文档预览';
  const metaBits = [];
  if (fileItem.size) metaBits.push(fmtFileBytes(fileItem.size));
  if (Number(fileItem.archiveTotal || 0) > 0) metaBits.push(`${fileItem.archiveTotal} 项`);
  if ($('docprevMeta')) $('docprevMeta').textContent = metaBits.join(' · ');

  const tabsEl = $('docprevTabs');
  const body = $('docprevBody');
  setDocPreviewSaveState('正在加载…', 'muted');
  if (tabsEl) { tabsEl.innerHTML = ''; tabsEl.hidden = true; }
  if (body) body.innerHTML = '<div class="docprev-loading">正在解析并加载完整预览…</div>';
  modal.hidden = false;

  const seq = ++docPreviewReqSeq;
  const prevApiUrl = resolveFilePreviewUrl(fileItem);
  if (prevApiUrl) {
    try {
      const data = await api(prevApiUrl);
      if (seq !== docPreviewReqSeq || modal.hidden) return;
      renderDocPreviewPayload(data, fileItem);
      return;
    } catch (err) {
      if (seq !== docPreviewReqSeq || modal.hidden) return;
      const localPath = fileItem.savedPath || fileItem.sourcePath || '';
      const localFallback = localPath && fileItem.kind !== 'folder' && !prevApiUrl.startsWith('/api/fs/local-preview')
        ? '/api/fs/local-preview?path=' + encodeURIComponent(localPath)
        : '';
      if (localFallback) {
        try {
          const localData = await api(localFallback);
          if (seq !== docPreviewReqSeq || modal.hidden) return;
          renderDocPreviewPayload(localData, fileItem);
          return;
        } catch { /* continue to inline/error fallback */ }
      }
      if (fileItem.content) {
        renderDocPreviewPayload({ ok: true, kind: 'text', text: fileItem.content, isMarkdown: /\.md$/i.test(fileItem.name || '') }, fileItem);
        return;
      }
      renderDocPreviewPayload({ ok: false, error: err?.message || '预览加载失败' }, fileItem);
      return;
    }
  }
  if (fileItem.content) {
    renderDocPreviewPayload({ ok: true, kind: 'text', text: fileItem.content, isMarkdown: /\.md$/i.test(fileItem.name || '') }, fileItem);
  } else {
    renderDocPreviewPayload({ ok: true, kind: 'binary', name: fileItem.name, url: fileItem.url || '' }, fileItem);
  }
}

let lightboxState = null;
function closeMediaLightbox() {
  const lb = $('mediaLightbox');
  if (lb) lb.remove();
  lightboxState = null;
}

function openMediaLightbox(items, startIdx = 0) {
  const gallery = (Array.isArray(items) ? items : [items]).filter((x) => x && x.src);
  if (!gallery.length) return;
  closeMediaLightbox();
  let curIdx = Math.max(0, Math.min(gallery.length - 1, Number(startIdx) || 0));
  let tool = 'brush';
  let color = '#ef4444';
  let lineWidth = 5;
  let drawing = null;
  let strokes = [];
  let history = [[]];
  let historyIdx = 0;
  let baseImage = null;
  let loadSeq = 0;

  function pushAnnotateHistory() {
    if (historyIdx < history.length - 1) history.length = historyIdx + 1;
    history.push(strokes.map((s) => ({ ...s, points: s.points ? s.points.map((p) => ({ ...p })) : undefined })));
    if (history.length > 60) history.shift();
    historyIdx = history.length - 1;
  }

  function undoAnnotation() {
    if (historyIdx <= 0) return false;
    historyIdx -= 1;
    strokes = history[historyIdx].map((s) => ({ ...s, points: s.points ? s.points.map((p) => ({ ...p })) : undefined }));
    redraw();
    return true;
  }

  function redoAnnotation() {
    if (historyIdx >= history.length - 1) return false;
    historyIdx += 1;
    strokes = history[historyIdx].map((s) => ({ ...s, points: s.points ? s.points.map((p) => ({ ...p })) : undefined }));
    redraw();
    return true;
  }

  const lb = el('div', 'media-lightbox');
  lb.id = 'mediaLightbox';
  lb.setAttribute('role', 'dialog');
  lb.setAttribute('aria-modal', 'true');
  lb.setAttribute('aria-label', '图片预览与标注');

  const closeBtn = el('button', 'media-lightbox-close');
  closeBtn.type = 'button';
  closeBtn.title = '关闭 (Esc)';
  closeBtn.setAttribute('aria-label', '关闭');
  if (window.kimiIcon) closeBtn.appendChild(window.kimiIcon('close'));
  else closeBtn.textContent = '×';
  closeBtn.addEventListener('click', closeMediaLightbox);
  lb.appendChild(closeBtn);

  const toolbar = el('div', 'annotate-toolbar');
  const tools = [
    ['brush', '画笔', '✎'],
    ['line', '直线', '╱'],
    ['arrow', '箭头', '↗'],
    ['rect', '方框', '▭'],
    ['ellipse', '圆形', '○'],
  ];
  const toolButtons = new Map();
  for (const [id, label, glyph] of tools) {
    const b = el('button', 'annotate-tool' + (id === tool ? ' on' : ''), glyph);
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => {
      tool = id;
      toolButtons.forEach((n, key) => n.classList.toggle('on', key === tool));
      canvas.style.cursor = 'crosshair';
    });
    toolButtons.set(id, b);
    toolbar.appendChild(b);
  }
  const colorInput = el('input', 'annotate-color');
  colorInput.type = 'color';
  colorInput.value = color;
  colorInput.title = '画笔颜色';
  colorInput.setAttribute('aria-label', '标注颜色');
  colorInput.addEventListener('input', () => { color = colorInput.value; });
  toolbar.appendChild(colorInput);
  const widthInput = el('input', 'annotate-width');
  widthInput.type = 'range';
  widthInput.min = '2';
  widthInput.max = '18';
  widthInput.value = String(lineWidth);
  widthInput.title = '线条粗细';
  widthInput.setAttribute('aria-label', '线条粗细');
  widthInput.addEventListener('input', () => { lineWidth = Number(widthInput.value) || 5; });
  toolbar.appendChild(widthInput);

  const undoBtn = el('button', 'annotate-tool text', '撤销');
  undoBtn.type = 'button';
  undoBtn.title = '撤销 (Ctrl+Z)';
  undoBtn.addEventListener('click', () => { undoAnnotation(); });
  toolbar.appendChild(undoBtn);
  const resetBtn = el('button', 'annotate-tool text', '清除');
  resetBtn.type = 'button';
  resetBtn.addEventListener('click', () => {
    if (!strokes.length) return;
    strokes = [];
    pushAnnotateHistory();
    redraw();
  });
  toolbar.appendChild(resetBtn);
  const saveBtn = el('button', 'annotate-save', '保存标注');
  saveBtn.type = 'button';
  toolbar.appendChild(saveBtn);
  toolbar.addEventListener('click', (e) => e.stopPropagation());
  toolbar.addEventListener('pointerdown', (e) => e.stopPropagation());

  const card = el('div', 'media-lightbox-card');
  card.appendChild(toolbar);
  const frame = el('div', 'media-lightbox-frame annotate-stage');
  const canvas = el('canvas', 'media-lightbox-media annotate-canvas');
  canvas.style.cursor = 'crosshair';
  frame.appendChild(canvas);
  card.appendChild(frame);
  const cap = el('div', 'media-lightbox-name');
  card.appendChild(cap);
  card.addEventListener('click', (e) => e.stopPropagation());
  card.addEventListener('pointerdown', (e) => e.stopPropagation());
  lb.appendChild(card);

  let prevBtn = null;
  let nextBtn = null;
  if (gallery.length > 1) {
    prevBtn = el('button', 'media-lightbox-nav prev');
    prevBtn.type = 'button';
    prevBtn.title = '上一张 (←)';
    if (window.kimiIcon) prevBtn.appendChild(window.kimiIcon('chevron-left'));
    else prevBtn.textContent = '‹';
    prevBtn.addEventListener('click', (e) => { e.stopPropagation(); step(-1); });
    lb.appendChild(prevBtn);
    nextBtn = el('button', 'media-lightbox-nav next');
    nextBtn.type = 'button';
    nextBtn.title = '下一张 (→)';
    if (window.kimiIcon) nextBtn.appendChild(window.kimiIcon('chevron-right'));
    else nextBtn.textContent = '›';
    nextBtn.addEventListener('click', (e) => { e.stopPropagation(); step(1); });
    lb.appendChild(nextBtn);
  }

  function point(ev) {
    const r = canvas.getBoundingClientRect();
    return {
      x: (ev.clientX - r.left) * (canvas.width / Math.max(1, r.width)),
      y: (ev.clientY - r.top) * (canvas.height / Math.max(1, r.height)),
    };
  }

  function drawShape(ctx, s) {
    if (!s) return;
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = s.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (s.tool === 'brush') {
      const pts = s.points || [];
      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(pts[0].x, pts[0].y, s.width / 2, 0, Math.PI * 2);
        ctx.fill();
      } else if (pts.length > 1) {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      }
    } else {
      const a = s.start;
      const b = s.end;
      if (!a || !b) { ctx.restore(); return; }
      ctx.beginPath();
      if (s.tool === 'line' || s.tool === 'arrow') {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        if (s.tool === 'arrow') {
          const angle = Math.atan2(b.y - a.y, b.x - a.x);
          const head = Math.max(12, s.width * 3.2);
          ctx.beginPath();
          ctx.moveTo(b.x, b.y);
          ctx.lineTo(b.x - head * Math.cos(angle - Math.PI / 6), b.y - head * Math.sin(angle - Math.PI / 6));
          ctx.moveTo(b.x, b.y);
          ctx.lineTo(b.x - head * Math.cos(angle + Math.PI / 6), b.y - head * Math.sin(angle + Math.PI / 6));
          ctx.stroke();
        }
      } else if (s.tool === 'rect') {
        ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      } else if (s.tool === 'ellipse') {
        ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function redraw() {
    if (!baseImage || !canvas.width || !canvas.height) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(baseImage, 0, 0, canvas.width, canvas.height);
    for (const s of strokes) drawShape(ctx, s);
    if (drawing) drawShape(ctx, drawing);
    undoBtn.disabled = historyIdx <= 0;
    resetBtn.disabled = strokes.length === 0;
    saveBtn.disabled = strokes.length === 0;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !baseImage) return;
    e.preventDefault();
    const p = point(e);
    drawing = tool === 'brush'
      ? { tool, color, width: lineWidth, points: [p] }
      : { tool, color, width: lineWidth, start: p, end: p };
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    redraw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    e.preventDefault();
    const p = point(e);
    if (drawing.tool === 'brush') drawing.points.push(p);
    else drawing.end = p;
    redraw();
  });
  const finishStroke = (e) => {
    if (!drawing) return;
    if (e) e.preventDefault();
    strokes.push(drawing);
    drawing = null;
    pushAnnotateHistory();
    redraw();
  };
  canvas.addEventListener('pointerup', finishStroke);
  canvas.addEventListener('pointercancel', () => { drawing = null; redraw(); });

  function commitAnnotation({ closeAfter = false, downloadIfReadonly = false } = {}) {
    if (!strokes.length || !baseImage) {
      if (closeAfter) closeMediaLightbox();
      return false;
    }
    redraw();
    const cur = gallery[curIdx];
    const dataUrl = canvas.toDataURL('image/png');
    const pending = S.pendingImages.find((im) => String(im.id) === String(cur.id));
    if (pending) {
      pending.data = dataUrl.split(',')[1] || '';
      pending.mimeType = 'image/png';
      pending.size = estBase64Bytes(pending.data);
      if (!/\.png$/i.test(pending.name || '')) pending.name = (pending.name || 'image').replace(/\.[^.]+$/, '') + '-annotated.png';
      cur.src = dataUrl;
      cur.size = pending.size;
      cur.name = pending.name;
      saveDraftNow(currentDraftScope());
      renderAttChips();
      toast('标注已保存到待发送图片');
      if (closeAfter) closeMediaLightbox();
      return true;
    }
    if (downloadIfReadonly) {
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = (cur.name || 'image.png').replace(/\.[^.]+$/, '') + '-annotated.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast('标注图片已下载');
      return true;
    }
    if (closeAfter) closeMediaLightbox();
    return false;
  }

  saveBtn.addEventListener('click', () => {
    commitAnnotation({ closeAfter: true, downloadIfReadonly: true });
  });

  function paint() {
    const seq = ++loadSeq;
    const cur = gallery[curIdx];
    strokes = [];
    history = [[]];
    historyIdx = 0;
    drawing = null;
    baseImage = null;
    cap.textContent = (cur.name || cur.label || 'image.png') + (gallery.length > 1 ? ` (${curIdx + 1}/${gallery.length})` : '') + ' · 选择工具后在图片上拖动';
    saveBtn.textContent = S.pendingImages.some((im) => String(im.id) === String(cur.id)) ? '保存标注' : '下载标注';
    undoBtn.disabled = resetBtn.disabled = saveBtn.disabled = true;
    const im = new Image();
    im.onload = () => {
      if (seq !== loadSeq) return;
      baseImage = im;
      canvas.width = im.naturalWidth || 1;
      canvas.height = im.naturalHeight || 1;
      canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
      redraw();
    };
    im.onerror = () => { if (seq === loadSeq) cap.textContent = '图片加载失败'; };
    im.src = cur.src;
  }
  function step(delta) {
    if (gallery.length <= 1) return;
    if (strokes.length > 0) commitAnnotation({ closeAfter: false, downloadIfReadonly: false });
    curIdx = (curIdx + delta + gallery.length) % gallery.length;
    paint();
  }

  let lbBackdropPointerDown = false;
  lb.addEventListener('pointerdown', (e) => {
    lbBackdropPointerDown = (e.target === lb);
  });
  lb.addEventListener('click', (e) => {
    if (e.target === lb && lbBackdropPointerDown) {
      lbBackdropPointerDown = false;
      commitAnnotation({ closeAfter: true, downloadIfReadonly: false });
    }
  });
  lightboxState = {
    step,
    undo: undoAnnotation,
    redo: redoAnnotation,
    close: () => commitAnnotation({ closeAfter: true, downloadIfReadonly: false }),
  };
  document.body.appendChild(lb);
  paint();
}
function openScreenshotCropModal(sourceCanvas) {
  const old = $('shotCropModal');
  if (old) old.remove();

  const modal = el('div', 'shot-crop-modal');
  modal.id = 'shotCropModal';

  const bar = el('div', 'shot-crop-bar');
  bar.appendChild(el('span', null, '拖动框选区域（未框选则截取全图）'));
  const commentInp = el('input');
  commentInp.type = 'text';
  commentInp.placeholder = '添加评论（可选）…';
  bar.appendChild(commentInp);

  const okBtn = el('button', 'btn pri', '确认截屏');
  okBtn.type = 'button';
  const cancelBtn = el('button', 'btn', '取消');
  cancelBtn.type = 'button';
  bar.appendChild(okBtn);
  bar.appendChild(cancelBtn);

  const stage = el('div', 'shot-crop-stage');
  const viewCanvas = document.createElement('canvas');
  viewCanvas.width = sourceCanvas.width;
  viewCanvas.height = sourceCanvas.height;
  const ctx = viewCanvas.getContext('2d');
  stage.appendChild(viewCanvas);

  let sel = null;
  let dragStart = null;
  const drawOverlay = () => {
    ctx.clearRect(0, 0, viewCanvas.width, viewCanvas.height);
    ctx.drawImage(sourceCanvas, 0, 0);
    if (sel && sel.w > 4 && sel.h > 4) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.fillRect(0, 0, viewCanvas.width, viewCanvas.height);
      ctx.drawImage(sourceCanvas, sel.x, sel.y, sel.w, sel.h, sel.x, sel.y, sel.w, sel.h);
      ctx.strokeStyle = '#a855f7';
      ctx.lineWidth = Math.max(2, viewCanvas.width / 480);
      ctx.strokeRect(sel.x, sel.y, sel.w, sel.h);
    }
  };
  drawOverlay();

  const toCanvasPt = (ev) => {
    const rect = viewCanvas.getBoundingClientRect();
    const sx = viewCanvas.width / Math.max(1, rect.width);
    const sy = viewCanvas.height / Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.min(viewCanvas.width, (ev.clientX - rect.left) * sx)),
      y: Math.max(0, Math.min(viewCanvas.height, (ev.clientY - rect.top) * sy)),
    };
  };
  viewCanvas.addEventListener('mousedown', (ev) => {
    dragStart = toCanvasPt(ev);
    sel = { x: dragStart.x, y: dragStart.y, w: 0, h: 0 };
  });
  viewCanvas.addEventListener('mousemove', (ev) => {
    if (!dragStart) return;
    const p = toCanvasPt(ev);
    sel = {
      x: Math.min(dragStart.x, p.x),
      y: Math.min(dragStart.y, p.y),
      w: Math.abs(p.x - dragStart.x),
      h: Math.abs(p.y - dragStart.y),
    };
    drawOverlay();
  });
  const onMouseUp = () => { dragStart = null; };
  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closeCropModal();
    }
  };
  const closeCropModal = () => {
    window.removeEventListener('mouseup', onMouseUp);
    document.removeEventListener('keydown', onKeyDown, true);
    modal.remove();
  };
  window.addEventListener('mouseup', onMouseUp, { once: false });
  document.addEventListener('keydown', onKeyDown, true);

  cancelBtn.addEventListener('click', closeCropModal);
  okBtn.addEventListener('click', () => {
    const useSel = sel && sel.w > 8 && sel.h > 8
      ? sel
      : { x: 0, y: 0, w: sourceCanvas.width, h: sourceCanvas.height };
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(useSel.w));
    out.height = Math.max(1, Math.round(useSel.h));
    out.getContext('2d').drawImage(sourceCanvas, useSel.x, useSel.y, useSel.w, useSel.h, 0, 0, out.width, out.height);
    const dataUrl = out.toDataURL('image/png');
    const data = dataUrl.split(',')[1] || '';
    const ordinal = S.pendingImages.length + 1;
    const item = data ? {
      id: nextAttId('att'),
      ordinal,
      label: `图片 ${ordinal}`,
      name: `screenshot-${ordinal}.png`,
      mimeType: 'image/png',
      size: estBase64Bytes(data),
      data,
    } : null;
    if (item) S.pendingImages.push(item);
    renderAttChips();
    const cmt = commentInp.value.trim();
    if (item && Boolean(UI.pasteImageAutoMention)) insertImageMentionPill(item);
    if (cmt) insertText(cmt);
    closeCropModal();
    $('input')?.focus();
  });

  modal.appendChild(bar);
  modal.appendChild(stage);
  document.body.appendChild(modal);
}

async function startRegionScreenshot() {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
    toast('当前浏览器或非 HTTPS 环境不支持屏幕录制截屏，可直接 Ctrl+V 粘贴截图');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    await new Promise((r) => setTimeout(r, 80));
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || window.innerWidth;
    canvas.height = video.videoHeight || window.innerHeight;
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    openScreenshotCropModal(canvas);
  } catch (err) {
    if (err?.name !== 'AbortError' && err?.name !== 'NotAllowedError') {
      toast('截屏失败，请重试');
    }
  } finally {
    if (stream) stream.getTracks().forEach((t) => t.stop());
  }
}

