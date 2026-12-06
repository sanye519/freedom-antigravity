'use strict';

/* ── right auxiliary panel (files / diff / browser / inspector) ── */
function activeWorkspaceCwd() {
  return (lastSessions.find((x) => x.id === S.sid)?.cwd) || S.draftCwd || S.serverSettings?.cwd || '';
}

let rpSeq = 0;
const RIGHT_PANEL_STATE_KEY = 'agy.rightPanelState.v1';

function saveRightPanelState() {
  if (S._rpRestoring) return;
  const rp = $('rightPanel');
  const isDockedOpen = Boolean(rp && !rp.hidden && !rp.classList.contains('is-closing') && !rightPeekActive && !S.browserPanelAutoOpened && !isMobile());
  const tabs = [];
  let activeIndex = -1;
  for (const t of (S.rpTabs || [])) {
    if (!t || (t.kind !== 'files' && t.kind !== 'sidechat' && t.kind !== 'swarm')) continue;
    if (t.id === S.rpActiveId) activeIndex = tabs.length;
    if (t.kind === 'files') {
      tabs.push({
        kind: 'files',
        title: t.title || '文件',
        selectedFile: t.selectedFile || '',
        mdMode: t.mdMode === 'edit' ? 'edit' : 'preview',
        filter: t.filter || '',
        expandedDirs: t.expandedDirs instanceof Set ? [...t.expandedDirs] : [],
      });
    } else if (t.kind === 'sidechat') {
      tabs.push({
        kind: 'sidechat',
        title: t.title || '侧边聊天',
        base: t.base || '',
        effort: t.effort || null,
        modelId: t.modelId || '',
      });
    } else if (t.kind === 'swarm') {
      tabs.push({ kind: 'swarm', title: t.title || '蜂群看板' });
    }
  }
  try {
    localStorage.setItem(RIGHT_PANEL_STATE_KEY, JSON.stringify({
      open: isDockedOpen,
      activeIndex,
      activeKind: S.rightTab || 'launcher',
      tabs,
    }));
  } catch { /* ignore */ }
}

function restoreRightPanelState() {
  if (isMobile()) return;
  const saved = readJson(RIGHT_PANEL_STATE_KEY);
  if (!saved || saved.open !== true) return;
  const savedTabs = Array.isArray(saved.tabs) ? saved.tabs : [];
  S._rpRestoring = true;
  try {
    S.rpTabs = [];
    S.rpActiveId = null;
    for (const item of savedTabs) {
      if (!item) continue;
      if (item.kind === 'files') {
        const tab = activateOrCreateRightTab('files');
        if (tab) {
          tab.selectedFile = String(item.selectedFile || '');
          tab.mdMode = item.mdMode === 'edit' ? 'edit' : 'preview';
          tab.filter = String(item.filter || '');
          tab.expandedDirs = new Set(Array.isArray(item.expandedDirs) ? item.expandedDirs : []);
        }
      } else if (item.kind === 'sidechat') {
        const tab = activateOrCreateRightTab('sidechat');
        if (tab) {
          if (item.title) tab.title = String(item.title);
          if (item.base) tab.base = String(item.base);
          if (item.effort !== undefined) tab.effort = item.effort;
          if (item.modelId) tab.modelId = String(item.modelId);
        }
      } else if (item.kind === 'swarm' && (S.swarm?.active || S.subagents.size > 0)) {
        activateOrCreateRightTab('swarm');
      }
    }
    if (S.rpTabs.length) {
      const idx = Number(saved.activeIndex);
      const target = (Number.isInteger(idx) && idx >= 0 && idx < S.rpTabs.length)
        ? S.rpTabs[idx]
        : S.rpTabs[0];
      S.rpActiveId = target.id;
      S.rightTab = target.kind;
    } else {
      S.rpActiveId = null;
      S.rightTab = 'launcher';
    }
    openRightPanel(null, { peek: false });
  } finally {
    S._rpRestoring = false;
  }
  saveRightPanelState();
}

function syncRightPanelIcon() {
  const opened = !$('rightPanel').hidden;
  if ($('geminiChatToggle')) {
    const geminiOpen = isGeminiModalOpen();
    $('geminiChatToggle').classList.toggle('on', geminiOpen);
    $('geminiChatToggle').setAttribute('aria-expanded', geminiOpen ? 'true' : 'false');
    $('usageFab').title = '额度面板（Shift+E）';
    $('geminiChatToggle').title = geminiOpen ? '关闭 Gemini（Shift+T）' : '打开 Gemini（Shift+T）';
    $('geminiChatToggle').setAttribute('aria-label', $('geminiChatToggle').title);
  }
  const app = $('app');
  if (app) app.classList.toggle('mobile-right-open', Boolean(opened && isMobile()));
}

function getActiveRightTabObj() {
  if (!S.rpActiveId) return null;
  return S.rpTabs.find((t) => t.id === S.rpActiveId) || null;
}

function activateOrCreateRightTab(kind) {
  if (kind === 'files') {
    let tab = S.rpTabs.find((t) => t.kind === 'files');
    if (!tab) {
      tab = {
        id: 'files-' + (++rpSeq),
        kind: 'files',
        title: '文件',
        selectedFile: '',
        fileData: null,
        filter: '',
        expandedDirs: new Set(),
        nodes: null,
        gearOpen: false,
      };
      S.rpTabs.push(tab);
    }
    S.rpActiveId = tab.id;
    S.rightTab = 'files';
    return tab;
  }
  if (kind === 'sidechat') {
    const count = S.rpTabs.filter((t) => t.kind === 'sidechat').length;
    const tab = {
      id: 'sidechat-' + (++rpSeq),
      kind: 'sidechat',
      title: count === 0 ? '侧边聊天' : `侧边聊天 ${count + 1}`,
      messages: [],
      attachments: [],
      draft: '',
      busy: false,
      base: S.base || '',
      effort: S.effort || null,
      modelId: S.modelId || '',
    };
    S.rpTabs.push(tab);
    S.rpActiveId = tab.id;
    S.rightTab = 'sidechat';
    return tab;
  }
  if (kind === 'browser') {
    let tab = S.rpTabs.find((t) => t.kind === 'browser');
    if (!tab) {
      tab = {
        id: 'browser-' + (++rpSeq),
        kind: 'browser',
        title: '浏览器',
      };
      S.rpTabs.push(tab);
    }
    S.rpActiveId = tab.id;
    S.rightTab = 'browser';
    return tab;
  }
  if (kind === 'swarm') {
    let tab = S.rpTabs.find((t) => t.kind === 'swarm');
    if (!tab) {
      tab = { id: 'swarm-' + (++rpSeq), kind: 'swarm', title: '蜂群看板' };
      S.rpTabs.push(tab);
    }
    S.rpActiveId = tab.id;
    S.rightTab = 'swarm';
    return tab;
  }
  if (kind === 'agent' && S.activeSubagentId) {
    const sub = S.subagents.get(S.activeSubagentId);
    const id = 'agent-' + S.activeSubagentId;
    let tab = S.rpTabs.find((t) => t.id === id);
    if (!tab) {
      tab = { id, kind: 'agent', title: sub?.description || '子代理', agentId: S.activeSubagentId };
      S.rpTabs.push(tab);
    } else if (sub?.description) {
      tab.title = sub.description;
    }
    S.rpActiveId = tab.id;
    S.rightTab = 'agent';
    return tab;
  }
  return null;
}

function closeRightPanelTab(tabId) {
  const idx = S.rpTabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return;
  const [removed] = S.rpTabs.splice(idx, 1);
  if (removed?.kind === 'sidechat') {
    try { removed._abortCtrl?.abort(); } catch { /* ignore */ }
    if (removed._elapsedTimer) { clearInterval(removed._elapsedTimer); removed._elapsedTimer = null; }
    if (removed._paintRaf) { cancelAnimationFrame(removed._paintRaf); removed._paintRaf = 0; }
    fetch('/api/side-chat/close', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tabId: removed.id }),
    }).catch(() => {});
  }
  if (removed?.kind === 'browser') {
    if (typeof browserLiveState !== 'undefined') browserLiveState.manualActive = false;
    if (S.busy || (typeof isBrowserTaskActive === 'function' && isBrowserTaskActive())) {
      S.browserAutoOpenSuppressedInTurn = true;
    }
    S.browserPanelAutoOpened = false;
    S.browserAutoOpenedTab = false;
    S.browserPrevTabId = null;
    if (typeof cancelBrowserPanelAutoClose === 'function') cancelBrowserPanelAutoClose();
    stopBrowserLiveStream();
  }
  if (removed?.kind === 'agent') {
    for (const [, node] of S.subagentNodes) node.classList.remove('active');
    if (S.activeSubagentId === removed.agentId) S.activeSubagentId = null;
  }
  if (S.rpActiveId === tabId) {
    const next = S.rpTabs[idx] || S.rpTabs[idx - 1] || null;
    S.rpActiveId = next ? next.id : null;
    S.rightTab = next ? next.kind : 'launcher';
    if (next?.kind === 'agent') {
      S.activeSubagentId = next.agentId;
      for (const [id, node] of S.subagentNodes) node.classList.toggle('active', id === next.agentId);
    }
  }
  renderRightPanel();
  saveRightPanelState();
}

function renderRpTabBar() {
  const list = $('rpTabList');
  if (!list) return;
  list.innerHTML = '';
  for (const t of S.rpTabs) {
    const pill = el('div', 'rp-tab-pill' + (t.id === S.rpActiveId ? ' on' : ''));
    pill.dataset.rp = t.kind;
    const ico = el('span', 'rp-tab-ico');
    if (t.kind === 'files' && window.kimiIcon) ico.appendChild(window.kimiIcon('folder-closed'));
    else if (t.kind === 'sidechat' && window.kimiIcon) ico.appendChild(window.kimiIcon('chat-bubble'));
    else if (t.kind === 'browser' && window.kimiIcon) ico.appendChild(window.kimiIcon('globe'));
    else if (t.kind === 'swarm' && window.kimiIcon) ico.appendChild(window.kimiIcon('sparkles'));
    else if (t.kind === 'agent') ico.innerHTML = SUB_BOT_SVG;
    pill.appendChild(ico);

    if (t.kind === 'agent' && t.agentId) {
      pill.draggable = true;
      pill.addEventListener('dragstart', (e) => {
        const sub = S.subagents.get(t.agentId);
        if (!e.dataTransfer) return;
        const payload = { id: t.agentId, label: sub?.description || t.title || '子代理', model: formatSubModelLabel(sub?.model) };
        e.dataTransfer.effectAllowed = 'copy';
        e.dataTransfer.setData('application/x-agy-subagent', JSON.stringify(payload));
        e.dataTransfer.setData('text/plain', `@子代理「${payload.label}」`);
      });
    }

    const lbl = el('span', 'rp-tab-lbl', t.title);
    lbl.title = t.title;
    pill.appendChild(lbl);

    if (t.kind === 'browser' && (S.browserOps || []).some((op) => op.status === 'running' || op.status === 'in_progress')) {
      pill.appendChild(el('span', 'rp-tab-dot'));
    }
    if (t.kind === 'swarm' && S.swarm?.active && [...(S.subagents?.values() || [])].some((x) => x?.status === 'running')) {
      pill.appendChild(el('span', 'rp-tab-dot'));
    }

    const closeBtn = el('button', 'rp-tab-x', '×');
    closeBtn.type = 'button';
    closeBtn.title = '关闭标签页';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeRightPanelTab(t.id);
    });
    pill.appendChild(closeBtn);

    pill.addEventListener('click', () => {
      if (S.rightTab === 'browser' && t.kind !== 'browser' && (S.busy || (typeof isBrowserTaskActive === 'function' && isBrowserTaskActive()))) {
        S.browserAutoOpenSuppressedInTurn = true;
        S.browserPanelAutoOpened = false;
        S.browserAutoOpenedTab = false;
        S.browserPrevTabId = null;
        if (typeof cancelBrowserPanelAutoClose === 'function') cancelBrowserPanelAutoClose();
      }
      S.rpActiveId = t.id;
      S.rightTab = t.kind;
      if (t.kind === 'agent') {
        S.activeSubagentId = t.agentId;
        for (const [id, node] of S.subagentNodes) node.classList.toggle('active', id === t.agentId);
      }
      renderRightPanel();
      saveRightPanelState();
    });
    list.appendChild(pill);
  }
}

