'use strict';

/* ── topbar actions & context ring ── */

let tocScrollRaf = null;
if ($('scroll')) {
  $('scroll').addEventListener('scroll', () => {
    if (tocScrollRaf) return;
    tocScrollRaf = requestAnimationFrame(() => {
      tocScrollRaf = null;
      syncActiveTocTick();
    });
  }, { passive: true });
}


/* ── wiring ── */
$('send').addEventListener('click', () => send());
$('stop').addEventListener('click', async () => {
  if (!S.sid) return;
  markLocalTurnStopped('user');
  setStatus('已停止');
  try {
    await api('/api/session/' + S.sid + '/cancel', { method: 'POST' });
  } catch { /* ignore */ }
  if (!S.es || S.es.readyState !== EventSource.OPEN) finish(false);
});
$('new').addEventListener('click', () => {
  closeMobileDrawer();
  newSession().catch((e) => setStatus(e.message, true));
});
async function addWorkspaceAndSwitch(dirPath, startFresh) {
  const clean = String(dirPath || '').trim();
  if (!clean) return false;
  const k = normWsKey(clean);
  const prev = S.serverSettings?.workspaces || [];
  const next = [...new Set([...prev, clean])];
  const nextHidden = (S.serverSettings?.hiddenWorkspaces || []).map(normWsKey).filter((h) => h !== k);
  const r = await api('/api/settings', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaces: next, hiddenWorkspaces: nextHidden }),
  });
  if (r.settings) S.serverSettings = r.settings;
  const added = r.settings?.workspaces?.find((w) => w.toLowerCase() === clean.toLowerCase()) || clean;
  if (!r.settings?.workspaces?.some((w) => w.toLowerCase() === clean.toLowerCase())) {
    toast('目录不存在或无法访问');
    return false;
  }
  S.draftCwd = added;
  renderSessions(lastSessions);
  if (startFresh) {
    closeMobileDrawer();
    await newSession(added);
  } else {
    setWsName(S.currentTitle || '新会话', added);
  }
  return true;
}

function openWorkspaceModal(mode) {
  const isCreate = mode === 'create';
  const bd = el('div', 'confirm-backdrop');
  const dlg = el('div', 'confirm-dialog proj-dlg');
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-modal', 'true');

  const hd = el('div', 'confirm-hd');
  hd.appendChild(el('h3', 'confirm-title', isCreate ? '新建项目' : '打开本地文件夹'));
  const xBtn = el('button', 'confirm-close', '×');
  xBtn.type = 'button';
  hd.appendChild(xBtn);
  dlg.appendChild(hd);

  let nameInp = null;
  if (isCreate) {
    nameInp = el('input', 'set-input full');
    nameInp.placeholder = '输入新项目文件夹名称（如 my-project）';
    dlg.appendChild(nameInp);
  }

  const pathBar = el('div', 'proj-path-bar');
  const pathInp = el('input', 'set-input');
  pathInp.placeholder = isCreate ? '存放父目录路径' : '输入或选择项目文件夹路径';
  const initDir = S.draftCwd || S.serverSettings?.cwd || '';
  pathInp.value = isCreate && initDir ? initDir.replace(/[\\/][^\\/]+[\\/]?$/, '') || initDir : initDir;
  const upBtn = el('button', 'sval-sm', '↑ 上级');
  upBtn.type = 'button';
  pathBar.appendChild(pathInp);
  pathBar.appendChild(upBtn);
  if (!isCreate) {
    const mkNewBtn = el('button', 'sval-sm', '＋ 新建');
    mkNewBtn.type = 'button';
    mkNewBtn.addEventListener('click', () => {
      document.removeEventListener('keydown', onKey, true);
      bd.remove();
      openWorkspaceModal('create');
    });
    pathBar.appendChild(mkNewBtn);
  }
  dlg.appendChild(pathBar);

  const dirList = el('div', 'proj-dir-list');
  dirList.appendChild(el('div', 'set-hint', '正在读取目录…'));
  dlg.appendChild(dirList);

  const acts = el('div', 'confirm-acts');
  const okBtn = el('button', 'confirm-primary', isCreate ? '创建并打开' : '打开文件夹');
  okBtn.type = 'button';
  acts.appendChild(okBtn);
  dlg.appendChild(acts);

  bd.appendChild(dlg);
  document.body.appendChild(bd);

  let curParent = null;
  const closeDlg = () => {
    document.removeEventListener('keydown', onKey, true);
    bd.remove();
  };
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); closeDlg(); } };
  document.addEventListener('keydown', onKey, true);
  bd.addEventListener('mousedown', (ev) => { if (ev.target === bd) closeDlg(); });
  xBtn.addEventListener('click', closeDlg);

  const loadDir = async (dirPath) => {
    try {
      const q = dirPath ? '?path=' + encodeURIComponent(dirPath) : '';
      const r = await api('/api/fs/dirs' + q);
      pathInp.value = r.path || '';
      curParent = r.parent || null;
      upBtn.disabled = !curParent;
      dirList.innerHTML = '';
      if (!r.dirs?.length) {
        dirList.appendChild(el('div', 'set-hint', '此目录下暂无子文件夹'));
        return;
      }
      for (const d of r.dirs) {
        const b = el('button', 'proj-dir-item', `📁  ${d.name}`);
        b.type = 'button';
        b.addEventListener('click', () => loadDir(d.path));
        dirList.appendChild(b);
      }
    } catch (e) {
      dirList.innerHTML = '';
      dirList.appendChild(el('div', 'set-hint', e.message || '读取目录失败'));
    }
  };

  upBtn.addEventListener('click', () => { if (curParent) loadDir(curParent); });
  pathInp.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); loadDir(pathInp.value.trim()); }
  });

  okBtn.addEventListener('click', async () => {
    okBtn.disabled = true;
    try {
      if (isCreate) {
        const pname = (nameInp?.value || '').trim();
        const pdir = pathInp.value.trim();
        if (!pname) { toast('请输入新项目名称'); okBtn.disabled = false; nameInp?.focus(); return; }
        const r = await api('/api/workspaces/create', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ parentDir: pdir, name: pname }),
        });
        if (r.settings) S.serverSettings = r.settings;
        closeDlg();
        await addWorkspaceAndSwitch(r.path, true);
        toast('已创建项目：' + folderBaseName(r.path));
      } else {
        const target = pathInp.value.trim();
        if (!target) { toast('请选择或输入文件夹路径'); okBtn.disabled = false; return; }
        const ok = await addWorkspaceAndSwitch(target, true);
        if (ok) {
          closeDlg();
          toast('已打开项目文件夹：' + folderBaseName(target));
        } else {
          okBtn.disabled = false;
        }
      }
    } catch (e) {
      toast(e.message || '操作失败');
      okBtn.disabled = false;
    }
  });

  loadDir(pathInp.value.trim());
  requestAnimationFrame(() => (nameInp || pathInp).focus());
}

if ($('projAddBtn')) {
  $('projAddBtn').addEventListener('click', () => openWorkspaceModal('open'));
}

/* ── Kimi Code 1:1 Composer Rich Menus (Model + Thinking Inline, Permission Dropdown, Add Menu) ── */
function openKimiPopup(anchorBtn, buildFn, extraCls) {
  if (openMenu && openMenu.__btn === anchorBtn) {
    closeMenu();
    return;
  }
  closeMenu();
  const menu = el('div', 'kmenu' + (extraCls ? ' ' + extraCls : ''));
  menu.__btn = anchorBtn;
  buildFn(menu, closeMenu);
  document.body.appendChild(menu);
  const r = anchorBtn.getBoundingClientRect();
  const isModelMenu = Boolean(extraCls && extraCls.includes('model-menu'));
  if (isModelMenu) {
    const targetW = Math.min(216, window.innerWidth - 16);
    menu.style.width = targetW + 'px';
  }
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  const isLeftAlignedModel = Boolean(extraCls && extraCls.includes('model-menu-left'));
  if (isModelMenu && !isLeftAlignedModel) {
    const centerX = r.left + r.width / 2;
    menu.style.left = Math.max(8, Math.min(centerX - mw / 2, window.innerWidth - mw - 8)) + 'px';
  } else {
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - mw - 8)) + 'px';
  }
  const spaceAbove = r.top - 12;
  const spaceBelow = window.innerHeight - r.bottom - 12;
  if (spaceAbove >= mh || spaceAbove >= spaceBelow) {
    menu.style.maxHeight = Math.max(140, Math.min(isModelMenu ? 520 : 400, spaceAbove)) + 'px';
    menu.style.bottom = (window.innerHeight - r.top + 8) + 'px';
  } else {
    menu.style.maxHeight = Math.max(140, Math.min(isModelMenu ? 520 : 400, spaceBelow)) + 'px';
    menu.style.top = (r.bottom + 6) + 'px';
  }
  openMenu = menu;
  setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
}

