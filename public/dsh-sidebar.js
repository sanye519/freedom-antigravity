'use strict';

/* ── sessions sidebar (Kimi Code 1:1 Pinned + Projects + Context Menu) ── */
const COLLAPSED_PROJECTS_KEY = 'agy.collapsedProjects.v1';
const WORKSPACE_SNAPSHOT_KEY = 'agy.workspaceSnapshot.v1';
const SIDEBAR_SCROLL_KEY = 'agy.sidebarScroll.v1';
let collapsedProjects = new Set(readJson(COLLAPSED_PROJECTS_KEY)?.ids || []);
let sidebarScrollCache = (() => {
  const raw = readJson(SIDEBAR_SCROLL_KEY);
  return {
    pinnedTop: Math.max(0, Math.round(Number(raw?.pinnedTop) || 0)),
    sessionsTop: Math.max(0, Math.round(Number(raw?.sessionsTop) || 0)),
  };
})();
let sidebarScrollSaveTimer = null;

function saveSidebarScrollNow() {
  const pinnedList = $('pinnedList');
  const box = $('sessions');
  const side = $('side');
  const sideVisible = Boolean(side && side.getBoundingClientRect().height > 0);
  if (!sideVisible) return;
  sidebarScrollCache = {
    pinnedTop: pinnedList ? Math.max(0, Math.round(pinnedList.scrollTop || 0)) : sidebarScrollCache.pinnedTop,
    sessionsTop: box ? Math.max(0, Math.round(box.scrollTop || 0)) : sidebarScrollCache.sessionsTop,
  };
  try { localStorage.setItem(SIDEBAR_SCROLL_KEY, JSON.stringify(sidebarScrollCache)); } catch { /* ignore */ }
}

function scheduleSaveSidebarScroll() {
  clearTimeout(sidebarScrollSaveTimer);
  sidebarScrollSaveTimer = setTimeout(() => {
    sidebarScrollSaveTimer = null;
    saveSidebarScrollNow();
  }, 120);
}

function restoreSidebarScroll() {
  const pinnedList = $('pinnedList');
  const box = $('sessions');
  const side = $('side');
  if (!side || side.getBoundingClientRect().height <= 0) return;
  if (pinnedList && sidebarScrollCache.pinnedTop > 0) {
    pinnedList.scrollTop = sidebarScrollCache.pinnedTop;
  }
  if (box && sidebarScrollCache.sessionsTop > 0) {
    box.scrollTop = sidebarScrollCache.sessionsTop;
  }
}

function bindSidebarScrollPersistence() {
  const pinnedList = $('pinnedList');
  const box = $('sessions');
  if (pinnedList && !pinnedList.dataset.scrollBound) {
    pinnedList.dataset.scrollBound = '1';
    pinnedList.addEventListener('scroll', scheduleSaveSidebarScroll, { passive: true });
  }
  if (box && !box.dataset.scrollBound) {
    box.dataset.scrollBound = '1';
    box.addEventListener('scroll', scheduleSaveSidebarScroll, { passive: true });
  }
}

function serializeSessionForCache(s) {
  return {
    id: String(s?.id || ''),
    cwd: String(s?.cwd || ''),
    title: String(s?.title || '新会话'),
    emoji: String(s?.emoji || ''),
    pinned: Boolean(s?.pinned),
    pinOrder: s?.pinned && Number.isFinite(Number(s?.pinOrder)) ? Number(s.pinOrder) : null,
    done: Boolean(s?.done),
    unread: Boolean(s?.unread),
    awaitingKind: s?.awaitingKind || null,
    createdAt: Number(s?.createdAt || 0),
    updatedAt: Number(s?.updatedAt || s?.createdAt || 0),
  };
}

function saveWorkspaceSnapshot(settings, list = []) {
  if (!settings) return;
  const workspaces = Array.isArray(settings.workspaces) ? [...settings.workspaces] : [];
  const keys = new Set(workspaces.map(normWsKey));
  for (const s of Array.isArray(list) ? list : []) {
    const cwd = String(s?.cwd || '').trim();
    const key = normWsKey(cwd);
    if (cwd && key && !keys.has(key)) {
      workspaces.push(cwd);
      keys.add(key);
    }
  }
  const prev = readJson(WORKSPACE_SNAPSHOT_KEY);
  const cachedSessions = S._sessionsHydrated
    ? (Array.isArray(list) ? list.filter((x) => x && x.id).map(serializeSessionForCache) : [])
    : (Array.isArray(prev.sessions) ? prev.sessions : []);
  try {
    localStorage.setItem(WORKSPACE_SNAPSHOT_KEY, JSON.stringify({
      cwd: settings.cwd || '',
      workspaces,
      workspaceNames: settings.workspaceNames || {},
      hiddenWorkspaces: Array.isArray(settings.hiddenWorkspaces) ? settings.hiddenWorkspaces : [],
      sessions: cachedSessions,
    }));
  } catch { /* ignore */ }
}

function restoreWorkspaceSnapshot() {
  const stored = readJson(WORKSPACE_SNAPSHOT_KEY);
  const cached = Array.isArray(stored.workspaces) && stored.workspaces.length
    ? stored
    : (window.__workspaceBootstrapData || {});
  const hasWorkspaces = Array.isArray(cached.workspaces) && cached.workspaces.length > 0;
  const hasSessions = Array.isArray(stored.sessions) && stored.sessions.length > 0;
  if (!hasWorkspaces && !hasSessions) return false;
  const savedAcct = typeof ACCOUNT_SNAPSHOT_KEY === 'string' ? readJson(ACCOUNT_SNAPSHOT_KEY) : {};
  S.serverSettings = {
    cwd: cached.cwd || '',
    workspaces: hasWorkspaces ? cached.workspaces : [],
    workspaceNames: cached.workspaceNames || {},
    hiddenWorkspaces: Array.isArray(cached.hiddenWorkspaces) ? cached.hiddenWorkspaces : [],
    ...(savedAcct && typeof savedAcct === 'object' && Object.keys(savedAcct).length ? { account: savedAcct } : {}),
  };
  if (!S._sessionsHydrated && !lastSessions.length && hasSessions) {
    lastSessions = stored.sessions.map((s) => ({
      ...s,
      busy: false,
      turnBusy: false,
      runningSubagents: 0,
    }));
  }
  if (!S.draftCwd && S.serverSettings.cwd) S.draftCwd = S.serverSettings.cwd;
  setWsName(S.currentTitle || '新会话', S.draftCwd);
  renderSessions(lastSessions);
  if (typeof paintAccount === 'function') paintAccount();
  return true;
}

function saveCollapsedProjects() {
  try { localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify({ ids: [...collapsedProjects] })); } catch { /* ignore */ }
}

function normWsKey(p) {
  return String(p || '').trim().replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
}

function folderBaseName(p) {
  const clean = String(p || '').replace(/[\\/]+$/, '');
  if (!clean) return '工作区';
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx >= 0 ? (clean.slice(idx + 1) || clean) : clean;
}

function getWorkspaceDisplayName(p) {
  const k = normWsKey(p);
  const custom = k && S.serverSettings?.workspaceNames && S.serverSettings.workspaceNames[k];
  return custom || folderBaseName(p);
}

function fmtRelTime(ts) {
  const t = Number(ts);
  if (!Number.isFinite(t) || t <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (diffSec < 60) return '刚刚';
  const m = Math.floor(diffSec / 60);
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h';
  const d = Math.floor(h / 24);
  if (d < 30) return d + 'd';
  return Math.floor(d / 30) + 'mo';
}

const EMOJI_RECENT_KEY = 'agy.emoji.recent.v1';
const EMOJI_GROUPS = [
  {
    name: '常用开发',
    items: [
      ['🚀', 'rocket 火箭 发布 上线'], ['💻', 'code 电脑 代码 开发'], ['🐛', 'bug 虫 调试'],
      ['✨', 'spark 亮点 新功能'], ['🔥', 'fire 热门 紧急'], ['🎯', 'target 目标 精准'],
      ['📝', 'note 笔记 文档'], ['🧪', 'test 测试 实验'], ['🛠️', 'tool 工具 修复'],
      ['📦', 'pkg 打包 仓库'], ['🔍', 'search 搜索 排查'], ['⚡', 'bolt 性能 快速'],
      ['🤖', 'bot agent 智能体'], ['🧠', 'brain 思考 架构'], ['📁', 'folder 项目 目录'],
      ['🎨', 'design 设计 界面'],
    ],
  },
  {
    name: '表情与手势',
    items: [
      ['😀', 'smile 开心'], ['😄', 'grin 笑'], ['😎', 'cool 酷'], ['🤔', 'think 思考'],
      ['🥳', 'party 庆祝'], ['🤯', 'mindblown 震撼'], ['🫡', 'salute 收到 致敬'], ['👍', 'thumbsup 赞 好'],
      ['👏', 'clap 鼓掌'], ['🙌', 'hands 成功'], ['🤝', 'handshake 合作'], ['🙏', 'pray 拜托 感谢'],
      ['💪', 'strong 力量 加油'], ['👀', 'eyes 查看 关注'], ['🫶', 'love 喜欢'], ['🤖', 'robot 机器人'],
    ],
  },
  {
    name: '符号与状态',
    items: [
      ['✅', 'check 完成 对勾'], ['❗', 'alert 警告 重要'], ['❓', 'question 疑问'],
      ['⭐', 'star 星星 重点'], ['🌟', 'glow 闪亮'], ['💡', 'idea 灵感 想法'],
      ['📌', 'pin 置顶 固定'], ['🔖', 'bookmark 书签 标记'], ['🔒', 'lock 安全 锁定'],
      ['🔑', 'key 密钥 权限'], ['⚙️', 'gear 设置 配置'], ['🔗', 'link 链接'],
      ['♻️', 'recycle 重构 优化'], ['🚩', 'flag 标志 里程碑'], ['🔔', 'bell 通知 提醒'], ['🏁', 'finish 终点 完成'],
    ],
  },
  {
    name: '物品与工作',
    items: [
      ['🧩', 'puzzle 插件 模块'], ['🕹️', 'game 游戏 交互'], ['🏗️', 'build 构建 基建'],
      ['📊', 'chart 数据 图表'], ['📈', 'trend 增长 指标'], ['🗂️', 'files 归档 分类'],
      ['🗄️', 'archive 存储 仓库'], ['📚', 'docs 文档 学习'], ['🔬', 'microscope 分析 深入'],
      ['🔭', 'telescope 探索 规划'], ['🧭', 'compass 指南 导航'], ['🧰', 'toolbox 工具箱'],
      ['🖥️', 'desktop 桌面'], ['📱', 'mobile 手机 移动'], ['⌨️', 'keyboard 键盘 快捷'], ['📡', 'signal 网络 通信'],
    ],
  },
  {
    name: '自然与能量',
    items: [
      ['🌐', 'web 网页 全球'], ['🌙', 'moon 月亮 暗色'], ['☀️', 'sun 太阳 亮色'],
      ['🌈', 'rainbow 彩虹 色彩'], ['🌊', 'wave 波浪 流动'], ['🌀', 'cyclone 循环'],
      ['❄️', 'snow 雪花 冷静'], ['🌱', 'seed 成长 新芽'], ['🌲', 'tree 常青'],
      ['🌸', 'flower 樱花'], ['🍀', 'clover 幸运'], ['💎', 'gem 精品 核心'],
      ['🪐', 'planet 宇宙'], ['🌠', 'meteor 流星'], ['🔮', 'crystal 预测'], ['🫧', 'bubble 气泡'],
    ],
  },
  {
    name: '美食与日常',
    items: [
      ['☕', 'coffee 咖啡 提神'], ['🍵', 'tea 茶 休息'], ['🧋', 'boba 奶茶'],
      ['🍕', 'pizza 披萨'], ['🍔', 'burger 汉堡'], ['🍜', 'ramen 面'],
      ['🍰', 'cake 蛋糕'], ['🍪', 'cookie 饼干'], ['🍎', 'apple 苹果'],
      ['🍉', 'watermelon 西瓜'], ['🎵', 'music 音乐'], ['🎧', 'headphone 耳机'],
      ['🏠', 'home 主页'], ['🚗', 'car 出行'], ['✈️', 'plane 飞行'], ['🏆', 'trophy 奖杯 冠军'],
    ],
  },
];
const ALL_EMOJIS = EMOJI_GROUPS.flatMap((g) => g.items.map((x) => x[0]));

function readRecentEmojis() {
  try {
    const arr = JSON.parse(localStorage.getItem(EMOJI_RECENT_KEY) || '[]');
    return Array.isArray(arr) ? arr.slice(0, 8) : [];
  } catch { return []; }
}
function saveRecentEmoji(em) {
  if (!em) return;
  try {
    const next = [em, ...readRecentEmojis().filter((x) => x !== em)].slice(0, 8);
    localStorage.setItem(EMOJI_RECENT_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
}

let openCtxEl = null;
let openCtxAnchorEl = null;
function closeSessionMenu() {
  if (openCtxEl) {
    const closingCtx = openCtxEl;
    openCtxEl = null;
    animateOutAndRemove(closingCtx, 150);
  }
  if (openCtxAnchorEl) {
    openCtxAnchorEl.classList.remove('ctx-active');
    openCtxAnchorEl = null;
  }
  document.removeEventListener('mousedown', onCtxOutside, true);
}
function onCtxOutside(e) {
  if (!openCtxEl) return;
  if (openCtxEl.contains(e.target)) return;
  closeSessionMenu();
}

function positionFloatingBox(box, x, y) {
  document.body.appendChild(box);
  const bw = box.offsetWidth;
  const bh = box.offsetHeight;
  const left = Math.max(8, Math.min(x, window.innerWidth - bw - 8));
  const top = (y + bh + 8 > window.innerHeight) ? Math.max(8, window.innerHeight - bh - 8) : Math.max(8, y);
  box.style.left = left + 'px';
  box.style.top = top + 'px';
  openCtxEl = box;
  setTimeout(() => document.addEventListener('mousedown', onCtxOutside, true), 0);
}

function openEmojiPicker(s, x, y) {
  closeSessionMenu();
  const pop = el('div', 'emoji-pop');

  const top = el('div', 'emoji-top');
  const search = el('input', 'emoji-search');
  search.placeholder = '搜索 Emoji…';
  top.appendChild(search);

  const rndBtn = el('button', 'sval-sm', '随机');
  rndBtn.type = 'button';
  rndBtn.addEventListener('click', async () => {
    const pick = ALL_EMOJIS[Math.floor(Math.random() * ALL_EMOJIS.length)];
    saveRecentEmoji(pick);
    closeSessionMenu();
    await api('/api/session/' + s.id + '/emoji', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ emoji: pick }),
    });
    await refreshSessions();
  });
  top.appendChild(rndBtn);

  if (s.emoji) {
    const rmBtn = el('button', 'sval-sm danger', '移除');
    rmBtn.type = 'button';
    rmBtn.addEventListener('click', async () => {
      closeSessionMenu();
      await api('/api/session/' + s.id + '/emoji', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ emoji: '' }),
      });
      await refreshSessions();
    });
    top.appendChild(rmBtn);
  }
  pop.appendChild(top);

  const groupsBox = el('div', 'emoji-groups');
  const chooseEmoji = async (em) => {
    saveRecentEmoji(em);
    closeSessionMenu();
    await api('/api/session/' + s.id + '/emoji', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ emoji: em }),
    });
    await refreshSessions();
  };

  const renderGroups = () => {
    groupsBox.innerHTML = '';
    const q = search.value.trim().toLowerCase();
    const recent = q ? [] : readRecentEmojis();
    if (recent.length) {
      groupsBox.appendChild(el('div', 'emoji-cat', '最近使用'));
      const g = el('div', 'emoji-grid');
      for (const em of recent) {
        const b = el('button', 'emoji-btn', em);
        b.type = 'button';
        b.addEventListener('click', () => chooseEmoji(em));
        g.appendChild(b);
      }
      groupsBox.appendChild(g);
    }
    let count = 0;
    for (const grp of EMOJI_GROUPS) {
      const items = q
        ? grp.items.filter(([em, kw]) => em.includes(q) || kw.toLowerCase().includes(q) || grp.name.toLowerCase().includes(q))
        : grp.items;
      if (!items.length) continue;
      count += items.length;
      groupsBox.appendChild(el('div', 'emoji-cat', grp.name));
      const g = el('div', 'emoji-grid');
      for (const [em] of items) {
        const b = el('button', 'emoji-btn', em);
        b.type = 'button';
        b.addEventListener('click', () => chooseEmoji(em));
        g.appendChild(b);
      }
      groupsBox.appendChild(g);
    }
    if (!count && !recent.length) {
      groupsBox.appendChild(el('div', 'uload', '没有匹配的 Emoji'));
    }
  };
  search.addEventListener('input', renderGroups);
  renderGroups();

  pop.appendChild(groupsBox);
  positionFloatingBox(pop, x, y);
  requestAnimationFrame(() => search.focus());
}