function openRightPanel(kind, options = {}) {
  if (kind) activateOrCreateRightTab(kind);
  else if (!getActiveRightTabObj() && S.rpTabs.length) {
    S.rpActiveId = S.rpTabs[0].id;
    S.rightTab = S.rpTabs[0].kind;
  } else if (!S.rpTabs.length) {
    S.rpActiveId = null;
    S.rightTab = 'launcher';
  }
  const app = $('app');
  const rp = $('rightPanel');
  if (!rp) return;
  cancelAnimatedClose(rp);
  if (isMobile()) {
    closeMobileDrawer();
    if (app) app.classList.remove('right-peek');
    rightPeekActive = false;
  } else if (options.peek) {
    rightPeekActive = true;
    if (app) app.classList.add('right-peek');
  } else {
    rightPeekActive = false;
    if (app) app.classList.remove('right-peek');
  }
  rp.hidden = false;
  syncRightPanelIcon();
  renderRightPanel();
  if (!options.peek) saveRightPanelState();
}

function renderRightLauncher(body) {
  const wrap = el('div', 'rp-launcher');
  const box = el('div', 'rp-launcher-box');
  box.appendChild(el('div', 'rp-launcher-cap', '可打开'));

  const mkItem = (iconName, label, kind) => {
    const b = el('button', 'rp-launcher-item');
    b.type = 'button';
    const ic = el('span', 'rp-launcher-ico');
    if (window.kimiIcon) ic.appendChild(window.kimiIcon(iconName));
    b.appendChild(ic);
    b.appendChild(el('span', null, label));
    b.addEventListener('click', () => openRightPanel(kind));
    return b;
  };
  box.appendChild(mkItem('folder-closed', '文件', 'files'));
  const gemBtn = el('button', 'rp-launcher-item');
  gemBtn.type = 'button';
  const gemIc = el('span', 'rp-launcher-ico');
  if (window.kimiIcon) gemIc.appendChild(window.kimiIcon('vendor-google'));
  gemBtn.appendChild(gemIc);
  gemBtn.appendChild(el('span', null, 'Gemini 网页版'));
  gemBtn.addEventListener('click', () => openGeminiModal());
  box.appendChild(gemBtn);
  box.appendChild(mkItem('chat-bubble', '侧边聊天', 'sidechat'));
  wrap.appendChild(box);
  body.appendChild(wrap);
}