function pickModelBase(b) {
  if (!b) return;
  S.base = b.base;
  if (!b.efforts.some((e) => e.effort === S.effort)) {
    const pick = b.efforts.find((e) => e.effort === b.defaultEffort)
      || b.efforts.find((e) => e.effort === 'medium')
      || b.efforts[0];
    S.effort = pick ? pick.effort : null;
  }
  applyModel();
}

function openModelSwitchModal() {
  if (!S.bases.length) return;
  const backdrop = el('div', 'confirm-backdrop');
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  const dlg = el('div', 'confirm-dialog model-modal-dlg');

  const hd = el('div', 'mm-hd');
  hd.appendChild(el('h3', 'mm-title', '切换模型'));
  const xBtn = el('button', 'confirm-close');
  xBtn.type = 'button';
  xBtn.title = '关闭';
  if (window.kimiIcon) xBtn.appendChild(window.kimiIcon('close'));
  else xBtn.textContent = '×';
  hd.appendChild(xBtn);
  dlg.appendChild(hd);

  const searchWrap = el('div', 'mm-search-wrap');
  const searchInp = document.createElement('input');
  searchInp.type = 'text';
  searchInp.className = 'mm-search-inp';
  searchInp.placeholder = '搜索模型或提供商...';
  const clearBtn = el('button', 'mm-clear', '×');
  clearBtn.type = 'button';
  clearBtn.title = '清空搜索';
  clearBtn.hidden = true;
  searchWrap.appendChild(searchInp);
  searchWrap.appendChild(clearBtn);
  dlg.appendChild(searchWrap);

  const tabsRow = el('div', 'mm-tabs');
  dlg.appendChild(tabsRow);

  const listWrap = el('div', 'mm-list');
  dlg.appendChild(listWrap);

  const foot = el('div', 'mm-foot');
  const hints = el('div', 'mm-hints');
  const addHint = (keys, label) => {
    for (const k of keys) hints.appendChild(el('kbd', null, k));
    hints.appendChild(el('span', null, label));
  };
  addHint(['↑', '↓'], '导航');
  hints.appendChild(el('span', null, '·'));
  addHint(['↵'], '选择');
  hints.appendChild(el('span', null, '·'));
  addHint(['Esc'], '关闭');
  foot.appendChild(hints);

  const refModelsBtn = el('button', 'mm-cfg-btn');
  refModelsBtn.type = 'button';
  if (window.kimiIcon) refModelsBtn.appendChild(window.kimiIcon('refresh'));
  refModelsBtn.appendChild(el('span', null, '检测账号模型'));
  refModelsBtn.addEventListener('click', async () => {
    refModelsBtn.disabled = true;
    await refreshAccountModelsAndState({ forceRestart: true, silent: false });
    refModelsBtn.disabled = false;
    if (!closed) {
      renderTabs();
      renderList();
    }
  });

  const cfgBtn = el('button', 'mm-cfg-btn');
  cfgBtn.type = 'button';
  if (window.kimiIcon) cfgBtn.appendChild(window.kimiIcon('bolt'));
  cfgBtn.appendChild(el('span', null, '模型供应商'));
  const footRight = el('div', 'row-inline');
  footRight.appendChild(refModelsBtn);
  footRight.appendChild(cfgBtn);
  foot.appendChild(footRight);
  dlg.appendChild(foot);

  backdrop.appendChild(dlg);
  document.body.appendChild(backdrop);

  let activeTab = '全部';
  let kbdIdx = -1;
  let visibleList = [];
  let closed = false;

  const closeModal = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown, true);
    backdrop.remove();
  };

  const renderTabs = () => {
    tabsRow.innerHTML = '';
    const provs = ['全部'];
    for (const b of S.bases) {
      const p = b.providerName || 'Antigravity';
      if (!provs.includes(p)) provs.push(p);
    }
    if (!provs.includes(activeTab)) activeTab = '全部';
    for (const p of provs) {
      const tBtn = el('button', 'mm-tab' + (activeTab === p ? ' on' : ''), p);
      tBtn.type = 'button';
      tBtn.addEventListener('click', () => {
        activeTab = p;
        kbdIdx = 0;
        renderTabs();
        renderList();
      });
      tabsRow.appendChild(tBtn);
    }
  };

  const syncKbdClass = () => {
    const rows = listWrap.querySelectorAll('.mm-row');
    rows.forEach((r, idx) => r.classList.toggle('kbd', idx === kbdIdx));
    if (kbdIdx >= 0 && rows[kbdIdx]) rows[kbdIdx].scrollIntoView({ block: 'nearest' });
  };

  const renderList = () => {
    listWrap.innerHTML = '';
    const q = searchInp.value.trim().toLowerCase();
    clearBtn.hidden = !q;
    visibleList = S.bases.filter((b) => {
      const prov = b.providerName || 'Antigravity';
      if (activeTab !== '全部' && prov !== activeTab) return false;
      if (!q) return true;
      const hay = `${b.name} ${b.base} ${prov} ${modelMetaSummary(b)}`.toLowerCase();
      return hay.includes(q);
    });
    if (!visibleList.length) {
      listWrap.appendChild(el('div', 'mm-empty', '没有匹配的模型'));
      kbdIdx = -1;
      return;
    }
    if (kbdIdx < 0 || kbdIdx >= visibleList.length) {
      const curIdx = visibleList.findIndex((b) => b.base === S.base);
      kbdIdx = curIdx >= 0 ? curIdx : 0;
    }
    visibleList.forEach((b, idx) => {
      const isCur = b.base === S.base;
      const row = el('button', 'mm-row' + (isCur ? ' on' : '') + (idx === kbdIdx ? ' kbd' : ''));
      row.type = 'button';
      if (window.vendorIconEl) row.appendChild(window.vendorIconEl(b, 'mm-vendor-ico'));
      const main = el('span', 'mm-main');
      main.appendChild(el('span', 'mm-name', b.name));
      main.appendChild(el('span', 'mm-meta', modelMetaSummary(b)));
      row.appendChild(main);

      const acts = el('span', 'mm-acts');
      if (isCur && window.kimiIcon) {
        const chk = el('span', 'mm-chk');
        chk.appendChild(window.kimiIcon('check'));
        acts.appendChild(chk);
      }
      if (window.kimiIcon) {
        const starBtn = el('button', 'mm-star' + (b.starred ? ' on' : ''));
        starBtn.type = 'button';
        starBtn.title = b.starred ? '取消星标' : '设为星标模型';
        starBtn.appendChild(window.kimiIcon(b.starred ? 'star' : 'star-outline'));
        starBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          toggleStarredModel(b.base, () => renderList());
        });
        acts.appendChild(starBtn);
      }
      row.appendChild(acts);

      row.addEventListener('mouseenter', () => {
        kbdIdx = idx;
        syncKbdClass();
      });
      row.addEventListener('click', () => {
        pickModelBase(b);
        closeModal();
      });
      listWrap.appendChild(row);
    });
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
    } else if (e.key === 'ArrowDown') {
      if (!visibleList.length) return;
      e.preventDefault();
      kbdIdx = (kbdIdx + 1) % visibleList.length;
      syncKbdClass();
    } else if (e.key === 'ArrowUp') {
      if (!visibleList.length) return;
      e.preventDefault();
      kbdIdx = (kbdIdx - 1 + visibleList.length) % visibleList.length;
      syncKbdClass();
    } else if (e.key === 'Enter') {
      const target = visibleList[kbdIdx] || visibleList[0];
      if (!target) return;
      e.preventDefault();
      pickModelBase(target);
      closeModal();
    }
  };

  searchInp.addEventListener('input', () => { kbdIdx = 0; renderList(); });
  clearBtn.addEventListener('click', () => {
    searchInp.value = '';
    kbdIdx = 0;
    renderList();
    searchInp.focus();
  });
  xBtn.addEventListener('click', closeModal);
  cfgBtn.addEventListener('click', () => { closeModal(); openSettings('providers'); });
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
  document.addEventListener('keydown', onKeyDown, true);

  renderTabs();
  renderList();
  requestAnimationFrame(() => searchInp.focus());
}