function openConfirmDialog({ title, message, confirmText = '确认', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    const bd = el('div', 'confirm-backdrop');
    const dlg = el('div', 'confirm-dialog');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');

    const hd = el('div', 'confirm-hd');
    hd.appendChild(el('h3', 'confirm-title', title || '确认'));
    const xBtn = el('button', 'confirm-close', '×');
    xBtn.type = 'button';
    hd.appendChild(xBtn);
    dlg.appendChild(hd);

    dlg.appendChild(el('div', 'confirm-msg', message || ''));

    const acts = el('div', 'confirm-acts');
    const cBtn = el('button', 'confirm-cancel', cancelText);
    cBtn.type = 'button';
    const okBtn = el('button', danger ? 'confirm-danger' : 'confirm-primary', confirmText);
    okBtn.type = 'button';
    acts.appendChild(cBtn);
    acts.appendChild(okBtn);
    dlg.appendChild(acts);
    bd.appendChild(dlg);
    document.body.appendChild(bd);

    let done = false;
    const finishDlg = (val) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      bd.remove();
      resolve(val);
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') { ev.stopPropagation(); finishDlg(false); }
    };
    document.addEventListener('keydown', onKey, true);
    bd.addEventListener('mousedown', (ev) => { if (ev.target === bd) finishDlg(false); });
    xBtn.addEventListener('click', () => finishDlg(false));
    cBtn.addEventListener('click', () => finishDlg(false));
    okBtn.addEventListener('click', () => finishDlg(true));
    requestAnimationFrame(() => okBtn.focus());
  });
}

function openTextInputDialog({ title, placeholder = '', value = '', confirmText = '保存' }) {
  return new Promise((resolve) => {
    const bd = el('div', 'confirm-backdrop');
    const dlg = el('div', 'confirm-dialog');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');

    const hd = el('div', 'confirm-hd');
    hd.appendChild(el('h3', 'confirm-title', title || '输入'));
    const xBtn = el('button', 'confirm-close', '×');
    xBtn.type = 'button';
    hd.appendChild(xBtn);
    dlg.appendChild(hd);

    const inp = el('input', 'set-input full');
    inp.value = value;
    inp.placeholder = placeholder;
    dlg.appendChild(inp);

    const acts = el('div', 'confirm-acts');
    const okBtn = el('button', 'confirm-primary', confirmText);
    okBtn.type = 'button';
    acts.appendChild(okBtn);
    dlg.appendChild(acts);
    bd.appendChild(dlg);
    document.body.appendChild(bd);

    let done = false;
    const close = (res) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      bd.remove();
      resolve(res);
    };
    const submit = () => close(inp.value.trim() || null);
    const onKey = (ev) => {
      if (ev.key === 'Escape') { ev.stopPropagation(); close(null); }
      else if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); submit(); }
    };
    document.addEventListener('keydown', onKey, true);
    bd.addEventListener('mousedown', (ev) => { if (ev.target === bd) close(null); });
    xBtn.addEventListener('click', () => close(null));
    okBtn.addEventListener('click', submit);
    requestAnimationFrame(() => { inp.focus(); inp.select(); });
  });
}

function openSessionMenu(s, x, y) {
  closeSessionMenu();
  const title = s.title || '新会话';
  const menu = el('div', 'ctx-menu');

  const addItem = (iconName, label, cls, handler) => {
    const b = el('button', 'ctx-item' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    if (window.kimiIcon) b.appendChild(window.kimiIcon(iconName));
    b.appendChild(el('span', null, label));
    b.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (iconName !== 'emoji') closeSessionMenu();
      try { await handler(ev); } catch (err) { setStatus(err.message, true); }
    });
    menu.appendChild(b);
  };
  const addSep = () => menu.appendChild(el('div', 'ctx-sep'));

  addItem('emoji', '设置 Emoji...', '', () => {
    const r = menu.getBoundingClientRect();
    openEmojiPicker(s, r.left, r.top);
  });
  addItem('mail', s.unread ? '标记为已读' : '标记为未读', '', async () => {
    await api('/api/session/' + s.id + '/unread', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ unread: !s.unread }),
    });
    await refreshSessions();
  });
  addItem('git-fork', '分叉会话', '', async () => {
    const r = await api('/api/session/' + s.id + '/fork', { method: 'POST' });
    await refreshSessions();
    await openSession(r.session.id, r.session.title);
  });
  addItem('refresh', '重新加载', '', async () => {
    await openSession(s.id, title);
    toast('已重新加载会话');
  });
  addItem('check', s.done ? '标为进行中' : '标记为已完成', '', async () => {
    const nextDone = !s.done;
    await api('/api/session/' + s.id + '/done', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ done: nextDone }),
    });
    await refreshSessions();
    toast(nextDone ? '已标记为已完成' : '已移回进行中');
  });
  addItem(s.pinned ? 'unpin' : 'pin', s.pinned ? '取消置顶' : '置顶', '', async () => {
    await api('/api/session/' + s.id + '/pin', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pinned: !s.pinned }),
    });
    await refreshSessions();
  });
  addItem('archive', '归档', '', async () => {
    await api('/api/session/' + s.id + '/archive', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    });
    if (s.id === S.sid) reset();
    toast('已归档，可在设置「已归档的会话」恢复');
    await refreshSessions();
  });
  addItem('file-edit', '重命名', '', async () => {
    const t = await openTextInputDialog({ title: '重命名会话', placeholder: '输入新会话标题', value: title, confirmText: '保存' });
    if (!t) return;
    await api('/api/session/' + s.id + '/rename', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: t }),
    });
    if (s.id === S.sid) setWsName(t);
    await refreshSessions();
  });

  addSep();

  addItem('copy', '复制 Session ID', '', async () => {
    const ok = await copyTextSafe(s.id);
    toast(ok ? '已复制 Session ID（粘贴到任意对话即可引用）' : s.id);
  });
  addItem('download', '导出会话', '', () => {
    window.open('/api/session/' + s.id + '/export', '_blank');
  });

  addSep();

  addItem('trash', '删除', 'danger', async () => {
    const ok = await openConfirmDialog({
      title: '删除会话',
      message: `将永久删除「${title}」的全部对话记录，无法恢复。项目里的文件和代码改动不受影响。`,
      confirmText: '永久删除',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    await api('/api/session/' + s.id, { method: 'DELETE' });
    clearDraftScope('s:' + s.id);
    if (s.id === S.sid) reset();
    await refreshSessions();
  });

  positionFloatingBox(menu, x, y);
}

function openWorkspaceFormDialog({ title, nameValue = '', pathValue = '', showPath = false, confirmText = '保存', onSave }) {
  const bd = el('div', 'confirm-backdrop');
  const dlg = el('div', 'confirm-dialog proj-dlg');
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-modal', 'true');

  const hd = el('div', 'confirm-hd');
  hd.appendChild(el('h3', 'confirm-title', title));
  const xBtn = el('button', 'confirm-close', '×');
  xBtn.type = 'button';
  hd.appendChild(xBtn);
  dlg.appendChild(hd);

  const nameLbl = el('div', 'set-hint', showPath ? '显示名称（留空则显示文件夹名）' : '项目显示名称');
  const nameInp = el('input', 'set-input full');
  nameInp.value = nameValue;
  nameInp.placeholder = '输入项目显示名称';
  dlg.appendChild(nameLbl);
  dlg.appendChild(nameInp);

  let pathInp = null;
  if (showPath) {
    const pathLbl = el('div', 'set-hint', '本地目录路径');
    const pathBar = el('div', 'proj-path-bar');
    pathInp = el('input', 'set-input');
    pathInp.value = pathValue;
    pathInp.placeholder = '输入或选择本地项目文件夹路径';
    const pickBtn = el('button', 'sval-sm', '浏览…');
    pickBtn.type = 'button';
    pickBtn.addEventListener('click', async () => {
      pickBtn.disabled = true;
      try {
        const r = await api('/api/workspaces/pick', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ initial: pathInp.value.trim() }),
        });
        if (!r.cancelled && r.path) pathInp.value = r.path;
      } catch (e) { toast(e.message); } finally { pickBtn.disabled = false; }
    });
    pathBar.appendChild(pathInp);
    pathBar.appendChild(pickBtn);
    dlg.appendChild(pathLbl);
    dlg.appendChild(pathBar);
  }

  const acts = el('div', 'confirm-acts');
  const cBtn = el('button', 'confirm-cancel', '取消');
  cBtn.type = 'button';
  const okBtn = el('button', 'confirm-primary', confirmText);
  okBtn.type = 'button';
  acts.appendChild(cBtn);
  acts.appendChild(okBtn);
  dlg.appendChild(acts);

  bd.appendChild(dlg);
  document.body.appendChild(bd);

  const closeDlg = () => {
    document.removeEventListener('keydown', onKey, true);
    bd.remove();
  };
  const onKey = (ev) => {
    if (ev.key === 'Escape') { ev.stopPropagation(); closeDlg(); }
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); okBtn.click(); }
  };
  document.addEventListener('keydown', onKey, true);
  bd.addEventListener('mousedown', (ev) => { if (ev.target === bd) closeDlg(); });
  xBtn.addEventListener('click', closeDlg);
  cBtn.addEventListener('click', closeDlg);

  okBtn.addEventListener('click', async () => {
    okBtn.disabled = true;
    try {
      const done = await onSave({
        name: nameInp.value.trim(),
        path: pathInp ? pathInp.value.trim() : pathValue,
      });
      if (done !== false) closeDlg();
      else okBtn.disabled = false;
    } catch (e) {
      toast(e.message || '保存失败');
      okBtn.disabled = false;
    }
  });

  requestAnimationFrame(() => {
    nameInp.focus();
    nameInp.select();
  });
}