async function renderRightFilesTab(tab, body) {
  const cwd = activeWorkspaceCwd();
  const rootWrap = el('div', 'rp-files-shell');

  // Sub-header (Workspace name + Gear treeSide menu + Tree toggle)
  const subHd = el('div', 'rp-files-hd');
  subHd.appendChild(el('span', 'rp-files-ws', folderBaseName(cwd) || '工作区'));
  const hdActs = el('div', 'rp-files-acts');

  const gearWrap = el('div', 'rp-gear-wrap');
  const gearBtn = el('button', 'rp-ico-btn' + (tab.gearOpen ? ' on' : ''));
  gearBtn.type = 'button';
  gearBtn.title = '文件树设置';
  if (window.kimiIcon) gearBtn.appendChild(window.kimiIcon('settings'));
  else gearBtn.textContent = '⚙';
  gearBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    tab.gearOpen = !tab.gearOpen;
    renderRightPanel();
  });
  gearWrap.appendChild(gearBtn);

  if (tab.gearOpen) {
    const pop = el('div', 'rp-gear-pop');
    pop.appendChild(el('div', 'rp-gear-cap', '文件树位置'));
    const curSide = UI.rpFileTreeSide || 'right';
    for (const [sideVal, sideTxt] of [['left', '左侧'], ['right', '右侧']]) {
      const opt = el('button', 'rp-gear-opt' + (curSide === sideVal ? ' on' : ''));
      opt.type = 'button';
      const chk = el('span', 'rp-gear-chk', curSide === sideVal ? '✓' : '');
      opt.appendChild(chk);
      opt.appendChild(el('span', null, sideTxt));
      opt.addEventListener('click', (e) => {
        e.stopPropagation();
        UI.rpFileTreeSide = sideVal;
        saveUI();
        tab.gearOpen = false;
        renderRightPanel();
      });
      pop.appendChild(opt);
    }
    gearWrap.appendChild(pop);
  }
  hdActs.appendChild(gearWrap);

  const treeHidden = Boolean(UI.rpFileTreeHidden);
  const treeBtn = el('button', 'rp-ico-btn' + (!treeHidden ? ' on' : ''));
  treeBtn.type = 'button';
  treeBtn.title = treeHidden ? '显示文件树' : '隐藏文件树';
  if (window.kimiIcon) treeBtn.appendChild(window.kimiIcon('tree-toggle'));
  else treeBtn.textContent = '◫';
  treeBtn.addEventListener('click', () => {
    UI.rpFileTreeHidden = !treeHidden;
    saveUI();
    renderRightPanel();
  });
  hdActs.appendChild(treeBtn);
  subHd.appendChild(hdActs);
  rootWrap.appendChild(subHd);

  // Split area: preview + collapsible file tree (left or right)
  const split = el('div', 'rp-files-split' + ((UI.rpFileTreeSide || 'right') === 'left' ? ' tree-left' : ''));

  const preview = el('div', 'rp-file-preview');
  const flushRpFileSave = () => {
    if (!tab._rpPendingSave) return Promise.resolve();
    const pending = tab._rpPendingSave;
    tab._rpPendingSave = null;
    if (tab._rpSaveTimer) {
      clearTimeout(tab._rpSaveTimer);
      tab._rpSaveTimer = null;
    }
    return api('/api/fs/write', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(pending),
    }).then((res) => {
      if (tab.fileData && tab.selectedFile === pending.file) {
        tab.fileData.content = pending.content;
        if (res?.size != null) tab.fileData.size = Number(res.size);
      }
      tab._rpSaveStatus = 'saved';
      tab._rpSaveLabel = '已自动保存';
      if (tab._rpSaveEl?.isConnected) {
        tab._rpSaveEl.textContent = tab._rpSaveLabel;
        tab._rpSaveEl.dataset.state = 'saved';
      }
    }).catch((err) => {
      tab._rpSaveStatus = 'error';
      tab._rpSaveLabel = '保存失败';
      if (tab._rpSaveEl?.isConnected) {
        tab._rpSaveEl.textContent = tab._rpSaveLabel;
        tab._rpSaveEl.dataset.state = 'error';
      }
      toast('保存失败：' + (err?.message || '请重试'));
    });
  };
  const paintPreview = () => {
    preview.innerHTML = '';
    tab._rpSaveEl = null;
    if (!tab.selectedFile) {
      const empty = el('div', 'rp-file-empty');
      const ic = el('div', 'rp-file-empty-ico');
      if (window.kimiIcon) ic.appendChild(window.kimiIcon('tree-toggle'));
      empty.appendChild(ic);
      empty.appendChild(el('div', 'rp-file-empty-title', '选择要预览的文件'));
      empty.appendChild(el('div', 'rp-file-empty-sub', '从文件树中选择一个文件，在此预览'));
      preview.appendChild(empty);
      return;
    }
    const targetCwd = tab.fileCwd || cwd;
    const isMd = /\.(md|markdown)$/i.test(tab.selectedFile) || Boolean(tab.fileData?.isMarkdown);
    const canEditMd = isMd && !tab.fileLoading && !tab.fileError && tab.fileData && !tab.fileData.isImage && !tab.fileData.truncated;
    if (!tab.mdMode) tab.mdMode = 'preview';
    const curMdMode = canEditMd ? (tab.mdMode === 'edit' ? 'edit' : 'preview') : 'preview';

    const bar = el('div', 'rp-file-bar');
    bar.appendChild(el('span', 'rp-file-rel', tab.selectedFile));
    if (isMd && !tab.fileLoading && !tab.fileError && tab.fileData) {
      const actions = el('div', 'rp-file-bar-actions');
      if (canEditMd) {
        const saveEl = el('span', 'rp-file-save-state', tab._rpSaveLabel || (curMdMode === 'edit' ? '修改后自动保存' : ''));
        if (tab._rpSaveStatus) saveEl.dataset.state = tab._rpSaveStatus;
        tab._rpSaveEl = saveEl;
        actions.appendChild(saveEl);

        const seg = el('div', 'rp-file-mode-group');
        for (const m of [{ id: 'preview', label: '预览' }, { id: 'edit', label: '编辑' }]) {
          const btn = el('button', 'rp-file-mode-btn' + (curMdMode === m.id ? ' on' : ''), m.label);
          btn.type = 'button';
          btn.addEventListener('click', () => {
            if (curMdMode === m.id) return;
            if (curMdMode === 'edit') flushRpFileSave();
            tab.mdMode = m.id;
            paintPreview();
          });
          seg.appendChild(btn);
        }
        actions.appendChild(seg);
      } else if (tab.fileData.truncated) {
        actions.appendChild(el('span', 'rp-file-save-state', '文件较大 · 只读预览'));
      }
      bar.appendChild(actions);
    }
    const closePrev = el('button', 'rp-tab-x', '×');
    closePrev.type = 'button';
    closePrev.title = '取消预览';
    closePrev.addEventListener('click', () => {
      flushRpFileSave();
      tab.selectedFile = '';
      tab.fileCwd = '';
      tab.fileData = null;
      tab._rpSaveStatus = '';
      tab._rpSaveLabel = '';
      paintPreview();
      renderTreeItems();
      saveRightPanelState();
    });
    bar.appendChild(closePrev);
    preview.appendChild(bar);
    if (tab.fileLoading) {
      preview.appendChild(el('div', 'uload', '读取中…'));
    } else if (tab.fileError) {
      preview.appendChild(el('div', 'uerr', tab.fileError));
    } else if (tab.fileData?.isImage && tab.fileData.dataUrl) {
      const imgWrap = el('div', 'rp-file-img-wrap');
      const img = el('img', 'rp-file-img');
      img.src = tab.fileData.dataUrl;
      img.alt = tab.selectedFile;
      imgWrap.appendChild(img);
      preview.appendChild(imgWrap);
    } else if (isMd) {
      const rpScrollKey = `rp:${String(targetCwd || '').toLowerCase()}|${String(tab.selectedFile || '')}:${curMdMode}`;
      if (!tab.fileScrollMap) tab.fileScrollMap = new Map();
      let scrollTarget = null;
      if (curMdMode === 'edit') {
        const editor = el('textarea', 'rp-file-editor');
        editor.value = tab.fileData?.content ?? '';
        editor.spellcheck = false;
        editor.setAttribute('aria-label', 'Markdown 文件编辑器');
        editor.addEventListener('input', () => {
          const val = editor.value;
          if (tab.fileData) tab.fileData.content = val;
          tab._rpPendingSave = { cwd: targetCwd, file: tab.selectedFile, content: val };
          tab._rpSaveStatus = 'dirty';
          tab._rpSaveLabel = '有修改待保存';
          if (tab._rpSaveEl?.isConnected) {
            tab._rpSaveEl.textContent = tab._rpSaveLabel;
            tab._rpSaveEl.dataset.state = 'dirty';
          }
          clearTimeout(tab._rpSaveTimer);
          tab._rpSaveTimer = setTimeout(() => {
            tab._rpSaveTimer = null;
            if (tab._rpSaveEl?.isConnected) {
              tab._rpSaveEl.textContent = '正在保存…';
              tab._rpSaveEl.dataset.state = 'saving';
            }
            flushRpFileSave();
          }, 600);
        });
        editor.addEventListener('keydown', (ev) => {
          if (ev.key === 'Tab') {
            ev.preventDefault();
            const st = editor.selectionStart ?? 0;
            const ed = editor.selectionEnd ?? st;
            editor.value = editor.value.slice(0, st) + '  ' + editor.value.slice(ed);
            editor.selectionStart = editor.selectionEnd = st + 2;
            editor.dispatchEvent(new Event('input'));
          } else if ((ev.ctrlKey || ev.metaKey) && String(ev.key || '').toLowerCase() === 's') {
            ev.preventDefault();
            flushRpFileSave();
          }
        });
        scrollTarget = editor;
        preview.appendChild(editor);
        requestAnimationFrame(() => editor.focus());
      } else {
        const mdEl = el('div', 'rp-file-md md');
        const txt = String(tab.fileData?.content ?? '');
        mdEl.innerHTML = txt ? md(txt) : '<div class="rp-tree-empty">（空 Markdown 文档）</div>';
        scrollTarget = mdEl;
        preview.appendChild(mdEl);
        if (txt && typeof window.__agyBindPreviewSelectionBar === 'function') {
          window.__agyBindPreviewSelectionBar(mdEl, () => ({
            relPath: tab.selectedFile || '',
            isModal: false,
          }));
        }
      }
      scrollTarget.addEventListener('scroll', () => {
        tab.fileScrollMap.set(rpScrollKey, { top: scrollTarget.scrollTop, left: scrollTarget.scrollLeft });
      }, { passive: true });
      const savedPos = tab.fileScrollMap.get(rpScrollKey);
      if (savedPos) {
        requestAnimationFrame(() => {
          scrollTarget.scrollTop = savedPos.top || 0;
          scrollTarget.scrollLeft = savedPos.left || 0;
        });
      }
    } else {
      const codeEl = el('pre', 'rp-file-code', tab.fileData?.content ?? '');
      const rpScrollKey = `rp:${String(cwd || '').toLowerCase()}|${String(tab.selectedFile || '')}`;
      if (!tab.fileScrollMap) tab.fileScrollMap = new Map();
      codeEl.addEventListener('scroll', () => {
        tab.fileScrollMap.set(rpScrollKey, { top: codeEl.scrollTop, left: codeEl.scrollLeft });
      }, { passive: true });
      preview.appendChild(codeEl);
      if (tab.fileData?.content && typeof window.__agyBindPreviewSelectionBar === 'function') {
        window.__agyBindPreviewSelectionBar(codeEl, () => ({
          relPath: tab.selectedFile || '',
          isModal: false,
        }));
      }
      const savedPos = tab.fileScrollMap.get(rpScrollKey);
      if (savedPos) {
        requestAnimationFrame(() => {
          codeEl.scrollTop = savedPos.top || 0;
          codeEl.scrollLeft = savedPos.left || 0;
        });
      }
    }
  };
  paintPreview();

  const treePane = el('div', 'rp-file-tree');
  treePane.hidden = treeHidden;
  const searchRow = el('div', 'rp-tree-search-row');
  const searchInp = el('input', 'rp-tree-search');
  searchInp.placeholder = '搜索文件';
  searchInp.value = tab.filter || '';
  const refBtn = el('button', 'rp-ico-btn');
  refBtn.type = 'button';
  refBtn.title = '刷新文件树';
  if (window.kimiIcon) refBtn.appendChild(window.kimiIcon('refresh'));
  else refBtn.textContent = '↻';
  searchRow.appendChild(searchInp);
  searchRow.appendChild(refBtn);
  treePane.appendChild(searchRow);

  const treeList = el('div', 'rp-tree-list');
  treePane.appendChild(treeList);

  const loadFileContent = async (rel) => {
    await flushRpFileSave();
    if (/\.(xlsx|xlsm|csv|tsv|docx|pdf|zip)$/i.test(String(rel || '')) && typeof openDocPreviewModal === 'function') {
      const sep = cwd.includes('\\') ? '\\' : '/';
      const fullPath = cwd.replace(/[\\/]+$/, '') + sep + String(rel).replace(/\//g, sep);
      openDocPreviewModal({
        name: String(rel).split(/[\\/]/).pop() || rel,
        localPath: fullPath,
        savedPath: fullPath,
        previewUrl: '/api/fs/local-preview?path=' + encodeURIComponent(fullPath),
      });
      return;
    }
    tab.selectedFile = rel;
    tab.fileCwd = cwd;
    tab.fileLoading = true;
    tab.fileError = null;
    tab._rpSaveStatus = '';
    tab._rpSaveLabel = '';
    paintPreview();
    renderTreeItems();
    saveRightPanelState();
    try {
      const r = await api('/api/fs/read?file=' + encodeURIComponent(rel) + '&cwd=' + encodeURIComponent(cwd));
      tab.fileData = r;
    } catch (e) {
      tab.fileError = e.message;
    } finally {
      tab.fileLoading = false;
      paintPreview();
    }
  };

  function renderTreeItems() {
    if (!treeList.isConnected) return;
    treeList.innerHTML = '';
    const nodes = tab.nodes || [];
    const q = (tab.filter || '').trim().toLowerCase();
    if (!nodes.length) {
      treeList.appendChild(el('div', 'rp-tree-empty', '(空)'));
      return;
    }
    if (q) {
      const matches = nodes.filter((n) => n.name.toLowerCase().includes(q) || n.rel.toLowerCase().includes(q));
      if (!matches.length) {
        treeList.appendChild(el('div', 'rp-tree-empty', '(空)'));
        return;
      }
      for (const n of matches.slice(0, 200)) {
        const btn = el('button', 'rp-tree-item' + (!n.dir && tab.selectedFile === n.rel ? ' on' : ''));
        btn.type = 'button';
        const ic = el('span', 'rp-tree-ico');
        if (window.kimiIcon) ic.appendChild(window.kimiIcon(n.dir ? 'folder-closed' : 'file'));
        btn.appendChild(ic);
        btn.appendChild(el('span', 'rp-tree-name', n.rel));
        btn.addEventListener('click', () => {
          if (n.dir) {
            tab.filter = '';
            searchInp.value = '';
            tab.expandedDirs.add(n.rel);
            renderTreeItems();
          } else {
            loadFileContent(n.rel);
          }
        });
        treeList.appendChild(btn);
      }
      return;
    }

    // Hierarchical render using parent visibility
    const visibleNodes = [];
    for (const n of nodes) {
      const slash = n.rel.lastIndexOf('/');
      if (slash < 0) {
        visibleNodes.push(n);
      } else {
        const parentRel = n.rel.slice(0, slash);
        // Visible only if every ancestor is expanded
        const parts = parentRel.split('/');
        let ok = true;
        let acc = '';
        for (const p of parts) {
          acc = acc ? `${acc}/${p}` : p;
          if (!tab.expandedDirs.has(acc)) { ok = false; break; }
        }
        if (ok) visibleNodes.push(n);
      }
    }
    for (const n of visibleNodes) {
      const btn = el('button', 'rp-tree-item' + (!n.dir && tab.selectedFile === n.rel ? ' on' : ''));
      btn.type = 'button';
      btn.style.paddingLeft = `${8 + n.depth * 14}px`;
      if (n.dir) {
        const car = el('span', 'rp-tree-car' + (tab.expandedDirs.has(n.rel) ? ' open' : ''));
        if (window.kimiIcon) car.appendChild(window.kimiIcon('chevron-right'));
        btn.appendChild(car);
      } else {
        btn.appendChild(el('span', 'rp-tree-car-spacer'));
      }
      const ic = el('span', 'rp-tree-ico');
      if (window.kimiIcon) ic.appendChild(window.kimiIcon(n.dir ? (tab.expandedDirs.has(n.rel) ? 'folder' : 'folder-closed') : 'file'));
      btn.appendChild(ic);
      btn.appendChild(el('span', 'rp-tree-name', n.name));
      btn.addEventListener('click', () => {
        if (n.dir) {
          if (tab.expandedDirs.has(n.rel)) tab.expandedDirs.delete(n.rel);
          else tab.expandedDirs.add(n.rel);
          renderTreeItems();
          saveRightPanelState();
        } else {
          loadFileContent(n.rel);
        }
      });
      treeList.appendChild(btn);
    }
  }

  const refreshTree = async () => {
    treeList.innerHTML = '<div class="rp-tree-empty">加载中…</div>';
    try {
      const r = await api('/api/fs/tree?cwd=' + encodeURIComponent(cwd));
      tab.nodes = r.nodes || [];
      renderTreeItems();
    } catch (e) {
      treeList.innerHTML = '';
      treeList.appendChild(el('div', 'uerr', e.message));
    }
  };

  searchInp.addEventListener('input', () => {
    tab.filter = searchInp.value;
    renderTreeItems();
  });
  refBtn.addEventListener('click', refreshTree);

  split.appendChild(preview);
  split.appendChild(treePane);
  rootWrap.appendChild(split);
  body.appendChild(rootWrap);

  if (!tab.nodes || tab.lastCwd !== cwd) {
    tab.lastCwd = cwd;
    refreshTree();
  } else {
    renderTreeItems();
  }
  if (tab.selectedFile && !tab.fileData && !tab.fileLoading && !tab.fileError) {
    loadFileContent(tab.selectedFile);
  }
}