$('modelBtn').addEventListener('click', () => {
  if (!S.bases.length) return;
  openKimiPopup($('modelBtn'), (menu, done) => {
    const tools = el('div', 'kmenu-model-tools');
    const refreshBtn = el('button', 'kmenu-icon-btn');
    refreshBtn.type = 'button';
    refreshBtn.title = '检测当前账号可用模型';
    refreshBtn.setAttribute('aria-label', '检测当前账号可用模型');
    if (window.kimiIcon) refreshBtn.appendChild(window.kimiIcon('refresh'));
    else refreshBtn.textContent = '↻';
    tools.appendChild(refreshBtn);
    menu.appendChild(tools);

    const listWrap = el('div', 'kmenu-list');
    menu.appendChild(listWrap);

    const showEfforts = (row, group) => {
      closeSubMenu();
      const efforts = (group.efforts || []).filter((e) => e.effort);
      if (!efforts.length) return;
      row.classList.add('sub-open');
      const sub = el('div', 'kmenu model-effort-sub');
      sub.appendChild(el('div', 'kmenu-sec', '思考强度'));
      for (const effort of efforts) {
        const active = group.base === S.base && effort.effort === S.effort;
        const btn = el('button', 'kmenu-row' + (active ? ' on' : ''), EFFORT_LABEL[effort.effort] || effort.effort);
        btn.type = 'button';
        if (active && window.kimiIcon) btn.appendChild(window.kimiIcon('check', 'km-active-chk'));
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          S.base = group.base;
          S.effort = effort.effort;
          applyModel();
          done();
        });
        sub.appendChild(btn);
      }
      sub.addEventListener('mouseenter', () => {
        if (subCloseTimer) { clearTimeout(subCloseTimer); subCloseTimer = null; }
      });
      sub.addEventListener('mouseleave', () => { subCloseTimer = setTimeout(closeSubMenu, 160); });
      document.body.appendChild(sub);
      const menuRect = menu.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const width = sub.offsetWidth;
      const height = sub.offsetHeight;
      const right = menuRect.right + 6;
      sub.style.left = (right + width <= window.innerWidth - 8 ? right : Math.max(8, menuRect.left - width - 6)) + 'px';
      sub.style.top = Math.max(8, Math.min(rowRect.top - 5, window.innerHeight - height - 8)) + 'px';
      openSubMenu = sub;
    };

    const buildList = () => {
      closeSubMenu();
      listWrap.innerHTML = '';
      for (const group of S.bases) {
        const active = group.base === S.base;
        const row = el('div', 'kmenu-row kmenu-model-row' + (active ? ' on' : ''));
        row.setAttribute('role', 'menuitem');
        row.tabIndex = 0;

        const pickBtn = el('button', 'km-model-pick');
        pickBtn.type = 'button';
        if (window.vendorIconEl) pickBtn.appendChild(window.vendorIconEl(group, 'km-vendor-ico'));
        else if (window.kimiIcon) pickBtn.appendChild(window.kimiIcon('model'));
        const main = el('span', 'km-main');
        main.appendChild(el('span', 'km-title', group.name));
        pickBtn.appendChild(main);
        if (active && window.kimiIcon) {
          const chk = window.kimiIcon('check', 'km-active-chk');
          chk.style.color = 'var(--accent)';
          pickBtn.appendChild(chk);
        }
        if ((group.efforts || []).some((e) => e.effort) && window.kimiIcon) {
          pickBtn.appendChild(window.kimiIcon('chevron-right', 'km-effort-chev'));
        }
        pickBtn.addEventListener('click', () => { pickModelBase(group); done(); });
        row.appendChild(pickBtn);

        if (window.kimiIcon) {
          const starBtn = el('button', 'km-star' + (group.starred ? ' on' : ''));
          starBtn.type = 'button';
          starBtn.title = group.starred ? '取消星标' : '设为星标模型';
          starBtn.setAttribute('aria-label', starBtn.title);
          starBtn.appendChild(window.kimiIcon(group.starred ? 'star' : 'star-outline'));
          starBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            toggleStarredModel(group.base, buildList);
          });
          row.appendChild(starBtn);
        }

        row.addEventListener('mouseenter', () => {
          if (subCloseTimer) { clearTimeout(subCloseTimer); subCloseTimer = null; }
          showEfforts(row, group);
        });
        row.addEventListener('mouseleave', () => { subCloseTimer = setTimeout(closeSubMenu, 160); });
        row.addEventListener('focusin', () => showEfforts(row, group));
        row.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            pickModelBase(group);
            done();
          }
        });
        listWrap.appendChild(row);
      }
    };
    buildList();

    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      refreshBtn.classList.add('spinning');
      try {
        await refreshAccountModelsAndState({ forceRestart: true, silent: false });
        buildList();
      } finally {
        refreshBtn.disabled = false;
        refreshBtn.classList.remove('spinning');
      }
    });

    menu.appendChild(el('div', 'kmenu-sep'));
    const moreModelsBtn = el('button', 'kmenu-row kmenu-more');
    moreModelsBtn.type = 'button';
    const moreMain = el('span', 'km-main');
    moreMain.appendChild(el('span', 'km-title', '更多模型'));
    moreModelsBtn.appendChild(moreMain);
    if (window.kimiIcon) moreModelsBtn.appendChild(window.kimiIcon('chevron-right', 'km-caret'));
    moreModelsBtn.addEventListener('click', () => {
      done();
      openModelSwitchModal();
    });
    menu.appendChild(moreModelsBtn);
  }, 'model-menu');
});

let modeSyncSeq = 0;
$('modeBtn').addEventListener('click', () => {
  openKimiPopup($('modeBtn'), (menu, done) => {
    menu.appendChild(el('div', 'kmenu-sec', '权限与执行模式'));
    const addRow = (icon, title, desc, active, onClick) => {
      const row = el('button', 'kmenu-row' + (active ? ' on' : ''));
      row.type = 'button';
      if (window.kimiIcon) row.appendChild(window.kimiIcon(icon));
      const main = el('span', 'km-main');
      main.appendChild(el('span', 'km-title', title));
      if (desc) main.appendChild(el('span', 'km-desc', desc));
      row.appendChild(main);
      if (active && window.kimiIcon) {
        const chk = window.kimiIcon('check');
        chk.style.color = 'var(--accent)';
        row.appendChild(chk);
      }
      row.addEventListener('click', () => { onClick(); done(); });
      menu.appendChild(row);
    };

    addRow('target', '目标模式', '设定目标并持续推进', S.workMode === 'goal', () => setWorkMode('goal'));
    addRow('file-edit', '计划模式', '先制定计划并评审，不直接改码', S.workMode === 'plan' || S.modeId === 'plan', () => togglePlanWorkMode());
    addRow('sparkles', '蜂群模式', '多智能体并行协作执行', S.workMode === 'swarm', () => setWorkMode('swarm'));
    menu.appendChild(el('div', 'kmenu-sep'));

    for (const m of S.modes) {
      if (modeKeyNorm(m.id) === 'plan') continue;
      const meta = MODE_META[modeKeyNorm(m.id)] || {};
      addRow(meta.icon || 'shield-question', modeDisplayName(m), meta.desc, m.id === S.modeId, () => {
        S.modeId = m.id;
        DEF.modeId = m.id;
        saveDEF();
        paintMode();
        if (!S.sid) return;
        const seq = ++modeSyncSeq;
        api('/api/session/' + S.sid + '/mode', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ modeId: m.id }),
        }).catch((err) => { if (seq === modeSyncSeq) setStatus(err.message, true); });
      });
    }
  });
});

$('ctxRingBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleCtxPopover();
});

$('attachBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  openKimiPopup($('attachBtn'), (menu, done) => {
    const addAction = (ico, name, desc, fn, isActive) => {
      const entry = el('div', 'am-entry');
      const b = el('button', 'am-row' + (isActive ? ' on' : ''));
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      const ic = el('span', 'am-icon');
      if (window.kimiIcon) ic.appendChild(window.kimiIcon(ico));
      b.appendChild(ic);
      b.appendChild(el('span', 'am-name', name));
      if (desc) b.appendChild(el('span', 'am-desc', desc));
      if (isActive) b.appendChild(el('span', 'am-check', '已开启'));
      b.addEventListener('click', () => { done(); fn(); });
      entry.appendChild(b);
      menu.appendChild(entry);
    };
    addAction('attachment', '文件', '上传文件', () => $('imgPicker').click());
    addAction('screenshot', '截屏', '框选屏幕并评论', () => startRegionScreenshot());
    if (window.innerWidth <= 768) {
      addAction('terminal', '命令', '内置命令或技能', () => {
        $('input').value = '/';
        $('input').focus();
        showSlash('');
        syncSendReady();
      });
      addAction('at', '提及', '提及附件、项目文件或技能', () => {
        insertText('@');
      });
    }
  }, 'add-menu');
});
$('imgPicker').addEventListener('change', async (e) => {
  const picked = [...(e.target.files || [])];
  e.target.value = '';
  for (const f of picked) await attachAnyFile(f);
});