async function removeWorkspaceFromSidebar(cwd) {
  const k = normWsKey(cwd);
  if (!k) return;
  const disp = getWorkspaceDisplayName(cwd);
  const nextWs = (S.serverSettings?.workspaces || []).filter((x) => normWsKey(x) !== k);
  const nextNames = { ...(S.serverSettings?.workspaceNames || {}) };
  delete nextNames[k];
  const nextHidden = [...new Set([...(S.serverSettings?.hiddenWorkspaces || []).map(normWsKey), k])];
  const r = await api('/api/settings', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaces: nextWs, workspaceNames: nextNames, hiddenWorkspaces: nextHidden }),
  });
  if (r.settings) S.serverSettings = r.settings;
  if (normWsKey(S.draftCwd) === k) {
    S.draftCwd = '';
    setWsName(S.currentTitle || '新会话');
  }
  renderSessions(lastSessions);
  toast(`已移除项目「${disp}」`);
}

function openWorkspaceMenu(cwd, anchorEl, x, y) {
  closeSessionMenu();
  if (anchorEl) {
    anchorEl.classList.add('ctx-active');
    openCtxAnchorEl = anchorEl;
  }
  const menu = el('div', 'ctx-menu');
  const k = normWsKey(cwd);
  const disp = getWorkspaceDisplayName(cwd);

  const addItem = (iconName, label, cls, handler) => {
    const b = el('button', 'ctx-item' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    if (window.kimiIcon) b.appendChild(window.kimiIcon(iconName));
    b.appendChild(el('span', null, label));
    b.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      closeSessionMenu();
      try { await handler(ev); } catch (err) { setStatus(err.message, true); }
    });
    menu.appendChild(b);
  };

  addItem('copy', '复制路径', '', async () => {
    try { await navigator.clipboard.writeText(cwd); toast('已复制项目路径'); } catch { toast(cwd); }
  });

  addItem('file-edit', '重命名', '', () => {
    openWorkspaceFormDialog({
      title: '重命名项目',
      nameValue: disp,
      pathValue: cwd,
      showPath: false,
      confirmText: '保存',
      onSave: async ({ name }) => {
        const nextNames = { ...(S.serverSettings?.workspaceNames || {}) };
        if (name && name !== folderBaseName(cwd)) nextNames[k] = name;
        else delete nextNames[k];
        const r = await api('/api/settings', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ workspaceNames: nextNames }),
        });
        if (r.settings) S.serverSettings = r.settings;
        renderSessions(lastSessions);
        setWsName(S.currentTitle || '新会话');
        toast('已重命名项目');
      },
    });
  });

  addItem('sliders', '编辑项目', '', () => {
    openWorkspaceFormDialog({
      title: '编辑项目',
      nameValue: S.serverSettings?.workspaceNames?.[k] || '',
      pathValue: cwd,
      showPath: true,
      confirmText: '保存',
      onSave: async ({ name, path: rawPath }) => {
        const nextPath = String(rawPath || '').trim();
        if (!nextPath) { toast('请输入项目路径'); return false; }
        let verifiedPath = nextPath;
        try {
          const check = await api('/api/fs/dirs?path=' + encodeURIComponent(nextPath));
          if (check?.path) verifiedPath = check.path;
        } catch {
          toast('目录不存在或无法访问：' + nextPath);
          return false;
        }
        const nextKey = normWsKey(verifiedPath);
        const prevWs = S.serverSettings?.workspaces || [];
        let replaced = false;
        const nextWs = prevWs.map((w) => {
          if (normWsKey(w) === k) { replaced = true; return verifiedPath; }
          return w;
        });
        if (!replaced) nextWs.push(verifiedPath);

        const nextNames = { ...(S.serverSettings?.workspaceNames || {}) };
        if (nextKey !== k) delete nextNames[k];
        if (name && name !== folderBaseName(verifiedPath)) nextNames[nextKey] = name;
        else delete nextNames[nextKey];

        let nextHidden = (S.serverSettings?.hiddenWorkspaces || []).map(normWsKey).filter((h) => h !== nextKey);
        if (nextKey !== k) nextHidden = [...new Set([...nextHidden, k])];

        const r = await api('/api/settings', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ workspaces: nextWs, workspaceNames: nextNames, hiddenWorkspaces: nextHidden }),
        });
        if (r.settings) S.serverSettings = r.settings;
        if (normWsKey(S.draftCwd) === k) S.draftCwd = verifiedPath;
        renderSessions(lastSessions);
        setWsName(S.currentTitle || '新会话');
        toast('已保存项目设置');
      },
    });
  });

  addItem('close', '移除项目', 'danger', async () => {
    await removeWorkspaceFromSidebar(cwd);
  });

  positionFloatingBox(menu, x, y);
}

let suppressSessionContextMenuUntil = 0;

function attachRowInteractions(node, s, title) {
  node.dataset.id = s.id;
  node.title = title;
  let lpTimer = 0;
  let lpX = 0;
  let lpY = 0;
  const clearLp = () => {
    if (lpTimer) {
      clearTimeout(lpTimer);
      lpTimer = 0;
    }
  };
  node.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { clearLp(); return; }
    const t = e.touches[0];
    lpX = t.clientX;
    lpY = t.clientY;
    clearLp();
    lpTimer = setTimeout(() => {
      lpTimer = 0;
      node._suppressClickUntil = Date.now() + 750;
      suppressSessionContextMenuUntil = Date.now() + 750;
      try { navigator.vibrate?.(12); } catch { /* ignore */ }
      openSessionMenu(s, lpX, lpY);
    }, 420);
  }, { passive: true });
  node.addEventListener('touchmove', (e) => {
    if (!lpTimer || !e.touches?.[0]) return;
    const t = e.touches[0];
    if (Math.hypot(t.clientX - lpX, t.clientY - lpY) > 10) clearLp();
  }, { passive: true });
  node.addEventListener('touchend', clearLp, { passive: true });
  node.addEventListener('touchcancel', clearLp, { passive: true });
  node.addEventListener('click', (e) => {
    if (Date.now() < (node._suppressClickUntil || 0)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    closeMobileDrawer();
    openSession(s.id, title);
  });
  node.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    clearLp();
    if (Date.now() < suppressSessionContextMenuUntil) return;
    openSessionMenu(s, e.clientX, e.clientY);
  });
}

function appendSessionBadgeEmoji(container, s, title) {
  if (s.emoji) {
    container.appendChild(el('span', 's-emoji', s.emoji));
    return;
  }
  const ch = Array.from(String(title || '新会话').trim())[0] || '💬';
  container.appendChild(el('span', 's-emoji s-emoji-fallback', ch));
}

function appendRowStatusBadge(container, s) {
  if (s.awaitingKind === 'answer' || s.awaitingKind === 'approve') {
    container.appendChild(el('span', 's-wait-pill', s.awaitingKind === 'approve' ? '待审批' : '待回答'));
    return;
  }
  if (s.busy) {
    const ring = el('span', 's-spin-ring');
    ring.title = '进行中';
    ring.setAttribute('aria-label', '进行中');
    container.appendChild(ring);
    return;
  }
  container.appendChild(el('span', 's-time', fmtRelTime(s.updatedAt || s.createdAt)));
}

let draggingPinnedId = null;

function reorderPinnedLocally(fromId, toId) {
  if (!fromId || !toId || fromId === toId) return null;
  const pinned = lastSessions.filter((x) => x.pinned);
  const fromIdx = pinned.findIndex((x) => x.id === fromId);
  const toIdx = pinned.findIndex((x) => x.id === toId);
  if (fromIdx === -1 || toIdx === -1) return null;
  const [moved] = pinned.splice(fromIdx, 1);
  pinned.splice(toIdx, 0, moved);
  const orderMap = new Map();
  pinned.forEach((item, i) => {
    item.pinOrder = i + 1;
    orderMap.set(item.id, i + 1);
  });
  const unpinned = lastSessions.filter((x) => !x.pinned);
  lastSessions = [...pinned, ...unpinned];
  renderSessions(lastSessions);
  return pinned.map((x) => x.id);
}

function getDisplayActiveSid() {
  if (S.sid) return S.sid;
  if (S._sessionsHydrated) return '';
  try { return localStorage.getItem('agy.activeSid.v1') || ''; } catch { return ''; }
}

function makePinnedCard(s, idx = 0) {
  const title = s.title || '新会话';
  const card = el('div', 'pin-card' + (s.id === getDisplayActiveSid() ? ' on' : ''));
  const mobileNow = typeof isMobile === 'function' ? isMobile() : window.matchMedia?.('(max-width: 860px)')?.matches;
  card.draggable = !mobileNow;
  const top = el('div', 'pin-top');
  top.appendChild(el('span', 'pin-idx', String(idx + 1)));
  appendSessionBadgeEmoji(top, s, title);
  if (s.unread) top.appendChild(el('span', 's-unread'));
  top.appendChild(el('span', 's-title', title));
  appendRowStatusBadge(top, s);
  card.appendChild(top);

  const sub = el('div', 'pin-sub');
  if (window.kimiIcon) sub.appendChild(window.kimiIcon('folder-closed'));
  sub.appendChild(el('span', null, folderBaseName(s.cwd)));
  card.appendChild(sub);

  attachRowInteractions(card, s, title);

  card.addEventListener('dragstart', (e) => {
    if (typeof isMobile === 'function' && isMobile()) {
      e.preventDefault();
      return;
    }
    draggingPinnedId = s.id;
    card.classList.add('is-dragging');
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', s.id);
    } catch { /* ignore */ }
  });
  card.addEventListener('dragend', () => {
    draggingPinnedId = null;
    document.querySelectorAll('.pin-card.is-dragging, .pin-card.drag-over').forEach((n) => {
      n.classList.remove('is-dragging', 'drag-over');
    });
  });
  card.addEventListener('dragover', (e) => {
    if (!draggingPinnedId || draggingPinnedId === s.id) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
    card.classList.add('drag-over');
  });
  card.addEventListener('dragleave', () => {
    card.classList.remove('drag-over');
  });
  card.addEventListener('drop', (e) => {
    e.preventDefault();
    card.classList.remove('drag-over');
    const fromId = draggingPinnedId;
    draggingPinnedId = null;
    if (!fromId || fromId === s.id) return;
    const ids = reorderPinnedLocally(fromId, s.id);
    if (ids?.length) {
      api('/api/sessions/reorder-pinned', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids }),
      }).catch(() => refreshSessions());
    }
  });

  return card;
}

function makeSessionRow(s) {
  const title = s.title || '新会话';
  const row = el('div', 'session' + (s.id === getDisplayActiveSid() ? ' on' : ''));
  appendSessionBadgeEmoji(row, s, title);
  if (s.unread) row.appendChild(el('span', 's-unread'));
  if (s.done) row.appendChild(el('span', 'done-dot', '✓'));
  row.appendChild(el('span', 's-title', title));
  appendRowStatusBadge(row, s);

  attachRowInteractions(row, s, title);
  return row;
}

function buildSessionsRenderSignature(list) {
  const hidden = (S.serverSettings?.hiddenWorkspaces || []).map(normWsKey).sort().join(',');
  const names = JSON.stringify(S.serverSettings?.workspaceNames || {});
  const ws = [S.serverSettings?.cwd || '', ...(S.serverSettings?.workspaces || [])].map(normWsKey).join(',');
  const col = [...collapsedProjects].sort().join(',');
  const rows = (Array.isArray(list) ? list : []).map((s) => [
    s.id,
    normWsKey(s.cwd),
    s.title || '',
    s.emoji || '',
    s.pinned ? 1 : 0,
    s.pinOrder ?? '',
    s.done ? 1 : 0,
    s.unread ? 1 : 0,
    s.busy ? 1 : 0,
    s.awaitingKind || '',
    s.busy || s.awaitingKind ? '' : fmtRelTime(s.updatedAt || s.createdAt),
  ].join('\x1f')).join('\x1e');
  return `${getDisplayActiveSid()}|${UI.pinnedHeight || ''}|${ws}|${hidden}|${names}|${col}|${rows}`;
}

