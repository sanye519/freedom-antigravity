'use strict';

/**
 * Settings Modal — 9 tabs, backed by local/server features.
 * Depends on global helpers exposed by dsh.js (ctx).
 */
window.createSettingsController = function createSettingsController(ctx) {
  const {
    $, el, esc, api, toast, UI, DEF, S,
    saveUI, saveDEF, applyTheme, applyMascots, applyFloatingComposer, applySidebarAutoHide, applyFontScale, applyFonts, applyTabTitle, getActiveTabMeta,
    renderStepsDock, renderStatsLine, renderBgAgentsBar, syncStatusPillsBarVisibility,
    playNotifySound, sendSystemNotify, loadState, paintAccount, renderAvatarEl, compressAvatarImage, refreshSessions, openSession, resetSessionView,
    openPicker, openRightPanel, syncRightPanelIcon, insertText, closeSettings, pmItemsRef, savePm, shortcutsRef, saveShortcuts, resetShortcuts,
    SHORTCUT_META, formatKeyCombo,
  } = ctx;

  const SECTIONS = [
    { id: 'general', icon: 'sliders', glyph: '⚙', labelKey: 'general' },
    { id: 'account', icon: 'user', glyph: '◔', labelKey: 'account' },
    { id: 'agent', icon: 'robot', glyph: '◈', labelKey: 'agent' },
    { id: 'providers', icon: 'bolt', glyph: '⚡', labelKey: 'providers' },
    { id: 'browser', icon: 'browser', glyph: '🌐', labelKey: 'browser' },
    { id: 'plugins', icon: 'plugin', glyph: '⧉', labelKey: 'plugins' },
    { id: 'shortcuts', icon: 'keyboard', glyph: '⌨', labelKey: 'shortcuts' },
    { id: 'advanced', icon: 'info', glyph: 'ⓘ', labelKey: 'advanced' },
    { id: 'archived', icon: 'archive', glyph: '▤', labelKey: 'archived' },
  ];

  let activeSection = 'general';
  let generalFontPage = null; // null | 'uiFont' | 'chatFont' | 'codeFont'
  let browserStatusCache = null;
  let recordingActionId = null;
  let archivedCache = null;
  let archivedQuery = '';
  let archivedWorkspace = 'all';
  let archivedSort = 'archived-desc';
  let providerView = { kind: 'list' }; // 'list' | 'managed' | 'form'
  let providerForm = null;
  let mcpDraft = null;
  let pluginTab = 'all'; // 'all' | 'enabled'
  let pluginQuery = '';
  let promptDraft = null;
  let recordingPromptHk = false;
  let skillsCache = null;
  let skillsCacheCwd = '';
  let searchQuery = '';
  let searchActiveIdx = 0;
  let searchSkillsFetching = false;
  let pendingHighlightId = null;
  let searchEventsBound = false;

  function tabLabel(sec) {
    const dict = (window.DSH_I18N && window.DSH_I18N['zh-CN']) || {};
    return (dict.tabs && dict.tabs[sec.labelKey]) || sec.labelKey;
  }

  function secBlock(title, rows, searchId) {
    const sec = el('section', 'set-sec');
    const sid = searchId || (typeof title === 'string' && title ? `sec:${title}` : '');
    if (sid) sec.dataset.searchId = sid;
    if (title) sec.appendChild(el('h3', 'set-sec-title', title));
    const card = el('div', 'set-card');
    for (const r of rows) if (r) card.appendChild(r);
    sec.appendChild(card);
    return sec;
  }

  function row(label, hint, control, searchId) {
    const r = el('div', 'set-row');
    const sid = searchId || (typeof label === 'string' && label ? `row:${label}` : '');
    if (sid) r.dataset.searchId = sid;
    const left = el('div', 'set-left');
    left.appendChild(el('div', 'set-label', label));
    if (hint) left.appendChild(el('div', 'set-hint', hint));
    r.appendChild(left);
    const right = el('div', 'set-right');
    if (control) right.appendChild(control);
    r.appendChild(right);
    return r;
  }

  function makeSwitch(checked, onChange, disabled) {
    let val = Boolean(checked);
    const sw = el('button', 'sw' + (val ? ' on' : ''));
    sw.type = 'button';
    sw.disabled = Boolean(disabled);
    sw.setAttribute('aria-pressed', val ? 'true' : 'false');
    sw.appendChild(el('i'));
    sw.addEventListener('click', () => {
      val = !val;
      sw.classList.toggle('on', val);
      sw.setAttribute('aria-pressed', val ? 'true' : 'false');
      onChange(val);
    });
    return sw;
  }

  const segThumbPosMap = new Map();

  function makeSeg(current, options, onChange) {
    let cur = current;
    const seg = el('div', 'seg has-thumb');
    const thumb = el('span', 'seg-thumb');
    thumb.setAttribute('aria-hidden', 'true');
    seg.appendChild(thumb);
    const segKey = options.map((o) => String(o.value)).join('|');
    const btns = [];

    const placeThumb = (btn, immediate) => {
      if (!btn) return;
      const w = btn.offsetWidth;
      const h = btn.offsetHeight;
      if (!w || !h) return;
      const l = btn.offsetLeft;
      const t = btn.offsetTop;
      if (immediate) thumb.style.transition = 'none';
      thumb.style.width = `${w}px`;
      thumb.style.height = `${h}px`;
      thumb.style.transform = `translate3d(${l}px, ${t}px, 0)`;
      if (immediate) {
        void thumb.offsetWidth;
        thumb.style.transition = '';
      }
      segThumbPosMap.set(segKey, { l, t, w, h });
    };

    for (const opt of options) {
      const b = el('button', cur === opt.value ? 'on' : '', opt.label);
      b.type = 'button';
      if (opt.title) b.title = opt.title;
      b.addEventListener('click', (e) => {
        if (opt.value === cur) return;
        cur = opt.value;
        for (const x of btns) x.btn.classList.toggle('on', x.val === cur);
        placeThumb(b, false);
        onChange(cur, e);
      });
      btns.push({ val: opt.value, btn: b });
      seg.appendChild(b);
    }

    requestAnimationFrame(() => {
      if (!seg.isConnected) return;
      const activeBtn = btns.find((x) => x.val === cur)?.btn || btns[0]?.btn;
      if (!activeBtn) return;
      const prev = segThumbPosMap.get(segKey);
      if (prev && (prev.l !== activeBtn.offsetLeft || prev.t !== activeBtn.offsetTop || prev.w !== activeBtn.offsetWidth)) {
        thumb.style.transition = 'none';
        thumb.style.width = `${prev.w}px`;
        thumb.style.height = `${prev.h}px`;
        thumb.style.transform = `translate3d(${prev.l}px, ${prev.t}px, 0)`;
        void thumb.offsetWidth;
        thumb.style.transition = '';
        placeThumb(activeBtn, false);
      } else {
        placeThumb(activeBtn, true);
      }
    });

    return seg;
  }

  function makeBtn(text, cls, onClick, disabled) {
    const b = el('button', cls || 'sval', text);
    b.type = 'button';
    if (disabled) b.disabled = true;
    else if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  async function saveServerSettings(patch, silent) {
    const r = await api('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (r.settings) S.serverSettings = r.settings;
    if (!silent) toast(r.restartedAgents ? '已保存并重启内核' : '设置已保存');
    return r;
  }

  // ───────────────────────── 1. 通用 (general) ─────────────────────────
  const FONT_CHOICES = {
    ui: [
      { value: 'system', label: 'Geist + Noto Sans SC（默认）', desc: '几何科技感与高辨识度中文混排' },
      { value: 'native', label: '系统原装字体', desc: '使用操作系统的原生默认字体' },
      { value: 'pingfang', label: 'PingFang / 微软雅黑', desc: '简洁现代中文界面排印' },
      { value: 'serif', label: '衬线体 (Georgia)', desc: '优雅书刊风格的衬线字型' },
    ],
    chat: [
      { value: 'system', label: 'Geist + Noto Sans SC（默认）', desc: '与界面保持一致的高可读性正文排印' },
      { value: 'native', label: '系统原装字体', desc: '使用操作系统的原生默认字体' },
      { value: 'pingfang', label: 'PingFang / 微软雅黑', desc: '长文本阅读清爽舒适' },
      { value: 'serif', label: '衬线阅读 (Georgia / 宋体)', desc: '纸质文章阅读质感' },
    ],
    code: [
      { value: 'system', label: 'JetBrains Mono（默认）', desc: '大 x-height 高辨识度等宽编程字体' },
      { value: 'cascadia', label: 'Cascadia Code', desc: 'Windows Terminal 默认等宽编程字体' },
      { value: 'fira', label: 'Fira Code', desc: '清晰的符号与括号对齐' },
      { value: 'consolas', label: 'Consolas', desc: '经典紧凑的 Windows 等宽字体' },
      { value: 'native', label: '系统默认等宽', desc: '使用系统内置等宽字体' },
    ],
  };

  const FONT_PAGE_META = {
    uiFont: { title: '界面字体', desc: '对话内容以外的界面文字', group: 'ui', cssVar: '--font-ui' },
    chatFont: { title: '对话字体', desc: '对话中消息的正文文字', group: 'chat', cssVar: '--font-chat' },
    codeFont: { title: '代码字体', desc: '代码块、差异对比和文件预览', group: 'code', cssVar: '--font-mono' },
  };

  function renderFontSubPage(box, key) {
    const meta = FONT_PAGE_META[key] || FONT_PAGE_META.uiFont;
    const choices = FONT_CHOICES[meta.group];
    const cur = UI[key] || 'system';
    const stackMap = (ctx.FONT_STACKS && ctx.FONT_STACKS[meta.group]) || {};
    const curFontCss = stackMap[cur] || '';

    const backBtn = makeBtn('‹  字体与字型', 'font-back-btn', () => {
      generalFontPage = null;
      render('general');
    });
    box.appendChild(backBtn);

    const head = el('div', 'font-sub-head');
    head.appendChild(el('h3', 'font-sub-title', meta.title));
    head.appendChild(el('div', 'font-sub-desc', meta.desc));
    box.appendChild(head);

    // 实时预览卡片（复刻 Kimi Code 二级字体页：左侧栏 + 右侧工作台缩略图）
    const prevCard = el('div', 'font-preview-card');
    prevCard.appendChild(el('div', 'font-preview-lbl', '预览'));
    const shell = el('div', 'font-mini-shell');
    if (key === 'uiFont' && curFontCss) shell.style.fontFamily = curFontCss;

    const side = el('div', 'font-mini-side');
    const br = el('div', 'font-mini-brand');
    const bImg = document.createElement('img'); bImg.src = '/assets/deepseek-peek.png?v=3'; bImg.alt = 'DeepSeek';
    br.appendChild(bImg); br.appendChild(el('span', null, 'Antigravity'));
    side.appendChild(br);
    side.appendChild(el('div', 'font-mini-nav', '⊕  新建会话'));
    side.appendChild(el('div', 'font-mini-nav', '⌕  搜索'));
    side.appendChild(el('div', 'font-mini-sec', '项目'));
    side.appendChild(el('div', 'font-mini-nav', '📁  agy-cli'));
    const it1 = el('div', 'font-mini-item on'); it1.appendChild(el('span', null, '优化对话流体验')); it1.appendChild(el('span', null, '2m'));
    const it2 = el('div', 'font-mini-item'); it2.appendChild(el('span', null, '修复代理分流规则')); it2.appendChild(el('span', null, '1d'));
    side.appendChild(it1); side.appendChild(it2);
    const macct = el('div', 'font-mini-acct');
    macct.appendChild(el('span', 'font-mini-ava', '用'));
    macct.appendChild(el('span', null, '用户'));
    macct.appendChild(el('span', 'font-mini-pill', 'AI Pro'));
    side.appendChild(macct);
    shell.appendChild(side);

    const main = el('div', 'font-mini-main');
    if (key === 'uiFont') {
      const hero = el('div', 'font-mini-hero');
      hero.innerHTML = 'Antigravity <span>&lt;CLI&gt;</span>';
      main.appendChild(hero);
      const cw = el('div', 'font-mini-composer-wrap');
      cw.appendChild(el('div', 'font-mini-wspill', '📁  agy-cli ▾'));
      const ms = el('div', 'font-mini-mascot');
      const mImg = document.createElement('img'); mImg.src = '/assets/gemini-composer.png'; mImg.alt = 'Gemini';
      ms.appendChild(mImg); cw.appendChild(ms);
      const comp = el('div', 'font-mini-comp');
      comp.appendChild(el('span', null, '......'));
      const crow = el('div', null);
      crow.style.cssText = 'display:flex;justify-content:space-between;color:var(--muted);font-size:10px;';
      crow.appendChild(el('span', null, '＋  默认权限'));
      crow.appendChild(el('span', null, 'Gemini 4 Hydrogen · High ▾'));
      comp.appendChild(crow);
      cw.appendChild(comp);
      main.appendChild(cw);
    } else if (key === 'chatFont') {
      const chat = el('div', 'font-mini-chat');
      if (curFontCss) chat.style.fontFamily = curFontCss;
      chat.appendChild(el('div', 'font-mini-u', '请帮我优化字体与对话排版体验'));
      const a = el('div', 'font-mini-a');
      a.innerHTML = '<strong>已完成界面排版升级</strong><br>支持在「通用 → 字体与字型」中实时预览中英文混排：<br>• 段落行高清晰、结构紧凑<br>• 随时切换衬线与无衬线体';
      chat.appendChild(a);
      main.appendChild(chat);
    } else {
      const code = el('div', 'font-mini-code');
      if (curFontCss) code.style.fontFamily = curFontCss;
      code.innerHTML = `<div style="color:var(--muted)">// server.mjs · streaming preview</div>`
        + `<div>const ttftMs = firstModelAt - turnStart;</div>`
        + `<div style="color:var(--ok)">+ const effectiveMs = streamSpan >= 250 ? streamSpan : turnSpan;</div>`
        + `<div style="color:var(--err)">- const tps = outTok / Math.max(0.05, span);</div>`;
      main.appendChild(code);
    }
    shell.appendChild(main);
    prevCard.appendChild(shell);
    box.appendChild(prevCard);

    const optSec = el('section', 'set-sec');
    optSec.appendChild(el('h3', 'set-sec-title', '字体'));
    const list = el('div', 'font-opt-list');
    for (const ch of choices) {
      const btn = el('button', 'font-opt-card' + (cur === ch.value ? ' on' : ''));
      btn.type = 'button';
      btn.dataset.searchId = `font:${key}:${ch.value}`;
      if (stackMap[ch.value]) btn.style.fontFamily = stackMap[ch.value];
      btn.appendChild(el('span', 'font-opt-radio'));
      const m = el('span', 'font-opt-meta');
      m.appendChild(el('span', 'font-opt-name', ch.label));
      m.appendChild(el('span', 'font-opt-hint', ch.desc));
      btn.appendChild(m);
      btn.addEventListener('click', () => {
        UI[key] = ch.value;
        saveUI();
        if (applyFonts) applyFonts();
        render('general');
      });
      list.appendChild(btn);
    }
    optSec.appendChild(list);
    box.appendChild(optSec);
  }

  function renderGeneral(box) {
    if (generalFontPage) {
      renderFontSubPage(box, generalFontPage);
      return;
    }

    const dict = (window.DSH_I18N && window.DSH_I18N['zh-CN']) || {};
    const srv = S.serverSettings || {};

    // 标签页标题预览（直接融入外观板块，移除“预览”标题）
    const prevBox = el('div', 'tab-preview-box');
    const tabMeta = getActiveTabMeta ? getActiveTabMeta() : { project: 'Freedom Antigravity', session: '新会话', title: 'Freedom Antigravity · 新会话' };
    const prevBar = el('div', 'tab-preview-bar');
    const mkTabBrandIcon = () => {
      const box = el('span', 'tab-prev-pin-dot');
      const img = document.createElement('img');
      img.src = '/favicon.svg?v=3';
      img.alt = '';
      box.appendChild(img);
      return box;
    };
    const pinTab = el('div', 'tab-prev-pin');
    pinTab.appendChild(mkTabBrandIcon());
    prevBar.appendChild(pinTab);
    const actTab = el('div', 'tab-prev-active');
    actTab.appendChild(mkTabBrandIcon());
    const prevTitleSpan = el('span', null, tabMeta.title || 'Freedom Antigravity');
    actTab.appendChild(prevTitleSpan);
    actTab.appendChild(el('span', 'tab-prev-close', '×'));
    prevBar.appendChild(actTab);
    prevBar.appendChild(el('div', 'tab-prev-ghost', 'GitHub'));
    prevBox.appendChild(prevBar);

    const showProj = UI.tabShowProject !== false;
    const showSess = UI.tabShowSession !== false;
    const order = UI.tabOrder === 'session-project' ? ['session', 'project'] : ['project', 'session'];
    const togglesWrap = el('div', 'tab-toggles');
    order.forEach((key, idx) => {
      const isProj = key === 'project';
      const active = isProj ? showProj : showSess;
      const chip = el('button', 'tab-chip' + (active ? ' on' : ''));
      chip.type = 'button';
      chip.textContent = (active ? '✓ ' : '') + (isProj ? '项目' : '会话标题');
      chip.addEventListener('click', () => {
        if (isProj) UI.tabShowProject = !showProj;
        else UI.tabShowSession = !showSess;
        saveUI();
        applyTabTitle();
        render('general');
      });
      togglesWrap.appendChild(chip);
      if (idx === 0) togglesWrap.appendChild(el('span', 'tab-sep', '·'));
    });
    const swapBtn = makeBtn('⇄', 'tab-swap-btn', () => {
      UI.tabOrder = UI.tabOrder === 'session-project' ? 'project-session' : 'session-project';
      saveUI();
      applyTabTitle();
      render('general');
    });
    swapBtn.title = '切换显示顺序';
    togglesWrap.appendChild(swapBtn);

    const livingThemeApi = window.__agyAmbience;
    const livingThemes = livingThemeApi?.getThemes() || [
      { id: 'off', name: '关闭' },
      { id: 'willow', name: '大海' },
      { id: 'cityring', name: '微城' },
      { id: 'window', name: '星穹' },
      { id: 'vortex', name: '梵高' },
      { id: 'dream', name: '重构' },
    ];
    const currentLivingTheme = livingThemeApi?.getTheme() || localStorage.getItem('hub_living_theme') || 'off';

    const composerBarFieldDefs = [
      { key: 'steps', label: '执行进度' },
      { key: 'turns', label: '对话轮次' },
      { key: 'ttft', label: '首字耗时' },
      { key: 'tps', label: '生成速度' },
      { key: 'subagents', label: '子代理' },
      { key: 'quota', label: '实时额度' },
    ];
    const barFieldsWrap = el('div', 'tab-toggles composer-bar-toggles');
    const curBarFields = (UI.composerBarFields && typeof UI.composerBarFields === 'object') ? UI.composerBarFields : {};
    for (const def of composerBarFieldDefs) {
      const active = curBarFields[def.key] !== false;
      const chip = el('button', 'tab-chip' + (active ? ' on' : ''));
      chip.type = 'button';
      chip.textContent = (active ? '✓ ' : '') + def.label;
      chip.addEventListener('click', () => {
        if (!UI.composerBarFields || typeof UI.composerBarFields !== 'object') {
          UI.composerBarFields = { steps: true, turns: true, ttft: true, tps: true, subagents: true, quota: true };
        }
        UI.composerBarFields[def.key] = !active;
        saveUI();
        if (typeof renderStepsDock === 'function') renderStepsDock();
        if (typeof renderStatsLine === 'function') renderStatsLine();
        if (typeof renderBgAgentsBar === 'function') renderBgAgentsBar();
        if (typeof syncStatusPillsBarVisibility === 'function') syncStatusPillsBarVisibility();
        render('general');
      });
      barFieldsWrap.appendChild(chip);
    }

    box.appendChild(secBlock('主体', [
      row('明暗外观', '选择应用的明暗外观', makeSeg(UI.theme === 'dark' ? 'dark' : 'light', [
        { value: 'light', label: dict.themes?.light || '浅色' },
        { value: 'dark', label: dict.themes?.dark || '深色' },
      ], (v, event) => {
        const apply = () => {
          UI.theme = v;
          saveUI();
          applyTheme();
        };
        const rect = event?.currentTarget?.getBoundingClientRect?.();
        if (rect && window.__agyAmbience?.flipTheme) {
          window.__agyAmbience.flipTheme(rect.left + rect.width / 2, rect.top + rect.height / 2, apply);
        } else {
          apply();
        }
      })),
      row('动态主体', '选择画布中显示的动态主体', makeSeg(currentLivingTheme, livingThemes.map((theme) => ({
        value: theme.id,
        label: theme.id === 'off' ? '关闭' : theme.name,
      })), (v) => livingThemeApi?.setTheme(v))),
      row('侧边栏自动隐藏', '开启后左侧栏默认收起，鼠标贴近左边缘时呼出；关闭后左侧栏常驻显示', makeSwitch(UI.sidebarAutoHide !== false, (v) => {
        UI.sidebarAutoHide = v;
        saveUI();
        if (typeof applySidebarAutoHide === 'function') applySidebarAutoHide();
      })),
      row('左上角吉祥物', '显示或隐藏左侧栏左上角吉祥物（DeepSeek 酱）', makeSwitch(UI.showLeftMascot !== false, (v) => {
        UI.showLeftMascot = v;
        saveUI();
        if (applyMascots) applyMascots();
      })),
      row('输入框吉祥物', '显示或隐藏输入框右上方吉祥物（Gemini 酱，点击可隐藏/恢复输入框）', makeSwitch(UI.showComposerMascot !== false, (v) => {
        UI.showComposerMascot = v;
        saveUI();
        if (applyMascots) applyMascots();
      })),
      row('输入框悬浮', '开启时输入框悬浮在对话上方；关闭后对话内容仅显示到输入框上方，不再向下延伸', makeSwitch(UI.floatingComposer !== false, (v) => {
        UI.floatingComposer = v;
        saveUI();
        if (applyFloatingComposer) applyFloatingComposer();
      })),
      row('输入框上方信息栏', '选择输入框上方状态条需要展示的字段', barFieldsWrap),
      row('空白侧边区滚轮切置顶会话', '鼠标悬停在正文左右两侧空白区域时，上下滚轮阻尼切换置顶会话', makeSwitch(UI.wheelSwitchPinned !== false, (v) => {
        UI.wheelSwitchPinned = v;
        saveUI();
      })),
      prevBox,
      row('标签页标题', '点击开启或关闭 · 切换顺序', togglesWrap),
    ]));

    // 字体与字型 (Kimi Code 1:1 — 点击进入带实时预览的二级页面)
    const fontPickerRow = (title, hint, key, choices) => {
      const cur = UI[key] || 'system';
      const label = (choices.find((c) => c.value === cur) || choices[0]).label;
      const btn = makeBtn(label + ' ›', 'sval', () => {
        generalFontPage = key;
        render('general');
      });
      return row(title, hint, btn);
    };

    box.appendChild(secBlock('字体与字型', [
      row('字体大小', '调整界面和消息文字大小', makeSeg(UI.fontScale || 'medium', [
        { value: 'small', label: '小' },
        { value: 'medium', label: '标准' },
        { value: 'large', label: '大' },
        { value: 'xlarge', label: '特大' },
      ], (v) => {
        UI.fontScale = v;
        saveUI();
        applyFontScale();
      })),
      fontPickerRow('界面字体', '对话内容以外的界面文字', 'uiFont', FONT_CHOICES.ui),
      fontPickerRow('对话字体', '对话中消息的正文文字', 'chatFont', FONT_CHOICES.chat),
      fontPickerRow('代码字体', '代码块、差异对比和文件预览', 'codeFont', FONT_CHOICES.code),
      row(
        '思考翻译',
        '将英文思考翻成中文，可随时查看原文；翻译模型可在下方自由切换',
        makeSwitch(UI.translateThinking !== false, (v) => {
          UI.translateThinking = v;
          saveUI();
          if (S.serverSettings) S.serverSettings.translateThinking = v;
          saveServerSettings({ translateThinking: v }, true).then(() => {
            if (v) api('/api/translate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'The local translation engine is ready.' }) }).catch(() => {});
          }).catch(() => {});
          if (typeof ctx.refreshThinkingTranslation === 'function') ctx.refreshThinkingTranslation();
        }),
      ),
      row(
        '翻译模型',
        '混元 HY 翻译更自然，Argos 更轻量；两者都在本机离线运行，按需要自由选择',
        makeSeg(UI.translateEngine === 'argos' ? 'argos' : 'hunyuan', [
          { value: 'hunyuan', label: '混元 HY', title: 'Hunyuan-MT-7B：翻译质量优先，需要本地模型与 llama-server' },
          { value: 'argos', label: 'Argos', title: 'Argos Translate：轻量快速，需要 Python 语言包' },
        ], (v) => {
          UI.translateEngine = v;
          saveUI();
          if (S.serverSettings) S.serverSettings.translateEngine = v;
          saveServerSettings({ translateEngine: v }, true).then(() => {
            if (UI.translateThinking !== false) api('/api/translate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'The selected local translation engine is ready.' }) }).catch(() => {});
          }).catch(() => {});
          if (typeof ctx.refreshThinkingTranslation === 'function') ctx.refreshThinkingTranslation(true);
        }),
      ),
    ]));

    const hasNotifApi = 'Notification' in window;
    const permState = hasNotifApi ? Notification.permission : 'unsupported';
    const permDenied = permState === 'denied';
    const soundCtrl = el('div', 'row-inline');
    soundCtrl.appendChild(makeBtn('试听', 'sval-sm', () => playNotifySound(true)));
    soundCtrl.appendChild(makeSwitch(Boolean(UI.notifySound), (next) => {
      UI.notifySound = next;
      saveUI();
      if (next) playNotifySound(true);
      render('general');
    }));

    const uiSoundSwitch = makeSwitch(UI.uiSounds !== false, (next) => {
      UI.uiSounds = next;
      saveUI();
      if (next && typeof window.__agyPlayUiSound === 'function') window.__agyPlayUiSound('switchOn');
      render('general');
    });

    const notifCtrl = el('div', 'row-inline');
    if (UI.notify && permState === 'granted') notifCtrl.appendChild(el('span', 'badge ok', '已授权'));
    else if (permDenied) notifCtrl.appendChild(el('span', 'badge warn', '浏览器已阻止'));
    notifCtrl.appendChild(makeBtn('测试通知', 'sval-sm', async () => {
      if (!hasNotifApi) { toast('当前浏览器不支持 Notification API'); return; }
      let perm = Notification.permission;
      if (perm === 'default') {
        try { perm = await Notification.requestPermission(); } catch { perm = 'denied'; }
      }
      if (perm !== 'granted') {
        toast(perm === 'denied' ? '通知权限被浏览器拒绝，请在地址栏左侧允许通知' : '未获得通知权限');
        render('general');
        return;
      }
      if (!UI.notify) { UI.notify = true; saveUI(); }
      sendSystemNotify('Freedom Antigravity 测试通知', '系统通知与提示音工作正常！', true);
      toast('已发送测试通知');
      render('general');
    }));
    notifCtrl.appendChild(makeSwitch(Boolean(UI.notify), async (next) => {
      if (next) {
        if (!hasNotifApi) { toast('当前浏览器不支持系统通知'); return; }
        if (Notification.permission !== 'granted') {
          let res = 'denied';
          try { res = await Notification.requestPermission(); } catch { /* ignore */ }
          if (res !== 'granted') { toast('浏览器拒绝了通知权限'); render('general'); return; }
        }
      }
      UI.notify = next;
      saveUI();
      if (next) sendSystemNotify('Freedom Antigravity 通知已开启', '后续任务完成或待审批时会收到通知', true);
      render('general');
    }, permDenied));

    box.appendChild(secBlock('通知', [
      row(
        '系统通知',
        permDenied
          ? '已在浏览器设置中被阻止，请点击地址栏权限图标允许通知'
          : '回合完成、待回答或待审批（切出标签页）时发送桌面通知，可点右侧「测试通知」验证',
        notifCtrl,
      ),
      row('通知提示音', '系统通知随附提示音', soundCtrl),
      row('操作反馈音效', '点击按钮、切换开关、触发快捷键与发送消息时播放轻短反馈音效', uiSoundSwitch),
    ]));

    const cwdWrap = el('div', 'row-inline');
    const cwdInp = el('input', 'set-input');
    cwdInp.value = srv.cwd || '';
    cwdInp.placeholder = '工作目录路径';
    cwdWrap.appendChild(cwdInp);
    cwdWrap.appendChild(makeBtn('应用', 'sval-sm', async () => {
      try {
        await saveServerSettings({ cwd: cwdInp.value.trim() });
        await loadState();
        render('general');
      } catch (e) { toast(e.message); }
    }));

    box.appendChild(secBlock('工作区与输入框', [
      row('自动完成工具授权', '执行读写文件、命令等工具调用时自动放行，无需手动确认', makeSwitch(srv.autoApproveTools !== false, (v) => {
        if (S.serverSettings) S.serverSettings.autoApproveTools = v;
        saveServerSettings({ autoApproveTools: v }, true).catch((e) => toast(e.message));
      })),
      row('服务重启自动续跑', '服务重启或意外中断后，自动恢复未完成任务的上下文并继续执行（每次中断最多自动续跑一轮）', makeSwitch(srv.autoResumeOnRestart !== false, (v) => {
        if (S.serverSettings) S.serverSettings.autoResumeOnRestart = v;
        saveServerSettings({ autoResumeOnRestart: v }, true).catch((e) => toast(e.message));
      })),
      row('说人话与安全克制约定', '要求回复少用术语黑话，且仅对公网无鉴权 / 明文凭据 / 命令注入做单句安全提示', makeSwitch(srv.collabRulesEnabled !== false, (v) => {
        if (S.serverSettings) S.serverSettings.collabRulesEnabled = v;
        saveServerSettings({ collabRulesEnabled: v }, true).catch((e) => toast(e.message));
      })),
      row('默认计划模式', '新会话自动以计划模式启动', makeSwitch(Boolean(srv.defaultPlanMode), (v) => {
        if (S.serverSettings) S.serverSettings.defaultPlanMode = v;
        saveServerSettings({ defaultPlanMode: v }, true).catch((e) => toast(e.message));
      })),
      row('默认工作目录', '新建会话与文件树默认根目录', cwdWrap),
      row('发送快捷键', '控制 Enter 是否直接发送消息', makeSeg(UI.sendKey || 'enter', [
        { value: 'enter', label: 'Enter 发送' },
        { value: 'ctrl-enter', label: 'Ctrl+Enter 发送' },
      ], (v) => {
        UI.sendKey = v;
        saveUI();
      })),
      row('粘贴图片时自动提及', '在输入框中粘贴图片时自动添加 @image 标记', makeSwitch(Boolean(UI.pasteImageAutoMention), (v) => {
        UI.pasteImageAutoMention = v;
        saveUI();
      })),
      row('任务进行时发送立刻插入', '开启后，任务运行中发送消息将直接打断当前轮并立即发送；关闭时将加入待发送队列', makeSwitch(Boolean(UI.steerOnSend), (v) => {
        UI.steerOnSend = v;
        saveUI();
        if (ctx.syncSendReady) ctx.syncSendReady();
      })),
    ]));

    box.appendChild(secBlock('消息折叠', [
      row('思考与汇报自动折叠', '回合结束时自动收起思考过程、工具汇总和阶段性汇报', makeSwitch(UI.autoFoldProcess !== false, (v) => {
        UI.autoFoldProcess = v;
        saveUI();
        render('general');
      })),
      row('消息自动折叠', '回合结束时自动折叠思考与工具细节，突出总结', makeSwitch(Boolean(UI.turnFolding), (v) => {
        UI.turnFolding = v;
        saveUI();
        render('general');
      })),
      row('工具调用汇总', '连续多次工具调用自动折叠为一行摘要', makeSwitch(Boolean(UI.activityRunFolding), (v) => {
        UI.activityRunFolding = v;
        saveUI();
        render('general');
      })),
      row('自动生成标题', '首个回合结束后自动命名会话', makeSwitch(srv.autoSessionTitle !== false, (v) => {
        if (S.serverSettings) S.serverSettings.autoSessionTitle = v;
        render('general');
        saveServerSettings({ autoSessionTitle: v }, true).catch((e) => toast(e.message));
      })),
    ]));
  }

  // ───────────────────────── 2. 账户 (account) ─────────────────────────
  function renderAccount(box) {
    const srv = S.serverSettings || {};
    const acc = srv.account || {};
    const loggedOut = Boolean(acc.loggedOut);
    const accName = acc.name || ctx.ACCOUNT_NAME;
    const accAvatar = acc.avatar || '';

    const updateAccount = (patch) => {
      const next = { ...acc, ...patch };
      if (!S.serverSettings) S.serverSettings = {};
      S.serverSettings.account = next;
      paintAccount();
      render('account');
      saveServerSettings({ account: patch }, true)
        .then(() => {
          paintAccount();
          if (activeSection === 'account') render('account');
        })
        .catch((e) => toast(e.message));
    };

    const avaInput = document.createElement('input');
    avaInput.type = 'file';
    avaInput.accept = 'image/*';
    avaInput.hidden = true;
    avaInput.addEventListener('change', async () => {
      const file = avaInput.files?.[0];
      avaInput.value = '';
      if (!file) return;
      try {
        const dataUrl = await compressAvatarImage(file);
        updateAccount({ avatar: dataUrl });
        toast('已更新自定义头像');
      } catch (e) { toast(e.message); }
    });

    const infoCard = el('div', 'set-card');
    infoCard.appendChild(avaInput);
    const head = el('div', 'acct-card-row');

    const avaBtn = el('button', 'acct-ava-btn');
    avaBtn.type = 'button';
    avaBtn.title = '点击更换头像';
    const avaEl = el('div', 'ava lg');
    if (renderAvatarEl) renderAvatarEl(avaEl, accAvatar, accName);
    else avaEl.textContent = accName.slice(0, 1);
    avaBtn.appendChild(avaEl);
    avaBtn.appendChild(el('span', 'acct-ava-cam', '📷'));
    avaBtn.addEventListener('click', () => avaInput.click());
    head.appendChild(avaBtn);

    const meta = el('div', 'acct-card-meta');
    const topLine = el('div', 'acct-card-top');
    const renderNameView = () => {
      topLine.innerHTML = '';
      const curName = (S.serverSettings?.account?.name) || accName;
      const wrap = el('span', 'acct-name-edit-wrap');
      wrap.title = '点击编辑名称';
      wrap.appendChild(el('span', 'set-label', curName));
      const penBtn = el('button', 'acct-name-pencil');
      penBtn.type = 'button';
      penBtn.title = '编辑名称';
      penBtn.setAttribute('aria-label', '编辑名称');
      if (window.kimiIcon) penBtn.appendChild(window.kimiIcon('pencil'));
      else penBtn.textContent = '✎';
      wrap.appendChild(penBtn);
      const startEdit = (e) => {
        e.stopPropagation();
        topLine.innerHTML = '';
        const inp = el('input', 'acct-name-inline-inp');
        inp.type = 'text';
        inp.maxLength = 40;
        inp.value = curName;
        let done = false;
        const commit = () => {
          if (done) return;
          done = true;
          const nextName = inp.value.trim();
          if (nextName && nextName !== curName) {
            updateAccount({ name: nextName });
            toast('已更新名称');
          } else {
            renderNameView();
          }
        };
        const cancel = () => {
          if (done) return;
          done = true;
          renderNameView();
        };
        inp.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
          else if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
        });
        inp.addEventListener('blur', commit);
        topLine.appendChild(inp);
        inp.focus();
        inp.select();
      };
      wrap.addEventListener('click', startEdit);
      penBtn.addEventListener('click', startEdit);
      topLine.appendChild(wrap);
    };
    renderNameView();
    meta.appendChild(topLine);
    if (loggedOut) {
      const statusRow = el('div', 'acct-card-sub');
      statusRow.appendChild(el('span', 'badge warn', '未登录反重力 CLI'));
      meta.appendChild(statusRow);
    }
    head.appendChild(meta);
    if (loggedOut) {
      const quickLoginBtn = makeBtn(
        ctx.getPendingCliLogin?.() ? '重新打开授权页' : '登录反重力 CLI',
        'sval-sm primary',
        () => ctx.triggerAgyCliLogin?.(),
      );
      head.appendChild(quickLoginBtn);
    }

    infoCard.appendChild(head);
    const sec1 = el('section', 'set-sec');
    sec1.dataset.searchId = 'sec:账户信息';
    sec1.appendChild(el('h3', 'set-sec-title', '账户信息'));
    infoCard.dataset.searchId = 'row:账户头像与昵称';
    sec1.appendChild(infoCard);
    box.appendChild(sec1);

    // Google 浏览器授权：未登录或等待授权码时置顶展示，点开即见两步登录与授权码输入框。
    const pendingLogin = ctx.getPendingCliLogin?.();
    if (loggedOut || pendingLogin) {
      const loginSec = el('section', 'set-sec');
      loginSec.dataset.searchId = 'sec:Google 账号授权';
      loginSec.appendChild(el('h3', 'set-sec-title', 'Google 账号授权'));
      const loginCard = el('div', 'set-card agy-auth-card');

      const openAuthBtn = makeBtn(
        pendingLogin ? '重新打开授权页' : '打开 Google 授权页',
        'sval-sm primary',
        async () => {
          openAuthBtn.disabled = true;
          try {
            if (pendingLogin?.authUrl) {
              window.open(pendingLogin.authUrl, 'agyGoogleAuth', 'width=540,height=680');
              toast('已重新打开授权页，授权后回到这里粘贴授权码');
            } else {
              await ctx.triggerAgyCliLogin?.();
            }
          } finally {
            openAuthBtn.disabled = false;
          }
        },
      );
      loginCard.appendChild(row(
        '1. 在浏览器中授权',
        pendingLogin
          ? '本次登录仍在等待授权码；授权页已关闭时可重新打开，刷新本页面也不会丢失。'
          : '点击后完成 Google 登录，浏览器最后会显示一段需要复制回来的授权码。',
        openAuthBtn,
      ));

      if (pendingLogin) {
        const codeControls = el('div', 'agy-auth-code-controls');
        const codeInput = el('input', 'set-input');
        codeInput.type = 'text';
        codeInput.placeholder = '粘贴浏览器显示的授权码';
        codeInput.autocomplete = 'off';
        codeInput.spellcheck = false;
        codeInput.setAttribute('aria-label', 'Google 授权码');
        const submitBtn = makeBtn('完成登录', 'sval-sm primary', async () => {
          if (!codeInput.value.trim()) {
            toast('请先粘贴浏览器显示的授权码');
            codeInput.focus();
            return;
          }
          submitBtn.disabled = true;
          submitBtn.textContent = '正在登录…';
          const ok = await ctx.submitAgyCliCode?.(codeInput.value);
          if (!ok) {
            submitBtn.disabled = false;
            submitBtn.textContent = '完成登录';
          }
        });
        codeInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submitBtn.click();
          }
        });
        codeControls.appendChild(codeInput);
        codeControls.appendChild(submitBtn);
        loginCard.appendChild(row(
          '2. 粘贴授权码',
          '复制 Google 页面里 4/ 开头的整段代码，粘贴后点击“完成登录”。',
          codeControls,
        ));
      }
      loginSec.appendChild(loginCard);
      box.appendChild(loginSec);
    }

    const dailySec = el('section', 'set-sec');
    dailySec.dataset.searchId = 'sec:每日 Token 用量';
    const dailyCard = el('div', 'set-card token-dashboard');
    if (ctx.renderDailyTokenDashboard) {
      ctx.renderDailyTokenDashboard(dailyCard, ctx.getQuotaData ? ctx.getQuotaData() : null);
      if (!ctx.getQuotaData?.()) ctx.refreshQuota?.(false);
    }
    dailySec.appendChild(dailyCard);
    box.appendChild(dailySec);

    const quotaSec = el('section', 'set-sec');
    quotaSec.dataset.searchId = 'sec:套餐额度';
    const qHead = el('div', 'set-sec-head');
    qHead.appendChild(el('h3', 'set-sec-title', '套餐额度'));
    qHead.appendChild(makeBtn('刷新', 'sval-sm', async () => {
      await Promise.all([
        ctx.refreshQuota?.(true),
        ctx.refreshAccountModelsAndState?.({ forceRestart: true, silent: false }),
      ]);
    }));
    quotaSec.appendChild(qHead);

    const quotaCard = el('div', 'set-card');
    if (ctx.renderQuotaContent) {
      ctx.renderQuotaContent(quotaCard, ctx.getQuotaData ? ctx.getQuotaData() : null, { inSettings: true });
      if (!ctx.getQuotaData?.()) ctx.refreshQuota?.(false);
    }
    quotaSec.appendChild(quotaCard);
    box.appendChild(quotaSec);

    const giteeCfg = S.serverSettings?.gitee || {};
    const giteeSec = el('section', 'set-sec');
    giteeSec.dataset.searchId = 'sec:Gitee 仓库令牌（按需技能）';
    giteeSec.appendChild(el('h3', 'set-sec-title', 'Gitee 仓库令牌（按需技能）'));
    const giteeCard = el('div', 'set-card');

    const giteeTokControls = el('div', 'agy-auth-code-controls');
    const giteeTokInp = el('input', 'set-input set-input-secret');
    giteeTokInp.type = 'text';
    giteeTokInp.name = 'gitee_private_token';
    giteeTokInp.value = giteeCfg.token || '';
    giteeTokInp.placeholder = '粘贴 Gitee 私人令牌（Private Token）';
    giteeTokInp.autocomplete = 'off';
    giteeTokInp.spellcheck = false;
    giteeTokInp.setAttribute('data-lpignore', 'true');
    giteeTokInp.setAttribute('data-1p-ignore', 'true');

    const giteeBaseUrl = giteeCfg.baseUrl || 'https://gitee.com';
    let giteeVerifying = false;
    const runGiteeVerify = async ({ silentIfEmpty = false } = {}) => {
      if (giteeVerifying) return;
      const tok = giteeTokInp.value.trim();
      if (!tok) {
        if (giteeCfg.tokenSet) {
          giteeVerifying = true;
          verifyBtn.disabled = true;
          try {
            await saveServerSettings({ gitee: { token: '', baseUrl: giteeBaseUrl } }, true);
            toast('已清除 Gitee 私人令牌');
            render('account');
          } catch (err) {
            toast(err.message || '清除失败');
            verifyBtn.disabled = false;
          } finally {
            giteeVerifying = false;
          }
          return;
        }
        if (!silentIfEmpty) {
          toast('请先填写 Gitee 私人令牌');
          giteeTokInp.focus();
        }
        return;
      }
      giteeVerifying = true;
      verifyBtn.disabled = true;
      verifyBtn.textContent = '验证中…';
      try {
        const res = await api('/api/gitee/verify', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: tok, baseUrl: giteeBaseUrl }),
        });
        if (res?.settings) S.serverSettings = res.settings;
        toast(`已连接 Gitee @${res?.user?.login || ''}`);
        render('account');
      } catch (err) {
        // 验证失败时也保底保存非掩码令牌，避免用户重填；并明确提示失败原因
        if (!tok.startsWith('••••')) {
          saveServerSettings({ gitee: { token: tok, baseUrl: giteeBaseUrl } }, true).catch(() => {});
        }
        toast(err.message || 'Gitee 验证失败');
        verifyBtn.disabled = false;
        verifyBtn.textContent = '保存并验证';
      } finally {
        giteeVerifying = false;
      }
    };

    const verifyBtn = makeBtn('保存并验证', 'sval-sm primary', () => runGiteeVerify());
    giteeTokInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runGiteeVerify();
      }
    });
    giteeTokInp.addEventListener('change', () => {
      const val = giteeTokInp.value.trim();
      if (val && !val.startsWith('••••')) runGiteeVerify({ silentIfEmpty: true });
    });
    giteeTokControls.appendChild(giteeTokInp);
    giteeTokControls.appendChild(verifyBtn);
    giteeCard.appendChild(row(
      '私人令牌',
      '在 Gitee「个人设置 -> 私人令牌」生成后填在此处',
      giteeTokControls,
      'row:gitee:私人令牌',
    ));
    giteeSec.appendChild(giteeCard);
    box.appendChild(giteeSec);

    // 工作台访问口令（独立 form + 隐藏用户名，防止浏览器密码管理器把搜索框误认为用户名）
    const authEnabledNow = Boolean(S.serverSettings?.authEnabled);
    const passForm = document.createElement('form');
    passForm.autocomplete = 'off';
    passForm.className = 'agy-auth-code-controls';
    passForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      passBtn.click();
    });
    const dummyUserInp = el('input', 'sr-only-autofill-guard');
    dummyUserInp.type = 'text';
    dummyUserInp.name = 'username';
    dummyUserInp.value = 'workspace-passcode';
    dummyUserInp.autocomplete = 'username';
    dummyUserInp.tabIndex = -1;
    dummyUserInp.setAttribute('aria-hidden', 'true');
    const curPassInp = el('input', 'set-input');
    curPassInp.type = 'password';
    curPassInp.name = 'current-workspace-passcode';
    curPassInp.placeholder = '当前访问口令';
    curPassInp.autocomplete = 'new-password';
    curPassInp.setAttribute('data-lpignore', 'true');
    curPassInp.setAttribute('data-1p-ignore', 'true');
    const newPassInp = el('input', 'set-input');
    newPassInp.type = 'password';
    newPassInp.name = 'new-workspace-passcode';
    newPassInp.placeholder = '新访问口令（至少 4 位，留空保存则关闭）';
    newPassInp.autocomplete = 'new-password';
    newPassInp.setAttribute('data-lpignore', 'true');
    newPassInp.setAttribute('data-1p-ignore', 'true');
    const passBtn = makeBtn('更新口令', 'sval-sm primary', async () => {
      passBtn.disabled = true;
      try {
        const res = await api('/api/auth/passcode', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            currentPasscode: curPassInp.value,
            newPasscode: newPassInp.value.trim(),
          }),
        });
        if (S.serverSettings) S.serverSettings.authEnabled = Boolean(res?.authEnabled);
        curPassInp.value = '';
        newPassInp.value = '';
        toast(res?.authEnabled ? '已更新工作台访问口令' : '已关闭访问口令保护');
        render('account');
      } catch (err) {
        toast(err.message || '更新访问口令失败');
      } finally {
        passBtn.disabled = false;
      }
    });
    passForm.appendChild(dummyUserInp);
    if (authEnabledNow) passForm.appendChild(curPassInp);
    passForm.appendChild(newPassInp);
    passForm.appendChild(passBtn);

    box.appendChild(secBlock('工作台访问安全', [
      row('设置 / 修改访问口令', null, passForm, 'row:auth:设置口令'),
    ], 'sec:工作台访问安全'));

    // 最底部：已登录时提供退出反重力 CLI 账号按钮
    if (!loggedOut) {
      const logoutBtn = makeBtn('退出反重力 CLI 账号', 'sval-sm danger', () => ctx.logoutGoogleAccount?.());
      box.appendChild(secBlock('账号退出', [
        row(
          '退出反重力 CLI 账号',
          '退出当前反重力 CLI 登录会话并清除本机凭据',
          logoutBtn,
        ),
      ]));
    }
  }

  // ───────────────────────── 3. 智能体与会话 (agent) ─────────────────────────
  function renderAgent(box) {
    const srv = S.serverSettings || {};
    const g = S.bases.find((x) => x.base === S.base);
    const modelItems = S.bases.map((b) => {
      const effs = (b.efforts || []).filter((e) => e.effort);
      return {
        value: b.base,
        label: b.name,
        vendorModel: b,
        ...(effs.length ? {
          subTitle: '思考强度',
          subItems: effs.map((e) => ({
            value: e.effort,
            id: e.id,
            label: ctx.EFFORT_LABEL[e.effort] || e.effort,
            active: b.base === S.base && e.effort === S.effort,
          })),
        } : {}),
      };
    });
    const modelBtn = makeBtn('', 'sval sval-model', () => {
      openPicker(modelBtn, modelItems, S.base, (v, _item, subItem) => {
        S.base = v;
        const ng = S.bases.find((x) => x.base === v);
        if (subItem) {
          S.effort = subItem.value;
          S.modelId = subItem.id;
        } else {
          if (ng && !ng.efforts.some((e) => e.effort === S.effort)) {
            S.effort = (ng.efforts.find((e) => e.effort === 'medium') || ng.efforts[0])?.effort || '';
          }
          const eff = ng && (ng.efforts.find((e) => e.effort === S.effort) || ng.efforts[0]);
          if (eff) S.modelId = eff.id;
        }
        if (S.serverSettings) {
          S.serverSettings.defaultModel = S.modelId;
          S.serverSettings.defaultThinking = S.effort;
        }
        render('agent');
        ctx.applyModel();
        saveServerSettings({ defaultModel: S.modelId, defaultThinking: S.effort }, true).catch(() => {});
      });
    }, !S.bases.length);
    if (g && window.vendorIconEl) modelBtn.appendChild(window.vendorIconEl(g, 'sval-vico'));
    const curEffText = g && S.effort ? ` · ${ctx.EFFORT_LABEL[S.effort] || S.effort}` : '';
    modelBtn.appendChild(el('span', 'sval-lbl', g ? `${g.name}${curEffText}` : '未设置默认模型'));
    modelBtn.appendChild(el('span', 'sval-caret', '▾'));

    // 子代理专用默认模型（悬停模型右侧展开思考强度）
    const curSubId = String(srv.subagentModel || '');
    const curSubThought = String(srv.subagentThinking || '');
    const curSubModel = S.models.find((m) => m.id === curSubId) || null;
    const curSubGroup = curSubId
      ? (S.bases.find((b) => b.base === curSubId || b.efforts.some((e) => e.id === curSubId)) || null)
      : null;
    const subItems = [
      { value: '', label: '跟随主会话模型', hint: '随当前对话切换' },
      ...S.bases.map((b) => {
        const effs = (b.efforts || []).filter((e) => e.effort);
        return {
          value: b.base,
          label: b.name,
          vendorModel: b,
          ...(effs.length ? {
            subTitle: '思考强度',
            subItems: effs.map((e) => ({
              value: e.effort,
              id: e.id,
              label: ctx.EFFORT_LABEL[e.effort] || e.effort,
              active: Boolean(curSubGroup && curSubGroup.base === b.base && curSubThought === e.effort),
            })),
          } : {}),
        };
      }),
    ];
    const subModelBtn = makeBtn('', 'sval sval-model', () => {
      openPicker(subModelBtn, subItems, curSubGroup ? curSubGroup.base : '', (pickedBase, _item, subItem) => {
        if (!pickedBase) {
          if (S.serverSettings) {
            S.serverSettings.subagentModel = '';
            S.serverSettings.subagentThinking = '';
          }
          render('agent');
          saveServerSettings({ subagentModel: '', subagentThinking: '' }, true).catch((e) => toast(e.message));
          return;
        }
        const ng = S.bases.find((x) => x.base === pickedBase);
        if (ng) {
          const validEffs = ng.efforts.map((e) => e.effort).filter(Boolean);
          let nextEff = subItem ? String(subItem.value || '') : String(srv.subagentThinking || '');
          if (nextEff && !validEffs.includes(nextEff)) nextEff = '';
          if (!nextEff && ng.defaultEffort && validEffs.includes(ng.defaultEffort)) nextEff = ng.defaultEffort;
          const matchEff = (subItem && ng.efforts.find((e) => e.id === subItem.id))
            || ng.efforts.find((e) => e.effort === nextEff)
            || ng.efforts[0];
          const saveId = ng.custom ? ng.base : (matchEff?.id || ng.base);
          if (S.serverSettings) {
            S.serverSettings.subagentModel = saveId;
            S.serverSettings.subagentThinking = nextEff;
          }
          render('agent');
          saveServerSettings({ subagentModel: saveId, subagentThinking: nextEff }, true).catch((e) => toast(e.message));
        }
      });
    });
    if (curSubGroup && window.vendorIconEl) subModelBtn.appendChild(window.vendorIconEl(curSubGroup, 'sval-vico'));
    const subEffText = curSubGroup && curSubThought ? ` · ${ctx.EFFORT_LABEL[curSubThought] || curSubThought}` : '';
    const subTitleText = curSubGroup ? `${curSubGroup.name}${subEffText}` : (curSubModel?.name || '跟随主会话模型');
    subModelBtn.appendChild(el('span', 'sval-lbl', subTitleText));
    subModelBtn.appendChild(el('span', 'sval-caret', '▾'));

    const permModes = S.modes.filter((m) => String(m.id || '').toLowerCase() !== 'plan');
    const curDefaultPerm = String(srv.defaultPermissionMode || DEF.modeId || (S.modeId === 'plan' ? 'default' : S.modeId) || 'auto');
    const modeSeg = permModes.length
      ? makeSeg(curDefaultPerm, permModes.map((m) => ({ value: m.id, label: ctx.modeDisplayName ? ctx.modeDisplayName(m) : m.name })), (v) => {
        DEF.modeId = v;
        saveDEF();
        if (!S.sid) {
          S.modeId = v;
          ctx.paintMode();
        }
        if (S.serverSettings) S.serverSettings.defaultPermissionMode = v;
        render('agent');
        saveServerSettings({ defaultPermissionMode: v }, true).catch(() => {});
      })
      : el('span', 'set-hint', '不可用');

    box.appendChild(secBlock('Agent 默认值', [
      row('默认模型', '新会话会优先使用这个模型，悬停模型可在右侧切换思考强度', modelBtn),
      row('子代理默认模型', '派发前/后台子代理时优先使用此模型，悬停模型可在右侧切换思考强度', subModelBtn),
      row('默认权限', '只影响之后新建的会话', modeSeg),
      row('跨会话上下文读取', '允许引用历史会话 ID 并自动读取其他会话内容，默认开启', makeSwitch(srv.crossSessionEnabled !== false, (v) => {
        if (S.serverSettings) S.serverSettings.crossSessionEnabled = v;
        saveServerSettings({ crossSessionEnabled: v }, true).catch((e) => toast(e.message));
      })),
    ]));
  }

  // ───────────────────────── 4. 模型供应商 (providers — Kimi Code 1:1) ─────────────────────────
  const PROVIDER_PROTOCOLS = [
    { value: 'openai', label: 'OpenAI' },
    { value: 'openai_responses', label: 'OpenAI Responses' },
    { value: 'anthropic', label: 'Anthropic' },
    { value: 'google-genai', label: 'Google GenAI' },
  ];

  const PROVIDER_PRESETS = [
    {
      key: 'opencode-go', name: 'OpenCode Go', type: 'openai',
      baseUrl: 'https://opencode.ai/zen/go/v1',
      models: [
        { model: 'deepseek-v4.1-flash', maxContextSize: '700000', displayName: 'DeepSeek v4.1 Flash' },
      ],
    },
    {
      key: 'deepseek', name: 'DeepSeek', type: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      models: [
        { model: 'deepseek-chat', maxContextSize: '128000', displayName: 'DeepSeek Chat' },
        { model: 'deepseek-reasoner', maxContextSize: '128000', displayName: 'DeepSeek R1' },
      ],
    },
    {
      key: 'kimi-cn', name: 'Kimi Code', type: 'openai',
      baseUrl: 'https://api.kimi.com/coding/v1',
      models: [
        { model: 'kimi-for-coding', maxContextSize: '256000', displayName: 'Kimi for Coding' },
      ],
    },
    {
      key: 'zhipu-cn', name: '智谱 GLM', type: 'openai',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      models: [
        { model: 'glm-4.5', maxContextSize: '128000', displayName: 'GLM-4.5' },
      ],
    },
    {
      key: 'minimax-cn', name: 'MiniMax', type: 'openai',
      baseUrl: 'https://api.minimaxi.com/v1',
      models: [
        { model: 'MiniMax-M1', maxContextSize: '256000', displayName: 'MiniMax M1' },
      ],
    },
    {
      key: 'openrouter', name: 'OpenRouter', type: 'openai',
      baseUrl: 'https://openrouter.ai/api/v1',
      models: [
        { model: 'anthropic/claude-sonnet-4', maxContextSize: '200000', displayName: 'Claude Sonnet 4' },
      ],
    },
    {
      key: 'anthropic', name: 'Anthropic', type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      models: [
        { model: 'claude-sonnet-4-20250514', maxContextSize: '200000', displayName: 'Claude Sonnet 4' },
      ],
    },
    {
      key: 'google-genai', name: 'Google Gemini', type: 'google-genai',
      baseUrl: 'https://generativelanguage.googleapis.com',
      models: [
        { model: 'gemini-2.5-pro', maxContextSize: '1000000', displayName: 'Gemini 2.5 Pro' },
      ],
    },
    {
      key: 'openai', name: 'OpenAI', type: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      models: [
        { model: 'gpt-4.1', maxContextSize: '1047576', displayName: 'GPT-4.1' },
      ],
    },
  ];

  const EFFORT_CHIPS = [
    { value: 'off', label: '关闭思考' },
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'XHigh' },
    { value: 'max', label: 'Max' },
  ];

  function inferModelEfforts(modelId, protocol = '', providerName = '') {
    const hay = `${modelId || ''} ${providerName || ''}`.toLowerCase();
    if (/deepseek-reasoner|deepseek-r1|\br1\b|deepseek-v4|deepseek-v3\.2|deepseek-thinking/i.test(hay)) {
      return { supportEfforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high', note: 'DeepSeek 思考档位（最高 Max）' };
    }
    if (/deepseek-chat|deepseek-v3|\bdeepseek\b/i.test(hay)) {
      return { supportEfforts: ['off', 'low', 'medium', 'high'], defaultEffort: 'off', note: 'DeepSeek 可切换思考开关' };
    }
    if (/kimi-k3|k3\.?1|\bk31\b|kimi-k2-thinking/i.test(hay)) {
      return { supportEfforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high', note: 'Kimi 强制思考（最高 Max）' };
    }
    if (/kimi-k2\.5|kimi-for-coding|\bkimi\b|moonshot/i.test(hay)) {
      return { supportEfforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high', note: 'Kimi 思考档位（最高 Max）' };
    }
    if (/claude-(3-7|sonnet-4|opus-4|haiku-4)|\bclaude\b/i.test(hay) || protocol === 'anthropic') {
      return { supportEfforts: ['off', 'low', 'medium', 'high'], defaultEffort: 'medium', note: 'Claude Extended Thinking' };
    }
    if (/\b(o1|o3|o4|gpt-5)\b/i.test(hay)) {
      return { supportEfforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium', note: 'OpenAI Reasoning' };
    }
    if (/gemini-(2\.5|3|4)|thinking|reason/i.test(hay) || protocol === 'google-genai') {
      return { supportEfforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high', note: 'Gemini Thinking' };
    }
    if (/glm-4\.5|glm-4\.6|glm-5|minimax-m1|qwen3/i.test(hay)) {
      return { supportEfforts: ['off', 'low', 'medium', 'high'], defaultEffort: 'medium', note: '支持思考强度切换' };
    }
    return { supportEfforts: [], defaultEffort: '', note: '常规对话模型（可手动勾选思考档位）' };
  }

  function emptyModelRow(protocol = 'openai', providerName = '') {
    const inf = inferModelEfforts('', protocol, providerName);
    return {
      model: '',
      maxContextSize: '256000',
      displayName: '',
      supportEfforts: [...inf.supportEfforts],
      defaultEffort: inf.defaultEffort,
    };
  }

  function normalizeFormModels(models, protocol = 'openai', providerName = '') {
    if (!Array.isArray(models) || !models.length) return [emptyModelRow(protocol, providerName)];
    return models.map((m) => {
      const mid = typeof m === 'string' ? m : String(m.model || m.id || '');
      const inf = inferModelEfforts(mid, protocol, providerName);
      let effs = typeof m === 'object' && Array.isArray(m.supportEfforts)
        ? [...m.supportEfforts]
        : [...inf.supportEfforts];
      let def = typeof m === 'object' && m.defaultEffort
        ? String(m.defaultEffort)
        : (effs.includes(inf.defaultEffort) ? inf.defaultEffort : (effs[0] || ''));
      if (/deepseek-reasoner|deepseek-r1|\br1\b|deepseek-v4|deepseek-v3\.2|deepseek-thinking/i.test(mid)) {
        effs = [...new Set(effs.map((x) => (x === 'xhigh' ? 'max' : x)))];
        if (def === 'xhigh') def = 'max';
      }
      if (typeof m === 'string') {
        return { model: m, maxContextSize: '256000', displayName: '', supportEfforts: effs, defaultEffort: def };
      }
      return {
        model: mid,
        maxContextSize: String(m.maxContextSize || '256000'),
        displayName: String(m.displayName || m.name || ''),
        supportEfforts: effs,
        defaultEffort: def,
      };
    });
  }

  function protocolLabel(type) {
    return (PROVIDER_PROTOCOLS.find((x) => x.value === type) || PROVIDER_PROTOCOLS[0]).label;
  }

  function openAddProvider(preset) {
    const p = preset || null;
    providerForm = {
      mode: 'add',
      presetKey: p ? p.key : 'manual',
      id: 'p_' + Math.random().toString(36).slice(2, 8),
      name: p ? p.name : '',
      type: p ? p.type : 'openai',
      baseUrl: p ? p.baseUrl : 'https://api.openai.com/v1',
      apiKey: '',
      showKey: false,
      models: p ? normalizeFormModels(p.models, p.type, p.name) : [emptyModelRow('openai', '')],
      fetching: false,
      testing: false,
      confirmDelete: false,
      banner: null,
    };
    providerView = { kind: 'form' };
    render('providers');
  }

  function openEditProvider(p) {
    providerForm = {
      mode: 'edit',
      presetKey: null,
      id: p.id,
      name: p.name || p.id,
      type: p.type || 'openai',
      baseUrl: p.baseUrl || '',
      apiKey: p.apiKey || '',
      showKey: false,
      models: normalizeFormModels(p.models, p.type, p.name),
      fetching: false,
      testing: false,
      confirmDelete: false,
      banner: null,
    };
    providerView = { kind: 'form' };
    render('providers');
  }

  function renderProviders(box) {
    const srv = S.serverSettings || {};
    const starred = new Set(srv.starredModels || []);
    const customList = [...(srv.customProviders || [])].sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
    const acpModels = S.models.filter((m) => !m.custom);

    if (providerView.kind === 'managed') {
      const head = el('div', 'pp-head');
      const leftTitle = el('div', 'pp-title');
      leftTitle.appendChild(makeBtn('← 返回', 'sval-sm', () => { providerView = { kind: 'list' }; render('providers'); }));
      leftTitle.appendChild(el('span', null, 'Antigravity CLI (ACP 内置内核)'));
      head.appendChild(leftTitle);
      head.appendChild(makeBtn('刷新模型 / 重启内核', 'sval-sm primary', async () => {
        toast('正在重启 Antigravity 内核…');
        const r = await api('/api/agents/restart', { method: 'POST' });
        await loadState();
        toast(r.ok ? `内核已就绪 (${r.models} 个模型)` : ('失败: ' + r.error));
        render('providers');
      }));
      box.appendChild(head);

      const mRows = [
        row('连接状态', S.agyReady ? `已连接 · ${acpModels.length} 个模型可用` : (S.agyError || '未启动'), el('span', 'badge ' + (S.agyReady ? 'ok' : 'warn'), S.agyReady ? '已托管' : '待连接')),
      ];
      if (S.bases.length) {
        const chipsWrap = el('div', 'star-grid');
        for (const b of S.bases) {
          const on = starred.has(b.base);
          const btn = el('button', 'star-chip' + (on ? ' on' : ''));
          btn.type = 'button';
          if (on) btn.appendChild(el('span', 'sc-star', '★'));
          if (window.vendorIconEl) btn.appendChild(window.vendorIconEl(b, 'vendor-ico-sm'));
          btn.appendChild(document.createTextNode(b.name));
          btn.addEventListener('click', () => {
            const nextOn = !starred.has(b.base);
            if (nextOn) starred.add(b.base);
            else starred.delete(b.base);
            btn.classList.toggle('on', nextOn);
            btn.innerHTML = '';
            if (nextOn) btn.appendChild(el('span', 'sc-star', '★'));
            if (window.vendorIconEl) btn.appendChild(window.vendorIconEl(b, 'vendor-ico-sm'));
            btn.appendChild(document.createTextNode(b.name));
            if (S.serverSettings) S.serverSettings.starredModels = [...starred];
            ctx.rebuildModelGroups();
            saveServerSettings({ starredModels: [...starred] }, true).catch(() => {});
          });
          chipsWrap.appendChild(btn);
        }
        const r = el('div', 'set-row col');
        r.appendChild(chipsWrap);
        mRows.push(r);
      }
      box.appendChild(secBlock(null, mRows));
      return;
    }

    if (providerView.kind === 'form' && providerForm) {
      const f = providerForm;
      const cancelForm = () => { providerView = { kind: 'list' }; providerForm = null; render('providers'); };
      const saveForm = async () => {
        const cleanName = f.name.trim();
        const cleanUrl = f.baseUrl.trim().replace(/\/+$/, '');
        const cleanModels = f.models
          .map((m) => ({
            id: m.model.trim(),
            model: m.model.trim(),
            maxContextSize: Number(m.maxContextSize) || 256000,
            displayName: m.displayName.trim(),
            supportEfforts: Array.isArray(m.supportEfforts) ? m.supportEfforts : [],
            defaultEffort: m.defaultEffort || '',
          }))
          .filter((m) => m.model);
        if (!cleanName || !cleanUrl || !cleanModels.length) {
          f.banner = { kind: 'err', text: '请填写名称、Base URL 和至少一个有效的模型 ID' };
          render('providers');
          return;
        }
        const item = {
          id: f.id,
          name: cleanName,
          type: f.type,
          baseUrl: cleanUrl,
          apiKey: f.apiKey.trim(),
          models: cleanModels,
        };
        const next = customList.filter((x) => x.id !== item.id);
        next.push(item);
        await saveServerSettings({ customProviders: next });
        providerView = { kind: 'list' };
        providerForm = null;
        await loadState();
        ctx.refreshQuota?.(true).catch(() => {});
        render('providers');
      };

      const head = el('div', 'pp-head');
      const leftTitle = el('div', 'pp-title');
      leftTitle.appendChild(makeBtn('← 返回列表', 'sval-sm', cancelForm));
      leftTitle.appendChild(el('span', null, f.mode === 'add' ? '添加供应商' : `编辑供应商 · ${f.name || f.id}`));
      head.appendChild(leftTitle);
      const topAct = el('div', 'row-inline');
      topAct.appendChild(makeBtn('取消', 'sval-sm', cancelForm));
      topAct.appendChild(makeBtn('保存', 'sval-sm primary', saveForm));
      head.appendChild(topAct);
      box.appendChild(head);

      if (f.mode === 'add') {
        const presetSec = el('section', 'set-sec');
        presetSec.appendChild(el('h3', 'set-sec-title', '快速预设 / 手动配置'));
        const chips = el('div', 'ap-chips');
        for (const pre of PROVIDER_PRESETS) {
          const ch = el('button', 'ap-chip' + (f.presetKey === pre.key ? ' on' : ''));
          ch.type = 'button';
          if (window.vendorIconEl) ch.appendChild(window.vendorIconEl({ name: pre.name, protocol: pre.type, baseUrl: pre.baseUrl }, 'vendor-ico-sm'));
          ch.appendChild(document.createTextNode(pre.name));
          ch.addEventListener('click', () => {
            f.presetKey = pre.key;
            f.name = pre.name;
            f.type = pre.type;
            f.baseUrl = pre.baseUrl;
            f.models = normalizeFormModels(pre.models, pre.type, pre.name);
            f.banner = null;
            render('providers');
          });
          chips.appendChild(ch);
        }
        const manBtn = el('button', 'ap-chip' + (f.presetKey === 'manual' ? ' on' : ''), '手动配置');
        manBtn.type = 'button';
        manBtn.addEventListener('click', () => {
          f.presetKey = 'manual';
          f.name = '';
          f.type = 'openai';
          f.baseUrl = 'https://api.openai.com/v1';
          f.models = [emptyModelRow('openai', '')];
          f.banner = null;
          render('providers');
        });
        chips.appendChild(manBtn);
        presetSec.appendChild(chips);
        box.appendChild(presetSec);
      }

      const card = el('div', 'set-card pad');

      const topGrid = el('div', 'pf-grid');
      const nameField = el('div', 'pf-field');
      const nameLbl = el('label', 'pf-label'); nameLbl.innerHTML = '名称 <span class="req">*</span>';
      const fName = el('input', 'set-input full');
      fName.value = f.name;
      fName.placeholder = '例如 DeepSeek / OpenRouter';
      fName.autocomplete = 'off';
      fName.name = 'provider-display-name';
      fName.addEventListener('input', () => { f.name = fName.value; });
      nameField.appendChild(nameLbl);
      nameField.appendChild(fName);

      const typeField = el('div', 'pf-field');
      const typeLbl = el('label', 'pf-label'); typeLbl.innerHTML = 'API 协议 <span class="req">*</span>';
      const curProto = PROVIDER_PROTOCOLS.find((o) => o.value === f.type) || PROVIDER_PROTOCOLS[0];
      const fType = makeBtn('', 'sval set-pick-btn', () => {
        openPicker(fType, PROVIDER_PROTOCOLS.map((o) => ({ value: o.value, label: o.label })), f.type, (v) => {
          f.type = v;
          f.banner = null;
          render('providers');
        });
      });
      fType.appendChild(el('span', null, curProto.label));
      fType.appendChild(el('span', null, '▾'));
      typeField.appendChild(typeLbl);
      typeField.appendChild(fType);

      topGrid.appendChild(nameField);
      topGrid.appendChild(typeField);
      card.appendChild(topGrid);

      const eyeSvg = (shown) => shown
        ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a21.77 21.77 0 0 1 5.06-6.94"/><path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-3.17 4.52"/><path d="M1 1l22 22"/></svg>'
        : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';

      const keyField = el('div', 'pf-field');
      const keyLbl = el('label', 'pf-label', 'API Key');
      const keyWrap = el('div', 'pf-key-wrap');
      const fKey = el('input', 'set-input' + (f.showKey ? '' : ' set-input-secret'));
      fKey.type = 'text';
      fKey.value = f.apiKey;
      fKey.placeholder = 'sk-...（修改保存时输入新 Key 替换）';
      fKey.autocomplete = 'off';
      fKey.spellcheck = false;
      fKey.name = 'provider-api-key';
      fKey.setAttribute('data-lpignore', 'true');
      fKey.setAttribute('data-1p-ignore', 'true');
      fKey.addEventListener('input', () => { f.apiKey = fKey.value; });
      const eyeBtn = document.createElement('button');
      eyeBtn.type = 'button';
      eyeBtn.className = 'pf-key-eye';
      eyeBtn.title = f.showKey ? '隐藏 API Key' : '显示 API Key';
      eyeBtn.setAttribute('aria-label', eyeBtn.title);
      eyeBtn.innerHTML = eyeSvg(f.showKey);
      eyeBtn.addEventListener('click', () => {
        f.showKey = !f.showKey;
        fKey.classList.toggle('set-input-secret', !f.showKey);
        eyeBtn.title = f.showKey ? '隐藏 API Key' : '显示 API Key';
        eyeBtn.setAttribute('aria-label', eyeBtn.title);
        eyeBtn.innerHTML = eyeSvg(f.showKey);
      });
      keyWrap.appendChild(fKey);
      keyWrap.appendChild(eyeBtn);
      keyField.appendChild(keyLbl);
      keyField.appendChild(keyWrap);
      card.appendChild(keyField);

      const urlField = el('div', 'pf-field');
      const urlLbl = el('label', 'pf-label'); urlLbl.innerHTML = 'Base URL <span class="req">*</span>';
      const fUrl = el('input', 'set-input full');
      fUrl.value = f.baseUrl;
      fUrl.placeholder = 'https://api.openai.com/v1';
      fUrl.autocomplete = 'off';
      fUrl.addEventListener('input', () => { f.baseUrl = fUrl.value; });
      urlField.appendChild(urlLbl);
      urlField.appendChild(fUrl);
      card.appendChild(urlField);

      // 模型列表 + 获取模型列表按钮
      const modelSec = el('div', 'pf-field');
      const modelHead = el('div', 'set-sec-head');
      const mTitle = el('label', 'pf-label');
      mTitle.innerHTML = `模型列表 <span class="req">*</span> <span class="set-hint">(${f.models.filter((x) => x.model.trim()).length} 个模型)</span>`;
      modelHead.appendChild(mTitle);
      const fetchBtn = makeBtn(f.fetching ? '拉取中…' : '获取模型列表', 'sval-sm', async () => {
        const cleanUrl = f.baseUrl.trim();
        if (!cleanUrl) {
          f.banner = { kind: 'err', text: '请先填写 Base URL' };
          render('providers');
          return;
        }
        f.fetching = true;
        f.banner = null;
        render('providers');
        try {
          const r = await api('/api/providers/models', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal: AbortSignal.timeout ? AbortSignal.timeout(18000) : undefined,
            body: JSON.stringify({ id: f.id, type: f.type, baseUrl: cleanUrl, apiKey: f.apiKey.trim() }),
          });
          const remote = r.models || [];
          if (!remote.length) {
            f.banner = { kind: 'info', text: '该端点未返回任何模型' };
          } else {
            const existingIds = new Set(f.models.map((x) => x.model.trim()).filter(Boolean));
            const added = remote.filter((m) => !existingIds.has(m.id));
            if (!added.length) {
              f.banner = { kind: 'info', text: '远端模型均已存在于列表中，无需更新' };
            } else {
              const kept = f.models.filter((x) => x.model.trim() || x.displayName.trim());
              f.models = [
                ...kept,
                ...added.map((m) => {
                  const inf = inferModelEfforts(m.id, f.type, f.name);
                  return {
                    model: m.id,
                    maxContextSize: String(m.maxContextSize || 256000),
                    displayName: m.name && m.name !== m.id ? m.name : '',
                    supportEfforts: [...inf.supportEfforts],
                    defaultEffort: inf.defaultEffort,
                  };
                }),
              ];
              f.banner = { kind: 'ok', text: `已更新模型列表（新增 ${added.length} 个模型）` };
            }
          }
        } catch (e) {
          f.banner = { kind: 'err', text: (e.name === 'TimeoutError' ? '请求超时，请检查 Base URL 或代理配置' : (e.message || '拉取模型失败')) };
        } finally {
          f.fetching = false;
          if (activeSection === 'providers') render('providers');
        }
      }, f.fetching);
      modelHead.appendChild(fetchBtn);
      modelSec.appendChild(modelHead);

      if (f.banner) {
        modelSec.appendChild(el('div', 'pf-banner ' + (f.banner.kind || 'info'), f.banner.text));
      }

      const pmt = el('div', 'pmt');
      const pmtHead = el('div', 'pmt-grid pmt-head');
      const h1 = document.createElement('span'); h1.innerHTML = '模型 ID <span class="req">*</span>';
      const h2 = document.createElement('span'); h2.innerHTML = '最大上下文 <span class="req">*</span>';
      const h3 = document.createElement('span'); h3.textContent = '显示名称';
      pmtHead.appendChild(h1); pmtHead.appendChild(h2); pmtHead.appendChild(h3); pmtHead.appendChild(document.createElement('span'));
      pmt.appendChild(pmtHead);

      f.models.forEach((rowItem, idx) => {
        const gCard = el('div', 'pmt-item-card');
        const gRow = el('div', 'pmt-grid');
        const cId = el('input', 'set-input');
        cId.value = rowItem.model;
        cId.placeholder = 'model-id';
        cId.addEventListener('input', () => {
          rowItem.model = cId.value;
        });

        const cCtx = el('input', 'set-input');
        cCtx.value = rowItem.maxContextSize;
        cCtx.placeholder = '256000';
        cCtx.inputMode = 'numeric';
        cCtx.addEventListener('input', () => { rowItem.maxContextSize = cCtx.value; });

        const cName = el('input', 'set-input');
        cName.value = rowItem.displayName;
        cName.placeholder = '可选显示名';
        cName.addEventListener('input', () => { rowItem.displayName = cName.value; });

        const delBtn = el('button', 'pmt-del');
        delBtn.type = 'button';
        delBtn.title = '移除模型';
        if (window.kimiIcon) delBtn.appendChild(window.kimiIcon('trash'));
        else delBtn.textContent = '🗑';
        delBtn.disabled = f.models.length <= 1;
        delBtn.addEventListener('click', () => {
          if (f.models.length <= 1) return;
          f.models.splice(idx, 1);
          render('providers');
        });

        gRow.appendChild(cId);
        gRow.appendChild(cCtx);
        gRow.appendChild(cName);
        gRow.appendChild(delBtn);
        gCard.appendChild(gRow);

        // Actual supported thinking effort tiers per model
        const inf = inferModelEfforts(rowItem.model, f.type, f.name);
        if (!Array.isArray(rowItem.supportEfforts)) rowItem.supportEfforts = [...inf.supportEfforts];
        const effRow = el('div', 'pmt-efforts-row');
        const effLbl = el('span', 'pmt-eff-lbl', '支持思考档位：');
        effRow.appendChild(effLbl);

        const effBtns = el('div', 'pmt-eff-chips');
        const paintEffChips = () => {
          effBtns.innerHTML = '';
          const set = new Set(rowItem.supportEfforts || []);
          for (const ec of EFFORT_CHIPS) {
            const on = set.has(ec.value);
            const chip = el('button', 'pmt-eff-chip' + (on ? ' on' : ''), ec.label);
            chip.type = 'button';
            chip.addEventListener('click', () => {
              if (set.has(ec.value)) set.delete(ec.value);
              else set.add(ec.value);
              const order = { off: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };
              rowItem.supportEfforts = [...set].sort((a, b) => (order[a] ?? 9) - (order[b] ?? 9));
              if (!rowItem.supportEfforts.includes(rowItem.defaultEffort)) {
                rowItem.defaultEffort = rowItem.supportEfforts[0] || '';
              }
              paintEffChips();
            });
            effBtns.appendChild(chip);
          }
        };
        paintEffChips();
        effRow.appendChild(effBtns);
        gCard.appendChild(effRow);
        pmt.appendChild(gCard);
      });

      const addRowWrap = el('div', 'row-inline');
      addRowWrap.appendChild(makeBtn('＋ 添加模型', 'sval-sm', () => {
        f.models.push(emptyModelRow(f.type, f.name));
        render('providers');
      }));
      pmt.appendChild(addRowWrap);
      modelSec.appendChild(pmt);
      card.appendChild(modelSec);

      const foot = el('div', 'row-inline end');
      if (f.mode === 'edit' && f.confirmDelete) {
        foot.appendChild(el('span', 'set-hint', `确认删除「${f.name || f.id}」？`));
        foot.appendChild(makeBtn('取消', 'sval-sm', () => { f.confirmDelete = false; render('providers'); }));
        foot.appendChild(makeBtn('确认删除', 'sval-sm danger', async () => {
          await saveServerSettings({ customProviders: customList.filter((x) => x.id !== f.id) });
          providerView = { kind: 'list' };
          providerForm = null;
          await loadState();
          ctx.refreshQuota?.(true).catch(() => {});
          render('providers');
        }));
      } else {
        if (f.mode === 'edit') {
          foot.appendChild(makeBtn('删除供应商', 'sval-sm danger', () => { f.confirmDelete = true; render('providers'); }));
        }
        foot.appendChild(el('span', 'grow'));
        foot.appendChild(makeBtn(f.testing ? '测试中…' : '测试连接', 'sval-sm', async () => {
          const cleanUrl = f.baseUrl.trim();
          if (!cleanUrl) { f.banner = { kind: 'err', text: '请先填写 Base URL' }; render('providers'); return; }
          f.testing = true;
          f.banner = null;
          render('providers');
          try {
            const r = await api('/api/providers/test', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
              body: JSON.stringify({ id: f.id, type: f.type, baseUrl: cleanUrl, apiKey: f.apiKey.trim() }),
            });
            f.banner = { kind: 'ok', text: `连接成功 · 检测到 ${r.count || 0} 个远端模型` };
          } catch (e) {
            f.banner = { kind: 'err', text: '连接失败：' + (e.name === 'TimeoutError' ? '请求超时，请检查 Base URL 或代理配置' : e.message) };
          } finally {
            f.testing = false;
            if (activeSection === 'providers') render('providers');
          }
        }, f.testing));
        foot.appendChild(makeBtn('取消', 'sval-sm', cancelForm));
        foot.appendChild(makeBtn('保存', 'sval-sm primary', saveForm));
      }
      card.appendChild(foot);
      box.appendChild(card);
      return;
    }

    // List view (Kimi Code ProvidersPanel 1:1)
    const head = el('div', 'pp-head');
    head.appendChild(el('h3', 'pp-title', '模型供应商'));
    const addProvBtn = makeBtn('＋ 添加供应商', 'sval-sm primary', () => openAddProvider(null));
    addProvBtn.dataset.searchId = 'row:添加供应商';
    head.appendChild(addProvBtn);
    box.appendChild(head);

    const managedCard = el('div', 'set-card');
    const mRow = el('button', 'pp-row');
    mRow.type = 'button';
    mRow.dataset.searchId = 'provider:managed';
    const mAva = el('span', 'pp-avatar');
    if (window.kimiIcon) mAva.appendChild(window.kimiIcon('vendor-google', 'vendor-ico'));
    else mAva.textContent = 'A';
    mRow.appendChild(mAva);
    const mMeta = el('span', 'pp-meta');
    mMeta.appendChild(el('span', 'pp-id', 'Antigravity CLI'));
    mMeta.appendChild(el('span', 'badge', '内置内核'));
    if (S.agyReady) mMeta.appendChild(el('span', 'badge ok', '已就绪'));
    mRow.appendChild(mMeta);
    mRow.appendChild(el('span', 'pp-count', `${acpModels.length} 个模型`));
    mRow.appendChild(window.kimiIcon ? window.kimiIcon('chevron-right', 'pp-chev') : el('span', 'pp-chev', '›'));
    mRow.addEventListener('click', () => { providerView = { kind: 'managed' }; render('providers'); });
    managedCard.appendChild(mRow);
    const managedSec = el('section', 'set-sec');
    managedSec.dataset.searchId = 'sec:托管供应商';
    managedSec.appendChild(el('h4', 'set-sec-title', '托管供应商'));
    managedSec.appendChild(managedCard);
    box.appendChild(managedSec);

    const customCard = el('div', 'set-card');
    if (!customList.length) {
      customCard.appendChild(row('暂无自定义供应商', '支持 OpenAI / Anthropic / Google Gemini 等协议，添加后可在对话中切换并流式输出'));
    } else {
      for (const p of customList) {
        const rBtn = el('button', 'pp-row');
        rBtn.type = 'button';
        rBtn.dataset.searchId = `provider:${p.id}`;
        const pAva = el('span', 'pp-avatar');
        const vInfo = window.modelVendorInfo ? window.modelVendorInfo({ name: p.name, provider: p.id, baseUrl: p.baseUrl, protocol: p.type }) : null;
        if (vInfo && vInfo.key !== 'other' && window.kimiIcon) {
          pAva.appendChild(window.kimiIcon(vInfo.icon, 'vendor-ico'));
        } else {
          pAva.textContent = String(p.name || p.id).trim().charAt(0).toUpperCase() || '?';
        }
        rBtn.appendChild(pAva);
        const meta = el('span', 'pp-meta');
        meta.appendChild(el('span', 'pp-id', p.name || p.id));
        meta.appendChild(el('span', 'badge', protocolLabel(p.type || 'openai')));
        if (!p.apiKeySet) meta.appendChild(el('span', 'badge warn', '未填 Key'));
        rBtn.appendChild(meta);
        const modelNames = (p.models || []).map((m) => (typeof m === 'string' ? m : (m.displayName || m.model || m.id))).filter(Boolean);
        const countHint = modelNames.length
          ? `${modelNames.slice(0, 2).join('、')}${modelNames.length > 2 ? ` 等 ${modelNames.length} 个模型` : ''}`
          : '0 个模型';
        rBtn.appendChild(el('span', 'pp-count', countHint));
        rBtn.appendChild(window.kimiIcon ? window.kimiIcon('chevron-right', 'pp-chev') : el('span', 'pp-chev', '›'));
        rBtn.addEventListener('click', () => openEditProvider(p));
        customCard.appendChild(rBtn);
      }
    }
    const customSec = el('section', 'set-sec');
    customSec.dataset.searchId = 'sec:自定义供应商';
    customSec.appendChild(el('h4', 'set-sec-title', '自定义供应商'));
    customSec.appendChild(customCard);
    box.appendChild(customSec);
  }

  // ───────────────────────── 6. 浏览器 (browser) ─────────────────────────
  function renderBrowser(box) {
    const br = (S.serverSettings && S.serverSettings.browser) || { panelEnabled: true };
    const mcps = (S.serverSettings && S.serverSettings.mcpServers) || [];
    box.appendChild(secBlock('内置预览与实时画面', [
      row('启用右侧浏览器面板', '允许在工作区右侧预览网页与实时查看操作过程', makeSwitch(br.panelEnabled !== false, async (v) => {
        await saveServerSettings({ browser: { ...br, panelEnabled: v } });
        ctx.syncRightPanelIcon();
        render('browser');
      })),
      row('右侧实时浏览器画面', '自动将模型操控的 Chrome/Edge 画面实时投屏到右侧边栏（支持直接点击交互）', makeSwitch(br.liveStream !== false, async (v) => {
        await saveServerSettings({ browser: { ...br, liveStream: v } });
        browserStatusCache = null;
        render('browser');
      })),
      row('后台静默运行浏览器', '开启后浏览器在后台无头运行，画面仅呈现在右侧边栏；关闭则会弹出独立窗口', makeSwitch(br.headless !== false, async (v) => {
        await saveServerSettings({ browser: { ...br, headless: v } });
        browserStatusCache = null;
        render('browser');
      })),
      row('打开浏览器面板', '立即打开右侧内置浏览器与实时画面标签页', makeBtn('立即打开', 'sval-sm', () => {
        ctx.closeSettings();
        openRightPanel('browser');
      })),
    ]));

    if (!browserStatusCache) {
      api('/api/browser/status').then((st) => {
        browserStatusCache = st;
        if (activeSection === 'browser') render('browser');
      }).catch(() => { browserStatusCache = { detected: [], mcpEnabled: false }; });
    }
    const st = browserStatusCache || { detected: [], mcpEnabled: false };
    const hasDevtoolsMcp = mcps.some((m) => m && /chrome-devtools/i.test(String(m.name || '')) && m.enabled !== false);
    const launchWrap = el('div', 'row-inline');
    if (st.detected?.length) {
      for (const b of st.detected.slice(0, 3)) {
        launchWrap.appendChild(makeBtn('启动 ' + b.name.replace('Microsoft ', '').replace('Google ', ''), 'sval-sm', async () => {
          try {
            await api('/api/browser/launch', {
              method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ browser: b.id, url: location.origin }),
            });
            toast('已唤醒 ' + b.name);
          } catch (e) { toast(e.message); }
        }));
      }
    } else {
      launchWrap.appendChild(el('span', 'set-hint', '未检测到本机独立浏览器可执行文件'));
    }

    box.appendChild(secBlock('智能体浏览器控制（复用 Chrome / Edge / Antigravity）', [
      row(
        '启用 Chrome DevTools 浏览器控制 MCP',
        '让智能体真实打开网页、点击元素、检查控制台与网络请求，并在右侧显示实时画面',
        makeSwitch(hasDevtoolsMcp, async (enable) => {
          const rest = mcps.filter((m) => !/chrome-devtools/i.test(String(m?.name || '')));
          if (enable) {
            rest.push({
              id: 'mcp_chrome_devtools',
              name: 'chrome-devtools',
              command: 'npx',
              args: ['-y', 'chrome-devtools-mcp@latest'],
              enabled: true,
            });
          }
          await saveServerSettings({ mcpServers: rest });
          browserStatusCache = null;
          render('browser');
        }),
      ),
      row('本机已安装浏览器', st.detected?.length ? st.detected.map((d) => d.name).join(' · ') : '扫描中…', launchWrap),
    ]));
  }

  // ───────────────────────── 7. 插件 / MCP 与技能 (plugins — Kimi Code 卡片列表) ─────────────────────────
  function plugBadgeGlyph(name, kind) {
    const ch = String(name || 'P').trim().charAt(0).toUpperCase() || 'P';
    const palette = [
      ['#eef2ff', '#4f46e5'],
      ['#f3e8ff', '#9333ea'],
      ['#ecfeff', '#0891b2'],
      ['#f0fdf4', '#16a34a'],
      ['#fff7ed', '#ea580c'],
    ];
    let h = 0;
    for (let i = 0; i < String(name || '').length; i++) h = (h * 31 + name.charCodeAt(i)) & 0x7fffffff;
    const [bg, fg] = palette[h % palette.length];
    const box = el('div', 'plug-ico');
    box.style.background = bg;
    box.style.color = fg;
    if (kind === 'mcp') {
      box.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v6"/><path d="M8 8h8l1 5a5 5 0 0 1-10 0l1-5z"/><path d="M12 18v4"/></svg>';
    } else {
      box.textContent = ch;
    }
    return box;
  }

  function renderPlugins(box) {
    const srv = S.serverSettings || {};
    const mcps = srv.mcpServers || [];
    const skillCwd = activeWorkspaceCwd() || srv.cwd || '';
    if (skillsCacheCwd !== skillCwd) {
      skillsCache = null;
      skillsCacheCwd = skillCwd;
    }
    if (!skillsCache) {
      api('/api/skills?cwd=' + encodeURIComponent(skillCwd))
        .then((r) => {
          skillsCache = r;
          if (activeSection === 'plugins') render('plugins');
        })
        .catch(() => {
          skillsCache = { skills: [], hiddenCount: 0 };
          if (activeSection === 'plugins') render('plugins');
        });
    }
    const list = (skillsCache && skillsCache.skills) || [];
    const hiddenCount = (skillsCache && skillsCache.hiddenCount) || 0;

    // 顶部 Kimi Code 风格控制栏：切换胶囊 + 搜索框 + 添加入口
    const topBar = el('div', 'plug-toolbar');
    const seg = el('div', 'seg plug-seg');
    [
      { id: 'all', label: '全部插件' },
      { id: 'enabled', label: '已启用' },
    ].forEach((tab) => {
      const b = el('button', pluginTab === tab.id ? 'on' : '', tab.label);
      b.type = 'button';
      b.addEventListener('click', () => { pluginTab = tab.id; render('plugins'); });
      seg.appendChild(b);
    });
    topBar.appendChild(seg);

    const rightBar = el('div', 'plug-toolbar-r');
    const searchWrap = el('div', 'plug-search-wrap');
    searchWrap.innerHTML = '<svg class="plug-search-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
    const sInp = el('input', 'set-input plug-search-inp');
    sInp.placeholder = '搜索插件…';
    sInp.value = pluginQuery;
    sInp.dataset.plugSearch = '1';
    sInp.addEventListener('input', () => {
      const pos = sInp.selectionStart;
      pluginQuery = sInp.value;
      render('plugins');
      const nextInp = box.querySelector('input[data-plug-search="1"]');
      if (nextInp) {
        nextInp.focus();
        try { nextInp.setSelectionRange(pos, pos); } catch {}
      }
    });
    searchWrap.appendChild(sInp);
    rightBar.appendChild(searchWrap);

    if (hiddenCount > 0) {
      rightBar.appendChild(makeBtn(`恢复已移除 (${hiddenCount})`, 'sval-sm', async () => {
        const r = await api('/api/skills/restore', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: skillCwd }),
        });
        skillsCache = r;
        toast('已恢复移除的技能');
        render('plugins');
      }));
    }
    rightBar.appendChild(makeBtn('＋ 添加 MCP 服务', 'sval-sm', () => {
      mcpDraft = { id: 'mcp_' + Math.random().toString(36).slice(2, 8), name: '', command: 'npx', args: '', enabled: true };
      render('plugins');
    }));
    topBar.appendChild(rightBar);
    box.appendChild(topBar);

    if (mcpDraft) {
      const form = el('div', 'set-card pad');
      const fName = el('input', 'set-input full'); fName.placeholder = 'MCP 服务名称（如 filesystem）'; fName.value = mcpDraft.name || '';
      const fCmd = el('input', 'set-input full'); fCmd.placeholder = '启动命令（如 npx 或 node）'; fCmd.value = mcpDraft.command || '';
      const fArgs = el('input', 'set-input full'); fArgs.placeholder = '命令参数（空格分隔，如 -y @modelcontextprotocol/server-filesystem .）'; fArgs.value = Array.isArray(mcpDraft.args) ? mcpDraft.args.join(' ') : (mcpDraft.args || '');
      form.appendChild(fName);
      form.appendChild(fCmd);
      form.appendChild(fArgs);
      const act = el('div', 'row-inline end');
      act.appendChild(makeBtn('取消', 'sval-sm', () => { mcpDraft = null; render('plugins'); }));
      act.appendChild(makeBtn('保存', 'sval-sm primary', async () => {
        if (!fName.value.trim() || !fCmd.value.trim()) { toast('请填写名称和命令'); return; }
        const item = {
          id: mcpDraft.id,
          name: fName.value.trim(),
          command: fCmd.value.trim(),
          args: fArgs.value.trim().split(/\s+/).filter(Boolean),
          enabled: mcpDraft.enabled !== false,
        };
        const next = mcps.filter((x) => x.id !== item.id);
        next.push(item);
        await saveServerSettings({ mcpServers: next });
        mcpDraft = null;
        render('plugins');
      }));
      form.appendChild(act);
      box.appendChild(form);
    }

    const q = pluginQuery.trim().toLowerCase();
    const entries = [
      ...mcps.map((m) => ({
        kind: 'mcp',
        id: m.id,
        name: m.name,
        tag: 'MCP',
        desc: `${m.command} ${(m.args || []).join(' ')}`.trim(),
        enabled: m.enabled !== false,
        raw: m,
      })),
      ...list.map((sk) => ({
        kind: 'skill',
        id: sk.name,
        name: sk.name,
        tag: sk.version ? String(sk.version) : 'Skill',
        desc: sk.description || sk.path || '',
        enabled: sk.enabled !== false,
        raw: sk,
      })),
    ].filter((it) => {
      if (pluginTab === 'enabled' && !it.enabled) return false;
      if (q && !(it.name.toLowerCase().includes(q) || it.desc.toLowerCase().includes(q))) return false;
      return true;
    });

    const card = el('div', 'set-card plug-list');
    if (!skillsCache && !mcps.length) {
      card.appendChild(row('扫描 MCP 与技能中…'));
    } else if (!entries.length) {
      card.appendChild(row('暂无匹配项目', q ? '请更换关键词重试' : '可点击右上角添加 MCP 服务'));
    } else {
      for (const it of entries) {
        const itemRow = el('div', 'plug-row');
        itemRow.dataset.searchId = `plugin:${it.kind}:${it.id}`;
        itemRow.appendChild(plugBadgeGlyph(it.name, it.kind));

        const mid = el('div', 'plug-meta');
        const topLine = el('div', 'plug-top');
        topLine.appendChild(el('span', 'plug-name', it.name));
        if (it.tag) topLine.appendChild(el('span', 'plug-ver', it.tag));
        mid.appendChild(topLine);
        if (it.desc) mid.appendChild(el('div', 'plug-desc', it.desc));
        itemRow.appendChild(mid);

        const acts = el('div', 'plug-acts');

        acts.appendChild(makeSwitch(it.enabled, async (next) => {
          if (it.kind === 'mcp') {
            const nextList = mcps.map((x) => (x.id === it.id ? { ...x, enabled: next } : x));
            await saveServerSettings({ mcpServers: nextList });
            render('plugins');
          } else {
            it.raw.enabled = next;
            render('plugins');
            try {
              await api('/api/skills/toggle', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ name: it.name, enabled: next }),
              });
            } catch (e) { toast(e.message); }
          }
        }));

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'plug-more-btn';
        delBtn.title = '删除插件';
        delBtn.setAttribute('aria-label', `删除 ${it.name}`);
        delBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';
        delBtn.addEventListener('click', async () => {
          if (it.kind === 'mcp') {
            await saveServerSettings({ mcpServers: mcps.filter((x) => x.id !== it.id) });
            render('plugins');
          } else {
            try {
              const r = await api('/api/skills/delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ name: it.name, cwd: skillCwd }),
              });
              skillsCache = r;
              toast(r.deleted ? `已删除技能「${it.name}」` : `已隐藏技能「${it.name}」`);
              render('plugins');
            } catch (e) { toast('删除失败：' + e.message); }
          }
        });
        acts.appendChild(delBtn);

        itemRow.appendChild(acts);
        card.appendChild(itemRow);
      }
    }
    box.appendChild(card);
  }

  // ───────────────────────── 8. 快捷键与 Prompt 模板 (shortcuts) ─────────────────────────
  function renderShortcuts(box) {
    const shortcuts = shortcutsRef();
    const scRows = SHORTCUT_META.map((meta) => {
      const cur = shortcuts[meta.id] || '';
      const isRec = recordingActionId === meta.id;
      const right = el('div', 'row-inline');
      const recBtn = makeBtn(isRec ? '请按下组合键…' : (cur || '未分配'), 'sval-sm' + (isRec ? ' primary' : ''), () => {
        recordingActionId = isRec ? null : meta.id;
        render('shortcuts');
      });
      right.appendChild(recBtn);
      if (cur) {
        right.appendChild(makeBtn('清除', 'sval-sm', () => {
          shortcuts[meta.id] = '';
          saveShortcuts();
          render('shortcuts');
        }));
      }
      if (cur !== meta.def) {
        right.appendChild(makeBtn('重置', 'sval-sm', () => {
          shortcuts[meta.id] = meta.def;
          saveShortcuts();
          render('shortcuts');
        }));
      }
      return row(meta.label, meta.desc, right, `shortcut:${meta.id}`);
    });

    const digitJumpBadge = el('span', 'sval-sm', '双击 1–9');
    digitJumpBadge.style.cursor = 'default';
    digitJumpBadge.style.opacity = '0.82';
    scRows.push(row('直达第 1–9 个置顶会话', '非输入态连续按两次对应数字键（如连按两下 1），快速切到对应置顶会话', digitJumpBadge, 'shortcut:doubleDigitPinned'));

    const scSec = secBlock('全局快捷键', scRows, 'sec:全局快捷键');
    scSec.querySelector('.set-sec-title').appendChild(makeBtn('全部恢复默认', 'sval-sm', () => {
      resetShortcuts();
      recordingActionId = null;
      render('shortcuts');
    }));
    box.appendChild(scSec);

    // 快捷 Prompt 模板管理
    const pmList = pmItemsRef();
    const pmSec = el('section', 'set-sec');
    pmSec.dataset.searchId = 'sec:快捷提示词模板';
    const pmHdr = el('div', 'set-sec-head');
    pmHdr.appendChild(el('h3', 'set-sec-title', '快捷提示词模板'));
    pmHdr.appendChild(makeBtn('＋ 新增模板', 'sval-sm', () => {
      promptDraft = { idx: -1, title: '', hk: '', body: '' };
      recordingPromptHk = false;
      render('shortcuts');
    }));
    pmSec.appendChild(pmHdr);

    if (promptDraft) {
      const form = el('div', 'set-card pad');
      const fTitle = el('input', 'set-input full');
      fTitle.placeholder = '模板标题（如：代码审查）';
      fTitle.value = promptDraft.title || '';
      fTitle.addEventListener('input', () => { promptDraft.title = fTitle.value; });

      const hkRow = el('div', 'row-inline');
      const recHkBtn = makeBtn(
        recordingPromptHk ? '请按下组合键…' : (promptDraft.hk ? `快捷键：${promptDraft.hk}` : '点击录制快捷键'),
        'sval-sm' + (recordingPromptHk ? ' primary' : ''),
        () => {
          recordingActionId = null;
          recordingPromptHk = !recordingPromptHk;
          render('shortcuts');
        },
      );
      hkRow.appendChild(recHkBtn);
      if (promptDraft.hk) {
        hkRow.appendChild(makeBtn('清除快捷键', 'sval-sm', () => {
          promptDraft.hk = '';
          recordingPromptHk = false;
          render('shortcuts');
        }));
      }

      const fBody = el('textarea', 'set-textarea');
      fBody.rows = 3;
      fBody.placeholder = '提示词正文';
      fBody.value = promptDraft.body || '';
      fBody.addEventListener('input', () => { promptDraft.body = fBody.value; });

      form.appendChild(fTitle);
      form.appendChild(hkRow);
      form.appendChild(fBody);
      const act = el('div', 'row-inline end');
      act.appendChild(makeBtn('取消', 'sval-sm', () => {
        promptDraft = null;
        recordingPromptHk = false;
        render('shortcuts');
      }));
      act.appendChild(makeBtn('保存', 'sval-sm primary', () => {
        if (!fTitle.value.trim() || !fBody.value.trim()) { toast('请填写标题和正文'); return; }
        const item = { title: fTitle.value.trim(), hk: String(promptDraft.hk || '').trim(), body: fBody.value.trim() };
        if (promptDraft.idx >= 0) pmList[promptDraft.idx] = item;
        else pmList.push(item);
        savePm();
        promptDraft = null;
        recordingPromptHk = false;
        render('shortcuts');
      }));
      form.appendChild(act);
      pmSec.appendChild(form);
    }

    const pmCard = el('div', 'set-card');
    if (!pmList.length) {
      pmCard.appendChild(row('暂无快捷提示词', '点击右上角「＋ 新增模板」添加后可绑定快捷键或一键插入'));
    } else {
      pmList.forEach((it, idx) => {
        const right = el('div', 'row-inline');
        if (it.hk) right.appendChild(el('span', 'badge', it.hk));
        if (typeof insertText === 'function') {
          right.appendChild(makeBtn('插入', 'sval-sm primary', () => {
            insertText(it.body || '');
            if (typeof closeSettings === 'function') closeSettings();
            $('input')?.focus();
          }));
        }
        right.appendChild(makeBtn('编辑', 'sval-sm', () => {
          promptDraft = { idx, ...it };
          recordingPromptHk = false;
          render('shortcuts');
        }));
        right.appendChild(makeBtn('删除', 'sval-sm danger', () => {
          pmList.splice(idx, 1);
          savePm();
          render('shortcuts');
        }));
        pmCard.appendChild(row(it.title, String(it.body || '').slice(0, 60), right, `prompt:${idx}`));
      });
    }
    pmSec.appendChild(pmCard);
    box.appendChild(pmSec);
  }

  // ───────────────────────── 9. 关于与诊断 (advanced) ─────────────────────────
  function renderAdvanced(box) {
    const srv = S.serverSettings || {};
    const h = S.health || {};

    box.appendChild(secBlock('版本与服务', [
      row('应用版本', 'Freedom Antigravity', el('span', 'set-hint', `v${h.appVersion || '-'}`)),
      row('运行环境', `Node ${h.node || '-'} · ACP SDK ${h.sdk || '-'}`, el('span', 'set-hint', `PID ${h.pid || '-'}`)),
      row('服务地址', location.origin, makeBtn('复制地址', 'sval-sm', async () => {
        try { await navigator.clipboard.writeText(location.origin); toast('已复制'); } catch { /* ignore */ }
      })),
    ]));

    box.appendChild(secBlock('电源与诊断', [
      row('调试模式', '记录 HTTP / SSE / ACP 事件供排查日志导出使用', makeSwitch(Boolean(srv.debugMode), async (v) => {
        await saveServerSettings({ debugMode: v }, true);
        render('advanced');
      })),
      row('故障排查日志', '下载本机网关日志与实时调试缓冲区', makeBtn('导出日志', 'sval-sm', () => {
        window.open('/api/logs/export', '_blank');
      })),
    ]));
  }

  // ───────────────────────── 11. 已归档的会话 (archived) ─────────────────────────
  async function loadArchived(force) {
    if (archivedCache && !force) return;
    const r = await api('/api/sessions?archived=1');
    archivedCache = (r.data || []).filter((s) => s.archived);
  }

  function renderArchived(box) {
    if (!archivedCache) {
      box.appendChild(el('div', 'uload', '加载已归档会话中…'));
      loadArchived(true).then(() => { if (activeSection === 'archived') render('archived'); }).catch(() => { archivedCache = []; });
      return;
    }

    const header = el('div', 'arch-head');
    header.dataset.searchId = 'sec:已归档的会话';
    header.appendChild(el('div', 'set-hint', '查看已归档会话，确认所属项目、会话名称与归档时间，并可随时恢复或彻底删除。'));
    box.appendChild(header);

    const bar = el('div', 'arch-bar');
    const search = el('input', 'set-input');
    search.placeholder = '搜索已归档会话';
    search.value = archivedQuery;
    search.addEventListener('input', () => { archivedQuery = search.value; render('archived'); });
    bar.appendChild(search);

    const workspaces = ['all', ...new Set(archivedCache.map((s) => s.cwd))];
    const wsBtn = makeBtn(archivedWorkspace === 'all' ? '所有项目' : archivedWorkspace, 'sval-sm', () => {
      openPicker(wsBtn, workspaces.map((w) => ({ value: w, label: w === 'all' ? '所有项目' : w })), archivedWorkspace, (v) => {
        archivedWorkspace = v;
        render('archived');
      });
    });
    bar.appendChild(wsBtn);

    const sortOpts = [
      { value: 'archived-desc', label: '归档时间' },
      { value: 'created-desc', label: '创建时间' },
      { value: 'name-asc', label: '按字母顺序' },
    ];
    const sortBtn = makeBtn((sortOpts.find((x) => x.value === archivedSort) || sortOpts[0]).label, 'sval-sm', () => {
      openPicker(sortBtn, sortOpts, archivedSort, (v) => {
        archivedSort = v;
        render('archived');
      });
    });
    bar.appendChild(sortBtn);
    box.appendChild(bar);

    const q = archivedQuery.trim().toLowerCase();
    let list = archivedCache.filter((s) => {
      if (archivedWorkspace !== 'all' && s.cwd !== archivedWorkspace) return false;
      if (q && !String(s.title || '').toLowerCase().includes(q)) return false;
      return true;
    });
    list.sort((a, b) => {
      if (archivedSort === 'created-desc') return (b.createdAt || 0) - (a.createdAt || 0);
      if (archivedSort === 'name-asc') return String(a.title || '').localeCompare(String(b.title || ''), 'zh');
      return String(b.archivedAt || '').localeCompare(String(a.archivedAt || ''));
    });

    if (!list.length) {
      box.appendChild(secBlock(null, [row(archivedCache.length ? '没有匹配的已归档会话' : '还没有归档的会话')]));
      return;
    }

    const groups = new Map();
    for (const s of list) {
      if (!groups.has(s.cwd)) groups.set(s.cwd, []);
      groups.get(s.cwd).push(s);
    }

    for (const [cwd, items] of groups) {
      const cardRows = items.map((s) => {
        const right = el('div', 'row-inline');
        right.appendChild(makeBtn('恢复', 'sval-sm', async () => {
          await api('/api/session/' + s.id + '/archive', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ archived: false }),
          });
          archivedCache = archivedCache.filter((x) => x.id !== s.id);
          await refreshSessions();
          render('archived');
        }));
        right.appendChild(makeBtn('删除', 'sval-sm danger', async () => {
          await api('/api/session/' + s.id, { method: 'DELETE' });
          archivedCache = archivedCache.filter((x) => x.id !== s.id);
          if (S.sid === s.id) resetSessionView();
          await refreshSessions();
          render('archived');
        }));
        const when = s.archivedAt ? String(s.archivedAt).replace('T', ' ').slice(0, 16) : '';
        return row(s.title || '新会话', when ? `归档于 ${when}` : '', right);
      });
      box.appendChild(secBlock(`${cwd} · ${items.length} 个会话`, cardRows));
    }
  }

  // ───────────────────────── 设置全局搜索 (索引 + 直达定位) ─────────────────────────
  const STATIC_SEARCH_GROUPS = [
    {
      tabId: 'general',
      tabKeywords: 'general 外观 主题 字体 通知 工作区 输入框 折叠 翻译 音效 吉祥物',
      sections: [
        {
          title: '主体',
          keywords: '外观 主题 画布 吉祥物 输入框 标签页',
          items: [
            { title: '明暗外观', desc: '选择应用的明暗外观', keywords: '主题 浅色 深色 暗黑 夜间 五彩斑斓的白 五彩斑斓的黑 theme light dark' },
            { title: '动态主体', desc: '选择画布中显示的动态主体', keywords: '关闭 大海 微城 星穹 梵高 重构 动态背景 画布' },
            { title: '侧边栏自动隐藏', desc: '开启后左侧栏默认收起，鼠标贴近左边缘时呼出；关闭后左侧栏常驻显示', keywords: '侧边栏 隐藏 常驻 展开 自动隐藏 sidebar' },
            { title: '左上角吉祥物', desc: '显示或隐藏左侧栏左上角吉祥物（DeepSeek 酱）', keywords: 'DeepSeek 图标 隐藏' },
            { title: '输入框吉祥物', desc: '显示或隐藏输入框右上方吉祥物（Gemini 酱，点击可隐藏/恢复输入框）', keywords: 'Gemini 图标 隐藏' },
            { title: '输入框悬浮', desc: '开启时输入框悬浮在对话上方；关闭后对话内容仅显示到输入框上方，不再向下延伸', keywords: '底部 悬浮' },
            { title: '输入框上方信息栏', desc: '选择输入框上方状态条需要展示的字段', keywords: '信息栏 状态条 字段 执行进度 轮次 首字耗时 TTFT 生成速度 子代理 实时额度' },
            { title: '空白侧边区滚轮切置顶会话', desc: '鼠标悬停在正文左右两侧空白区域时，上下滚轮阻尼切换置顶会话', keywords: '滚轮 切换 置顶' },
            { title: '标签页标题', desc: '点击开启或关闭 · 切换顺序', keywords: '项目 会话标题 浏览器标签 title' },
          ],
        },
        {
          title: '字体与字型',
          keywords: '字体 字号 排印 翻译',
          items: [
            { title: '字体大小', desc: '调整界面和消息文字大小', keywords: '小 标准 大 特大 字号 缩放 font scale' },
            { title: '界面字体', desc: '对话内容以外的界面文字', keywords: 'UI 字体 预览 uiFont' },
            { title: '对话字体', desc: '对话中消息的正文文字', keywords: '消息 字体 预览 chatFont' },
            { title: '代码字体', desc: '代码块、差异对比和文件预览', keywords: '等宽 字体 预览 codeFont' },
            { title: '思考翻译', desc: '将英文思考翻成中文，可随时查看原文；翻译模型可在下方自由切换', keywords: '英文思考 中文 翻译' },
            { title: '翻译模型', desc: '混元 HY 翻译更自然，Argos 更轻量；两者都在本机离线运行，按需要自由选择', keywords: '混元 HY Argos 离线翻译' },
          ],
        },
        {
          title: '通知',
          keywords: '桌面通知 提示音 音效',
          items: [
            { title: '系统通知', desc: '回合完成、待回答或待审批（切出标签页）时发送桌面通知，可点右侧「测试通知」验证', keywords: '桌面通知 权限 测试通知' },
            { title: '通知提示音', desc: '系统通知随附提示音', keywords: '试听 声音 铃声' },
            { title: '操作反馈音效', desc: '点击按钮、切换开关、触发快捷键与发送消息时播放轻短反馈音效', keywords: '点击 音效 声音' },
          ],
        },
        {
          title: '工作区与输入框',
          keywords: '授权 续跑 计划模式 工作目录 发送 粘贴 插入',
          items: [
            { title: '自动完成工具授权', desc: '执行读写文件、命令等工具调用时自动放行，无需手动确认', keywords: '自动批准 权限 工具' },
            { title: '服务重启自动续跑', desc: '服务重启或意外中断后，自动恢复未完成任务的上下文并继续执行（每次中断最多自动续跑一轮）', keywords: '续跑 恢复 中断' },
            { title: '说人话与安全克制约定', desc: '要求回复少用术语黑话，且仅对公网无鉴权 / 明文凭据 / 命令注入做单句安全提示', keywords: '协作 约定 安全' },
            { title: '默认计划模式', desc: '新会话自动以计划模式启动', keywords: 'plan 模式' },
            { title: '默认工作目录', desc: '新建会话与文件树默认根目录', keywords: 'cwd 路径 文件夹 工作区' },
            { title: '发送快捷键', desc: '控制 Enter 是否直接发送消息', keywords: 'Enter Ctrl+Enter 换行' },
            { title: '粘贴图片时自动提及', desc: '在输入框中粘贴图片时自动添加 @image 标记', keywords: '图片 @image 剪贴板' },
            { title: '任务进行时发送立刻插入', desc: '开启后，任务运行中发送消息将直接打断当前轮并立即发送；关闭时将加入待发送队列', keywords: '打断 插队 队列 steer' },
          ],
        },
        {
          title: '消息折叠',
          keywords: '折叠 收起 汇总 标题',
          items: [
            { title: '思考与汇报自动折叠', desc: '回合结束时自动收起思考过程、工具汇总和阶段性汇报', keywords: '折叠 思考 汇报' },
            { title: '消息自动折叠', desc: '回合结束时自动折叠思考与工具细节，突出总结', keywords: '折叠 总结' },
            { title: '工具调用汇总', desc: '连续多次工具调用自动折叠为一行摘要', keywords: '工具 摘要 折叠' },
            { title: '自动生成标题', desc: '首个回合结束后自动命名会话', keywords: '会话标题 命名' },
          ],
        },
      ],
    },
    {
      tabId: 'account',
      tabKeywords: 'account 头像 昵称 token 用量 额度 登录 退出 google gitee',
      sections: [
        {
          title: '账户信息',
          targetId: 'sec:账户信息',
          keywords: '头像 昵称 名称 个人资料',
          items: [
            { title: '账户头像与昵称', desc: '点击更换自定义头像或编辑账户名称', targetId: 'row:账户头像与昵称', keywords: '头像 名字 昵称' },
          ],
        },
        {
          title: '每日 Token 用量',
          targetId: 'sec:每日 Token 用量',
          keywords: 'token 统计 日历 消耗',
          items: [],
        },
        {
          title: '套餐额度',
          targetId: 'sec:套餐额度',
          keywords: '额度 quota 套餐 kimi antigravity 刷新',
          items: [],
        },
        {
          title: 'Gitee 仓库令牌（按需技能）',
          targetId: 'sec:Gitee 仓库令牌（按需技能）',
          keywords: 'gitee token 私人令牌 码云 仓库',
          items: [
            { title: '私人令牌', desc: '在 Gitee「个人设置 -> 私人令牌」生成后填在此处', targetId: 'row:gitee:私人令牌', keywords: 'gitee private token 密钥' },
          ],
        },
      ],
    },
    {
      tabId: 'agent',
      tabKeywords: 'agent 智能体 会话 模型 思考强度 权限 压缩 子代理',
      sections: [
        {
          title: 'Agent 默认值',
          keywords: '默认值 模型 权限 压缩',
          items: [
            { title: '默认模型', desc: '新会话会优先使用这个模型，悬停模型可在右侧切换思考强度', keywords: 'model 思考强度 thinking' },
            { title: '子代理默认模型', desc: '派发前/后台子代理时优先使用此模型，悬停模型可在右侧切换思考强度', keywords: 'subagent 子代理 模型' },
            { title: '默认权限', desc: '只影响之后新建的会话', keywords: 'permission mode 权限' },
            { title: '跨会话上下文读取', desc: '允许引用历史会话 ID 并自动读取其他会话内容，默认开启', keywords: '跨会话 session read_session 历史引用 开关' },
          ],
        },
      ],
    },
    {
      tabId: 'providers',
      tabKeywords: 'provider 模型供应商 api key baseurl openai anthropic gemini deepseek kimi',
      sections: [
        {
          title: '托管供应商',
          targetId: 'sec:托管供应商',
          keywords: 'antigravity acp 内核',
          items: [
            { title: 'Antigravity CLI', desc: 'ACP 内置内核，管理星标模型与内核重启', targetId: 'provider:managed', keywords: '内置内核 星标 重启 模型' },
          ],
        },
        {
          title: '自定义供应商',
          targetId: 'sec:自定义供应商',
          keywords: '自定义 api key baseurl',
          items: [
            { title: '添加供应商', desc: '新增 OpenAI / Anthropic / Google Gemini 等协议的自定义供应商', targetId: 'row:添加供应商', keywords: '新增 配置 preset 预设' },
          ],
        },
      ],
    },
    {
      tabId: 'browser',
      tabKeywords: 'browser 浏览器 预览 实时画面 chrome edge devtools mcp',
      sections: [
        {
          title: '内置预览与实时画面',
          keywords: '右侧 预览 投屏 无头',
          items: [
            { title: '启用右侧浏览器面板', desc: '允许在工作区右侧预览网页与实时查看操作过程', keywords: '右侧面板 浏览器' },
            { title: '右侧实时浏览器画面', desc: '自动将模型操控的 Chrome/Edge 画面实时投屏到右侧边栏（支持直接点击交互）', keywords: '实时画面 投屏' },
            { title: '后台静默运行浏览器', desc: '开启后浏览器在后台无头运行，画面仅呈现在右侧边栏；关闭则会弹出独立窗口', keywords: 'headless 无头 后台' },
            { title: '打开浏览器面板', desc: '立即打开右侧内置浏览器与实时画面标签页', keywords: '立即打开' },
          ],
        },
        {
          title: '智能体浏览器控制（复用 Chrome / Edge / Antigravity）',
          keywords: 'devtools mcp chrome edge',
          items: [
            { title: '启用 Chrome DevTools 浏览器控制 MCP', desc: '让智能体真实打开网页、点击元素、检查控制台与网络请求，并在右侧显示实时画面', keywords: 'chrome devtools mcp 自动化' },
            { title: '本机已安装浏览器', desc: '检测并唤醒本机 Chrome / Edge 等浏览器', keywords: '启动 扫描 浏览器' },
          ],
        },
      ],
    },
    {
      tabId: 'plugins',
      tabKeywords: 'plugins 插件 mcp 技能 skill 扩展 工具',
      sections: [
        {
          title: '插件与技能管理',
          targetId: 'sec:插件管理',
          keywords: '全部插件 已启用 搜索插件 添加 MCP 服务',
          resetPluginFilter: true,
          items: [],
        },
      ],
    },
    {
      tabId: 'shortcuts',
      tabKeywords: 'shortcuts 快捷键 热键 hotkey 提示词 模板 prompt',
      sections: [
        {
          title: '全局快捷键',
          targetId: 'sec:全局快捷键',
          keywords: '组合键 键盘 恢复默认',
          items: [],
        },
        {
          title: '快捷提示词模板',
          targetId: 'sec:快捷提示词模板',
          keywords: 'prompt 模板 新增 插入',
          items: [],
        },
      ],
    },
    {
      tabId: 'advanced',
      tabKeywords: 'advanced about 关于 版本 运行环境 服务地址 调试 日志 导出',
      sections: [
        {
          title: '版本与服务',
          keywords: '版本 node sdk pid 服务地址',
          items: [
            { title: '应用版本', desc: '查看当前 Freedom Antigravity 版本号', keywords: 'version' },
            { title: '运行环境', desc: '查看 Node 与 ACP SDK 版本及进程 PID', keywords: 'node sdk pid' },
            { title: '服务地址', desc: '查看并复制当前本机服务地址', keywords: 'url origin 复制地址' },
          ],
        },
        {
          title: '电源与诊断',
          keywords: '调试 诊断 日志',
          items: [
            { title: '调试模式', desc: '记录 HTTP / SSE / ACP 事件供排查日志导出使用', keywords: 'debug 日志' },
            { title: '故障排查日志', desc: '下载本机网关日志与实时调试缓冲区', keywords: '导出日志 export log' },
          ],
        },
      ],
    },
    {
      tabId: 'archived',
      tabKeywords: 'archived 已归档的会话 归档 恢复 删除 历史',
      sections: [],
    },
  ];

  function buildSearchEntries() {
    const entries = [];
    const srv = S.serverSettings || {};

    for (const secMeta of SECTIONS) {
      const tLabel = tabLabel(secMeta);
      const groupDef = STATIC_SEARCH_GROUPS.find((g) => g.tabId === secMeta.id);
      entries.push({
        kind: 'tab',
        tabId: secMeta.id,
        tabTitle: tLabel,
        groupTitle: '',
        title: tLabel,
        desc: `前往「${tLabel}」设置分类`,
        keywords: (groupDef && groupDef.tabKeywords) || '',
        targetId: secMeta.id === 'archived' ? 'sec:已归档的会话' : null,
      });

      if (groupDef) {
        for (const sg of groupDef.sections) {
          entries.push({
            kind: 'section',
            tabId: secMeta.id,
            tabTitle: tLabel,
            groupTitle: sg.title,
            title: sg.title,
            desc: `${tLabel} · 设置分组`,
            keywords: sg.keywords || '',
            targetId: sg.targetId || `sec:${sg.title}`,
            resetPluginFilter: Boolean(sg.resetPluginFilter),
          });
          for (const it of sg.items) {
            entries.push({
              kind: 'item',
              tabId: secMeta.id,
              tabTitle: tLabel,
              groupTitle: sg.title,
              title: it.title,
              desc: it.desc || '',
              keywords: it.keywords || '',
              targetId: it.targetId || `row:${it.title}`,
              resetPluginFilter: Boolean(sg.resetPluginFilter),
            });
          }
        }
      }
    }

    // 字体二级页面里的具体字型选项
    for (const key of ['uiFont', 'chatFont', 'codeFont']) {
      const fMeta = FONT_PAGE_META[key];
      const choices = FONT_CHOICES[fMeta.group] || [];
      for (const ch of choices) {
        entries.push({
          kind: 'item',
          tabId: 'general',
          tabTitle: tabLabel(SECTIONS[0]),
          groupTitle: `字体与字型 · ${fMeta.title}`,
          title: ch.label,
          desc: `${fMeta.title}选项 · ${ch.desc}`,
          keywords: `${ch.value} ${fMeta.title} 字体`,
          targetId: `font:${key}:${ch.value}`,
          fontPage: key,
        });
      }
    }

    // 账户动态状态项（Google 登录授权 / 退出登录）
    const acc = srv.account || {};
    const loggedOut = Boolean(acc.loggedOut);
    const pendingLogin = ctx.getPendingCliLogin?.();
    const accTabTitle = tabLabel(SECTIONS.find((s) => s.id === 'account'));
    if (loggedOut || pendingLogin) {
      entries.push({
        kind: 'section',
        tabId: 'account',
        tabTitle: accTabTitle,
        groupTitle: 'Google 账号授权',
        title: 'Google 账号授权',
        desc: `${accTabTitle} · 设置分组`,
        keywords: 'google 登录 授权码',
        targetId: 'sec:Google 账号授权',
      });
      entries.push({
        kind: 'item',
        tabId: 'account',
        tabTitle: accTabTitle,
        groupTitle: 'Google 账号授权',
        title: '1. 在浏览器中授权',
        desc: '点击后完成 Google 登录，获取授权码',
        keywords: 'google 授权 登录',
        targetId: 'row:1. 在浏览器中授权',
      });
    }
    entries.push({
      kind: 'item',
      tabId: 'account',
      tabTitle: accTabTitle,
      groupTitle: '工作台访问安全',
      title: '设置 / 修改访问口令',
      desc: '启用或修改工作台访问口令及立即锁定退出',
      keywords: '鉴权 登录 口令 密码 锁定 退出 安全',
      targetId: 'sec:工作台访问安全',
    });
    entries.push({
      kind: 'section',
      tabId: 'account',
      tabTitle: accTabTitle,
      groupTitle: loggedOut ? '账号登录' : '账号退出',
      title: loggedOut ? '账号登录' : '账号退出',
      desc: `${accTabTitle} · 设置分组`,
      keywords: '反重力账号 登录 退出 切换账号',
      targetId: loggedOut ? 'sec:账号登录' : 'sec:账号退出',
    });
    entries.push({
      kind: 'item',
      tabId: 'account',
      tabTitle: accTabTitle,
      groupTitle: loggedOut ? '账号登录' : '账号退出',
      title: loggedOut ? '当前未登录反重力账号' : '退出反重力 CLI 账号',
      desc: loggedOut ? '登录反重力账号' : '退出当前反重力 CLI 登录会话，清空当前激活账号',
      keywords: 'logout login 反重力账号',
      targetId: loggedOut ? 'row:当前未登录反重力账号' : 'row:退出反重力 CLI 账号',
    });

    // 动态自定义供应商
    const provTabTitle = tabLabel(SECTIONS.find((s) => s.id === 'providers'));
    const customList = srv.customProviders || [];
    for (const p of customList) {
      const pName = p.name || p.id;
      const modelNames = (p.models || []).map((m) => (typeof m === 'string' ? m : (m.displayName || m.model || m.id))).filter(Boolean);
      entries.push({
        kind: 'item',
        tabId: 'providers',
        tabTitle: provTabTitle,
        groupTitle: '自定义供应商',
        title: pName,
        desc: modelNames.length ? `${protocolLabel(p.type || 'openai')} · ${modelNames.slice(0, 3).join('、')}` : protocolLabel(p.type || 'openai'),
        keywords: `${p.id} ${p.baseUrl || ''} ${modelNames.join(' ')}`,
        targetId: `provider:${p.id}`,
      });
    }

    // 动态插件 (MCP + Skills)
    const plugTabTitle = tabLabel(SECTIONS.find((s) => s.id === 'plugins'));
    for (const m of (srv.mcpServers || [])) {
      entries.push({
        kind: 'item',
        tabId: 'plugins',
        tabTitle: plugTabTitle,
        groupTitle: 'MCP 服务',
        title: m.name,
        desc: `${m.command} ${(m.args || []).join(' ')}`.trim(),
        keywords: 'mcp 插件 服务',
        targetId: `plugin:mcp:${m.id}`,
        resetPluginFilter: true,
      });
    }
    for (const sk of ((skillsCache && skillsCache.skills) || [])) {
      entries.push({
        kind: 'item',
        tabId: 'plugins',
        tabTitle: plugTabTitle,
        groupTitle: '技能',
        title: sk.name,
        desc: sk.description || sk.path || '',
        keywords: 'skill 技能 插件',
        targetId: `plugin:skill:${sk.name}`,
        resetPluginFilter: true,
      });
    }

    // 动态全局快捷键与 Prompt 模板
    const scTabTitle = tabLabel(SECTIONS.find((s) => s.id === 'shortcuts'));
    const scMap = shortcutsRef();
    for (const meta of SHORTCUT_META) {
      const combo = scMap[meta.id] || '';
      entries.push({
        kind: 'item',
        tabId: 'shortcuts',
        tabTitle: scTabTitle,
        groupTitle: '全局快捷键',
        title: meta.label,
        desc: `${meta.desc}${combo ? `（${combo}）` : ''}`,
        keywords: `${combo} ${meta.def || ''} 快捷键`,
        targetId: `shortcut:${meta.id}`,
      });
    }
    entries.push({
      kind: 'item',
      tabId: 'shortcuts',
      tabTitle: scTabTitle,
      groupTitle: '全局快捷键',
      title: '直达第 1–9 个置顶会话',
      desc: '非输入态连续按两次对应数字键（双击 1–9），快速切到对应置顶会话',
      keywords: '双击 1-9 数字 连按 置顶 会话 切换 快捷键',
      targetId: 'shortcut:doubleDigitPinned',
    });
    const pmList = pmItemsRef();
    pmList.forEach((it, idx) => {
      entries.push({
        kind: 'item',
        tabId: 'shortcuts',
        tabTitle: scTabTitle,
        groupTitle: '快捷提示词模板',
        title: it.title || '未命名模板',
        desc: String(it.body || '').slice(0, 60),
        keywords: `${it.hk || ''} 提示词 prompt 模板`,
        targetId: `prompt:${idx}`,
      });
    });

    return entries;
  }

  function matchSearchEntries(rawQuery) {
    const clean = String(rawQuery || '').trim().toLowerCase();
    if (!clean) return { terms: [], results: [] };
    const terms = clean.split(/\s+/).filter(Boolean);
    const all = buildSearchEntries();
    const scored = [];

    all.forEach((entry, order) => {
      const titleLow = String(entry.title || '').toLowerCase();
      const descLow = String(entry.desc || '').toLowerCase();
      const tabLow = String(entry.tabTitle || '').toLowerCase();
      const groupLow = String(entry.groupTitle || '').toLowerCase();
      const kwLow = String(entry.keywords || '').toLowerCase();
      const hay = `${titleLow}\n${descLow}\n${tabLow}\n${groupLow}\n${kwLow}`;

      for (const t of terms) {
        if (!hay.includes(t)) return;
      }

      let score = 0;
      for (const t of terms) {
        if (titleLow === t) score += 120;
        else if (titleLow.startsWith(t)) score += 65;
        else if (titleLow.includes(t)) score += 42;
        else if (descLow.includes(t)) score += 18;
        else if (groupLow.includes(t) || tabLow.includes(t)) score += 12;
        else score += 6;
      }
      if (entry.kind === 'tab' && terms.some((t) => titleLow.includes(t))) score += 8;
      else if (entry.kind === 'section' && terms.some((t) => titleLow.includes(t))) score += 4;

      scored.push({ entry, score, order });
    });

    scored.sort((a, b) => (b.score - a.score) || (a.order - b.order));
    return { terms, results: scored.map((x) => x.entry) };
  }

  function buildHighlightedNode(text, terms) {
    const str = String(text || '');
    if (!str || !terms.length) return document.createTextNode(str);
    const escaped = [...new Set(terms)].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!escaped.length) return document.createTextNode(str);
    const re = new RegExp(`(${escaped.join('|')})`, 'ig');
    const frag = document.createDocumentFragment();
    let lastIdx = 0;
    let m;
    while ((m = re.exec(str)) !== null) {
      if (m.index > lastIdx) frag.appendChild(document.createTextNode(str.slice(lastIdx, m.index)));
      const mk = document.createElement('mark');
      mk.className = 'set-search-mark';
      mk.textContent = m[0];
      frag.appendChild(mk);
      lastIdx = m.index + m[0].length;
    }
    if (lastIdx < str.length) frag.appendChild(document.createTextNode(str.slice(lastIdx)));
    return frag;
  }

  function syncSearchInputUI() {
    const inp = $('setSearchInput');
    const clr = $('setSearchClear');
    if (inp && inp.value !== searchQuery) inp.value = searchQuery;
    if (clr) clr.hidden = !searchQuery;
  }

  function setSearchQuery(nextVal) {
    searchQuery = String(nextVal || '');
    searchActiveIdx = 0;
    syncSearchInputUI();
    render(activeSection);
  }

  function applyPendingHighlight(box) {
    const targetId = pendingHighlightId;
    pendingHighlightId = null;
    if (!targetId) return;
    requestAnimationFrame(() => {
      if (!box || !box.isConnected) return;
      if (targetId === '__tab_top__') {
        box.scrollTop = 0;
        const titleEl = $('setTitle');
        if (titleEl) {
          titleEl.classList.remove('set-search-flash');
          void titleEl.offsetWidth;
          titleEl.classList.add('set-search-flash');
          setTimeout(() => titleEl.classList.remove('set-search-flash'), 1800);
        }
        return;
      }
      const candidates = box.querySelectorAll('[data-search-id]');
      let hit = null;
      for (const node of candidates) {
        if (node.dataset.searchId === targetId) { hit = node; break; }
      }
      if (!hit) return;
      hit.scrollIntoView({ behavior: 'smooth', block: 'center' });
      hit.classList.remove('set-search-flash');
      void hit.offsetWidth;
      hit.classList.add('set-search-flash');
      setTimeout(() => hit.classList.remove('set-search-flash'), 1800);
    });
  }

  function jumpToSearchResult(entry) {
    if (!entry) return;
    searchQuery = '';
    searchActiveIdx = 0;
    syncSearchInputUI();
    activeSection = entry.tabId;
    generalFontPage = entry.fontPage || null;
    providerView = { kind: 'list' };
    recordingActionId = null;
    recordingPromptHk = false;
    if (entry.tabId === 'archived') archivedCache = null;
    if (entry.resetPluginFilter) {
      pluginTab = 'all';
      pluginQuery = '';
    }
    pendingHighlightId = entry.targetId || '__tab_top__';
    renderNav();
    render(entry.tabId);
  }

  let lastSearchResults = [];

  function renderSearchResults(box) {
    const srv = S.serverSettings || {};
    const skillCwd = activeWorkspaceCwd() || srv.cwd || '';
    if (skillsCacheCwd !== skillCwd) {
      skillsCache = null;
      skillsCacheCwd = skillCwd;
    }
    if (!skillsCache && !searchSkillsFetching) {
      searchSkillsFetching = true;
      api('/api/skills?cwd=' + encodeURIComponent(skillCwd))
        .then((r) => { skillsCache = r; })
        .catch(() => { skillsCache = { skills: [], hiddenCount: 0 }; })
        .finally(() => {
          searchSkillsFetching = false;
          if (searchQuery.trim() && !$('settings').hidden) render(activeSection);
        });
    }

    const { terms, results } = matchSearchEntries(searchQuery);
    lastSearchResults = results;
    if (searchActiveIdx >= results.length) searchActiveIdx = Math.max(0, results.length - 1);

    const summary = el('div', 'set-search-summary', results.length ? `找到 ${results.length} 个匹配项` : '未找到匹配的设置项');
    box.appendChild(summary);

    if (!results.length) {
      const empty = el('div', 'set-search-empty');
      empty.appendChild(el('div', 'set-label', '没有找到与关键词匹配的设置、分类或快捷键'));
      empty.appendChild(makeBtn('清空搜索', 'sval-sm', () => {
        setSearchQuery('');
        $('setSearchInput')?.focus();
      }));
      box.appendChild(empty);
      return;
    }

    const list = el('div', 'set-search-list');
    results.forEach((entry, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'set-search-item' + (idx === searchActiveIdx ? ' is-active' : '');
      btn.dataset.idx = String(idx);

      const main = el('div', 'set-search-item-main');
      const top = el('div', 'set-search-item-top');
      const titleSpan = el('span', 'set-search-item-title');
      titleSpan.appendChild(buildHighlightedNode(entry.title, terms));
      top.appendChild(titleSpan);

      const crumbText = entry.kind === 'tab'
        ? '分类标题'
        : (entry.kind === 'section'
          ? `${entry.tabTitle} · 分组标题`
          : (entry.groupTitle ? `${entry.tabTitle} · ${entry.groupTitle}` : entry.tabTitle));
      const crumb = el('span', 'set-search-crumb' + (entry.kind !== 'item' ? ' is-heading' : ''));
      crumb.appendChild(buildHighlightedNode(crumbText, terms));
      top.appendChild(crumb);

      main.appendChild(top);
      if (entry.desc) {
        const descEl = el('div', 'set-search-item-desc');
        descEl.appendChild(buildHighlightedNode(entry.desc, terms));
        main.appendChild(descEl);
      }
      btn.appendChild(main);

      const chev = window.kimiIcon ? window.kimiIcon('chevron-right', 'set-search-chev') : el('span', 'set-search-chev', '›');
      btn.appendChild(chev);

      btn.addEventListener('mouseenter', () => {
        if (searchActiveIdx === idx) return;
        searchActiveIdx = idx;
        const allBtns = list.querySelectorAll('.set-search-item');
        allBtns.forEach((b, i) => b.classList.toggle('is-active', i === idx));
      });
      btn.addEventListener('click', () => jumpToSearchResult(entry));
      list.appendChild(btn);
    });
    box.appendChild(list);
  }

  function bindSearchEvents() {
    if (searchEventsBound) return;
    const inp = $('setSearchInput');
    const clr = $('setSearchClear');
    if (!inp) return;
    searchEventsBound = true;

    inp.addEventListener('input', () => {
      setSearchQuery(inp.value);
    });
    inp.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'ArrowDown') {
        if (!lastSearchResults.length) return;
        e.preventDefault();
        searchActiveIdx = (searchActiveIdx + 1) % lastSearchResults.length;
        const items = $('setBody')?.querySelectorAll('.set-search-item');
        if (items?.length) {
          items.forEach((it, i) => it.classList.toggle('is-active', i === searchActiveIdx));
          items[searchActiveIdx]?.scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'ArrowUp') {
        if (!lastSearchResults.length) return;
        e.preventDefault();
        searchActiveIdx = (searchActiveIdx - 1 + lastSearchResults.length) % lastSearchResults.length;
        const items = $('setBody')?.querySelectorAll('.set-search-item');
        if (items?.length) {
          items.forEach((it, i) => it.classList.toggle('is-active', i === searchActiveIdx));
          items[searchActiveIdx]?.scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'Enter') {
        if (!searchQuery.trim() || !lastSearchResults.length) return;
        e.preventDefault();
        jumpToSearchResult(lastSearchResults[searchActiveIdx] || lastSearchResults[0]);
      } else if (e.key === 'Escape') {
        if (searchQuery) {
          e.preventDefault();
          e.stopPropagation();
          setSearchQuery('');
        }
      }
    });
    if (clr) {
      clr.addEventListener('click', () => {
        setSearchQuery('');
        inp.focus();
      });
    }
  }

  function syncNavPill(immediate) {
    const nav = $('setNavTabs') || $('setNav');
    if (!nav) return;
    let pill = nav.querySelector('.set-nav-pill');
    const active = nav.querySelector('.set-tab.on');
    if (!pill || !active) return;
    const top = active.offsetTop;
    const h = active.offsetHeight;
    if (!h) return;
    if (immediate) pill.style.transition = 'none';
    pill.style.height = `${h}px`;
    pill.style.transform = `translateY(${top}px)`;
    pill.style.opacity = '1';
    if (immediate) {
      void pill.offsetWidth;
      pill.style.transition = '';
    }
  }

  function renderNav() {
    const nav = $('setNavTabs') || $('setNav');
    if (!nav) return;
    const existingTabs = [...nav.querySelectorAll('.set-tab')];
    if (existingTabs.length === SECTIONS.length && nav.querySelector('.set-nav-pill')) {
      for (const b of existingTabs) b.classList.toggle('on', b.dataset.tab === activeSection);
      requestAnimationFrame(() => syncNavPill(false));
      return;
    }
    nav.innerHTML = '';
    const pill = el('span', 'set-nav-pill');
    pill.setAttribute('aria-hidden', 'true');
    pill.style.opacity = '0';
    nav.appendChild(pill);
    for (const s of SECTIONS) {
      const b = el('button', 'set-tab' + (s.id === activeSection ? ' on' : ''));
      b.dataset.tab = s.id;
      b.appendChild(window.kimiIcon ? window.kimiIcon(s.icon, 'si') : el('span', 'si', s.glyph));
      b.appendChild(el('span', null, tabLabel(s)));
      b.addEventListener('click', () => {
        activeSection = s.id;
        searchQuery = '';
        searchActiveIdx = 0;
        syncSearchInputUI();
        generalFontPage = null;
        recordingActionId = null;
        if (s.id === 'archived') archivedCache = null;
        if (s.id === 'providers') { providerView = { kind: 'list' }; }
        renderNav();
        render(s.id);
      });
      nav.appendChild(b);
    }
    requestAnimationFrame(() => syncNavPill(true));
  }

  let lastRenderedSec = null;
  let lastRenderedSubKey = null;
  function render(id) {
    if ($('settings').hidden) return;
    const box = $('setBody');
    if (searchQuery.trim()) {
      $('setTitle').textContent = '搜索设置';
      lastRenderedSec = '__search__';
      lastRenderedSubKey = '__search__';
      box.innerHTML = '';
      box.scrollTop = 0;
      renderSearchResults(box);
      return;
    }
    const sec = SECTIONS.find((s) => s.id === id) || SECTIONS[0];
    $('setTitle').textContent = tabLabel(sec);
    const keepScroll = lastRenderedSec === sec.id ? box.scrollTop : 0;
    const subKey = `${sec.id}:${generalFontPage || ''}:${providerView?.kind || ''}:${providerView?.id || ''}`;
    const shouldAnimate = lastRenderedSubKey !== null && subKey !== lastRenderedSubKey;
    lastRenderedSec = sec.id;
    lastRenderedSubKey = subKey;
    box.innerHTML = '';
    if (sec.id === 'general') renderGeneral(box);
    else if (sec.id === 'account') renderAccount(box);
    else if (sec.id === 'agent') renderAgent(box);
    else if (sec.id === 'providers') renderProviders(box);
    else if (sec.id === 'browser') renderBrowser(box);
    else if (sec.id === 'plugins') renderPlugins(box);
    else if (sec.id === 'shortcuts') renderShortcuts(box);
    else if (sec.id === 'advanced') renderAdvanced(box);
    else renderArchived(box);
    if (shouldAnimate) {
      box.classList.remove('is-tab-entering');
      void box.offsetWidth;
      box.classList.add('is-tab-entering');
    }
    if (keepScroll > 0 && !pendingHighlightId) box.scrollTop = keepScroll;
    applyPendingHighlight(box);
  }

  function handleKeyRecord(e) {
    if (recordingPromptHk && promptDraft) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        recordingPromptHk = false;
        render('shortcuts');
        return true;
      }
      const combo = formatKeyCombo(e);
      if (!combo) return true;
      const shortcuts = shortcutsRef();
      const conflictGlobal = SHORTCUT_META.find((m) => shortcuts[m.id] && shortcuts[m.id].toLowerCase() === combo.toLowerCase());
      if (conflictGlobal) {
        toast(`快捷键 ${combo} 已被「${conflictGlobal.label}」占用`);
        return true;
      }
      const pmList = pmItemsRef();
      const conflictPm = pmList.find((it, idx) => idx !== promptDraft.idx && it.hk && it.hk.toLowerCase() === combo.toLowerCase());
      if (conflictPm) {
        toast(`快捷键 ${combo} 已被模板「${conflictPm.title}」占用`);
        return true;
      }
      promptDraft.hk = combo;
      recordingPromptHk = false;
      render('shortcuts');
      return true;
    }
    if (!recordingActionId) return false;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      recordingActionId = null;
      render('shortcuts');
      return true;
    }
    const combo = formatKeyCombo(e);
    if (!combo) return true;
    const shortcuts = shortcutsRef();
    const conflict = SHORTCUT_META.find((m) => m.id !== recordingActionId && shortcuts[m.id] && shortcuts[m.id].toLowerCase() === combo.toLowerCase());
    if (conflict) {
      toast(`快捷键 ${combo} 已被「${conflict.label}」占用`);
      return true;
    }
    shortcuts[recordingActionId] = combo;
    saveShortcuts();
    recordingActionId = null;
    render('shortcuts');
    return true;
  }

  return {
    open(id) {
      activeSection = (id && SECTIONS.some((s) => s.id === id) ? id : activeSection) || 'general';
      searchQuery = '';
      searchActiveIdx = 0;
      pendingHighlightId = null;
      generalFontPage = null;
      recordingActionId = null;
      recordingPromptHk = false;
      archivedCache = null;
      providerView = { kind: 'list' };
      if (typeof window.__agyCancelCloseAnim === 'function') window.__agyCancelCloseAnim($('settings'));
      $('settings').hidden = false;
      if ($('settingsBtn')) $('settingsBtn').classList.add('on');
      bindSearchEvents();
      const searchInp = $('setSearchInput');
      if (searchInp) searchInp.value = '';
      syncSearchInputUI();
      renderNav();
      render(activeSection);
    },
    close() {
      recordingActionId = null;
      recordingPromptHk = false;
      if ($('settingsBtn')) $('settingsBtn').classList.remove('on');
      if (typeof window.__agyAnimateOutAndHide === 'function') window.__agyAnimateOutAndHide($('settings'), 170);
      else $('settings').hidden = true;
    },
    refreshIfOpen(sectionId) {
      if (!$('settings').hidden && !searchQuery.trim() && (!sectionId || activeSection === sectionId)) render(activeSection);
    },
    focusSearch() {
      bindSearchEvents();
      const inp = $('setSearchInput');
      if (inp) {
        inp.focus();
        inp.select();
      }
    },
    handleEscape() {
      if (searchQuery) {
        setSearchQuery('');
        return true;
      }
      return false;
    },
    handleKeyRecord,
  };
};