function resolveSideChatModel(tab) {
  if (!S.bases.length) {
    return { group: null, base: tab.base || S.base || '', effort: tab.effort || S.effort || null, modelId: tab.modelId || S.modelId || '', name: tab.modelId || S.modelId || '选择模型' };
  }
  let g = S.bases.find((x) => x.base === tab.base) || S.bases.find((x) => x.base === S.base) || S.bases[0];
  tab.base = g.base;
  let effObj = g.efforts.find((e) => e.effort === tab.effort);
  if (!effObj) {
    effObj = g.efforts.find((e) => e.effort === S.effort)
      || g.efforts.find((e) => e.effort === g.defaultEffort)
      || g.efforts.find((e) => e.effort === 'medium')
      || g.efforts[0];
  }
  tab.effort = effObj ? (effObj.effort || null) : null;
  tab.modelId = effObj ? effObj.id : (tab.modelId || S.modelId || '');
  return { group: g, base: tab.base, effort: tab.effort, modelId: tab.modelId, name: g.name || tab.modelId };
}

function renderRightSideChatTab(tab, body) {
  if (tab._elapsedTimer) { clearInterval(tab._elapsedTimer); tab._elapsedTimer = null; }
  if (tab._paintRaf) { cancelAnimationFrame(tab._paintRaf); tab._paintRaf = 0; }

  const wrap = el('div', 'rp-sc-shell');
  const feed = el('div', 'rp-sc-feed');
  const dockRightPeek = () => {
    if (rightPeekActive) {
      rightPeekActive = false;
      $('app')?.classList.remove('right-peek');
    }
  };
  wrap.addEventListener('pointerdown', dockRightPeek, { passive: true });

  const isNearBottom = () => (feed.scrollHeight - feed.scrollTop - feed.clientHeight) < 64;
  let livePendingMsg = null;
  let liveRefs = null;

  const ensureElapsedTimer = () => {
    if (tab._elapsedTimer) { clearInterval(tab._elapsedTimer); tab._elapsedTimer = null; }
    if (!tab.busy || !livePendingMsg || !liveRefs || !wrap.isConnected) return;
    tab._elapsedTimer = setInterval(() => {
      if (!tab.busy || !livePendingMsg || !liveRefs || !wrap.isConnected) {
        clearInterval(tab._elapsedTimer);
        tab._elapsedTimer = null;
        return;
      }
      if (livePendingMsg.startedAt) {
        liveRefs.elapsedSpan.textContent = ((Math.max(0, Date.now() - livePendingMsg.startedAt)) / 1000).toFixed(1) + 's';
      }
    }, 200);
  };

  const renderPendingIntoRefs = (refs, m) => {
    if (!refs || !m) return;
    refs.phaseSpan.textContent = m.phaseText || '连接模型中…';
    if (m.startedAt) {
      refs.elapsedSpan.textContent = ((Math.max(0, Date.now() - m.startedAt)) / 1000).toFixed(1) + 's';
    } else {
      refs.elapsedSpan.textContent = '';
    }
    if (m.thought) {
      refs.thoughtDet.hidden = false;
      refs.thoughtBody.textContent = m.thought;
      if (!m.text && !refs.thoughtDet.dataset.userToggled) {
        refs.thoughtDet.open = true;
      } else if (m.text && !refs.thoughtDet.dataset.autoCollapsed && !refs.thoughtDet.dataset.userToggled) {
        refs.thoughtDet.dataset.autoCollapsed = '1';
        refs.thoughtDet.open = false;
      }
    } else {
      refs.thoughtDet.hidden = true;
    }
    if (m.text) {
      refs.mdBox.hidden = false;
      refs.mdBox.innerHTML = md(m.text);
    } else {
      refs.mdBox.hidden = true;
      refs.mdBox.innerHTML = '';
    }
  };

  const paintFeed = () => {
    livePendingMsg = null;
    liveRefs = null;
    if (tab._elapsedTimer) { clearInterval(tab._elapsedTimer); tab._elapsedTimer = null; }
    const stickBottom = isNearBottom() || !feed.childElementCount;
    feed.innerHTML = '';
    if (!tab.messages.length) {
      const hero = el('div', 'rp-sc-hero');
      const ico = el('div', 'rp-sc-hero-ico');
      if (window.kimiIcon) ico.appendChild(window.kimiIcon('vendor-google'));
      hero.appendChild(ico);
      hero.appendChild(el('div', 'rp-sc-hero-title', '侧边聊天'));
      hero.appendChild(el('div', 'rp-sc-hero-sub', '基于当前会话上下文的只读问答，可独立切换模型与思考强度'));
      feed.appendChild(hero);
      return;
    }
    for (const m of tab.messages) {
      if (m.role === 'user') {
        const uBox = el('div', 'rp-sc-user');
        if (m.attachments?.length) {
          const attRow = el('div', 'rp-sc-msg-atts');
          for (const a of m.attachments) attRow.appendChild(el('span', 'rp-sc-att-tag', a.name));
          uBox.appendChild(attRow);
        }
        if (m.text) uBox.appendChild(el('div', null, m.text));
        feed.appendChild(uBox);
      } else {
        const aBox = el('div', 'rp-sc-asst');
        if (m.pending) {
          const statusRow = el('div', 'rp-sc-status');
          statusRow.appendChild(el('span', 'rp-sc-status-dot'));
          const phaseSpan = el('span', 'rp-sc-status-text', m.phaseText || '连接模型中…');
          const elapsedSpan = el('span', 'rp-sc-elapsed', '');
          statusRow.append(phaseSpan, elapsedSpan);

          const thoughtDet = document.createElement('details');
          thoughtDet.className = 'rp-sc-thought';
          thoughtDet.hidden = !m.thought;
          const sum = document.createElement('summary');
          sum.textContent = '思考过程';
          sum.addEventListener('click', () => { thoughtDet.dataset.userToggled = '1'; });
          const thoughtBody = el('div', 'rp-sc-thought-body');
          thoughtDet.append(sum, thoughtBody);

          const mdBox = el('div', 'md');
          mdBox.hidden = !m.text;

          aBox.append(statusRow, thoughtDet, mdBox);
          livePendingMsg = m;
          liveRefs = { statusRow, phaseSpan, elapsedSpan, thoughtDet, thoughtBody, mdBox };
          renderPendingIntoRefs(liveRefs, m);
        } else if (m.error) {
          aBox.appendChild(el('div', 'uerr', m.error));
        } else {
          if (m.thought) {
            const det = document.createElement('details');
            det.className = 'rp-sc-thought';
            const sum = document.createElement('summary');
            sum.textContent = '思考过程';
            det.appendChild(sum);
            const tBody = el('div', 'rp-sc-thought-body');
            tBody.textContent = m.thought;
            det.appendChild(tBody);
            aBox.appendChild(det);
          }
          const mdBox = el('div', 'md');
          mdBox.innerHTML = md(m.text || '(无输出)');
          aBox.appendChild(mdBox);
          if (m.meta && m.meta.ttftMs != null) {
            const metaLine = el('div', 'rp-sc-meta');
            const badge = buildMetaMetricBadge(m.meta, { usage: m.usage }, { stepMode: false });
            if (badge) metaLine.appendChild(badge);
            aBox.appendChild(metaLine);
          }
        }
        feed.appendChild(aBox);
      }
    }
    if (livePendingMsg && liveRefs && tab.busy) ensureElapsedTimer();
    if (stickBottom) feed.scrollTop = feed.scrollHeight;
  };

  const updatePending = (m) => {
    if (!wrap.isConnected) return;
    if (!liveRefs || livePendingMsg !== m) {
      paintFeed();
      return;
    }
    if (tab._paintRaf) return;
    tab._paintRaf = requestAnimationFrame(() => {
      tab._paintRaf = 0;
      if (!wrap.isConnected || !liveRefs || livePendingMsg !== m) return;
      const stick = isNearBottom();
      renderPendingIntoRefs(liveRefs, m);
      if (stick) feed.scrollTop = feed.scrollHeight;
    });
  };

  const compWrap = el('div', 'rp-sc-composer-wrap');
  const comp = el('div', 'rp-sc-composer');
  const chipsRow = el('div', 'rp-sc-chips');
  const renderChips = () => {
    chipsRow.innerHTML = '';
    chipsRow.hidden = !tab.attachments.length;
    tab.attachments.forEach((a, idx) => {
      const ch = el('span', 'rp-sc-chip');
      ch.appendChild(el('span', null, a.name));
      const rm = el('button', 'rp-sc-chip-x', '×');
      rm.type = 'button';
      rm.addEventListener('click', () => {
        tab.attachments.splice(idx, 1);
        renderChips();
        syncSendState();
      });
      ch.appendChild(rm);
      chipsRow.appendChild(ch);
    });
  };
  renderChips();

  const ta = el('textarea', 'rp-sc-input');
  ta.rows = 2;
  ta.placeholder = '询问当前会话相关的问题...';
  ta.value = tab.draft || '';
  ta.addEventListener('focus', dockRightPeek);

  const bar = el('div', 'rp-sc-bar');
  const barLeft = el('div', 'rp-sc-bar-left');
  const picker = el('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.hidden = true;
  picker.addEventListener('change', async () => {
    for (const f of [...(picker.files || [])]) {
      if (tab.attachments.length >= 6) break;
      if (f.type.startsWith('image/')) {
        const dataUrl = await new Promise((res) => {
          const fr = new FileReader();
          fr.onload = () => res(String(fr.result || ''));
          fr.readAsDataURL(f);
        });
        const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
        if (base64) tab.attachments.push({ type: 'image', name: f.name, mimeType: f.type, data: base64 });
      } else {
        const text = await f.text().catch(() => '');
        tab.attachments.push({ type: 'file', name: f.name, text: text.slice(0, 20000) });
      }
    }
    picker.value = '';
    renderChips();
    syncSendState();
  });

  const upBtn = el('button', 'rp-sc-up-btn');
  upBtn.type = 'button';
  upBtn.title = '上传文件';
  if (window.kimiIcon) upBtn.appendChild(window.kimiIcon('attachment'));
  else upBtn.textContent = '📎';
  upBtn.addEventListener('click', () => picker.click());

  const modelBtn = el('button', 'rp-sc-model-btn');
  modelBtn.type = 'button';
  modelBtn.title = '切换侧边聊天模型与思考强度';
  const paintModelBtn = () => {
    const info = resolveSideChatModel(tab);
    modelBtn.innerHTML = '';
    if (info.group && window.vendorIconEl) {
      modelBtn.appendChild(window.vendorIconEl(info.group, 'rp-sc-m-ico'));
    } else if (window.kimiIcon) {
      modelBtn.appendChild(window.kimiIcon('model', 'rp-sc-m-ico'));
    }
    modelBtn.appendChild(el('span', 'rp-sc-m-name', info.name));
    if (info.effort) {
      modelBtn.appendChild(el('span', 'rp-sc-m-eff', EFFORT_LABEL[info.effort] || info.effort));
    }
    if (window.kimiIcon) {
      modelBtn.appendChild(window.kimiIcon('chevron-down', 'rp-sc-m-car'));
    }
  };
  paintModelBtn();

  modelBtn.addEventListener('click', () => {
    if (!S.bases.length) return;
    dockRightPeek();
    openKimiPopup(modelBtn, (menu, done) => {
      const listWrap = el('div', 'kmenu-list');
      const buildList = () => {
        listWrap.innerHTML = '';
        const cur = resolveSideChatModel(tab);
        const starredBases = S.bases.filter((b) => b.starred);
        const otherBases = S.bases.filter((b) => !b.starred);
        const renderBaseRow = (b) => {
          const active = b.base === cur.base;
          const rowBtn = el('button', 'kmenu-row' + (active ? ' on' : ''));
          rowBtn.type = 'button';
          if (window.vendorIconEl) rowBtn.appendChild(window.vendorIconEl(b, 'km-vendor-ico'));
          else if (window.kimiIcon) rowBtn.appendChild(window.kimiIcon('model'));
          const main = el('span', 'km-main');
          main.appendChild(el('span', 'km-title', b.name));
          rowBtn.appendChild(main);
          if (active && window.kimiIcon) {
            const chk = window.kimiIcon('check', 'km-active-chk');
            chk.style.color = 'var(--accent)';
            rowBtn.appendChild(chk);
          }
          rowBtn.addEventListener('click', () => {
            tab.base = b.base;
            if (!b.efforts.some((e) => e.effort === tab.effort)) {
              const pick = b.efforts.find((e) => e.effort === b.defaultEffort)
                || b.efforts.find((e) => e.effort === 'medium')
                || b.efforts[0];
              tab.effort = pick ? (pick.effort || null) : null;
            }
            resolveSideChatModel(tab);
            paintModelBtn();
            done();
          });
          listWrap.appendChild(rowBtn);
        };
        if (starredBases.length) {
          listWrap.appendChild(el('div', 'kmenu-sec', '星标模型'));
          for (const b of starredBases) renderBaseRow(b);
          listWrap.appendChild(el('div', 'kmenu-sep'));
        }
        listWrap.appendChild(el('div', 'kmenu-sec', '可用模型'));
        for (const b of otherBases) renderBaseRow(b);
      };
      buildList();
      menu.appendChild(listWrap);

      const curInfo = resolveSideChatModel(tab);
      const effOpts = curInfo.group ? curInfo.group.efforts.filter((e) => e.effort) : [];
      if (effOpts.length > 1) {
        menu.appendChild(el('div', 'kmenu-sep'));
        const thinkRow = el('div', 'kmenu-think');
        thinkRow.appendChild(el('span', 'kmenu-think-lbl', '思考强度'));
        const seg = el('div', 'kmenu-seg');
        for (const eo of effOpts) {
          const b = el('button', curInfo.effort === eo.effort ? 'on' : '', EFFORT_LABEL[eo.effort] || eo.effort);
          b.type = 'button';
          b.addEventListener('click', () => {
            tab.effort = eo.effort;
            tab.modelId = eo.id;
            paintModelBtn();
            done();
          });
          seg.appendChild(b);
        }
        thinkRow.appendChild(seg);
        menu.appendChild(thinkRow);
      }
    }, 'model-menu');
  });

  const sendBtn = el('button', 'rp-sc-send-btn');
  sendBtn.type = 'button';
  sendBtn.title = '发送问题';

  const syncSendState = () => {
    const hasContent = Boolean((ta.value || '').trim() || tab.attachments.length);
    sendBtn.classList.toggle('is-stop', Boolean(tab.busy));
    sendBtn.disabled = !tab.busy && !hasContent;
    sendBtn.title = tab.busy ? '停止生成' : '发送问题';
    sendBtn.setAttribute('aria-label', sendBtn.title);
    sendBtn.innerHTML = '';
    if (tab.busy) {
      sendBtn.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor"/></svg>';
    } else if (window.kimiIcon) {
      sendBtn.appendChild(window.kimiIcon('send'));
    } else {
      sendBtn.textContent = '↑';
    }
  };
  syncSendState();

  const submitSide = async () => {
    const txt = (ta.value || '').trim();
    if (tab.busy || (!txt && !tab.attachments.length)) return;
    dockRightPeek();
    const picked = resolveSideChatModel(tab);
    const atts = tab.attachments.slice();
    const history = tab.messages.filter((m) => !m.pending && !m.error).map((m) => ({ role: m.role, text: m.text }));
    tab.messages.push({ role: 'user', text: txt, attachments: atts });
    const pendingMsg = {
      role: 'assistant',
      text: '',
      thought: '',
      meta: null,
      usage: null,
      pending: true,
      phaseText: '连接模型中…',
      startedAt: Date.now(),
    };
    tab.messages.push(pendingMsg);
    tab.draft = '';
    ta.value = '';
    tab.attachments = [];
    tab.busy = true;
    const ctrl = new AbortController();
    tab._abortCtrl = ctrl;
    playUiSound('send');
    renderChips();
    tab._syncView?.syncSendState();
    tab._syncView?.paintFeed();

    let gotDone = false;
    const applyEv = (ev) => {
      if (!ev || typeof ev !== 'object') return;
      if (ev.t === 'phase') {
        pendingMsg.phaseText = ev.detail || '思考中…';
        tab._syncView?.updatePending(pendingMsg);
      } else if (ev.t === 'thought') {
        pendingMsg.thought = (pendingMsg.thought || '') + String(ev.text || '');
        if (!pendingMsg.text) pendingMsg.phaseText = '思考中…';
        tab._syncView?.updatePending(pendingMsg);
      } else if (ev.t === 'chunk') {
        pendingMsg.text = (pendingMsg.text || '') + String(ev.text || '');
        pendingMsg.phaseText = '回复中…';
        tab._syncView?.updatePending(pendingMsg);
      } else if (ev.t === 'done') {
        gotDone = true;
        pendingMsg.pending = false;
        pendingMsg.text = ev.reply || pendingMsg.text || '(无回复)';
        pendingMsg.thought = ev.thought || pendingMsg.thought || '';
        pendingMsg.meta = ev.meta || null;
        pendingMsg.usage = ev.usage || null;
      } else if (ev.t === 'error') {
        gotDone = true;
        pendingMsg.pending = false;
        pendingMsg.error = ev.error || '请求失败';
      }
    };

    try {
      const resp = await fetch('/api/side-chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        signal: ctrl.signal,
        body: JSON.stringify({
          tabId: tab.id,
          stream: true,
          sid: S.sid || '',
          cwd: activeWorkspaceCwd(),
          model: picked.modelId || S.modelId || '',
          thought: picked.effort || '',
          prompt: txt,
          attachments: atts,
          history,
        }),
      });
      if (!resp.ok) {
        const errTxt = await resp.text().catch(() => '');
        let errObj = null;
        try { errObj = errTxt ? JSON.parse(errTxt) : null; } catch { /* ignore */ }
        throw new Error(errObj?.error || ('HTTP ' + resp.status));
      }
      const ctype = (resp.headers.get('content-type') || '').toLowerCase();
      if (ctype.includes('text/event-stream') && resp.body) {
        const reader = resp.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const frames = buf.split(/\r?\n\r?\n/);
          buf = frames.pop() || '';
          for (const frame of frames) {
            const dataLines = frame.split(/\r?\n/).filter((l) => l.startsWith('data:'));
            if (!dataLines.length) continue;
            const raw = dataLines.map((l) => l.slice(5).trimStart()).join('\n');
            if (!raw) continue;
            try { applyEv(JSON.parse(raw)); } catch { /* ignore */ }
          }
        }
        buf += dec.decode();
        if (buf.trim()) {
          const dataLines = buf.split(/\r?\n/).filter((l) => l.startsWith('data:'));
          if (dataLines.length) {
            const raw = dataLines.map((l) => l.slice(5).trimStart()).join('\n');
            try { applyEv(JSON.parse(raw)); } catch { /* ignore */ }
          }
        }
        if (!gotDone) {
          pendingMsg.pending = false;
          if (!pendingMsg.text && !pendingMsg.error) {
            pendingMsg.error = '响应连接意外中断';
          }
        }
      } else {
        const res = await resp.json().catch(() => ({}));
        pendingMsg.pending = false;
        pendingMsg.text = res.reply || '(无回复)';
        pendingMsg.thought = res.thought || '';
        pendingMsg.meta = res.meta || null;
        pendingMsg.usage = res.usage || null;
      }
    } catch (e) {
      pendingMsg.pending = false;
      if (e?.name === 'AbortError' || ctrl.signal.aborted) {
        if (!pendingMsg.text) pendingMsg.text = '（已停止生成）';
      } else {
        pendingMsg.error = e?.message || '请求失败';
      }
    } finally {
      if (tab._paintRaf) { cancelAnimationFrame(tab._paintRaf); tab._paintRaf = 0; }
      if (tab._elapsedTimer) { clearInterval(tab._elapsedTimer); tab._elapsedTimer = null; }
      tab.busy = false;
      tab._abortCtrl = null;
      tab._syncView?.syncSendState();
      tab._syncView?.paintFeed();
    }
  };

  ta.addEventListener('input', () => {
    tab.draft = ta.value;
    syncSendState();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submitSide();
    }
  });
  sendBtn.addEventListener('click', () => {
    if (tab.busy) {
      try { tab._abortCtrl?.abort(); } catch { /* ignore */ }
      return;
    }
    submitSide();
  });

  barLeft.appendChild(picker);
  barLeft.appendChild(upBtn);
  barLeft.appendChild(modelBtn);
  bar.appendChild(barLeft);
  bar.appendChild(sendBtn);
  comp.appendChild(chipsRow);
  comp.appendChild(ta);
  comp.appendChild(bar);
  compWrap.appendChild(comp);

  wrap.appendChild(feed);
  wrap.appendChild(compWrap);
  body.appendChild(wrap);

  tab._syncView = { paintFeed, updatePending, syncSendState };
  paintFeed();
}