function renderSessions(list) {
  const box = $('sessions');
  const pinnedWrap = $('pinnedWrap');
  const pinnedList = $('pinnedList');
  bindSidebarScrollPersistence();
  saveWorkspaceSnapshot(S.serverSettings, list);
  const sig = buildSessionsRenderSignature(list);
  if (box.dataset.workspaceShell !== '1' && box.dataset.renderSig === sig) {
    return;
  }
  const sideVisible = Boolean($('side') && $('side').getBoundingClientRect().height > 0);
  const prevBoxScroll = sideVisible ? box.scrollTop : sidebarScrollCache.sessionsTop;
  const prevPinScroll = sideVisible ? pinnedList.scrollTop : sidebarScrollCache.pinnedTop;
  box.dataset.workspaceShell = '';
  box.dataset.renderSig = sig;
  box.innerHTML = '';
  pinnedList.innerHTML = '';

  const hiddenSet = new Set((S.serverSettings?.hiddenWorkspaces || []).map(normWsKey));

  // 1. Pinned section (置顶)
  const pinnedItems = list.filter((s) => s.pinned);
  pinnedWrap.hidden = pinnedItems.length === 0;
  const splitResizer = $('sideSplitResizer');
  if (splitResizer) splitResizer.hidden = pinnedItems.length === 0;
  pinnedItems.forEach((s, idx) => pinnedList.appendChild(makePinnedCard(s, idx)));
  if (typeof applyPinnedHeight === 'function') applyPinnedHeight(UI.pinnedHeight);

  // 2. Projects section (项目) — normalize path keys on Windows so drive casing/slashes never split the same project
  const projectMap = new Map();
  const addCwd = (c) => {
    const clean = String(c || '').trim();
    const k = normWsKey(clean);
    if (!clean || !k || hiddenSet.has(k) || projectMap.has(k)) return;
    projectMap.set(k, { cwd: clean, all: [], unpinned: [] });
  };
  if (S.serverSettings?.cwd) addCwd(S.serverSettings.cwd);
  for (const w of (S.serverSettings?.workspaces || [])) addCwd(w);
  for (const s of list) addCwd(s.cwd);
  for (const s of list) {
    const entry = projectMap.get(normWsKey(s.cwd));
    if (!entry) continue;
    entry.all.push(s);
    if (!s.pinned) entry.unpinned.push(s);
  }

  for (const [k, entry] of projectMap) {
    const cwd = entry.cwd;
    const dispName = getWorkspaceDisplayName(cwd);
    const grp = el('div', 'proj-group' + (collapsedProjects.has(k) || collapsedProjects.has(cwd) ? ' collapsed' : ''));
    const hd = el('div', 'proj-hd');
    hd.title = cwd;
    const isCol = collapsedProjects.has(k) || collapsedProjects.has(cwd);
    const pIco = el('span', 'p-ico');
    if (window.kimiIcon) pIco.appendChild(window.kimiIcon(isCol ? 'folder-closed' : 'folder'));
    hd.appendChild(pIco);
    hd.appendChild(el('span', 'p-name', dispName));

    const newInProj = el('button', 'p-act');
    newInProj.type = 'button';
    newInProj.title = `在「${dispName}」新建会话`;
    if (window.kimiIcon) newInProj.appendChild(window.kimiIcon('plus'));
    else newInProj.textContent = '+';
    newInProj.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMobileDrawer();
      newSession(cwd).catch((err) => setStatus(err.message, true));
    });
    hd.appendChild(newInProj);

    hd.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openWorkspaceMenu(cwd, hd, e.clientX, e.clientY);
    });

    hd.addEventListener('click', () => {
      if (collapsedProjects.has(k) || collapsedProjects.has(cwd)) {
        collapsedProjects.delete(k);
        collapsedProjects.delete(cwd);
      } else {
        collapsedProjects.add(k);
      }
      saveCollapsedProjects();
      renderSessions(lastSessions);
    });
    grp.appendChild(hd);

    const body = el('div', 'proj-body');
    if (entry.unpinned.length) {
      for (const s of entry.unpinned) body.appendChild(makeSessionRow(s));
    } else if (entry.all.length > 0) {
      body.appendChild(el('div', 'proj-empty', `有 ${entry.all.length} 条对话被置顶`));
    } else {
      body.appendChild(el('div', 'proj-empty', '暂无对话'));
    }
    grp.appendChild(body);
    box.appendChild(grp);
  }
  pinnedList.scrollTop = prevPinScroll;
  box.scrollTop = prevBoxScroll;
}

let lastSessions = [];

function isLocalStopHeld(id = S.sid, nowPerf = performance.now()) {
  return Boolean(
    id && S.userStoppedSid === id && S.userStoppedAt
    && (nowPerf - S.userStoppedAt) < 3000
    && (!S.tSend || S.tSend <= S.userStoppedAt),
  );
}

function localStopHeldState() {
  const keepBgBusy = S.userStoppedMode === 'pause' && hasRunningBgSubagents();
  const heldSubCnt = S.userStoppedMode === 'pause'
    ? [...S.subagents.values()].filter((x) => x.status === 'running' && x.background).length
    : 0;
  return { keepBgBusy, heldSubCnt };
}

function markLocalTurnStopped(mode = 'user') {
  if (!S.sid) return;
  S.userStoppedAt = performance.now();
  S.userStoppedSid = S.sid;
  S.userStoppedMode = mode;
  S.lastLiveEventAt = 0;
  S.tSend = 0;
  S.tPromptSent = 0;
  S.firstAt = 0;
  clearLiveTurnMetric();
  finishThoughtPhase(false);
  setBusy(false);
  const { keepBgBusy, heldSubCnt } = localStopHeldState();
  syncSidebarSessionStatus(S.sid, {
    busy: keepBgBusy,
    turnBusy: false,
    runningSubagents: heldSubCnt,
    awaitingKind: null,
  });
  if (keepBgBusy) setLiveStatusPhase('bg_subagent');
  else finishLiveStatusIdle();
  syncSendReady();
}

function applySessionsListSnapshot(list) {
  const incoming = Array.isArray(list) ? list : [];
  // Protect active session's optimistic busy state during the brief window before POST /prompt reaches server
  // or while live streaming events were just received.
  const nowPerf = performance.now();
  const stopHold = isLocalStopHeld(S.sid, nowPerf);
  const inGraceWindow = Boolean(
    S.sid && S.busy && !stopHold && (
      (S.tSend && (nowPerf - S.tSend) < 5000)
      || (S.lastLiveEventAt && (nowPerf - S.lastLiveEventAt) < 6000)
    ),
  );
  let needActiveSync = false;
  lastSessions = incoming.map((row) => {
    if (row.id === S.sid) {
      if (stopHold) {
        const { keepBgBusy } = localStopHeldState();
        if (row.busy !== keepBgBusy || row.turnBusy || row.awaitingKind) {
          return { ...row, busy: keepBgBusy, turnBusy: false, awaitingKind: null };
        }
        return row;
      }
      if (inGraceWindow && !row.busy) {
        return { ...row, busy: true };
      }
      if (row.turnBusy && !S.busy) {
        needActiveSync = true;
      } else if (!row.turnBusy && S.busy && !inGraceWindow) {
        // Double check with server if sidebar says idle while frontend thinks busy
        needActiveSync = true;
      }
    }
    return row;
  });
  S._sessionsHydrated = true;
  renderSessions(lastSessions);
  if (needActiveSync && S.sid) {
    syncActiveSessionSnapshot(S.sid).catch(() => {});
  }
}

async function refreshSessions() {
  const r = await api('/api/sessions');
  applySessionsListSnapshot(r.data || []);
}

function connectSessionsStream() {
  if (S.listReconnectTimer) { clearTimeout(S.listReconnectTimer); S.listReconnectTimer = null; }
  if (S.listEs) { try { S.listEs.close(); } catch { /* ignore */ } S.listEs = null; }
  if (typeof EventSource !== 'function') return;
  const es = new EventSource('/api/sessions/stream');
  S.listEs = es;
  S.lastListSseAt = performance.now();
  let hadErr = false;
  es.onopen = () => {
    S.lastListSseAt = performance.now();
    S.listRetryDelay = 1200;
    if (hadErr) {
      hadErr = false;
      refreshSessions().catch(() => {});
    }
  };
  es.onerror = () => {
    hadErr = true;
    if (es.readyState === EventSource.CLOSED && S.listEs === es) {
      const wait = Math.min(5000, Number(S.listRetryDelay || 1200));
      S.listRetryDelay = Math.min(5000, Math.round(wait * 1.5));
      if (!S.listReconnectTimer) {
        S.listReconnectTimer = setTimeout(() => {
          S.listReconnectTimer = null;
          connectSessionsStream();
          refreshSessions().catch(() => {});
        }, wait);
      }
    }
  };
  es.onmessage = (e) => {
    S.lastListSseAt = performance.now();
    let ev;
    try { ev = JSON.parse(e.data); } catch { return; }
    if (ev?.bootId) {
      if (S.bootId && S.bootId !== ev.bootId) {
        S.bootId = ev.bootId;
        loadState({ preserveModel: true }).catch(() => {});
        if (S.sid) syncActiveSessionSnapshot(S.sid).catch(() => {});
      } else if (!S.bootId) {
        S.bootId = ev.bootId;
      }
    }
    if (ev?.t === 'sessions' && Array.isArray(ev.data)) {
      applySessionsListSnapshot(ev.data);
    }
  };
}

function isSessionWorking() {
  return Boolean(S.busy || hasRunningBgSubagents());
}

function syncSendReady() {
  const btn = $('send');
  const stopBtn = $('stop');
  const hasPayload = Boolean(($('input')?.value || '').trim() || S.pendingImages.length || S.pendingFiles.length || S.pendingQuote);
  if (stopBtn) stopBtn.hidden = !S.busy;
  if (btn) {
    btn.hidden = Boolean(S.busy);
    btn.classList.toggle('ready', hasPayload);
    btn.disabled = !hasPayload;
    btn.title = isSessionWorking()
      ? (UI.steerOnSend ? '立即打断并发送 (Enter)' : '加入排队 (Enter) · Alt+Enter 立即插入')
      : '发送 (Enter)';
  }
  renderCtxRingVisual();
}

function setStatus(text, isErr) {
  if (isErr && text) toast(text);
}

function syncSidebarSessionStatus(id, patch) {
  if (!id || !Array.isArray(lastSessions)) return;
  const row = lastSessions.find((x) => x.id === id);
  if (!row) return;
  let changed = false;
  for (const [k, v] of Object.entries(patch || {})) {
    if (row[k] !== v) {
      row[k] = v;
      changed = true;
    }
  }
  if (changed) renderSessions(lastSessions);
}

function setBusy(on) {
  S.busy = Boolean(on);
  if ($('stop')) $('stop').hidden = !S.busy;
  if ($('send')) $('send').hidden = S.busy;
  if (S.sid) {
    const keepBgSpin = !S.busy && hasRunningBgSubagents();
    const keepAwait = typeof currentAwaitingKindFromUi === 'function' ? currentAwaitingKindFromUi() : null;
    syncSidebarSessionStatus(S.sid, (S.busy || keepBgSpin) ? { busy: true } : { busy: false, awaitingKind: keepAwait });
  }
  syncSendReady();
  if (Array.isArray(S.queue) && S.queue.length > 0) renderQueueBar();
}

async function createBackendSession(targetCwd, keepThread) {
  let targetMode = S.modeId;
  if (S.serverSettings?.defaultPlanMode) {
    const planMode = S.modes.find((x) => x.id === 'plan' || /plan/i.test(x.id));
    if (planMode) targetMode = planMode.id;
  }
  const cwd = targetCwd || S.draftCwd || S.serverSettings?.cwd || undefined;
  const r = await api('/api/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cwd, model: S.modelId, level: S.effort || undefined, modeId: targetMode }),
  });
  await openSession(r.session.id, r.session.title, true, keepThread);
  if (r.session.model) syncModelFromId(r.session.model, r.session.thought);
  if (r.session.mode) { S.modeId = r.session.mode; paintMode(); }
  if (!keepThread) refreshSessions().catch(() => {});
  return r.session;
}

/* ── Composer Draft Persistence (IndexedDB + localStorage) ── */
const ACTIVE_SID_KEY = 'agy.activeSid.v1';
const DRAFT_TXT_PREFIX = 'agy.draft.txt.v1.';
let draftDbPromise = null;
let draftSaveTimer = null;
let isRestoringDraft = false;
const inFlightSendScopes = new Set();

function serializeDraftImages(imagesList) {
  return (Array.isArray(imagesList) ? imagesList : []).map((im, idx) => ({
    id: im.id,
    ordinal: im.ordinal || (idx + 1),
    label: im.label || `图片 ${idx + 1}`,
    name: im.name || `image-${idx + 1}.png`,
    mimeType: im.mimeType || 'image/png',
    size: im.size || estBase64Bytes(im.data),
    data: im.data,
    ...(typeof im._railOrder === 'number' ? { _railOrder: im._railOrder } : {}),
  }));
}

function writeDraftRecord(scopeKey, rec) {
  const key = scopeKey || currentDraftScope();
  const text = String(rec?.text || '');
  const images = serializeDraftImages(rec?.images);
  const files = (Array.isArray(rec?.files) ? rec.files : []).filter((f) => f && !f.uploading).map((f) => ({ ...f }));
  const workMode = rec?.workMode && rec.workMode !== 'plan' ? rec.workMode : null;
  const quote = (rec?.quote && typeof rec.quote === 'object' && rec.quote.text)
    ? { text: String(rec.quote.text), sourceMsgId: String(rec.quote.sourceMsgId || '') }
    : null;
  const now = Number(rec?.updatedAt || Date.now());
  try {
    localStorage.setItem(DRAFT_TXT_PREFIX + key, JSON.stringify({ text, workMode, quote, updatedAt: now }));
  } catch { /* ignore */ }
  idbSetDraft({ key, text, images, files, workMode, quote, updatedAt: now }).catch(() => {});
}

function currentDraftScope() {
  return S.sid ? `s:${S.sid}` : 'draft:new';
}