const input = $('input');
initComposerEditor(input);
let isInputComposing = false;
input.addEventListener('compositionstart', () => {
  isInputComposing = true;
});
input.addEventListener('compositionend', () => {
  isInputComposing = false;
  requestAnimationFrame(() => {
    cleanupEmptyEditor(input);
    syncEditorTrailingSentinel(input);
    syncEditorHeightAndScroll(input);
    recordEditorSnap(input, { pinned: true });
    syncSendReady();
    scheduleSaveDraft();
  });
});
input.addEventListener('blur', () => {
  isInputComposing = false;
});
input.addEventListener('input', (e) => {
  if (e?.isComposing || isInputComposing) {
    syncEditorHeightAndScroll(input);
    syncSendReady();
    return;
  }
  cleanupEmptyEditor(input);
  syncEditorTrailingSentinel(input);
  syncEditorHeightAndScroll(input);
  if (input._undo?.restoring) {
    hideSlash();
    syncSendReady();
    scheduleSaveDraft();
    return;
  }
  if (input._undo?.skipNextInputRecord) {
    input._undo.skipNextInputRecord = false;
  } else {
    const txt = String(e?.data ?? '');
    const breakCoalesce = e?.inputType === 'insertFromPaste' || e?.inputType === 'deleteByCut' || /[\s\n]/.test(txt);
    recordEditorSnap(input, { coalesceTyping: true, breakCoalesce });
  }
  const v = input.value;
  const caret = input.selectionStart ?? v.length;
  const beforeCur = v.slice(0, caret);
  const atMatch = /(?:^|\s)@([^\s@]*)$/.exec(beforeCur);
  if (v.startsWith('/') && v.indexOf(' ') < 0) showSlash(v.slice(1));
  else if (atMatch) showAtMenu(atMatch[1], caret - atMatch[1].length - 1, caret);
  else hideSlash();
  syncSendReady();
  scheduleSaveDraft();
});