let lastRpRenderKey = '';
async function renderRightPanel() {
  if (typeof window.__agyHidePreviewSelectionBar === 'function') window.__agyHidePreviewSelectionBar();
  renderRpTabBar();
  const body = $('rpBody');
  if (!body) return;
  const active = getActiveRightTabObj();
  const nextRpKey = active ? `${active.id}:${active.kind}` : 'launcher';
  if (lastRpRenderKey && nextRpKey !== lastRpRenderKey) {
    body.classList.remove('is-tab-entering');
    void body.offsetWidth;
    body.classList.add('is-tab-entering');
  }
  lastRpRenderKey = nextRpKey;
  body.innerHTML = '';
  subRightLiveCtx = null;

  if (!active || active.kind !== 'browser') {
    if (typeof browserLiveState !== 'undefined') browserLiveState.manualActive = false;
    stopBrowserLiveStream();
  }
  if (!active) {
    S.rightTab = 'launcher';
    renderRightLauncher(body);
    return;
  }
  S.rightTab = active.kind;
  if (active.kind === 'agent') {
    S.activeSubagentId = active.agentId;
    renderRightSubagentInspector(body);
    return;
  }
  if (active.kind === 'files') {
    await renderRightFilesTab(active, body);
    return;
  }
  if (active.kind === 'browser') {
    renderRightBrowserTab(active, body);
    return;
  }
  if (active.kind === 'sidechat') {
    renderRightSideChatTab(active, body);
    return;
  }
  if (active.kind === 'swarm') {
    renderRightSwarmTab(active, body);
  }
}