function openDraftDb() {
  if (draftDbPromise) return draftDbPromise;
  if (!window.indexedDB) return Promise.resolve(null);
  draftDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open('agy-cli-drafts', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return draftDbPromise;
}

async function idbGetDraft(key) {
  const db = await openDraftDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('drafts', 'readonly');
      const req = tx.objectStore('drafts').get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function idbSetDraft(record) {
  const db = await openDraftDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('drafts', 'readwrite');
      tx.objectStore('drafts').put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

async function idbDeleteDraft(key) {
  const db = await openDraftDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('drafts', 'readwrite');
      tx.objectStore('drafts').delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

function saveDraftTextSync(scopeKey) {
  const key = scopeKey || currentDraftScope();
  const text = $('input')?.value || '';
  const workMode = S.workMode && S.workMode !== 'plan' ? S.workMode : null;
  const quote = S.pendingQuote?.text ? { text: S.pendingQuote.text, sourceMsgId: S.pendingQuote.sourceMsgId || '' } : null;
  if (!text && !S.pendingImages.length && !S.pendingFiles.length && !workMode && !quote) {
    if (inFlightSendScopes.has(key)) return;
    try { localStorage.removeItem(DRAFT_TXT_PREFIX + key); } catch { /* ignore */ }
    return;
  }
  try {
    localStorage.setItem(DRAFT_TXT_PREFIX + key, JSON.stringify({ text, workMode, quote, updatedAt: Date.now() }));
  } catch { /* ignore */ }
}

function saveDraftNow(scopeKey) {
  const key = scopeKey || currentDraftScope();
  const text = $('input')?.value || '';
  const images = serializeDraftImages(S.pendingImages);
  const files = S.pendingFiles.filter((f) => f && !f.uploading).map((f) => ({ ...f }));
  const workMode = S.workMode && S.workMode !== 'plan' ? S.workMode : null;
  const quote = S.pendingQuote?.text ? { text: S.pendingQuote.text, sourceMsgId: S.pendingQuote.sourceMsgId || '' } : null;
  if (!text && !images.length && !files.length && !workMode && !quote) {
    if (inFlightSendScopes.has(key)) return;
    try { localStorage.removeItem(DRAFT_TXT_PREFIX + key); } catch { /* ignore */ }
    idbDeleteDraft(key).catch(() => {});
    return;
  }
  writeDraftRecord(key, { text, images, files, workMode, quote, updatedAt: Date.now() });
}

function scheduleSaveDraft() {
  if (isRestoringDraft) return;
  const scope = currentDraftScope();
  saveDraftTextSync(scope);
  if (draftSaveTimer) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = null;
    saveDraftNow(scope);
  }, 120);
}

function clearDraftScope(scopeKey) {
  const key = scopeKey || currentDraftScope();
  if (draftSaveTimer) { clearTimeout(draftSaveTimer); draftSaveTimer = null; }
  try { localStorage.removeItem(DRAFT_TXT_PREFIX + key); } catch { /* ignore */ }
  idbDeleteDraft(key).catch(() => {});
}

async function restoreDraftScope(scopeKey, force = false) {
  const key = scopeKey || currentDraftScope();
  let lsRec = null;
  try {
    const raw = localStorage.getItem(DRAFT_TXT_PREFIX + key);
    if (raw) lsRec = JSON.parse(raw);
  } catch { /* ignore */ }
  const idbRec = await idbGetDraft(key);
  let rec = null;
  if (lsRec && idbRec) {
    rec = (Number(lsRec.updatedAt || 0) >= Number(idbRec.updatedAt || 0))
      ? {
          ...idbRec,
          text: lsRec.text ?? idbRec.text,
          workMode: lsRec.workMode ?? idbRec.workMode,
          quote: lsRec.quote ?? idbRec.quote,
          updatedAt: lsRec.updatedAt,
        }
      : idbRec;
  } else {
    rec = lsRec || idbRec;
  }
  if (!rec) return;
  if (!force && currentDraftScope() !== key) return;
  const inp = $('input');
  if (!inp) return;
  if (inp.value || S.pendingImages.length || S.pendingFiles.length || S.pendingQuote) return;

  isRestoringDraft = true;
  try {
    S.pendingImages = Array.isArray(rec.images)
      ? rec.images.filter((im) => im && im.data && im.mimeType).map((im, idx) => ({
        id: im.id || (nextAttId('att')),
        ordinal: idx + 1,
        label: im.label || `图片 ${idx + 1}`,
        name: im.name || `image-${idx + 1}.png`,
        mimeType: im.mimeType,
        size: im.size || estBase64Bytes(im.data),
        data: im.data,
        ...(typeof im._railOrder === 'number' ? { _railOrder: im._railOrder } : {}),
      }))
      : [];
    S.pendingFiles = Array.isArray(rec.files) ? rec.files.slice() : [];
    S.pendingQuote = (rec.quote && rec.quote.text)
      ? { text: String(rec.quote.text), sourceMsgId: String(rec.quote.sourceMsgId || '') }
      : null;
    if (rec.workMode && S.workMode !== rec.workMode) {
      S.workMode = rec.workMode;
      renderWorkModeRow();
    }
    renderQuoteDock();
    renderAttChips();
    inp.value = String(rec.text || '');
    syncEditorTrailingSentinel(inp);
    syncEditorHeightAndScroll(inp);
    syncSendReady();
  } finally {
    isRestoringDraft = false;
  }
}

function healConnectionsOnWake() {
  const now = performance.now();
  if (!S.listEs || S.listEs.readyState === EventSource.CLOSED || (S.lastListSseAt && (now - S.lastListSseAt) > 15000)) {
    connectSessionsStream();
  }
  refreshSessions().catch(() => {});
  if (S.sid) {
    const stale = !S.es || S.es.readyState !== EventSource.OPEN || (S.lastSseMsgAt && (now - S.lastSseMsgAt) > 9000);
    if (stale) connectStream(S.sid, { isReconnect: true }).catch(() => {});
    syncActiveSessionSnapshot(S.sid).catch(() => {});
  }
}

window.addEventListener('beforeunload', () => saveDraftNow(currentDraftScope()));
window.addEventListener('pagehide', () => saveDraftNow(currentDraftScope()));
window.addEventListener('online', () => healConnectionsOnWake());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    saveDraftNow(currentDraftScope());
  } else if (document.visibilityState === 'visible') {
    healConnectionsOnWake();
  }
});

async function newSession(targetCwd) {
  // 如果当前已经在“未发送消息的新会话草稿/空白页”上，不重复创建第二个新会话（与 Kimi Code 1:1 一致）
  const isAlreadyEmpty = !S.sid || ($('thread').children.length === 0 && !S.busy);
  if (isAlreadyEmpty && !targetCwd) {
    $('input')?.focus();
    return;
  }
  saveDraftNow(currentDraftScope());
  if (!S.sid && targetCwd) {
    S.draftCwd = targetCwd;
    setWsName('新会话', targetCwd);
    $('input')?.focus();
    return;
  }
  // 切换到一个干净的空白新建草稿页；真正发送首条消息时才在后端落库，避免侧边栏出现一排空白“新会话”
  reset(targetCwd);
  await restoreDraftScope('draft:new');
  $('input')?.focus();
}

function reset(targetCwd) {
  clearStreamTimers();
  if (S.es) { try { S.es.close(); } catch { /* ignore */ } S.es = null; }
  S.sseConnected = false;
  S.lastSseMsgAt = 0;
  S.lastServerEventSeq = 0;
  S.lastServerEventCount = 0;
  S.lastServerEventDigest = '';
  S.sid = null;
  try { localStorage.removeItem(ACTIVE_SID_KEY); } catch { /* ignore */ }
  S.draftCwd = targetCwd || S.draftCwd || S.serverSettings?.cwd || '';
  S.tools.clear();
  if (typeof finalizeActivityRun === 'function') finalizeActivityRun();
  S.ai = null;
  S.lastAiEl = null;
  S.thought = null;
  clearLiveStatus();
  clearAskDock();
  resetSubagentsState();
  if (typeof resetBrowserLiveSessionState === 'function') {
    resetBrowserLiveSessionState({ stopServer: true, closeBrowserTab: true });
  }
  clearMascotFall();
  hiddenComposerScopes.delete('__new__');
  syncComposerHiddenState();
  setBusy(false);
  setCtxUsage(null);
  S.queue = [];
  S.queuePaused = false;
  S.waitingOn = { runningSubagents: 0, subagentTitles: [], bgTasks: [] };
  S.steps = [];
  S.stepsExpanded = false;
  S.swarm = null;
  S.pendingQuote = null;
  S.goal = null;
  if (typeof closeSessionSearch === 'function') closeSessionSearch({ resetQuery: true });
  renderStepsDock();
  if (typeof renderQuoteDock === 'function') renderQuoteDock();
  isRestoringDraft = true;
  try {
    S.pendingImages = [];
    S.pendingFiles = [];
    if ($('input')) {
      $('input').value = '';
      $('input').style.height = 'auto';
    }
    renderAttChips();
  } finally {
    isRestoringDraft = false;
  }
  S.metricTurns = [];
  S.turnOutline = [];
  S._jumpingOutline = false;
  S._historyExpanded = false;
  clearHistoryAutoCollapseTimer();
  S.historyOffset = 0;
  S.omittedUserTurns = 0;
  S.serverMetricTurnsLoaded = false;
  clearLiveTurnMetric();
  closeUsagePopover();
  renderStatsLine();
  renderQueueBar();
  renderGoalBar();
  $('thread').innerHTML = '';
  showThread(false);
  updateTurnOutline();
  setWsName('新会话', S.draftCwd);
  setStatus('就绪');
  document.querySelectorAll('.session, .pin-card').forEach((n) => n.classList.remove('on'));
}

function hasRunningBgSubagents() {
  for (const x of S.subagents.values()) {
    if (x && x.background && x.status === 'running') return true;
  }
  return false;
}

async function syncActiveSessionSnapshot(id) {
  if (!id || S.sid !== id || S._syncingSnapshot || S._reverting || S._sending) return;
  S._syncingSnapshot = true;
  try {
    const expanded = Boolean(S._historyExpanded);
    const tailQuery = expanded
      ? `tail=${Math.max(1, Number(S.lastServerEventCount || 0) - Number(S.historyOffset || 0) + 50)}`
      : `tailTurns=${DEFAULT_RECENT_TURNS}`;
    const detail = await api(`/api/session/${id}?${tailQuery}`);
    if (S.sid !== id || S._reverting || S._sending) return;
    const ses = detail.session || {};
    // Reconcile the model even when no chat events were missed. Otherwise a
    // restart-time catalog refresh can leave the open session on the default.
    if (ses.model && (ses.model !== S.modelId || (ses.thought || null) !== (S.effort || null))) {
      syncModelFromId(ses.model, ses.thought);
    }
    const evList = Array.isArray(detail.events) ? detail.events : [];
    const serverSeq = Number(ses.eventSeq || 0);
    const localSeq = Number(S.lastServerEventSeq || 0);
    const serverEvCount = Number(detail.totalEvents ?? evList.length);
    const localEvCount = Number(S.lastServerEventCount || 0);
    const serverDigest = String(ses.eventDigest || '');
    const localDigest = String(S.lastServerEventDigest || '');
    const domUserCount = $('thread')?.querySelectorAll('.u-turn').length || 0;
    const effectiveDomUsers = domUserCount + Number(S.omittedUserTurns || 0);
    const serverUserCount = Number(detail.totalUserTurns ?? evList.filter((e) => e?.t === 'user').length);
    const hasUnrenderedAskOrPerm = Boolean(
      (detail.pendingAskIds || []).some((aid) => !askQueue.some((q) => q.askId === aid))
      || evList.some((e) => e?.t === 'perm' && e.chosenOptionId === undefined && !document.querySelector(`.perm[data-perm-id="${e.permId}"]`)),
    );
    const hasSubagentDrift = Array.isArray(detail.subagents) && detail.subagents.some((sub) => {
      if (!sub?.id) return false;
      const cur = S.subagents.get(sub.id);
      return !cur || cur.status !== sub.status || cur.turnCount !== sub.turnCount || cur.resumable !== sub.resumable || String(cur.resultText || '').length !== String(sub.resultText || '').length;
    });
    const isBusyNow = Boolean(ses.turnBusy ?? ses.busy);
    const missedEvents = Boolean(
      (serverSeq > 0 && serverSeq > localSeq)
      || (serverUserCount > effectiveDomUsers)
      || (serverEvCount > localEvCount)
      || (serverDigest && localDigest && serverDigest !== localDigest && !S.sseConnected)
      || (!isBusyNow && S.busy && evList.length > 0),
    );
    // If reconnect/heartbeat/poll detected ANY missed server events (or new perm/ask/subagent updates), seamlessly re-render thread without losing draft
    if (hasUnrenderedAskOrPerm || missedEvents) {
      const sc = $('scroll');
      const nearBottom = !sc || sc._pinBottom !== false || (sc.scrollHeight - sc.scrollTop - sc.clientHeight) < 120;
      const savedScrollTop = sc ? sc.scrollTop : 0;
      const preserveTail = S._historyExpanded ? Math.max(1, serverEvCount - Number(S.historyOffset || 0)) : null;
      await openSession(id, ses.title || S.currentTitle, false, false, {
        preserveDraft: true,
        preserveScroll: !nearBottom,
        savedScrollTop,
        ...(preserveTail !== null ? { tailLimit: preserveTail, preserveHistoryExpanded: true } : { tailTurns: DEFAULT_RECENT_TURNS }),
        reuseStreamIfOpen: Boolean(S.es && S.es.readyState === EventSource.OPEN && S.sseConnected),
      });
      return;
    }
    if (serverSeq > localSeq) S.lastServerEventSeq = serverSeq;
    S.lastServerEventCount = serverEvCount;
    if (serverDigest) S.lastServerEventDigest = serverDigest;
    if (Array.isArray(detail.subagents)) {
      for (const sub of detail.subagents) {
        if (sub?.id) {
          upsertSubagentRecord(sub);
          if (hasSubagentDrift) updateSubagentCard(sub);
        }
      }
      syncRightSwarmTab();
      renderBgAgentsBar();
    }
    S.queue = Array.isArray(detail.queue) ? detail.queue : [];
    S.queuePaused = Boolean(detail.queuePaused);
    if (detail.waitingOn) S.waitingOn = detail.waitingOn;
    if (Array.isArray(detail.steps)) S.steps = detail.steps;
    if (detail.swarm !== undefined) S.swarm = detail.swarm || null;
    renderQueueBar();
    renderStepsDock();
    syncRightSwarmTab();
    S.goal = detail.goal || ses.goal || null;
    renderGoalBar();
    if (Array.isArray(detail.turnOutline)) {
      S.turnOutline = detail.turnOutline.slice();
      updateTurnOutline();
    }
    if (Array.isArray(detail.metricTurns)) {
      S.metricTurns = detail.metricTurns.slice();
      S.serverMetricTurnsLoaded = true;
      renderStatsLine();
    }
    const stopHold = isLocalStopHeld(id);
    const { keepBgBusy, heldSubCnt } = stopHold ? localStopHeldState() : { keepBgBusy: false, heldSubCnt: 0 };
    const effectiveBusy = stopHold ? false : isBusyNow;
    setBusy(effectiveBusy);
    syncSidebarSessionStatus(id, {
      busy: stopHold ? keepBgBusy : Boolean(ses.busy),
      runningSubagents: stopHold ? heldSubCnt : Number(ses.runningSubagents || 0),
      awaitingKind: stopHold ? null : (ses.awaitingKind || null),
    });
    if (effectiveBusy) {
      if (detail.livePhase?.phase) setLiveStatusPhase(detail.livePhase.phase, detail.livePhase.detail || '', detail.livePhase.startedAt);
      else startLiveStatus('waiting');
    }
    else if (hasRunningBgSubagents()) setLiveStatusPhase('bg_subagent');
    else if (liveStatusEl && !liveStatusEl.classList.contains('idle')) finishLiveStatusIdle();
  } catch { /* ignore */ }
  finally { S._syncingSnapshot = false; }
}