function collectClipboardFiles(clipboardData) {
  const out = [];
  const seen = new Set();
  const pushFile = (f) => {
    if (!f) return;
    // Deduplicate WITHOUT lastModified because clipboardData.items[i].getAsFile() creates a fresh timestamp each call
    const key = `${f.name || ''}|${f.size || 0}|${f.type || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(f);
  };
  const items = clipboardData?.items || [];
  for (const it of items) {
    if (it.kind === 'file') pushFile(it.getAsFile());
  }
  if (!out.length) {
    const files = clipboardData?.files || [];
    for (const f of files) pushFile(f);
  }
  return out;
}

function extractLocalFilePathsFromText(raw) {
  const txt = String(raw || '').trim();
  if (!txt || txt.length > 4096) return [];
  const lines = txt.split(/\r?\n/).map((l) => l.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  if (!lines.length || lines.length > 20) return [];
  const paths = [];
  for (const line of lines) {
    if (/^(?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/]|file:\/\/\/[A-Za-z]:[\\/])/.test(line)) {
      let clean = line;
      if (/^file:\/\//i.test(clean)) {
        clean = clean.replace(/^file:\/+/i, '');
        try { clean = decodeURIComponent(clean); } catch { /* ignore */ }
      }
      paths.push(clean);
    } else {
      return [];
    }
  }
  return paths;
}

async function handleSmartPasteEvent(e, isGlobal) {
  if (e._agyHandled) return;
  const cd = e.clipboardData;
  const files = collectClipboardFiles(cd);
  const plain = cd?.getData('text/plain') || '';
  const hasHtml = Boolean(cd?.getData('text/html'));
  const hasFilesType = Array.from(cd?.types || []).includes('Files');
  const localPathList = (!hasHtml && !files.length) ? extractLocalFilePathsFromText(plain) : [];

  // Rich text copied from Word/Excel/WeChat/Browser often includes both text/plain + HTML + an auto-rendered bitmap image;
  // prefer the plain text cleanly so pasting text never inserts duplicate content or spurious images.
  const isTextCopyWithPreviewImg = Boolean(plain) && !hasFilesType && hasHtml && files.length > 0 && files.every((f) => isImageLikeFile(f));

  // Case 1: Plain text paste (fast synchronous path, never double-inserts)
  if (((!files.length && !hasFilesType && !localPathList.length) || isTextCopyWithPreviewImg) && plain) {
    if (!isGlobal) {
      e._agyHandled = true;
      e.preventDefault();
      insertNodesInEditor([document.createTextNode(plain)], getSelectionRangeIn(input));
    }
    return;
  }

  // Case 2: Files present in browser clipboard, OS clipboard 'Files' flavor, or copied local file path(s)
  const isPlainImageBitmapOnly = files.length === 1 && !hasFilesType && /^image\.(png|jpe?g|webp|gif|bmp)$/i.test(files[0]?.name || '');
  const shouldCheckWinClipboard = hasFilesType || localPathList.length > 0 || (!plain && !isPlainImageBitmapOnly);

  if (files.length || shouldCheckWinClipboard) {
    e._agyHandled = true;
    if (files.length || hasFilesType || !isGlobal || localPathList.length > 0) e.preventDefault();
    if (shouldCheckWinClipboard) {
      const winItems = await fetchWindowsClipboardFiles(localPathList);
      if (winItems.length) {
        let added = 0;
        for (const it of winItems) {
          if (attachServerClipboardItem(it)) added++;
        }
        if (added > 0) {
          input.focus();
          if (added > 1) toast(`已粘贴 ${added} 个附件到输入框`);
          return;
        }
      }
    }
    if (files.length) {
      let added = 0;
      for (const f of files) {
        const ok = await attachAnyFile(f);
        if (ok) added++;
      }
      if (added > 0) {
        input.focus();
        if (added > 1) toast(`已粘贴 ${added} 个附件到输入框`);
        return;
      }
    }
    if (plain && !isGlobal) {
      insertNodesInEditor([document.createTextNode(plain)], getSelectionRangeIn(input));
    }
  }
}

input.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types?.includes('application/x-agy-subagent')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  input.classList.add('drop-mention-over');
});
input.addEventListener('dragleave', () => {
  input.classList.remove('drop-mention-over');
});
input.addEventListener('drop', (e) => {
  const raw = e.dataTransfer?.getData('application/x-agy-subagent');
  input.classList.remove('drop-mention-over');
  if (!raw) return;
  e.preventDefault();
  e.stopPropagation();
  try {
    const info = JSON.parse(raw);
    insertSubagentMentionPill(info);
    input.focus();
  } catch { /* ignore */ }
});

input.addEventListener('paste', (e) => {
  handleSmartPasteEvent(e, false);
});

document.addEventListener('paste', (e) => {
  if (e.defaultPrevented || e._agyHandled) return;
  if (!$('settings')?.hidden || isDocPreviewOpen()) return;
  const t = e.target;
  if (t && (t === input || input.contains(t))) return;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  handleSmartPasteEvent(e, true);
});

/* ── Full-page drag-and-drop (images, archives, docs, code, folders -> auto attach to composer) ── */
function isExternalFileDrag(e) {
  const dt = e?.dataTransfer;
  if (!dt) return false;
  const types = Array.from(dt.types || []);
  return types.includes('Files') || types.includes('application/x-moz-file');
}

async function readDroppedEntryFiles(entry, acc, limit = 24) {
  if (!entry || acc.length >= limit) return;
  if (entry.isFile) {
    await new Promise((resolve) => {
      entry.file((f) => {
        if (f && acc.length < limit) acc.push(f);
        resolve();
      }, () => resolve());
    });
    return;
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    const readBatch = () => new Promise((resolve) => {
      reader.readEntries((entries) => resolve(entries || []), () => resolve([]));
    });
    while (acc.length < limit) {
      const batch = await readBatch();
      if (!batch.length) break;
      for (const child of batch) {
        if (acc.length >= limit) break;
        await readDroppedEntryFiles(child, acc, limit);
      }
    }
  }
}

async function extractDroppedFiles(dataTransfer) {
  const acc = [];
  const fallbackFiles = Array.from(dataTransfer?.files || []).slice(0, 24);
  const items = Array.from(dataTransfer?.items || []);
  const entries = items
    .map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
    .filter(Boolean);
  if (entries.length) {
    for (const ent of entries) {
      if (acc.length >= 24) break;
      await readDroppedEntryFiles(ent, acc, 24);
    }
  }
  if (!acc.length) {
    for (const f of fallbackFiles) {
      if (f) acc.push(f);
    }
  }
  return acc;
}

let pageDragDepth = 0;
function setPageDropActive(on) {
  const ov = $('pageDropOverlay');
  const comp = $('composer');
  if (ov) ov.hidden = !on;
  if (comp) comp.classList.toggle('is-drop-target', Boolean(on));
}

window.addEventListener('dragenter', (e) => {
  if (!isExternalFileDrag(e)) return;
  e.preventDefault();
  pageDragDepth++;
  setPageDropActive(true);
});
window.addEventListener('dragover', (e) => {
  if (!isExternalFileDrag(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  setPageDropActive(true);
});
window.addEventListener('dragleave', (e) => {
  if (pageDragDepth <= 0) return;
  pageDragDepth = Math.max(0, pageDragDepth - 1);
  if (pageDragDepth === 0 || (e.clientX <= 0 && e.clientY <= 0)) {
    pageDragDepth = 0;
    setPageDropActive(false);
  }
});
window.addEventListener('dragend', () => {
  pageDragDepth = 0;
  setPageDropActive(false);
});
window.addEventListener('blur', () => {
  pageDragDepth = 0;
  setPageDropActive(false);
});
window.addEventListener('drop', async (e) => {
  if (!isExternalFileDrag(e)) return;
  e.preventDefault();
  e.stopPropagation();
  pageDragDepth = 0;
  setPageDropActive(false);
  const dropped = await extractDroppedFiles(e.dataTransfer);
  if (!dropped.length) return;
  let added = 0;
  for (const f of dropped) {
    const ok = await attachAnyFile(f);
    if (ok) added++;
  }
  if (added > 0) {
    input.focus();
    toast(added > 1 ? `已拖入 ${added} 个附件到输入框` : `已添加到输入框：${dropped[0].name}`);
  }
});

let suppressComposerInputUntil = 0;
let suppressComposerRefocusUntil = 0;
input.addEventListener('beforeinput', (e) => {
  if (performance.now() < suppressComposerInputUntil) {
    e.preventDefault();
  }
}, true);
input.addEventListener('compositionstart', (e) => {
  if (performance.now() < suppressComposerInputUntil) {
    e.preventDefault();
    const pos = [input.selectionStart, input.selectionEnd];
    input.blur();
    setTimeout(() => {
      if (!input.isConnected || isCurrentComposerHidden()) return;
      if (performance.now() < suppressComposerRefocusUntil) return;
      if (!$('settings')?.hidden || isGeminiModalOpen()) return;
      if ($('usagePopover') && !$('usagePopover').hidden) return;
      input.focus({ preventScroll: true });
      try { input.setSelectionRange(pos[0], pos[1]); } catch { /* ignore */ }
    }, 0);
  }
}, true);

input.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (isInputComposing && !(e.key === 'Enter' && e.shiftKey)) return;
  if (e.key === 'Enter' && e.shiftKey) isInputComposing = false;
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const k = String(e.key || '').toLowerCase();
    if (k === 'z') {
      e.preventDefault();
      e.stopPropagation();
      performEditorUndo(input, Boolean(e.shiftKey));
      return;
    }
    if (k === 'y' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      performEditorUndo(input, true);
      return;
    }
  }
  if (handleAtomicPillDelete(e)) return;
  if (S.slashItems.length) {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveSlash(1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); moveSlash(-1); return; }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); pickSlash(S.slashIndex); return; }
    if (e.key === 'Enter' && e.shiftKey) { hideSlash(); }
    if (e.key === 'Escape') { hideSlash(); return; }
  }
  if (e.key === 'Enter' && e.altKey && isSessionWorking()) {
    e.preventDefault();
    send('steer');
    return;
  }
  const needCtrl = UI.sendKey === 'ctrl-enter';
  if (e.key === 'Enter' && (needCtrl ? (e.ctrlKey || e.metaKey) : !e.shiftKey)) {
    e.preventDefault();
    send();
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    insertNodesInEditor([document.createTextNode('\n')], getSelectionRangeIn(input));
  }
});

input.addEventListener('keyup', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
    ensureEditorCaretVisible(input);
  }
});
input.addEventListener('click', () => {
  requestAnimationFrame(() => ensureEditorCaretVisible(input));
});

document.addEventListener('click', (e) => {
  const pill = e.target?.closest?.('.attachment-pill.attachment-image');
  if (pill) {
    const ctx = resolvePillMediaContext(pill);
    if (!ctx) return;
    e.preventDefault();
    e.stopPropagation();
    openMediaLightbox(ctx.gallery, ctx.index);
    return;
  }
  const fPill = e.target?.closest?.('.attachment-pill.attachment-file');
  if (fPill) {
    const fItem = resolvePillFileContext(fPill);
    if (!fItem || fItem.uploading) return;
    e.preventDefault();
    e.stopPropagation();
    openDocPreviewModal(fItem);
  }
});

document.addEventListener('click', (e) => {
  if (!$('slash').hidden && !$('slash').contains(e.target) && !input.contains(e.target)) hideSlash();
  if (typeof touchHistoryInteraction === 'function') {
    const thr = $('thread');
    const toc = $('convToc');
    if (toc && toc.contains(e.target) && S._historyExpanded) {
      touchHistoryInteraction();
    } else if (thr && thr.contains(e.target)) {
      if (e.target.closest?.('.history-more-bar')) {
        touchHistoryInteraction(true);
      } else {
        const domTurns = [...thr.querySelectorAll('.u-turn')];
        if (domTurns.length > 2) {
          let cur = e.target.closest?.('.u-turn');
          if (!cur) {
            let top = e.target;
            while (top && top.parentElement !== thr) top = top.parentElement;
            while (top && !top.classList?.contains('u-turn')) top = top.previousElementSibling;
            cur = top;
          }
          const idx = cur ? domTurns.indexOf(cur) : -1;
          if (idx >= 0 && idx < domTurns.length - 2) touchHistoryInteraction(true);
        }
      }
    }
  }
});

document.addEventListener('click', (e) => {
  const activeTab = getActiveRightTabObj();
  if (activeTab?.kind === 'files' && activeTab.gearOpen && !e.target.closest?.('.rp-gear-wrap')) {
    activeTab.gearOpen = false;
    renderRightPanel();
  }
  if (!e.target.closest?.('.msg-meta-wrap')) {
    document.querySelectorAll('.msg-meta-pop:not([hidden])').forEach((p) => { p.hidden = true; });
  }
  const uWrap = $('usageFabWrap');
  const uPop = $('usagePopover');
  if (uPop && !uPop.hidden && uWrap && !uWrap.contains(e.target)) {
    closeUsagePopover();
  }
  const aWrap = $('acct');
  const aPop = $('acctPopover');
  if (aPop && !aPop.hidden && aWrap && !aWrap.contains(e.target)) {
    closeAcctPopover();
  }
  const cWrap = $('ctxRingWrap');
  const cPop = $('ctxPopover');
  if (cPop && !cPop.hidden && !cPop.contains(e.target) && (!cWrap || !cWrap.contains(e.target))) {
    closeCtxPopover();
  }
});

function runShortcutAction(id) {
  playUiSound('shortcut');
  if (id === 'newSession') newSession().catch((e) => setStatus(e.message, true));
  else if (id === 'openSettings') {
    if ($('settings').hidden) openSettings();
    else closeSettings();
  } else if (id === 'toggleSidebar') toggleSidebar();
  else if (id === 'toggleRightPanel') {
    S.browserPanelAutoOpened = false;
    cancelBrowserPanelAutoClose();
    const rp = $('rightPanel');
    if (rp && !rp.hidden && !rp.classList.contains('is-closing')) closeRightPanel({ manual: true });
    else openRightPanel();
  }
  else if (id === 'toggleSideChat') {
    const panel = $('rightPanel');
    const active = getActiveRightTabObj();
    if (panel && !panel.hidden && active?.kind === 'sidechat') {
      closeRightPanel({ manual: true });
    } else {
      const existing = S.rpTabs.find((t) => t.kind === 'sidechat');
      if (existing) {
        S.rpActiveId = existing.id;
        S.rightTab = 'sidechat';
        openRightPanel();
      } else {
        openRightPanel('sidechat');
      }
      setTimeout(() => {
        const scInp = $('rpBody')?.querySelector('.rp-sc-input');
        if (scInp && scInp.isConnected) scInp.focus({ preventScroll: true });
      }, 0);
    }
  }
  else if (id === 'toggleGemini') toggleGeminiModal();
  else if (id === 'toggleUsage') {
    if (isGeminiModalOpen()) closeGeminiModal();
    const pop = $('usagePopover');
    if (pop && !pop.hidden && !pop.classList.contains('is-closing')) closeUsagePopover();
    else {
      if (isCurrentComposerHidden()) toggleComposerHidden();
      openUsagePopover();
    }
  }
  else if (id === 'toggleTheme') {
    if (window.__agyAmbience?.flipTheme) {
      window.__agyAmbience.flipTheme(Math.max(24, window.innerWidth - 36), 28, toggleThemeDirect);
    } else {
      toggleThemeDirect();
    }
  } else if (id === 'increaseLivingOpacity' || id === 'decreaseLivingOpacity') {
    const delta = id === 'increaseLivingOpacity' ? 0.05 : -0.05;
    const value = window.__agyAmbience?.adjustIntensity(delta);
    if (Number.isFinite(value)) toast(`背景浓度 ${Math.round(value * 100)}%`);
  } else if (id === 'increaseComposerTransparency' || id === 'decreaseComposerTransparency') {
    const delta = id === 'increaseComposerTransparency' ? 0.05 : -0.05;
    const value = adjustComposerTransparency(delta);
    toast(`输入框透光度 ${Math.round(value * 100)}%`);
  } else if (id === 'toggleComposer') {
    if ($('settings') && !$('settings').hidden) return;
    toggleComposerHidden();
  } else if (id === 'prevPinnedSession') {
    if (typeof switchPinnedSession === 'function') switchPinnedSession(-1);
  } else if (id === 'nextPinnedSession') {
    if (typeof switchPinnedSession === 'function') switchPinnedSession(1);
  }
}

document.addEventListener('keydown', (e) => {
  if (settingsCtrl && settingsCtrl.handleKeyRecord(e)) return;
  if (lightboxState) {
    if (e.key === 'Escape') { e.preventDefault(); lightboxState.close(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = String(e.key || '').toLowerCase();
      if (k === 'z') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) lightboxState.redo?.();
        else lightboxState.undo?.();
        return;
      }
      if (k === 'y' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        lightboxState.redo?.();
        return;
      }
    }
    if (e.target?.closest?.('input, textarea, [contenteditable="true"]')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); lightboxState.step(-1); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); lightboxState.step(1); return; }
  }
  if (activeAskCtrl && $('settings').hidden) {
    if (activeAskCtrl.handleKey(e)) return;
  }
  if (e.key === 'Escape') {
    if (isGeminiModalOpen()) { e.preventDefault(); closeGeminiModal(); return; }
    if (isDocPreviewOpen()) { closeDocPreviewModal(); return; }
    if (!$('settings').hidden) {
      if (settingsCtrl?.handleEscape?.()) {
        e.preventDefault();
        return;
      }
      closeSettings();
    }
    if ($('settings').hidden && $('convSearchBar') && !$('convSearchBar').hidden) {
      e.preventDefault();
      closeSessionSearch();
      return;
    }
    closeUsagePopover();
    closeAcctPopover();
    closeCtxPopover();
    closeMenu();
    closeSessionMenu();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key || '').toLowerCase() === 'f') {
    if ($('settings') && !$('settings').hidden
      && !(typeof isDocPreviewOpen === 'function' && isDocPreviewOpen())
      && !(typeof isGeminiModalOpen === 'function' && isGeminiModalOpen())
      && !lightboxState) {
      e.preventDefault();
      e.stopPropagation();
      settingsCtrl?.focusSearch?.();
      return;
    }
    const modalBlocking = ($('settings') && !$('settings').hidden)
      || (typeof isDocPreviewOpen === 'function' && isDocPreviewOpen())
      || (typeof isGeminiModalOpen === 'function' && isGeminiModalOpen())
      || Boolean(lightboxState);
    const inRightPanel = Boolean(e.target?.closest?.('#rightPanel'));
    const searchBar = $('convSearchBar');
    const searchAlreadyOpen = Boolean((typeof convSearch !== 'undefined' && convSearch.open) || (searchBar && !searchBar.hidden));
    const inSearchInput = e.target === $('convSearchInput');
    const canSearchSession = Boolean(S.sid && $('chatCol') && !$('chatCol').classList.contains('is-empty'));
    if (!modalBlocking && !inRightPanel && !searchAlreadyOpen && !inSearchInput && canSearchSession && typeof openSessionSearch === 'function') {
      e.preventDefault();
      e.stopPropagation();
      openSessionSearch();
      return;
    }
  }
  const t = e.target;
  const typing = Boolean(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable));
  if (!typing && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !e.repeat
    && !e.isComposing && e.keyCode !== 229 && /^[1-9]$/.test(String(e.key || ''))) {
    const blockingModal = ($('settings') && !$('settings').hidden)
      || (typeof isDocPreviewOpen === 'function' && isDocPreviewOpen())
      || (typeof isGeminiModalOpen === 'function' && isGeminiModalOpen())
      || ($('askDock') && !$('askDock').hidden)
      || Boolean(lightboxState);
    let blockingPopover = Boolean(document.querySelector('.kmenu, .ctx-menu, .emoji-pop'));
    for (const pid of ['usagePopover', 'acctPopover', 'ctxPopover', 'bgAgentsPopover']) {
      const p = $(pid);
      if (p && !p.hidden) { blockingPopover = true; break; }
    }
    if (!blockingModal && !blockingPopover) {
      const digit = String(e.key);
      const now = performance.now();
      const prev = window.__agyDigitTap || { digit: '', at: 0 };
      if (prev.digit === digit && (now - prev.at) <= 450) {
        window.__agyDigitTap = { digit: '', at: 0 };
        e.preventDefault();
        e.stopPropagation();
        playUiSound('shortcut');
        if (typeof switchPinnedSessionByNumber === 'function') {
          switchPinnedSessionByNumber(Number(digit));
        }
        return;
      }
      window.__agyDigitTap = { digit, at: now };
    }
  }
  const combo = comboFromEvent(e);
  if (!combo) return;
  const mainInput = $('input');
  const inMainInput = Boolean(mainInput && (t === mainInput || mainInput.contains(t)));
  const comboLow = combo.toLowerCase();
  const isShiftOnly = Boolean(e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey);

  for (const m of SHORTCUT_META) {
    if (shortcuts[m.id] && shortcuts[m.id].toLowerCase() === comboLow) {
      if ((m.id === 'prevPinnedSession' || m.id === 'nextPinnedSession') && typing) continue;
      if ((m.id === 'prevPinnedSession' || m.id === 'nextPinnedSession')
        && (($('settings') && !$('settings').hidden) || isDocPreviewOpen() || isGeminiModalOpen() || Boolean(lightboxState))) {
        continue;
      }
      if (typing && !inMainInput && isShiftOnly) continue;
      if (m.id === 'toggleComposer' && typing && !inMainInput) continue;
      if (m.id === 'toggleComposer' && $('settings') && !$('settings').hidden) continue;
      e.preventDefault();
      e.stopPropagation();
      suppressComposerInputUntil = performance.now() + 180;
      const allowRepeat = m.id === 'increaseLivingOpacity'
        || m.id === 'decreaseLivingOpacity'
        || m.id === 'increaseComposerTransparency'
        || m.id === 'decreaseComposerTransparency';
      if (e.repeat && !allowRepeat) return;
      if (['toggleUsage', 'toggleGemini', 'toggleSideChat', 'openSettings'].includes(m.id)) {
        suppressComposerRefocusUntil = performance.now() + 260;
      }
      const needAbortIme = inMainInput && (e.isComposing || e.keyCode === 229) && !/^Arrow/.test(e.code || '');
      const savedPos = needAbortIme ? [mainInput.selectionStart, mainInput.selectionEnd] : null;
      if (needAbortIme) mainInput.blur();
      runShortcutAction(m.id);
      if (savedPos && !['toggleComposer', 'openSettings', 'newSession', 'toggleUsage', 'toggleGemini', 'prevPinnedSession', 'nextPinnedSession'].includes(m.id)) {
        setTimeout(() => {
          if (!mainInput.isConnected || isCurrentComposerHidden()) return;
          if (!$('settings')?.hidden || isGeminiModalOpen()) return;
          if ($('usagePopover') && !$('usagePopover').hidden) return;
          if (m.id === 'toggleSideChat' && $('rightPanel') && !$('rightPanel').hidden) return;
          mainInput.focus({ preventScroll: true });
          try { mainInput.setSelectionRange(savedPos[0], savedPos[1]); } catch { /* ignore */ }
        }, 0);
      }
      return;
    }
  }

  const hit = pmItems.find((it) => String(it.hk || '').toLowerCase() === comboLow);
  if (hit && (!typing || inMainInput) && $('settings')?.hidden !== false) {
    e.preventDefault();
    e.stopPropagation();
    suppressComposerInputUntil = performance.now() + 180;
    if (!e.repeat) {
      playUiSound('shortcut');
      const savedPos = inMainInput ? [mainInput.selectionStart, mainInput.selectionEnd] : null;
      if (inMainInput) {
        mainInput.blur();
        setTimeout(() => {
          if (!mainInput.isConnected || isCurrentComposerHidden()) return;
          mainInput.focus({ preventScroll: true });
          if (savedPos) { try { mainInput.setSelectionRange(savedPos[0], savedPos[1]); } catch { /* ignore */ } }
          insertText(hit.body || '');
        }, 0);
      } else {
        insertText(hit.body || '');
      }
    }
    return;
  }

  if ((e.isComposing || e.keyCode === 229) && !e.ctrlKey && !e.altKey && !e.metaKey) return;
}, true);

// ── 侧边空白区鼠标滚轮阻尼切换置顶会话 ─────────────────────────
(() => {
  const sc = $('scroll');
  if (!sc) return;
  const WHEEL_THRESHOLD = 140;
  const WHEEL_STEP_CAP = 72;
  const WHEEL_IDLE_MS = 280;
  const WHEEL_COOLDOWN_MS = 420;
  let wheelAccum = 0;
  let wheelIdleTimer = null;
  let wheelCooldownUntil = 0;

  function hitBoxIncludes(rect, x, y, pad = 6) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad;
  }

  function getSideMarginSide(e) {
    if (UI.wheelSwitchPinned === false) return null;
    if ($('settings') && !$('settings').hidden) return null;
    if (typeof isDocPreviewOpen === 'function' && isDocPreviewOpen()) return null;
    if (typeof isGeminiModalOpen === 'function' && isGeminiModalOpen()) return null;
    if (lightboxState) return null;
    if (document.querySelector('.kmenu, .ctx-menu, .emoji-pop')) return null;
    for (const pid of ['usagePopover', 'acctPopover', 'ctxPopover', 'bgAgentsPopover']) {
      const p = $(pid);
      if (p && !p.hidden) return null;
    }
    const t = e.target;
    if (!t || !sc.contains(t)) return null;
    if (t !== sc && t !== $('thread')) return null;
    const toc = $('convToc');
    if (toc && !toc.hidden && !toc.classList.contains('toc-auto-hidden')) {
      if (hitBoxIncludes(toc.getBoundingClientRect(), e.clientX, e.clientY, 10)) return null;
    }
    for (const cid of ['composer', 'heroTopBar', 'bgAgentsBar', 'askDock', 'queueBar', 'convSearchBar', 'goalBar']) {
      const cel = $(cid);
      if (cel && !cel.hidden && hitBoxIncludes(cel.getBoundingClientRect(), e.clientX, e.clientY, 8)) return null;
    }
    const chatCol = $('chatCol');
    const isEmpty = Boolean(chatCol && chatCol.classList.contains('is-empty'));
    const th = $('thread');
    let leftBound = 0;
    let rightBound = 0;
    if (!isEmpty && th && !th.classList.contains('hide')) {
      const r = th.getBoundingClientRect();
      leftBound = r.left + 20;
      rightBound = r.right - 20;
    } else {
      const stageRect = $('composerStage')?.getBoundingClientRect();
      const welRect = $('welcome')?.querySelector('.wtitle-hero')?.getBoundingClientRect();
      const sr = sc.getBoundingClientRect();
      leftBound = Math.min(stageRect?.left ?? sr.left + 120, welRect?.left ?? sr.left + 120) - 8;
      rightBound = Math.max(stageRect?.right ?? sr.right - 120, welRect?.right ?? sr.right - 120) + 8;
    }
    if (e.clientX < leftBound) return 'left';
    if (e.clientX > rightBound) return 'right';
    return null;
  }

  function resetWheelAccum() {
    wheelAccum = 0;
    if (wheelIdleTimer) { clearTimeout(wheelIdleTimer); wheelIdleTimer = null; }
  }

  sc.addEventListener('wheel', (e) => {
    const side = getSideMarginSide(e);
    if (!side) {
      if (wheelAccum) resetWheelAccum();
      return;
    }
    if (Math.abs(e.deltaY) < 3 || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    if (typeof getPinnedSessions !== 'function' || !getPinnedSessions().length) return;
    e.preventDefault();
    const now = Date.now();
    if (now < wheelCooldownUntil) return;

    let dy = Number(e.deltaY || 0);
    if (e.deltaMode === 1) dy *= 32;
    else if (e.deltaMode === 2) dy *= 400;
    dy = Math.max(-WHEEL_STEP_CAP, Math.min(WHEEL_STEP_CAP, dy));

    if (wheelAccum !== 0 && Math.sign(dy) !== Math.sign(wheelAccum)) {
      wheelAccum = 0;
    }
    wheelAccum += dy;

    if (wheelIdleTimer) clearTimeout(wheelIdleTimer);
    wheelIdleTimer = setTimeout(resetWheelAccum, WHEEL_IDLE_MS);

    const step = wheelAccum > 0 ? 1 : -1;
    const absAcc = Math.abs(wheelAccum);
    if (absAcc >= WHEEL_THRESHOLD) {
      wheelAccum = 0;
      if (wheelIdleTimer) { clearTimeout(wheelIdleTimer); wheelIdleTimer = null; }
      wheelCooldownUntil = now + WHEEL_COOLDOWN_MS;
      if (typeof switchPinnedSession === 'function') switchPinnedSession(step);
    }
  }, { passive: false });

  sc.addEventListener('mouseleave', resetWheelAccum);
})();

if ($('heroWsBtn')) {
  $('heroWsBtn').addEventListener('click', () => {
    const dirs = [];
    const seen = new Set();
    const pushDir = (d) => {
      const clean = String(d || '').trim();
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) return;
      seen.add(key);
      dirs.push(clean);
    };
    pushDir(S.draftCwd);
    pushDir(S.serverSettings?.cwd);
    for (const w of (S.serverSettings?.workspaces || [])) pushDir(w);
    const cur = S.draftCwd || S.serverSettings?.cwd || '';
    const opts = dirs.map((d) => ({ value: d, label: `${folderBaseName(d)}  (${d})` }));
    opts.push({ value: '__custom__', label: '+ 选择其他目录…' });
    openPicker($('heroWsBtn'), opts, cur, async (picked) => {
      if (picked === '__custom__') {
        openWorkspaceModal('open');
        return;
      }
      S.draftCwd = picked;
      setWsName(S.currentTitle || '新会话', picked);
    });
  });
}

$('settingsBtn').addEventListener('click', (e) => { e.stopPropagation(); closeAcctPopover(); closeMobileDrawer(); openSettings(); });
if ($('acctPlanBtn')) {
  $('acctPlanBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (accountDisplay().loggedOut) startAgyCliLoginFlow();
    else openAccountPlanPage();
  });
}
if ($('acctMenuBtn')) {
  $('acctMenuBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAcctPopover();
  });
}
if ($('acctName')) {
  $('acctName').addEventListener('click', (e) => {
    e.stopPropagation();
    if (accountDisplay().loggedOut) startAgyCliLoginFlow();
    else toggleAcctPopover();
  });
}
$('setClose').addEventListener('click', closeSettings);
$('settings').addEventListener('mousedown', (e) => { if (e.target === $('settings')) closeSettings(); });

settingsCtrl = window.createSettingsController({
  $, el, esc, api, toast, UI, DEF, S, ACCOUNT_NAME, EFFORT_LABEL, SHORTCUT_META, FONT_STACKS,
  saveUI, saveDEF, applyTheme, applyMascots, applyFloatingComposer, applySidebarAutoHide, applyFontScale, applyFonts, applyTabTitle, getActiveTabMeta,
  renderStepsDock, renderStatsLine, renderBgAgentsBar, syncStatusPillsBarVisibility,
  playNotifySound, sendSystemNotify, loadState, paintAccount, renderAvatarEl, compressAvatarImage, openAccountPlanPage,
  logoutGoogleAccount,
  triggerAgyCliLogin, submitAgyCliCode, getPendingCliLogin: () => pendingCliLogin, refreshAccountModelsAndState,
  refreshSessions, openSession, resetSessionView: reset,
  openPicker, openRightPanel, syncRightPanelIcon, syncSendReady, applyModel, paintMode, modeDisplayName, rebuildModelGroups,
  refreshThinkingTranslation,
  insertText, closeSettings, renderQuotaContent, renderDailyTokenDashboard, refreshQuota,
  getQuotaData: () => S.quotaData,
  pmItemsRef: () => pmItems,
  savePm: pmSave,
  shortcutsRef: () => shortcuts,
  saveShortcuts,
  resetShortcuts,
  formatKeyCombo: comboFromEvent,
});

let mascotFallTimer = null;
let mascotBandTimer = null;

function popMascotBubble(host, text) {
  if (!host) return;
  host.querySelectorAll('.mascot-shock').forEach((n) => n.remove());
  const b = el('span', 'mascot-shock', text);
  host.appendChild(b);
  setTimeout(() => b.remove(), 780);
}

function boopMascot(host, text) {
  if (!host) return;
  host.classList.remove('is-boop');
  void host.offsetWidth;
  host.classList.add('is-boop');
  if (text) popMascotBubble(host, text);
}

function clearMascotFall() {
  clearTimeout(mascotFallTimer);
  clearTimeout(mascotBandTimer);
  const cm = $('composerMascot');
  if (!cm) return;
  cm.classList.remove('is-falling', 'has-bandaid', 'is-boop');
  cm.style.removeProperty('--drop-from-y');
  cm.querySelectorAll('.mascot-shock').forEach((n) => n.remove());
  const img = cm.querySelector('img');
  if (img) img.src = '/assets/gemini-composer.png';
}

function setMascotBandaidSteady() {
  const cm = $('composerMascot');
  if (!cm || cm.classList.contains('is-falling')) return;
  clearTimeout(mascotFallTimer);
  clearTimeout(mascotBandTimer);
  cm.classList.add('has-bandaid');
  const img = cm.querySelector('img');
  if (img && !String(img.getAttribute('src') || '').includes('gemini-bandaid.png')) {
    img.src = '/assets/gemini-bandaid.png';
  }
}

function syncComposerMascotPose(hasThread, opts = {}) {
  if (!hasThread) {
    clearMascotFall();
    return;
  }
  if (opts.willFall) return;
  setMascotBandaidSteady();
}

function triggerMascotFall(deltaY) {
  const cm = $('composerMascot');
  if (!cm) return;
  clearTimeout(mascotFallTimer);
  clearTimeout(mascotBandTimer);
  cm.classList.remove('is-falling', 'is-boop');
  const img = cm.querySelector('img');
  if (img) img.src = '/assets/gemini-composer.png';
  const startY = Math.min(-140, Math.round(Number(deltaY) || -220));
  cm.style.setProperty('--drop-from-y', `${startY}px`);
  cm.classList.add('has-bandaid');
  void cm.offsetWidth;
  cm.classList.add('is-falling');
  popMascotBubble(cm, '!?');
  mascotBandTimer = setTimeout(() => {
    const im = cm.querySelector('img');
    if (im) im.src = '/assets/gemini-bandaid.png';
  }, 660);
  mascotFallTimer = setTimeout(() => {
    cm.classList.remove('is-falling');
  }, 1180);
}

function initMascotInteractions() {
  const left = $('brandGemini');
  const right = $('composerMascot');
  if (left) {
    left.title = 'DeepSeek 酱（点击互动）';
    left.addEventListener('click', (e) => {
      e.stopPropagation();
      boopMascot(left);
    });
  }
  if (right) {
    right.title = '点击隐藏当前会话输入框';
    right.addEventListener('click', (e) => {
      e.stopPropagation();
      const hidden = toggleComposerHidden();
      if (!hidden) {
        popMascotBubble(right, right.classList.contains('has-bandaid') ? '💢' : '💜');
      }
    });
  }

  let raf = 0;
  let lastEvt = null;
  let lastGazeAt = 0;
  const resetPose = (node, pfx) => {
    if (!node) return;
    node.style.setProperty(`--${pfx}x`, '0px');
    node.style.setProperty(`--${pfx}y`, '0px');
    node.style.setProperty(`--${pfx}rot`, '0deg');
  };
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const applyGaze = (now) => {
    raf = 0;
    if (!lastEvt || document.hidden) return;
    const minGap = typeof window.__agyGetFrameIntervalMs === 'function' ? window.__agyGetFrameIntervalMs(now) : (1000 / 120);
    if (lastGazeAt && (now - lastGazeAt) < (minGap - 0.5)) return;
    lastGazeAt = now;
    const hideLeft = document.documentElement.dataset.hideLeftMascot === '1';
    const hideComp = document.documentElement.dataset.hideComposerMascot === '1';
    const { clientX, clientY } = lastEvt;
    const splitX = window.innerWidth * 0.45;
    if (clientX < splitX) {
      if (left && !hideLeft) {
        const rc = left.getBoundingClientRect();
        if (rc.width > 0) {
          const dx = clamp((clientX - (rc.left + rc.width * 0.5)) / 240, -1, 1);
          const dy = clamp((clientY - (rc.top + rc.height * 0.5)) / 260, -1, 1);
          left.style.setProperty('--hx', `${(dx * 2.4).toFixed(1)}px`);
          left.style.setProperty('--hy', `${(dy * 1.7).toFixed(1)}px`);
          left.style.setProperty('--hrot', `${(dy * 7.5 + dx * 2.8).toFixed(1)}deg`);
        }
      }
      resetPose(right, 'c');
    } else {
      if (right && !hideComp && !right.classList.contains('is-falling')) {
        const rc = right.getBoundingClientRect();
        if (rc.width > 0) {
          const dx = clamp((clientX - (rc.left + rc.width * 0.5)) / 280, -1, 1);
          const dy = clamp((clientY - (rc.top + rc.height * 0.5)) / 280, -1, 1);
          right.style.setProperty('--cx', `${(dx * 3.1).toFixed(1)}px`);
          right.style.setProperty('--cy', `${(dy * 1.9).toFixed(1)}px`);
          right.style.setProperty('--crot', `${(dx * 7.0).toFixed(1)}deg`);
        }
      }
      resetPose(left, 'h');
    }
  };
  document.addEventListener('pointermove', (e) => {
    lastEvt = { clientX: e.clientX, clientY: e.clientY };
    if (!raf) raf = requestAnimationFrame(applyGaze);
  }, { passive: true });
  document.addEventListener('pointerleave', () => {
    resetPose(left, 'h');
    resetPose(right, 'c');
  });
}

function mountSidebarIcons() {
  const setImg = (node, src, alt) => {
    if (!node) return;
    node.innerHTML = '';
    const img = document.createElement('img');
    img.src = src;
    img.alt = alt;
    node.appendChild(img);
  };
  setImg($('brandGemini'), '/assets/deepseek-peek.png?v=3', 'DeepSeek 酱');
  const cm = $('composerMascot');
  if (cm) {
    cm.innerHTML = '';
    const mascotLayer = document.createElement('span');
    mascotLayer.className = 'cm-layer cm-mascot-layer';
    const img = document.createElement('img');
    const isBottomNow = Boolean($('chatCol') && !$('chatCol').classList.contains('is-empty'));
    img.src = isBottomNow ? '/assets/gemini-bandaid.png' : '/assets/gemini-composer.png';
    if (isBottomNow) cm.classList.add('has-bandaid');
    img.alt = 'Gemini 酱';
    mascotLayer.appendChild(img);
    cm.appendChild(mascotLayer);

    const geminiLayer = document.createElement('span');
    geminiLayer.className = 'cm-layer cm-gemini-layer';
    const orb = document.createElement('span');
    orb.className = 'cm-gemini-orb';
    if (window.kimiIcon) orb.appendChild(window.kimiIcon('vendor-google'));
    geminiLayer.appendChild(orb);
    cm.appendChild(geminiLayer);
  }
  if (!window.kimiIcon) return;
  const setSvg = (node, name) => {
    if (!node) return;
    node.innerHTML = '';
    node.appendChild(window.kimiIcon(name));
  };
  setSvg($('heroWsIco'), 'folder-closed');
  setSvg($('heroWsCar'), 'chevron-down');
  setSvg($('new'), 'chat-new');
  setSvg($('projAddBtn'), 'folder-plus');
  if ($('bgAgentsIco')) $('bgAgentsIco').innerHTML = SUB_BRANCH_SVG;
  setSvg($('settingsBtn'), 'settings');
  setSvg($('attachBtn'), 'plus');
  setSvg($('modelCaret'), 'chevron-down');
  setSvg($('stop'), 'stop');
  setSvg($('send'), 'send');
  setSvg($('convSearchIco'), 'search');
  setSvg($('convSearchClose'), 'close');
  if ($('convSearchPrev')) {
    $('convSearchPrev').innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>';
  }
  if ($('convSearchNext')) {
    $('convSearchNext').innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  }
  setSvg($('geminiChatToggle'), 'vendor-google');
  setSvg($('pageDropIco'), 'attachment');
  syncRightPanelIcon();
}

(async function boot() {
  loadPrefs();
  mountSidebarIcons();
  initMascotInteractions();
  initSessionSearch();
  initSelectToQuote();
  initConvTocAdaptive();
  await window.__agyAuthGate?.ensureAuthenticated?.();
  loadPrefs();
  if (typeof scheduleGeminiBackgroundPreload === 'function') scheduleGeminiBackgroundPreload(120);
  renderBgAgentsBar();
  restoreWorkspaceSnapshot();
  loadShortcuts();
  paintAccount();
  pmLoad();
  syncSendReady();
  let savedSid = '';
  try { savedSid = localStorage.getItem(ACTIVE_SID_KEY) || ''; } catch { /* ignore */ }
  if (!savedSid) await restoreDraftScope('draft:new');
  try {
    await Promise.all([loadState(), refreshSessions()]);
    connectSessionsStream();
    const hit = savedSid ? lastSessions.find((x) => x.id === savedSid) : null;
    const pendingWorkspaceNew = window.__pendingWorkspaceNew || '';
    window.__pendingWorkspaceNew = '';
    if (pendingWorkspaceNew) {
      await newSession(pendingWorkspaceNew);
    } else if (hit) {
      await openSession(hit.id, hit.title || '新会话');
    } else {
      try { localStorage.removeItem(ACTIVE_SID_KEY); } catch { /* ignore */ }
      await restoreDraftScope('draft:new');
    }
    if (typeof restoreRightPanelState === 'function') restoreRightPanelState();
    refreshQuota(true).catch(() => {});
    if (typeof scheduleGeminiBackgroundPreload === 'function') scheduleGeminiBackgroundPreload(400);
    if (quotaAutoTimer) clearInterval(quotaAutoTimer);
    quotaAutoTimer = setInterval(() => { refreshQuota(false).catch(() => {}); }, QUOTA_AUTO_INTERVAL_MS);
    setStatus('就绪');
  } catch (err) {
    if (savedSid && !S.sid) await restoreDraftScope(`s:${savedSid}`, true);
    setStatus('网关不可用：' + err.message, true);
  }
})();