function syncRightSwarmTab() {
  if (S.swarm?.active && !S.rpTabs.some((t) => t.kind === 'swarm')) {
    S.rpTabs.push({ id: 'swarm-' + (++rpSeq), kind: 'swarm', title: '蜂群看板' });
  }
  if ($('rightPanel') && !$('rightPanel').hidden && S.rightTab === 'swarm') {
    const body = $('rpBody');
    const prevScroll = body?.querySelector('.sw-scroll')?.scrollTop || 0;
    const prevWasBottom = (() => {
      const sc = body?.querySelector('.sw-scroll');
      return !sc || (sc.scrollHeight - sc.scrollTop - sc.clientHeight) < 40;
    })();
    const prevFocus = document.activeElement?.classList?.contains('sw-compose-inp');
    renderRightPanel().then(() => {
      const nextSc = $('rpBody')?.querySelector('.sw-scroll');
      if (nextSc) {
        nextSc.scrollTop = prevWasBottom ? nextSc.scrollHeight : prevScroll;
      }
      if (prevFocus) $('rpBody')?.querySelector('.sw-compose-inp')?.focus();
    });
  } else {
    renderRpTabBar();
  }
}

function renderRightSwarmTab(_tab, body) {
  body.innerHTML = '';
  const sw = S.swarm;
  const members = [...S.subagents.values()];
  const wrap = el('div', 'swarm-board');
  const scrollBox = el('div', 'sw-scroll');
  if (!sw && !members.length) {
    scrollBox.appendChild(el('div', 'uload', '当前会话暂无蜂群协作记录；切换到蜂群模式或派发多子代理后将在这里汇总进度与留言'));
    wrap.appendChild(scrollBox);
    body.appendChild(wrap);
    return;
  }
  const doneCnt = members.filter((x) => x.status === 'completed').length;
  const runCnt = members.filter((x) => x.status === 'running').length;
  const failCnt = members.filter((x) => x.status === 'failed' || x.status === 'cancelled').length;

  const ov = el('div', 'sw-overview');
  const ovTop = el('div', 'sw-ov-top');
  ovTop.appendChild(el('span', 'sw-ov-title', sw?.title || '蜂群协作看板'));
  ovTop.appendChild(el('span', 'sw-ov-stat', `完成 ${doneCnt}/${members.length}${runCnt ? ` · 进行中 ${runCnt}` : ''}${failCnt ? ` · 失败/停 ${failCnt}` : ''}`));
  ov.appendChild(ovTop);
  if (sw?.goal) ov.appendChild(el('div', 'sw-ov-goal', sw.goal));
  scrollBox.appendChild(ov);

  if (members.length) {
    scrollBox.appendChild(el('div', 'sw-sec-hd', `成员花名册（${members.length}，可拖动卡片进输入框 @ 引用）`));
    const roster = el('div', 'sw-roster');
    for (const sub of members) {
      const mRow = el('div', 'sw-member-row');
      const card = buildSubagentCardNode(sub);
      const stInfo = typeof subagentOverviewStatus === 'function'
        ? subagentOverviewStatus(sub)
        : { key: sub.status || 'completed', label: sub.status === 'running' ? '运行中' : '已完成' };
      const badge = el('span', `sw-member-status ${stInfo.key}`);
      badge.appendChild(el('span', 'sw-member-dot'));
      badge.appendChild(el('span', null, stInfo.label));
      card.appendChild(badge);
      mRow.appendChild(card);
      if (sub.status === 'running' && S.sid) {
        const stopBtn = el('button', 'sw-member-stop', '停止');
        stopBtn.type = 'button';
        stopBtn.title = `停止成员 ${sub.description || ''}`;
        stopBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          stopBtn.disabled = true;
          api('/api/session/' + S.sid + '/subagent/' + encodeURIComponent(sub.id) + '/stop', { method: 'POST' })
            .catch((err) => { stopBtn.disabled = false; toast(err.message); });
        });
        mRow.appendChild(stopBtn);
      }
      roster.appendChild(mRow);
    }
    scrollBox.appendChild(roster);
  }

  const posts = Array.isArray(sw?.posts) ? sw.posts : [];
  scrollBox.appendChild(el('div', 'sw-sec-hd', `共享留言板（${posts.length}）`));
  const pList = el('div', 'sw-posts');
  if (!posts.length) {
    pList.appendChild(el('div', 'uload', '暂无成员互发留言'));
  } else {
    for (const post of posts) {
      const card = el('div', 'sw-post');
      const hd = el('div', 'sw-post-hd');
      hd.appendChild(el('span', 'sw-post-from', post.from || '成员'));
      if (post.to) {
        hd.appendChild(el('span', 'sw-post-arrow', '→'));
        hd.appendChild(el('span', 'sw-post-to', post.to));
      }
      if (post.ts) hd.appendChild(el('span', 'sw-post-time', fmtMsgTime(post.ts)));
      card.appendChild(hd);
      const b = el('div', 'sw-post-body md');
      b.innerHTML = md(post.text || '');
      card.appendChild(b);
      pList.appendChild(card);
    }
  }
  scrollBox.appendChild(pList);
  wrap.appendChild(scrollBox);

  if (S.sid) {
    const compose = el('div', 'sw-compose');
    const cInp = el('input', 'sw-compose-inp');
    cInp.type = 'text';
    cInp.placeholder = '向蜂群留言或补充指挥…';
    cInp.value = S._swarmComposeDraft || '';
    cInp.addEventListener('input', () => { S._swarmComposeDraft = cInp.value; });
    const cBtn = el('button', 'sw-compose-btn', '发送');
    cBtn.type = 'button';
    const submitSwarmPost = async () => {
      const txt = cInp.value.trim();
      if (!txt || cBtn.disabled) return;
      cBtn.disabled = true;
      cInp.disabled = true;
      try {
        await api('/api/session/' + S.sid + '/swarm_post', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: txt }),
        });
        cInp.value = '';
        S._swarmComposeDraft = '';
      } catch (err) {
        toast(err.message);
      } finally {
        cBtn.disabled = false;
        cInp.disabled = false;
        cInp.focus();
      }
    };
    cBtn.addEventListener('click', submitSwarmPost);
    cInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        submitSwarmPost();
      }
    });
    compose.appendChild(cInp);
    compose.appendChild(cBtn);
    wrap.appendChild(compose);
  }
  body.appendChild(wrap);
}

/* ── settings controller ── */
let settingsCtrl = null;
function openSettings(id) {
  closeMenu();
  if ($('settingsBtn')) $('settingsBtn').classList.add('on');
  settingsCtrl.open(id);
}
function closeSettings() {
  closeMenu();
  if ($('settingsBtn')) $('settingsBtn').classList.remove('on');
  settingsCtrl.close();
}

/* ── sidebar toggle (desktop + mobile drawer + hover peek) ── */
function isMobile() { return window.matchMedia('(max-width: 860px)').matches; }
function closeMobileDrawer() { $('app').classList.remove('mobile-open'); }

// 移动端侧边栏按钮：不依赖滑动手势，点一下就能开/关
$('topbarSideBtn')?.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  const app = $('app');
  if (!app) return;
  if (app.classList.contains('mobile-open')) { closeMobileDrawer(); return; }
  try { if (typeof clearSidePeekImmediate === 'function') clearSidePeekImmediate(); } catch { /* ignore */ }
  try { if (typeof closeRightPanel === 'function') closeRightPanel(); } catch { /* ignore */ }
  app.classList.add('mobile-open');
  if (typeof applyPinnedHeight === 'function') applyPinnedHeight(UI.pinnedHeight);
  if (typeof restoreSidebarScroll === 'function') restoreSidebarScroll();
});

let sidePeekExitAnimTimer = null;
let sideCollapseAnimTimer = null;
let rightPeekActive = false;
let rightCloseAnimTimer = null;
let sidePeekSuppressedUntilLeave = false;
let rightPeekSuppressedUntilLeave = false;

function getLeftPeekCoverageW() {
  return clampSidebarWidth(UI.sidebarWidth);
}

function getLeftPeekOpenTriggerW() {
  return Math.max(1, Math.round(getLeftPeekCoverageW() / 3));
}

function getLeftPeekLeaveLimitX() {
  const leftW = getLeftPeekCoverageW();
  const rect = $('side')?.getBoundingClientRect();
  const baseRight = Math.max((rect && rect.width > 0) ? rect.right : 0, leftW);
  return baseRight + Math.round(leftW / 3) + 5;
}

function getRightPeekCoverageW() {
  return Math.max(getRightPanelMinW(), Math.min(getRightPanelMaxW(), Number(UI.rightWidth) || getDefaultRightPanelW()));
}

function getRightPeekOpenTriggerW() {
  return Math.max(1, Math.round(getRightPeekCoverageW() / 3));
}

function getRightPeekLeaveLimitX() {
  const rightW = getRightPeekCoverageW();
  const rect = $('rightPanel')?.getBoundingClientRect();
  const baseLeft = Math.min((rect && rect.width > 0) ? rect.left : window.innerWidth, window.innerWidth - rightW);
  return Math.max(0, baseLeft - Math.round(rightW / 3) - 5);
}