function clearStreamTimers() {
  if (S.sseReconnectTimer) { clearTimeout(S.sseReconnectTimer); S.sseReconnectTimer = null; }
  if (S.sseDisconnectToastTimer) { clearTimeout(S.sseDisconnectToastTimer); S.sseDisconnectToastTimer = null; }
}

function connectStream(id, opts = {}) {
  clearStreamTimers();
  if (S.es) { try { S.es.close(); } catch { /* ignore */ } S.es = null; }
  const isReconnect = Boolean(opts?.isReconnect);
  return new Promise((resolve) => {
    const es = new EventSource('/api/session/' + id + '/stream');
    S.es = es;
    S.sseConnected = false;
    S.lastSseMsgAt = performance.now();
    let settled = false;
    let hadError = isReconnect;
    const settle = () => { if (!settled) { settled = true; resolve(); } };
    const timer = setTimeout(settle, 150);
    es.onopen = () => {
      if (S.es !== es || S.sid !== id) { try { es.close(); } catch {} return; }
      clearTimeout(timer);
      if (S.sseDisconnectToastTimer) { clearTimeout(S.sseDisconnectToastTimer); S.sseDisconnectToastTimer = null; }
      S.sseConnected = true;
      S.sseRetryDelay = 1200;
      S.lastSseMsgAt = performance.now();
      setStatus(S.busy ? '运行中…' : '已连接');
      if (hadError) {
        hadError = false;
        syncActiveSessionSnapshot(id).catch(() => {});
      }
      settle();
    };
    es.onmessage = (e) => {
      if (S.es !== es || S.sid !== id) return;
      S.sseConnected = true;
      S.lastSseMsgAt = performance.now();
      let ev;
      try { ev = JSON.parse(e.data); } catch { return; }
      onEvent(ev, false);
    };
    es.onerror = () => {
      if (S.es !== es || S.sid !== id) return;
      hadError = true;
      S.sseConnected = false;
      clearTimeout(timer);
      settle();
      // Only show disconnect notice if still disconnected after 5s (avoid alarming flashes on brief reconnects)
      if (!S.sseDisconnectToastTimer) {
        S.sseDisconnectToastTimer = setTimeout(() => {
          S.sseDisconnectToastTimer = null;
          if (S.sid === id && !S.sseConnected) setStatus('连接波动，正在自动重连并同步进度…', true);
        }, 5000);
      }
      // Pull a snapshot shortly so user sees live progress even while SSE is recovering
      setTimeout(() => {
        if (S.sid === id && !S.sseConnected) syncActiveSessionSnapshot(id).catch(() => {});
      }, 1200);
      // Native EventSource stops permanently when readyState === CLOSED; resurrect automatically!
      if (es.readyState === EventSource.CLOSED) {
        const wait = Math.min(4000, Number(S.sseRetryDelay || 1200));
        S.sseRetryDelay = Math.min(4000, Math.round(wait * 1.5));
        if (!S.sseReconnectTimer) {
          S.sseReconnectTimer = setTimeout(() => {
            S.sseReconnectTimer = null;
            if (S.sid === id) connectStream(id, { isReconnect: true }).catch(() => {});
          }, wait);
        }
      }
    };
  });
}

function renderHistoryMoreBar(id, myGen) {
  const thr = $('thread');
  if (!thr) return;
  thr.querySelector('.history-more-bar')?.remove();
  const offset = Number(S.historyOffset || 0);
  if (offset <= 0) return;
  const bar = el('div', 'history-more-bar');
  const turnTxt = S.omittedUserTurns > 0 ? `（约 ${S.omittedUserTurns} 轮对话）` : '';
  bar.appendChild(el('span', 'hm-label', `还有更早的 ${offset} 条记录${turnTxt}`));
  const acts = el('div', 'hm-acts');
  const btnMore = el('button', 'hm-btn', '加载更早一段');
  btnMore.type = 'button';
  const btnAll = el('button', 'hm-btn hm-all', '加载全部');
  btnAll.type = 'button';
  const runLoad = async (loadAll) => {
    btnMore.disabled = true;
    btnAll.disabled = true;
    btnMore.textContent = '加载中…';
    try {
      await prependHistoryBatch(id, myGen, loadAll);
    } catch (e) {
      toast(e?.message || '加载历史失败');
      if (bar.isConnected) {
        btnMore.disabled = false;
        btnAll.disabled = false;
        btnMore.textContent = '加载更早一段';
      }
    }
  };
  btnMore.addEventListener('click', () => runLoad(false));
  btnAll.addEventListener('click', () => runLoad(true));
  acts.appendChild(btnMore);
  acts.appendChild(btnAll);
  bar.appendChild(acts);
  thr.prepend(bar);
}

async function prependHistoryBatch(id, myGen, loadAll = false, opts = {}) {
  while (S._historyLoadPromise) {
    try { await S._historyLoadPromise; } catch { /* ignore */ }
    if (S.sid !== id || S._openGen !== myGen || S.historyOffset <= 0) return;
    const tIdx = (opts?.targetEventIndex != null && Number.isFinite(Number(opts.targetEventIndex)))
      ? Math.max(0, Math.floor(Number(opts.targetEventIndex)))
      : null;
    if (!loadAll && tIdx !== null && S.historyOffset <= tIdx) return;
  }
  const runPromise = (async () => {
  if (S.sid !== id || S._openGen !== myGen || S.historyOffset <= 0) return;
  const sc = $('scroll');
  const thr = $('thread');
  if (!thr) return;
  const targetEventIndex = (opts?.targetEventIndex != null && Number.isFinite(Number(opts.targetEventIndex)))
    ? Math.max(0, Math.floor(Number(opts.targetEventIndex)))
    : null;
  const preserveScroll = opts?.preserveScroll !== false;

  const savedAi = S.ai;
  const savedLastAiEl = S.lastAiEl;
  const savedThought = S.thought;
  const savedActRun = S.actRun;
  const savedReplayLastTs = S._replayLastTs || 0;
  const savedLastDoneEv = S.lastDoneEv;
  const savedDoneUsage = S.doneUsage;
  const savedSteps = S.steps;
  const savedSwarm = S.swarm;
  const savedGoal = S.goal;
  const savedQueue = S.queue;
  const savedTools = new Map(S.tools);
  const prevHeight = sc ? sc.scrollHeight : 0;
  const prevTop = sc ? sc.scrollTop : 0;

  let keepFetching = true;
  while (keepFetching && S.historyOffset > 0 && S.sid === id && S._openGen === myGen) {
    const batchLimit = (loadAll || targetEventIndex !== null) ? 600 : 250;
    const toParam = targetEventIndex !== null ? `&to=${targetEventIndex}` : '';
    const batch = await api(`/api/session/${id}/history?before=${S.historyOffset}&limit=${batchLimit}${toParam}`);
    if (S.sid !== id || S._openGen !== myGen) return;
    const evList = Array.isArray(batch.events) ? batch.events : [];
    const prevOffset = S.historyOffset;
    S.historyOffset = Number(batch.eventsOffset || 0);
    S.omittedUserTurns = Number(batch.omittedUserTurns || 0);

    if (evList.length) {
      const frag = document.createDocumentFragment();
      S.ai = null;
      S.lastAiEl = null;
      S.thought = null;
      S.actRun = null;
      S._replayLastTs = 0;
      S._replaying = true;
      S._skipMetricPush = true;
      S._replayHost = frag;
      try {
        for (let i = 0; i < evList.length; i++) {
          let ev = evList[i];
          if (ev?.t === 'thought' && !ev.durationMs && ev.ts && evList[i + 1]?.ts && evList[i + 1]?.t !== 'user') {
            const d = Number(evList[i + 1].ts) - Number(ev.ts);
            if (d > 0 && d < 120000) ev = { ...ev, durationMs: d };
          }
          onEvent(ev, true);
        }
        breakAi(true);
        if (typeof finalizeActivityRun === 'function') finalizeActivityRun(S._replayLastTs);
      } finally {
        S._replayHost = null;
        S._skipMetricPush = false;
        S._replaying = false;
      }
      const existingBar = thr.querySelector('.history-more-bar');
      if (existingBar && existingBar.nextSibling) thr.insertBefore(frag, existingBar.nextSibling);
      else if (existingBar) thr.appendChild(frag);
      else thr.prepend(frag);
    }

    const needMoreForTarget = targetEventIndex !== null && S.historyOffset > targetEventIndex;
    keepFetching = Boolean((loadAll || needMoreForTarget) && batch.hasMoreHistory && S.historyOffset > 0 && S.historyOffset < prevOffset);
    if (!evList.length) break;
    if (keepFetching) await new Promise((r) => requestAnimationFrame(r));
  }

  S.ai = savedAi;
  S.lastAiEl = savedLastAiEl;
  S.thought = savedThought;
  S.actRun = savedActRun;
  S._replayLastTs = savedReplayLastTs;
  S.lastDoneEv = savedLastDoneEv;
  S.doneUsage = savedDoneUsage;
  S.steps = savedSteps;
  S.swarm = savedSwarm;
  S.goal = savedGoal;
  S.queue = savedQueue;
  for (const [k, v] of savedTools.entries()) S.tools.set(k, v);

  renderHistoryMoreBar(id, myGen);
  updateTurnOutline();
  if (sc) {
    sc._pinBottom = false;
    if (preserveScroll) {
      sc.scrollTop = prevTop + (sc.scrollHeight - prevHeight);
      sc._lastScrollTop = sc.scrollTop;
      sc._lastScrollHeight = sc.scrollHeight;
    }
  }
  queueHistoryThinkTranslations();
  })();
  S._historyLoadPromise = runPromise;
  try {
    const res = await runPromise;
    if (S.sid === id && S._openGen === myGen && ($('thread')?.querySelectorAll('.u-turn').length || 0) > DEFAULT_RECENT_TURNS) {
      touchHistoryInteraction(true);
    }
    return res;
  } finally {
    if (S._historyLoadPromise === runPromise) S._historyLoadPromise = null;
  }
}

const DEFAULT_RECENT_TURNS = 2;
const HISTORY_AUTO_COLLAPSE_MS = 10 * 60 * 1000;
let historyAutoCollapseTimer = 0;
let historyCollapseDeadline = 0;

function getHistoryCollapseTimeoutMs() {
  const custom = Number(window.__AGY_HISTORY_COLLAPSE_MS);
  return Number.isFinite(custom) && custom >= 50 ? custom : HISTORY_AUTO_COLLAPSE_MS;
}

function clearHistoryAutoCollapseTimer() {
  if (historyAutoCollapseTimer) {
    clearTimeout(historyAutoCollapseTimer);
    historyAutoCollapseTimer = 0;
  }
  historyCollapseDeadline = 0;
}

function checkHistoryAutoCollapseDue() {
  if (!S.sid || !historyCollapseDeadline) return false;
  if (Date.now() < historyCollapseDeadline) return false;
  collapseToRecentTwoTurns({ auto: true });
  return true;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkHistoryAutoCollapseDue();
  });
  window.addEventListener('focus', () => {
    checkHistoryAutoCollapseDue();
  });
}

function touchHistoryInteraction(forceArm = false) {
  if (!S.sid) return;
  const domTurnCount = $('thread')?.querySelectorAll('.u-turn').length || 0;
  if (!forceArm && !S._historyExpanded && domTurnCount <= DEFAULT_RECENT_TURNS) return;
  S._historyExpanded = true;
  clearHistoryAutoCollapseTimer();
  const armedSid = S.sid;
  const armedGen = S._openGen || 0;
  const delayMs = getHistoryCollapseTimeoutMs();
  historyCollapseDeadline = Date.now() + delayMs;
  historyAutoCollapseTimer = setTimeout(() => {
    historyAutoCollapseTimer = 0;
    historyCollapseDeadline = 0;
    if (S.sid !== armedSid || (S._openGen || 0) !== armedGen) return;
    collapseToRecentTwoTurns({ auto: true });
  }, delayMs);
}