function clearSidePeekImmediate() {
  clearTimeout(sidePeekExitAnimTimer);
  clearTimeout(sideCollapseAnimTimer);
  sidePeekExitAnimTimer = null;
  sideCollapseAnimTimer = null;
  const app = $('app');
  if (app) app.classList.remove('side-peek', 'side-peek-closing', 'side-closing', 'side-opening');
}

function openSidePeek() {
  const app = $('app');
  if (!app || isMobile() || UI.sidebarAutoHide === false || !app.classList.contains('collapsed')) return;
  clearTimeout(sidePeekExitAnimTimer);
  sidePeekExitAnimTimer = null;
  applySidebarWidth(UI.sidebarWidth);
  app.classList.remove('side-peek-closing');
  app.classList.add('side-peek');
  if (typeof applyPinnedHeight === 'function') applyPinnedHeight(UI.pinnedHeight);
  if (typeof restoreSidebarScroll === 'function') restoreSidebarScroll();
}

function closeSidePeekWithAnim() {
  const app = $('app');
  if (!app || !app.classList.contains('side-peek')) return;
  clearTimeout(sidePeekExitAnimTimer);
  app.classList.remove('side-peek');
  app.classList.add('side-peek-closing');
  sidePeekExitAnimTimer = setTimeout(() => {
    sidePeekExitAnimTimer = null;
    app.classList.remove('side-peek-closing');
  }, 160);
}

function isSidePeekPinnedByInteraction() {
  if ($('sideResizer')?.classList.contains('dragging')) return true;
  if ($('sideSplitResizer')?.classList.contains('dragging')) return true;
  if (openCtxEl && openCtxEl.isConnected) return true;
  if ($('acctPopover') && !$('acctPopover').hidden) return true;
  return false;
}

function isRightPeekPinnedByInteraction() {
  if ($('rightResizer')?.classList.contains('dragging')) return true;
  const rp = $('rightPanel');
  if (!rp) return false;
  if (rp.querySelector('.rp-gear-pop')) return true;
  if (document.querySelector('.kmenu')) return true;
  if (document.activeElement && rp.contains(document.activeElement)) return true;
  const activeTab = typeof getActiveRightTabObj === 'function' ? getActiveRightTabObj() : null;
  if (activeTab?.kind === 'files' && activeTab.gearOpen) return true;
  if (activeTab?.kind === 'sidechat' && (activeTab.busy || activeTab.messages.length > 0 || (activeTab.draft || '').trim().length > 0)) return true;
  return false;
}

function openRightPeek() {
  if (isMobile()) return;
  const rp = $('rightPanel');
  if (!rp || (!rp.hidden && !rp.classList.contains('is-closing'))) return;
  applyRightWidth(UI.rightWidth);
  openRightPanel(null, { peek: true });
}

function toggleSidebar() {
  const app = $('app');
  if (!app) return;
  if (isMobile()) {
    clearSidePeekImmediate();
    if (!app.classList.contains('mobile-open')) closeRightPanel();
    app.classList.toggle('mobile-open');
    return;
  }
  if (UI.sidebarAutoHide === false) {
    clearSidePeekImmediate();
    const willExpand = app.classList.contains('collapsed');
    app.classList.toggle('collapsed', !willExpand);
    if (willExpand) {
      applySidebarWidth(UI.sidebarWidth);
      if (typeof applyPinnedHeight === 'function') applyPinnedHeight(UI.pinnedHeight);
      if (typeof restoreSidebarScroll === 'function') restoreSidebarScroll();
    }
    return;
  }
  app.classList.add('collapsed');
  if (app.classList.contains('side-peek')) {
    sidePeekSuppressedUntilLeave = true;
    closeSidePeekWithAnim();
  } else {
    sidePeekSuppressedUntilLeave = false;
    openSidePeek();
  }
}

if ($('side')) {
  $('side').addEventListener('mouseleave', (e) => {
    const app = $('app');
    if (!app || UI.sidebarAutoHide === false || !app.classList.contains('side-peek') || isMobile()) return;
    if (isSidePeekPinnedByInteraction()) return;
    const rt = e.relatedTarget;
    if (rt && ($('side')?.contains(rt) || rt === $('sideResizer'))) return;
    if (rt && Number.isFinite(e.clientX) && e.clientX <= getLeftPeekLeaveLimitX()) return;
    closeSidePeekWithAnim();
  });
}
if ($('rightPanel')) {
  $('rightPanel').addEventListener('mouseleave', (e) => {
    if (!rightPeekActive || isMobile()) return;
    if (isRightPeekPinnedByInteraction()) return;
    const rt = e.relatedTarget;
    if (rt && ($('rightPanel')?.contains(rt) || rt === $('rightResizer'))) return;
    if (rt && Number.isFinite(e.clientX) && e.clientX >= getRightPeekLeaveLimitX()) return;
    closeRightPanel();
  });
}
function isPointerInsideConvToc(e) {
  if (e?.target?.closest?.('#convToc, .toc-directory')) return true;
  const toc = $('convToc');
  if (!toc || toc.hidden) return false;
  const x = Number(e?.clientX);
  const y = Number(e?.clientY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const inBox = (node, pad = 0) => {
    if (!node) return false;
    const r = node.getBoundingClientRect();
    return r.width > 0 && r.height > 0
      && x >= r.left - pad && x <= r.right + pad
      && y >= r.top - pad && y <= r.bottom + pad;
  };
  if (inBox(toc, 2)) return true;
  const dir = toc.querySelector('.toc-directory');
  if (dir && (dir.classList.contains('open') || toc.classList.contains('is-dir-open') || toc.matches(':hover'))) {
    if (inBox(dir, 0)) return true;
    const tr = toc.getBoundingClientRect();
    const dr = dir.getBoundingClientRect();
    if (tr.width > 0 && dr.width > 0) {
      const gapL = Math.min(tr.right, dr.right) - 2;
      const gapR = Math.max(tr.left, dr.left) + 2;
      const gapT = Math.min(tr.top, dr.top) - 4;
      const gapB = Math.max(tr.bottom, dr.bottom) + 4;
      if (x >= gapL && x <= gapR && y >= gapT && y <= gapB) return true;
    }
  }
  return false;
}

document.addEventListener('pointermove', (e) => {
  if (isMobile()) return;
  const app = $('app');
  if (!app) return;
  const modalOpen = $('settings')?.hidden === false
    || isGeminiModalOpen()
    || isDocPreviewOpen()
    || ($('usagePopover') && !$('usagePopover').hidden)
    || ($('acctPopover') && !$('acctPopover').hidden)
    || Boolean(document.querySelector('.kmenu, .ctx-menu, .emoji-pop'));
  const inConvToc = isPointerInsideConvToc(e);

  if (UI.sidebarAutoHide !== false) {
    const leftOpenW = getLeftPeekOpenTriggerW();
    if (!inConvToc && e.clientX > leftOpenW) sidePeekSuppressedUntilLeave = false;

    if (app.classList.contains('collapsed')) {
      if (!app.classList.contains('side-peek')) {
        if (!inConvToc && e.clientX <= leftOpenW && !modalOpen && e.buttons === 0 && !sidePeekSuppressedUntilLeave) {
          openSidePeek();
        }
      } else if (!isSidePeekPinnedByInteraction()) {
        const sideEl = $('side');
        const resizerEl = $('sideResizer');
        const t = e.target;
        const insideLeft = (sideEl && sideEl.contains(t)) || t === resizerEl;
        if (e.clientX > getLeftPeekLeaveLimitX() && !insideLeft) {
          closeSidePeekWithAnim();
        }
      }
    }
  }

  const rp = $('rightPanel');
  if (rp) {
    const rightOpenW = getRightPeekOpenTriggerW();
    const inRightX = e.clientX >= window.innerWidth - rightOpenW;
    const belowTopThird = e.clientY >= window.innerHeight / 3;
    if (!inRightX || !belowTopThird) rightPeekSuppressedUntilLeave = false;

    if (rp.hidden || rp.classList.contains('is-closing')) {
      if (!inConvToc && inRightX && belowTopThird && !modalOpen && e.buttons === 0 && !rightPeekSuppressedUntilLeave) {
        openRightPeek();
      }
    } else if (rightPeekActive && !isRightPeekPinnedByInteraction()) {
      const t = e.target;
      const insideRight = rp.contains(t) || t === $('rightResizer');
      if (e.clientX < getRightPeekLeaveLimitX() && !insideRight) {
        closeRightPanel();
      }
    }
  }
}, { passive: true });
document.addEventListener('mouseleave', () => {
  if (UI.sidebarAutoHide !== false && $('app')?.classList.contains('side-peek') && !isSidePeekPinnedByInteraction()) {
    closeSidePeekWithAnim();
  }
  if (rightPeekActive && !isRightPeekPinnedByInteraction()) {
    closeRightPanel();
  }
});
$('sideBackdrop').addEventListener('click', () => {
  closeMobileDrawer();
  if (isMobile()) closeRightPanel();
});

(() => {
  let sx = 0;
  let sy = 0;
  let st = 0;
  let tracking = false;
  const canScrollX = (node) => {
    let cur = node && node.nodeType === 1 ? node : node?.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const tag = cur.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return true;
      // 只有“确实能横向滚一段”才算拦截。原来用 +4px：真机上字体/亚像素差异很容易
      // 让 scrollWidth 比 clientWidth 大几个像素，整块区域的手势就被判成滚动而失效。
      if (cur.scrollWidth - cur.clientWidth >= 24) {
        const ovx = getComputedStyle(cur).overflowX;
        if (ovx === 'auto' || ovx === 'scroll') return true;
      }
      cur = cur.parentElement;
    }
    return false;
  };
  const SWIPE_MIN_DX = 36;
  const SWIPE_RATIO = 1.15;
  const swipeHit = (dx, dy, dt) => {
    if (Math.abs(dx) < SWIPE_MIN_DX) return false;
    if (Math.abs(dx) <= Math.abs(dy) * SWIPE_RATIO) return false;
    if (dt > 900 && Math.abs(dx) < 64) return false;
    return true;
  };
  const applySwipe = (dx) => {
    const app = $('app');
    const rp = $('rightPanel');
    const leftOpen = Boolean(app?.classList.contains('mobile-open'));
    const rightOpen = Boolean(rp && !rp.hidden && !rp.classList.contains('is-closing'));
    if (leftOpen) {
      if (dx < 0) closeMobileDrawer();
    } else if (rightOpen) {
      if (dx > 0) closeRightPanel();
    } else if (dx > 0) {
      clearSidePeekImmediate();
      app?.classList.add('mobile-open');
    } else {
      openRightPanel();
    }
  };
  document.addEventListener('touchstart', (e) => {
    tracking = false;
    if (!isMobile() || e.touches.length !== 1) return;
    if ($('settings')?.hidden === false || isGeminiModalOpen() || isDocPreviewOpen() || lightboxState) return;
    if (canScrollX(e.target)) return;
    const t = e.touches[0];
    sx = t.clientX;
    sy = t.clientY;
    st = Date.now();
    tracking = true;
  }, { passive: true });
  document.addEventListener('touchcancel', (e) => {
    // 有些浏览器/系统手势会在滑动途中把触摸判成 cancel。只要横移已经足够，照样执行。
    if (!tracking) return;
    tracking = false;
    const t = e.changedTouches?.[0] || e.touches?.[0];
    if (!t || !isMobile()) return;
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    if (Math.abs(dx) < 80 || Math.abs(dx) <= Math.abs(dy) * SWIPE_RATIO) return;
    applySwipe(dx);
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!tracking || !isMobile()) return;
    tracking = false;
    const t = e.changedTouches?.[0];
    if (!t) return;
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    const dt = Date.now() - st;
    if (!swipeHit(dx, dy, dt)) return;
    applySwipe(dx);
  }, { passive: true });
})();

// 左键在本地有扩展时内嵌打开、无扩展或远程访问时直接网页打开 Gemini；右键可选独立小窗、新标签页或本地侧边问答。
if ($('geminiChatToggle')) {
  $('geminiChatToggle').addEventListener('click', (e) => {
    e.preventDefault();
    toggleGeminiModal();
  });
  $('geminiChatToggle').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const gemBtn = $('geminiChatToggle');
    openKimiPopup(gemBtn, (menu, done) => {
      const addItem = (ico, title, desc, fn) => {
        const b = el('button', 'kmenu-row');
        b.type = 'button';
        if (window.kimiIcon) b.appendChild(window.kimiIcon(ico));
        const main = el('span', 'km-main');
        main.appendChild(el('span', 'km-title', title));
        if (desc) main.appendChild(el('span', 'km-desc', desc));
        b.appendChild(main);
        b.addEventListener('click', () => { done(); fn(); });
        menu.appendChild(b);
      };
      addItem('vendor-google', '独立小窗打开 Gemini 网页版', '打开 gemini.google.com 独立小窗', () => openGeminiWebWindow());
      addItem('browser', '新标签页打开 Gemini 网页版', '在浏览器新标签页中直接打开', () => {
        const w = window.open(buildGeminiWebUrl(), '_blank', 'noopener,noreferrer');
        if (!w) toast('弹窗被浏览器拦截，请允许本站弹窗后重试');
      });
      addItem('chat-bubble', '本地侧边上下文问答', '基于当前 CLI 会话的只读侧边问答', () => {
        const existing = S.rpTabs.find((t) => t.kind === 'sidechat');
        if (existing) {
          S.rpActiveId = existing.id;
          S.rightTab = 'sidechat';
          openRightPanel();
        } else {
          openRightPanel('sidechat');
        }
      });
    }, 'gemini-quick-menu');
  });
}
function closeRightPanel(opts = {}) {
  if (typeof window.__agyHidePreviewSelectionBar === 'function') window.__agyHidePreviewSelectionBar();
  const rp = $('rightPanel');
  const app = $('app');
  if (opts && opts.manual) {
    rightPeekSuppressedUntilLeave = true;
    if ((S.busy || (typeof isBrowserTaskActive === 'function' && isBrowserTaskActive()))
      && (S.rightTab === 'browser' || S.browserPanelAutoOpened || S.browserAutoOpenedTab)) {
      S.browserAutoOpenSuppressedInTurn = true;
    }
    S.browserPanelAutoOpened = false;
    S.browserAutoOpenedTab = false;
    S.browserPrevTabId = null;
    if (typeof cancelBrowserPanelAutoClose === 'function') cancelBrowserPanelAutoClose();
  }
  if (!rp || rp.hidden) {
    rightPeekActive = false;
    app?.classList.remove('right-peek', 'mobile-right-open');
    saveRightPanelState();
    return;
  }
  const wasPeek = rightPeekActive;
  rightPeekActive = false;
  app?.classList.remove('mobile-right-open');
  for (const [, node] of S.subagentNodes) node.classList.remove('active');
  animateOutAndHide(rp, 180, () => {
    if (!rightPeekActive) app?.classList.remove('right-peek');
    if (typeof browserLiveState !== 'undefined') browserLiveState.manualActive = false;
    stopBrowserLiveStream();
    syncRightPanelIcon();
    if (!wasPeek || opts?.manual) saveRightPanelState();
  });
  if (!wasPeek || opts?.manual) {
    try {
      const prev = readJson(RIGHT_PANEL_STATE_KEY);
      if (prev && prev.open) localStorage.setItem(RIGHT_PANEL_STATE_KEY, JSON.stringify({ ...prev, open: false }));
    } catch { /* ignore */ }
  }
}
if ($('rpEdgeClose')) {
  $('rpEdgeClose').addEventListener('pointerdown', (e) => { e.stopPropagation(); });
  $('rpEdgeClose').addEventListener('click', (e) => {
    e.stopPropagation();
    closeRightPanel({ manual: true });
  });
}
if ($('bgAgentsBtn')) {
  $('bgAgentsBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    S.bgAgentsPopOpen = !S.bgAgentsPopOpen;
    if (S.bgAgentsPopOpen) {
      closeUsagePopover();
      if (S.stepsExpanded) {
        S.stepsExpanded = false;
        renderStepsDock();
      }
    }
    $('bgAgentsBtn').setAttribute('aria-expanded', S.bgAgentsPopOpen ? 'true' : 'false');
    renderBgAgentsBar();
    if (S.bgAgentsPopOpen) {
      clampBarPopoverPosition($('bgAgentsPopover'));
      requestAnimationFrame(() => clampBarPopoverPosition($('bgAgentsPopover')));
    }
  });
  document.addEventListener('click', (e) => {
    const bar = $('bgAgentsBar');
    if (bar && !e.composedPath().includes(bar)) {
      if (S.bgAgentsPopOpen) {
        S.bgAgentsPopOpen = false;
        $('bgAgentsBtn')?.setAttribute('aria-expanded', 'false');
        renderBgAgentsBar();
      }
      if (S.stepsExpanded) {
        S.stepsExpanded = false;
        renderStepsDock();
      }
    }
  });
}

/* ── sidebar resizer (Kimi Code 1:1) ── */
if ($('sideResizer')) {
  const resizer = $('sideResizer');
  resizer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || isMobile()) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = $('side') ? $('side').getBoundingClientRect().width : (Number(UI.sidebarWidth) || 256);
    resizer.classList.add('dragging');
    const onMove = (mv) => {
      const nextW = clampSidebarWidth(startW + (mv.clientX - startX));
      UI.sidebarWidth = nextW;
      applySidebarWidth(nextW);
    };
    const onUp = (up) => {
      resizer.classList.remove('dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      saveUI();
      if ($('app')?.classList.contains('side-peek') && !isSidePeekPinnedByInteraction() && up && Number.isFinite(up.clientX)) {
        if (up.clientX > getLeftPeekLeaveLimitX()) closeSidePeekWithAnim();
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  resizer.addEventListener('dblclick', () => {
    UI.sidebarWidth = 256;
    applySidebarWidth(256);
    saveUI();
  });
}

if ($('sideSplitResizer')) {
  const splitResizer = $('sideSplitResizer');
  splitResizer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const pinnedList = $('pinnedList');
    if (!pinnedList || $('pinnedWrap')?.hidden) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = pinnedList.getBoundingClientRect().height;
    splitResizer.classList.add('dragging');
    $('side')?.classList.add('is-resizing-split');
    const onMove = (mv) => {
      const { minH, maxH } = getPinnedListHeightBounds();
      const nextH = Math.max(minH, Math.min(maxH, Math.round(startH + (mv.clientY - startY))));
      UI.pinnedHeight = nextH;
      applyPinnedHeight(nextH);
    };
    const onUp = () => {
      splitResizer.classList.remove('dragging');
      $('side')?.classList.remove('is-resizing-split');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      saveUI();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  splitResizer.addEventListener('dblclick', () => {
    UI.pinnedHeight = null;
    applyPinnedHeight(null);
    saveUI();
  });
  window.addEventListener('resize', () => {
    if (UI.pinnedHeight) applyPinnedHeight(UI.pinnedHeight);
  });
}

if ($('rightResizer')) {
  const resizer = $('rightResizer');
  resizer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || isMobile()) return;
    e.preventDefault();
    const startX = e.clientX;
    const panel = $('rightPanel');
    const startW = panel ? panel.getBoundingClientRect().width : (Number(UI.rightWidth) || 380);
    resizer.classList.add('dragging');
    const onMove = (mv) => {
      const maxW = getRightPanelMaxW();
      const minW = getRightPanelMinW();
      const nextW = Math.max(minW, Math.min(maxW, Math.round(startW - (mv.clientX - startX))));
      UI.rightWidth = nextW;
      applyRightWidth(nextW);
    };
    const onUp = (up) => {
      resizer.classList.remove('dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      saveUI();
      if (rightPeekActive && !isRightPeekPinnedByInteraction() && up && Number.isFinite(up.clientX)) {
        if (up.clientX < getRightPeekLeaveLimitX()) closeRightPanel();
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  resizer.addEventListener('dblclick', () => {
    const defW = getDefaultRightPanelW();
    UI.rightWidth = defW;
    applyRightWidth(defW);
    saveUI();
  });
  window.addEventListener('resize', () => {
    if (!isMobile()) applyRightWidth(UI.rightWidth);
  });
}

window.__agyOpenSideChatWithQuote = function (snippet) {
  const existing = S.rpTabs.find((t) => t.kind === 'sidechat');
  const tab = existing || activateOrCreateRightTab('sidechat');
  if (!tab) return;
  const text = String(snippet || '').trim();
  if (text) {
    const prev = String(tab.draft || '').trim();
    tab.draft = prev ? `${prev}\n\n${text}` : text;
  }
  S.rpActiveId = tab.id;
  S.rightTab = 'sidechat';
  openRightPanel(null, { peek: false });
  requestAnimationFrame(() => {
    const scInp = $('rpBody')?.querySelector('.rp-sc-input');
    if (scInp) {
      scInp.focus();
      try {
        const len = scInp.value.length;
        scInp.setSelectionRange(len, len);
      } catch { /* ignore */ }
    }
  });
};

(() => {
  let wasMobileViewport = isMobile();
  window.addEventListener('resize', () => {
    const mobileNow = isMobile();
    const app = $('app');
    if (!mobileNow && (wasMobileViewport || app?.classList.contains('mobile-open') || app?.classList.contains('mobile-right-open'))) {
      if (app) app.classList.remove('mobile-open', 'mobile-right-open');
      if (typeof applySidebarAutoHide === 'function') applySidebarAutoHide();
      if (typeof syncRightPanelIcon === 'function') syncRightPanelIcon();
    }
    wasMobileViewport = mobileNow;
  });
})();