function collapseToRecentTwoTurns(opts = {}) {
  clearHistoryAutoCollapseTimer();
  S._historyExpanded = false;
  if (!S.sid) return false;
  const thr = $('thread');
  if (!thr) return false;
  const domTurns = [...thr.querySelectorAll('.u-turn')];
  if (domTurns.length <= DEFAULT_RECENT_TURNS) {
    updateTurnOutline();
    return false;
  }
  const keepFromIdx = domTurns.length - DEFAULT_RECENT_TURNS;
  const cutoffTurn = domTurns[keepFromIdx];
  const sc = $('scroll');
  const cutoffTopBefore = cutoffTurn.offsetTop;
  const wasViewingOlder = Boolean(sc && sc.scrollTop < Math.max(0, cutoffTopBefore - 40));
  const offsetFromCutoff = sc ? (sc.scrollTop - cutoffTopBefore) : 0;

  if (typeof clearSessionSearchMarks === 'function') clearSessionSearchMarks();

  let cur = thr.firstChild;
  while (cur && cur !== cutoffTurn) {
    const next = cur.nextSibling;
    cur.remove();
    cur = next;
  }

  const nextOmitted = Math.max(0, Number(S.omittedUserTurns || 0)) + keepFromIdx;
  S.omittedUserTurns = nextOmitted;

  const outline = Array.isArray(S.turnOutline) ? S.turnOutline : [];
  const cutoffMsgId = cutoffTurn.dataset.msgId || '';
  const cutoffTs = Number(cutoffTurn.dataset.ts || 0);
  let match = outline[nextOmitted] || null;
  if (match && ((cutoffMsgId && match.msgId !== cutoffMsgId) || (!cutoffMsgId && cutoffTs && Math.abs(Number(match.ts || 0) - cutoffTs) > 2000))) {
    match = null;
  }
  if (!match && (cutoffMsgId || cutoffTs)) {
    match = outline.find((it) => (cutoffMsgId && it?.msgId === cutoffMsgId) || (cutoffTs && Math.abs(Number(it?.ts || 0) - cutoffTs) <= 2000)) || null;
  }

  const targetSid = S.sid;
  const myGen = S._openGen || 0;
  if (match && match.eventIndex != null) {
    S.historyOffset = Number(match.eventIndex);
  } else {
    S.historyOffset = Math.max(1, Number(S.historyOffset || 0) + keepFromIdx);
    api(`/api/session/${targetSid}?tailTurns=${DEFAULT_RECENT_TURNS}`).then((detail) => {
      if (S.sid !== targetSid || (S._openGen || 0) !== myGen || S._historyExpanded) return;
      S.historyOffset = Number(detail.eventsOffset || S.historyOffset || 0);
      S.omittedUserTurns = Number(detail.omittedUserTurns ?? S.omittedUserTurns ?? 0);
      S.lastServerEventCount = Number(detail.totalEvents ?? S.lastServerEventCount ?? 0);
      if (Array.isArray(detail.turnOutline)) S.turnOutline = detail.turnOutline.slice();
      renderHistoryMoreBar(targetSid, myGen);
      updateTurnOutline();
    }).catch(() => {});
  }

  renderHistoryMoreBar(targetSid, myGen);
  updateTurnOutline();

  if (sc) {
    sc._programmaticScrollAt = performance.now();
    if (!wasViewingOlder && offsetFromCutoff >= -40) {
      sc.scrollTop = Math.max(0, cutoffTurn.offsetTop + offsetFromCutoff);
      sc._pinBottom = (sc.scrollHeight - sc.scrollTop - sc.clientHeight) < 80;
    } else {
      sc._pinBottom = true;
      sc.scrollTop = sc.scrollHeight;
    }
    sc._lastScrollTop = sc.scrollTop;
    sc._lastScrollHeight = sc.scrollHeight;
  }
  if (opts?.auto && !opts?.silent) toast('已自动收起早先历史记录，当前只展示最近 2 轮对话');
  return true;
}

async function backfillSessionMetricTurns(id, myGen, beforeOffset) {
  let cursor = Number(beforeOffset || 0);
  const olderMetas = [];
  while (cursor > 0 && S.sid === id && S._openGen === myGen && !S.serverMetricTurnsLoaded) {
    const batch = await api(`/api/session/${id}/history?before=${cursor}&limit=1000`);
    if (S.sid !== id || S._openGen !== myGen || S.serverMetricTurnsLoaded) return;
    const list = Array.isArray(batch?.events) ? batch.events : [];
    const chunkMetas = [];
    for (const ev of list) {
      if (ev?.t === 'done' && ev.meta && (ev.meta.ttftMs != null || ev.meta.decodeTokens > 0 || ev.meta.outTokens > 0)) {
        chunkMetas.push(ev.meta);
      }
    }
    if (chunkMetas.length) olderMetas.unshift(...chunkMetas);
    const nextOffset = Number(batch?.eventsOffset || 0);
    if (!batch?.hasMoreHistory || nextOffset <= 0 || nextOffset >= cursor) break;
    cursor = nextOffset;
  }
  if (S.sid !== id || S._openGen !== myGen || S.serverMetricTurnsLoaded) return;
  if (olderMetas.length) {
    S.metricTurns = [...olderMetas, ...(Array.isArray(S.metricTurns) ? S.metricTurns : [])];
  }
  S.serverMetricTurnsLoaded = true;
  renderStatsLine();
}

let sessionGhostTimer = 0;
let sessionEnterAnimTimer = 0;

function clearSessionLeaveGhost() {
  if (sessionGhostTimer) { clearTimeout(sessionGhostTimer); sessionGhostTimer = 0; }
  document.getElementById('sessionLeaveGhost')?.remove();
}

function clearSessionEnterAnim() {
  if (sessionEnterAnimTimer) { clearTimeout(sessionEnterAnimTimer); sessionEnterAnimTimer = 0; }
  $('thread')?.classList.remove('is-switch-waiting', 'is-switching', 'is-switching-up', 'is-switching-down');
  $('welcome')?.classList.remove('is-switch-waiting', 'is-switching', 'is-switching-up', 'is-switching-down');
}

function inferSidebarSwitchDir(fromId, toId) {
  if (!fromId || !toId || fromId === toId) return null;
  const rows = [...document.querySelectorAll('#sessions .pin-card[data-id], #sessions .session[data-id]')];
  if (rows.length) {
    const fromIdx = rows.findIndex((n) => n.dataset.id === fromId);
    const toIdx = rows.findIndex((n) => n.dataset.id === toId);
    if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
      return toIdx > fromIdx ? 'down' : 'up';
    }
  }
  const pinned = getPinnedSessions();
  const pFrom = pinned.findIndex((x) => x.id === fromId);
  const pTo = pinned.findIndex((x) => x.id === toId);
  if (pFrom !== -1 && pTo !== -1 && pFrom !== pTo) {
    return pTo > pFrom ? 'down' : 'up';
  }
  return null;
}

function captureSessionLeaveGhost(switchDir) {
  clearSessionLeaveGhost();
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const col = $('chatCol');
  const sc = $('scroll');
  if (!col || !sc) return;
  const wasEmpty = col.classList.contains('is-empty');
  const th = $('thread');
  const wel = $('welcome');
  const source = wasEmpty ? wel : th;
  if (!source || source.classList.contains('hide')) return;
  if (!wasEmpty && !source.children.length) return;

  const colRect = col.getBoundingClientRect();
  const targetRect = (wasEmpty ? source : sc).getBoundingClientRect();
  if (targetRect.width <= 0 || targetRect.height <= 0) return;

  const ghost = document.createElement('div');
  ghost.id = 'sessionLeaveGhost';
  ghost.className = 'session-leave-ghost' + (wasEmpty ? ' is-empty-ghost' : '');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.top = `${Math.max(0, targetRect.top - colRect.top)}px`;
  ghost.style.height = `${targetRect.height}px`;

  const viewport = document.createElement('div');
  viewport.className = 'slg-viewport';
  const clone = source.cloneNode(true);
  clone.removeAttribute('id');
  clone.classList.remove('is-switching', 'is-switching-up', 'is-switching-down', 'is-switch-waiting');
  clone.querySelectorAll('[id]').forEach((elNode) => elNode.removeAttribute('id'));
  if (!wasEmpty) {
    clone.style.transform = `translate3d(0, ${-Math.round(sc.scrollTop || 0)}px, 0)`;
  }
  viewport.appendChild(clone);
  ghost.appendChild(viewport);
  col.appendChild(ghost);

  void ghost.offsetWidth;
  const leaveCls = switchDir === 'down'
    ? 'is-leaving-up'
    : (switchDir === 'up' ? 'is-leaving-down' : 'is-leaving');
  ghost.classList.add(leaveCls);

  const done = () => {
    if (ghost.isConnected) ghost.remove();
    if (sessionGhostTimer) { clearTimeout(sessionGhostTimer); sessionGhostTimer = 0; }
  };
  ghost.addEventListener('animationend', done, { once: true });
  sessionGhostTimer = setTimeout(done, 320);
}

function triggerSessionEnterAnim(targetEl, switchDir) {
  clearSessionEnterAnim();
  if (!targetEl) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const cls = switchDir === 'up'
    ? 'is-switching-up'
    : (switchDir === 'down' ? 'is-switching-down' : 'is-switching');
  void targetEl.offsetWidth;
  targetEl.classList.add(cls);
  const cleanup = () => {
    targetEl.classList.remove(cls);
    if (sessionEnterAnimTimer) { clearTimeout(sessionEnterAnimTimer); sessionEnterAnimTimer = 0; }
  };
  targetEl.addEventListener('animationend', cleanup, { once: true });
  sessionEnterAnimTimer = setTimeout(cleanup, 360);
}

async function openSession(id, title, skipHistory, keepThread, opts = {}) {
  const prevSid = S.sid;
  const isSameSession = prevSid === id;
  const preserveDraft = Boolean(opts?.preserveDraft);
  const reuseStreamIfOpen = Boolean(opts?.reuseStreamIfOpen && isSameSession && S.es && S.es.readyState === EventSource.OPEN);
  const switchAnimDir = !isSameSession && !keepThread
    ? (opts?.switchDir || inferSidebarSwitchDir(prevSid, id))
    : null;
  const myGen = (S._openGen = (S._openGen || 0) + 1);
  if (!keepThread && S.sid && S.sid !== id) {
    saveDraftNow(currentDraftScope());
    collapseToRecentTwoTurns({ auto: false, silent: true });
    S._historyExpanded = false;
    clearHistoryAutoCollapseTimer();
    try {
      fetch(`/api/session/${encodeURIComponent(S.sid)}/collapse`, { method: 'POST', keepalive: true }).catch(() => {});
    } catch { /* ignore */ }
  }
  if (!reuseStreamIfOpen) {
    clearStreamTimers();
    if (S.es) { try { S.es.close(); } catch { /* ignore */ } S.es = null; }
    S.sseConnected = false;
  }
  if (typeof closeSessionSearch === 'function') {
    if (!isSameSession) closeSessionSearch({ resetQuery: true });
    else if (!keepThread) clearSessionSearchMarks();
  }
  S.sid = id;
  // 切换会话时彻底清理上一个会话的浏览器实时画面与通道，防止串台
  if (!isSameSession && typeof resetBrowserLiveSessionState === 'function') {
    resetBrowserLiveSessionState({ stopServer: true, closeBrowserTab: true });
  } else if (isSameSession && typeof browserLiveState !== 'undefined' && browserLiveState.es) {
    ensureBrowserLiveStream(true);
  }
  if (skipHistory) {
    S.lastServerEventSeq = 0;
    S.lastServerEventCount = 0;
    S.lastServerEventDigest = '';
    S.historyOffset = 0;
    S.omittedUserTurns = 0;
    S.turnOutline = [];
  }
  try { localStorage.setItem(ACTIVE_SID_KEY, id); } catch { /* ignore */ }
  S.tools.clear();
  if (!keepThread && typeof finalizeActivityRun === 'function') finalizeActivityRun();
  S.ai = null;
  S.lastAiEl = null;
  cancelActiveThoughtTimer();
  S.thought = null;
  const deferThreadClear = Boolean(isSameSession && !keepThread && !skipHistory);
  if (!keepThread) {
    clearLiveStatus();
    // Keep the live question card mounted during same-session background refreshes.
    // Clearing it here caused a visible flash and discarded an in-progress selection.
    if (!isSameSession) {
      clearAskDock();
      S.stepsExpanded = false;
    }
    resetSubagentsState();
    S.browserOps = [];
      clearMascotFall();
    syncComposerHiddenState();
    // Do NOT wipe sidebar spinner before backend snapshot responds; only reset local turn flag
    S.busy = false;
    S.lastLiveEventAt = 0;
    if ($('stop')) $('stop').hidden = true;
    if ($('send')) $('send').hidden = false;
    syncSendReady();
    setCtxUsage(null);
    if (!preserveDraft) {
      isRestoringDraft = true;
      try {
        S.pendingImages = [];
        S.pendingFiles = [];
        if ($('input')) {
          $('input').value = '';
          $('input').style.height = 'auto';
        }
        renderAttChips();
      } finally {
        isRestoringDraft = false;
      }
    }
    if (!deferThreadClear) {
      if (!isSameSession && !skipHistory) {
        captureSessionLeaveGhost(switchAnimDir);
      }
      clearSessionEnterAnim();
      $('thread').innerHTML = '';
      if (!isSameSession && !skipHistory) {
        $('thread').classList.add('is-switch-waiting');
        $('welcome')?.classList.add('is-switch-waiting');
      }
      updateTurnOutline();
      if ($('scroll')) {
        const sc = $('scroll');
        initElPinBottom(sc);
        sc._programmaticScrollAt = performance.now();
        sc._pinBottom = true;
        sc.scrollTop = 0;
        sc._lastScrollTop = 0;
        sc._lastScrollHeight = sc.scrollHeight;
      }
    }
  }
  if (skipHistory || !$('chatCol')?.classList.contains('is-empty')) {
    showThread(true);
  }
  setWsName(title || '新会话');
  setStatus('连接中…');
  document.querySelectorAll('.session, .pin-card').forEach((n) => n.classList.toggle('on', n.dataset.id === id));
  const curRow = lastSessions.find((x) => x.id === id);
  S.metricTurns = [];
  S.turnOutline = [];
  S._jumpingOutline = false;
  if (!isSameSession || !opts?.preserveHistoryExpanded) {
    clearHistoryAutoCollapseTimer();
    S._historyExpanded = false;
  }
  S.serverMetricTurnsLoaded = Boolean(skipHistory);
  clearLiveTurnMetric();
  renderStatsLine();
  S.activeUsageTotals = curRow?.usageTotals ? { ...curRow.usageTotals } : null;
  if (curRow && curRow.unread) {
    curRow.unread = false;
    renderSessions(lastSessions);
    api('/api/session/' + id + '/unread', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ unread: false }),
    }).catch(() => {});
  }

  if (!skipHistory) {
    try {
      const reqQuery = opts?.tailLimit != null
        ? `tail=${Number(opts.tailLimit)}`
        : `tailTurns=${Number(opts?.tailTurns ?? DEFAULT_RECENT_TURNS)}`;
      const detail = await api(`/api/session/${id}?${reqQuery}`);
      if (S.sid !== id || S._openGen !== myGen || S._reverting) return;
      const ses = detail.session || {};
      const evList = detail.events || [];
      S.lastServerEventSeq = Number(ses.eventSeq || 0);
      S.lastServerEventCount = Number(detail.totalEvents ?? evList.length);
      S.lastServerEventDigest = String(ses.eventDigest || '');
      S.historyOffset = Number(detail.eventsOffset || 0);
      S.omittedUserTurns = Number(detail.omittedUserTurns || 0);
      S.turnOutline = Array.isArray(detail.turnOutline) ? detail.turnOutline.slice() : [];
      if (Array.isArray(detail.metricTurns)) {
        S.metricTurns = detail.metricTurns.slice();
        S.serverMetricTurnsLoaded = true;
        renderStatsLine();
      }
      if (ses.usageTotals) S.activeUsageTotals = { ...ses.usageTotals };
      S.queue = Array.isArray(detail.queue) ? detail.queue : [];
      S.queuePaused = Boolean(detail.queuePaused);
      S.waitingOn = detail.waitingOn || { runningSubagents: 0, subagentTitles: [], bgTasks: [] };
      S.steps = Array.isArray(detail.steps) ? detail.steps : [];
      S.swarm = detail.swarm || null;
      S.goal = detail.goal || ses.goal || null;
      renderQueueBar();
      renderStepsDock();
      renderGoalBar();
      paintPickers();
      if (ses.title || ses.cwd) setWsName(ses.title || title || '新会话', ses.cwd);
      if (ses.model) syncModelFromId(ses.model, ses.thought);
      if (ses.mode) { S.modeId = ses.mode; paintMode(); }
      if (Array.isArray(detail.subagents)) {
        for (const sub of detail.subagents) {
          if (sub?.id) {
            S.subagents.set(sub.id, sub);
            if (Array.isArray(sub.events)) {
              for (const sev of sub.events) {
                if (sev?.t === 'tool' || sev?.t === 'tool_update') {
                  trackBrowserToolEvent(sev, true, sub.id);
                }
              }
            }
          }
        }
      }
      const frag = document.createDocumentFragment();
      if (typeof finalizeActivityRun === 'function') finalizeActivityRun();
      const isTurnBusy = Boolean(ses.turnBusy ?? ses.busy);
      S._replaying = true;
      S._replayHost = frag;
      S._replayLastTs = 0;
      try {
        for (let i = 0; i < evList.length; i++) {
          let ev = evList[i];
          if (ev?.t === 'thought' && !ev.durationMs && ev.ts && evList[i + 1]?.ts && evList[i + 1]?.t !== 'user') {
            const d = Number(evList[i + 1].ts) - Number(ev.ts);
            if (d > 0 && d < 120000) ev = { ...ev, durationMs: d };
          }
          onEvent(ev, true);
        }
        if (!isTurnBusy && typeof finalizeActivityRun === 'function') {
          finalizeActivityRun(S._replayLastTs);
        }
        if (deferThreadClear) $('thread').innerHTML = '';
        $('thread').appendChild(frag);
      } finally {
        S._replayHost = null;
        S._replaying = false;
        S._replayLastTs = 0;
      }
      if (isTurnBusy && typeof resumeActivityRunTimer === 'function') {
        resumeActivityRunTimer();
      }
      if (detail.hasMoreHistory && S.historyOffset > 0) {
        renderHistoryMoreBar(id, myGen);
      }
      const hasVisibleThread = evList.length > 0 || S.historyOffset > 0;
      showThread(hasVisibleThread);
      reconcileAskDock(evList);
      setBusy(isTurnBusy);
      if (isTurnBusy) {
        beginLiveTurnMetric();
        let lastUserIdx = -1;
        for (let i = evList.length - 1; i >= 0; i--) {
          if (evList[i]?.t === 'user') { lastUserIdx = i; break; }
        }
        for (let i = lastUserIdx + 1; i < evList.length; i++) {
          const cev = evList[i];
          if (cev?.t === 'step_meta' && cev.meta) recordLiveStepMeta(cev.meta);
        }
      }
      if (!S.serverMetricTurnsLoaded && detail.hasMoreHistory && S.historyOffset > 0) {
        backfillSessionMetricTurns(id, myGen, S.historyOffset).catch(() => {});
      }
      if (Number(ses.lastCtxUsed || 0) > 0 && (!S.ctxUsage || S.ctxUsage.used !== Number(ses.lastCtxUsed))) {
        setCtxUsage({ used: Number(ses.lastCtxUsed), size: resolveModelMaxContext(S.modelId) });
      }
      syncSidebarSessionStatus(id, {
        busy: Boolean(ses.busy),
        runningSubagents: Number(ses.runningSubagents || 0),
        awaitingKind: ses.awaitingKind || null,
      });
      if (!isTurnBusy && S.lastAiEl && !S.lastAiEl.querySelector('.a-msg-ft')) {
        const doneEv = S.lastDoneEv || detail.lastDoneEv || [...evList].reverse().find((e) => e?.t === 'done');
        if (doneEv) attachMeta(doneEv);
      }
      if (isTurnBusy) {
        if (detail.livePhase?.phase) setLiveStatusPhase(detail.livePhase.phase, detail.livePhase.detail || '', detail.livePhase.startedAt);
        else startLiveStatus('waiting');
      }
      else if (hasRunningBgSubagents()) setLiveStatusPhase('bg_subagent');
      else if (evList.some((e) => e?.t === 'chunk' || e?.t === 'done' || e?.t === 'tool' || e?.t === 'thought')) {
        clearLiveStatus();
      }
      if (evList.some((e) => e?.t === 'steps') || Array.isArray(detail.steps)) {
        if (Array.isArray(detail.steps)) S.steps = detail.steps;
        renderStepsDock();
      }
      syncRightSwarmTab();
      renderBgAgentsBar();
      if (!isSameSession && typeof isBrowserTaskActive === 'function' && isBrowserTaskActive()) {
        if (typeof autoOpenBrowserRightPanel === 'function') autoOpenBrowserRightPanel();
      }
      updateTurnOutline();
      if (opts?.preserveScroll && $('scroll')) {
        const sc = $('scroll');
        initElPinBottom(sc);
        sc._programmaticScrollAt = performance.now();
        sc._pinBottom = false;
        sc.scrollTop = Number(opts.savedScrollTop || 0);
        sc._lastScrollTop = sc.scrollTop;
        sc._lastScrollHeight = sc.scrollHeight;
      } else if ($('scroll')) {
        const sc = $('scroll');
        // Pin to bottom immediately after appending history, then re-pin on frame & image settle.
        sc._openPinSeq = (sc._openPinSeq || 0) + 1;
        const pinSeq = sc._openPinSeq;
        scrollBottom(true);
        requestAnimationFrame(() => {
          if (S.sid === id && S._openGen === myGen && sc._openPinSeq === pinSeq && sc._pinBottom !== false) {
            scrollBottom(true);
          }
        });
        const imgs = $('thread')?.querySelectorAll?.('img');
        if (imgs?.length) {
          for (const img of imgs) {
            if (img.complete) continue;
            img.addEventListener('load', () => {
              if (S.sid === id && S._openGen === myGen && sc._openPinSeq === pinSeq && sc._pinBottom !== false) {
                scrollBottom(false);
              }
            }, { once: true });
          }
        }
      }
      queueHistoryThinkTranslations();
      if (($('thread')?.querySelectorAll('.u-turn').length || 0) > DEFAULT_RECENT_TURNS) {
        touchHistoryInteraction(true);
      }
      if (!keepThread && !deferThreadClear && !isSameSession) {
        const enterTarget = (evList.length > 0 || S.historyOffset > 0) ? $('thread') : $('welcome');
        triggerSessionEnterAnim(enterTarget, switchAnimDir);
      } else {
        clearSessionEnterAnim();
      }
    } catch (err) {
      clearSessionEnterAnim();
      setStatus(err.message, true);
    }
  }

  if (S.sid !== id || S._openGen !== myGen) return;
  if (!reuseStreamIfOpen) await connectStream(id).catch(() => {});
  if (!keepThread && !preserveDraft && S.sid === id && S._openGen === myGen) {
    await restoreDraftScope(`s:${id}`);
    if (!opts?.preserveScroll && $('scroll')?._pinBottom !== false) {
      requestAnimationFrame(() => {
        if (S.sid === id && S._openGen === myGen && $('scroll')?._pinBottom !== false) {
          scrollBottom(true);
        }
      });
    }
  }
  if (S.sid === id && S._openGen === myGen && typeof scheduleGeminiBackgroundPreload === 'function') {
    scheduleGeminiBackgroundPreload(1200);
  }
}

function getPinnedSessions() {
  return lastSessions.filter((s) => s.pinned);
}

let pinnedSwitchToastTimer = null;
function showPinnedSwitchBanner(target, index1, total, dir) {
  let pill = $('pinnedSwitchPill');
  if (!pill) {
    pill = document.createElement('div');
    pill.id = 'pinnedSwitchPill';
    pill.className = 'pinned-switch-pill';
    const host = $('chatCol') || document.body;
    host.appendChild(pill);
  }
  const arrow = dir === 'up' ? '↑' : (dir === 'down' ? '↓' : '●');
  const title = target?.title || '新会话';
  pill.innerHTML = `<span class="psp-dir">${arrow}</span><span class="psp-idx">${index1}/${total}</span><span class="psp-title">${esc(title)}</span>`;
  pill.classList.add('is-show');
  if (pinnedSwitchToastTimer) clearTimeout(pinnedSwitchToastTimer);
  pinnedSwitchToastTimer = setTimeout(() => {
    pill.classList.remove('is-show');
  }, 1350);
}

function getAdjacentPinnedSession(step) {
  const pinned = getPinnedSessions();
  if (!pinned.length) return { error: '暂无置顶会话', pinned, curIdx: -1, targetIdx: -1, target: null };
  const curIdx = pinned.findIndex((x) => x.id === S.sid);
  let targetIdx;
  if (curIdx === -1) {
    targetIdx = step > 0 ? 0 : pinned.length - 1;
  } else {
    targetIdx = curIdx + step;
    if (targetIdx < 0) return { error: '已是第一个置顶会话', pinned, curIdx, targetIdx: -1, target: null };
    if (targetIdx >= pinned.length) return { error: '已是最后一个置顶会话', pinned, curIdx, targetIdx: -1, target: null };
  }
  return { error: null, pinned, curIdx, targetIdx, target: pinned[targetIdx] };
}

function switchPinnedSession(step) {
  const dir = step > 0 ? 'down' : 'up';
  const res = getAdjacentPinnedSession(step);
  if (!res.target) {
    toast(res.error || '暂无可切换的置顶会话');
    return false;
  }
  showPinnedSwitchBanner(res.target, res.targetIdx + 1, res.pinned.length, dir);
  openSession(res.target.id, res.target.title || '新会话', false, false, { switchDir: dir });
  return true;
}

function switchPinnedSessionByNumber(num1) {
  const idx = Number(num1) - 1;
  const pinned = getPinnedSessions();
  if (!pinned.length) {
    toast('暂无置顶会话');
    return false;
  }
  if (!Number.isInteger(idx) || idx < 0 || idx >= pinned.length) {
    toast(`置顶会话共 ${pinned.length} 个`);
    return false;
  }
  const target = pinned[idx];
  const curIdx = pinned.findIndex((x) => x.id === S.sid);
  const dir = curIdx !== -1 && idx !== curIdx ? (idx > curIdx ? 'down' : 'up') : 'jump';
  showPinnedSwitchBanner(target, idx + 1, pinned.length, dir);
  if (target.id === S.sid) return true;
  openSession(target.id, target.title || '新会话', false, false, { switchDir: dir === 'jump' ? null : dir });
  return true;
}

