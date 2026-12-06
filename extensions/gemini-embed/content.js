(() => {
  'use strict';

  const HOST_SELECTOR = '[data-agy-gemini-embed-host]';
  const isGeminiFrame = window !== window.top && window.location.origin === 'https://gemini.google.com';
  let geminiTheme = 'light';
  let tidyTimer = 0;

  function matchesAny(text, expressions) {
    return expressions.some((pattern) => pattern.test(text));
  }

  function tidyGeminiPage() {
    if (!isGeminiFrame) return;
    const topActions = /^(下载应用|下载应用程序|Download app|Get the app|升级|Upgrade|关于 Gemini|About Gemini|订阅|Subscriptions|企业版|Enterprise)(?:\s|$)/i;
    const optionalTools = /^(库|已安排|自定义|更多|笔记本|新建笔记本|\+\s*新建笔记本|Library|Scheduled(?:\s+actions)?|Custom|More|Notebooks?|New notebook|\+\s*New notebook|Gem|Gems|Gem 管理器|Gem manager|故事与图片|Storybook|图片|我的内容|My Stuff|图库|Images?|生成图片|Create image|视频|制作视频|Create video|音乐|Create music|Canvas|画布|Deep Research|深入学习|Guided Learning)$/i;
    const sidebarSectionLabels = /^(笔记本|Notebooks?|Gems?|自定义)$/i;
    const loginTextRe = /^(登录|Sign in|Log in)$/i;
    const actionHrefRe = /(?:^|\/)(?:download|about|subscriptions|enterprise|mystuff|library|scheduled|actions|images|gems|notebooks?)(?:\/|$|[?#])|(?:one|workspace)\.google\.com/i;
    const sidebarSelector = 'bard-sidenav, side-navigation, .side-navigation, .sidenav-with-history-container, [data-test-id*="sidenav"], [role="navigation"]';
    const hideEl = (el) => {
      if (!el || el.dataset?.agyHidden === '1') return;
      el.dataset.agyHidden = '1';
      el.style.setProperty('display', 'none', 'important');
    };
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

    for (const entry of document.querySelectorAll('a, button, [role="button"], [role="menuitem"], [role="link"], [role="listitem"]')) {
      const text = norm(entry.textContent);
      const aria = norm(entry.getAttribute('aria-label'));
      const href = entry.getAttribute('href') || '';
      const inSidebar = Boolean(entry.closest(sidebarSelector));
      const isDownload = /^(下载应用|下载应用程序|Download app|Get the app)/i.test(text)
        || /^(下载应用|下载应用程序|Download app|Get the app)/i.test(aria)
        || entry.href === 'https://gemini.google.com/download';
      const matchesTool = optionalTools.test(text) || optionalTools.test(aria);
      // Items like "更多" / "自定义" only belong to sidebar chrome; avoid touching in-chat controls.
      const isSidebarExtra = inSidebar && matchesTool;
      const isGlobalTool = !/^(更多|More|自定义|Custom)$/i.test(text || aria) && matchesTool;
      const isTopOrTool = topActions.test(text) || topActions.test(aria)
        || isSidebarExtra
        || isGlobalTool
        || (href && actionHrefRe.test(href));
      let isTopRightLogin = false;
      if (!isTopOrTool && (loginTextRe.test(text) || loginTextRe.test(aria))) {
        const inTopHeader = Boolean(entry.closest('header, [role="banner"], .boqOnegoogleliteOgbOneGoogleBar, .top-bar, .header-buttons'));
        const rect = entry.getBoundingClientRect();
        const inTopRightCorner = rect.width > 0 && rect.top >= 0 && rect.top < 110 && rect.left > window.innerWidth * 0.45;
        if (inTopHeader || inTopRightCorner) isTopRightLogin = true;
      }
      if (isDownload || isTopOrTool || isTopRightLogin) {
        const itemWrap = entry.closest('side-nav-action-button, bard-sidenav-item, mat-list-item, [role="listitem"]');
        if (itemWrap && (matchesTool || isSidebarExtra)) hideEl(itemWrap);
        else hideEl(entry);
      }
    }

    // Hide left-sidebar section labels/blocks such as "笔记本" without touching "发起新对话" or "全部" chat history.
    for (const navRoot of document.querySelectorAll(sidebarSelector)) {
      for (const labelNode of navRoot.querySelectorAll('h1, h2, h3, h4, p, div, span')) {
        if (labelNode.querySelector('a, button, input, textarea')) continue;
        if (labelNode.children.length > 1) continue;
        const t = norm(labelNode.textContent);
        if (!sidebarSectionLabels.test(t)) continue;
        hideEl(labelNode);
        const sectionBox = labelNode.closest('notebooks-section, notebook-list, [class*="notebook"], [data-test-id*="notebook"]');
        if (sectionBox && !sectionBox.querySelector('a[href*="/app/"]')) hideEl(sectionBox);
      }
    }

    // Hide zero-state suggested prompt chips below the "对话 | 任务" mode pills while keeping the mode pills intact.
    for (const sug of document.querySelectorAll('zero-state-prompts, intent-chips, suggested-prompts, suggestion-chips, prompt-suggestions, [data-test-id*="zero-state-prompt"], [data-test-id*="suggestion-chip"], [class*="zero-state-prompt"], [class*="suggestion-chip"], [class*="intent-chip"]')) {
      if (!sug.closest('input-area-v2, bard-sidenav, header')) hideEl(sug);
    }
    const hasConversationTurns = Boolean(document.querySelector('user-query, model-response, .conversation-container user-query-content'));
    const inputArea = document.querySelector('input-area-v2, .input-area-container, [data-test-id="input-area"]');
    if (!hasConversationTurns && inputArea) {
      const inputRect = inputArea.getBoundingClientRect();
      if (inputRect.height > 0) {
        const mainRoot = document.querySelector('modular-zero-state, zero-state, main, .chat-window') || document.body;
        let modeBarBottom = inputRect.bottom + 36;
        for (const el of mainRoot.querySelectorAll('button, [role="button"], [role="tab"], [role="radio"]')) {
          const t = norm(el.textContent);
          if (/^(对话|任务|Chat|Tasks?|Agent)$/i.test(t)) {
            const r = el.getBoundingClientRect();
            if (r.height > 0 && r.top >= inputRect.bottom - 8) {
              modeBarBottom = Math.max(modeBarBottom, r.bottom + 4);
            }
          }
        }
        for (const btn of mainRoot.querySelectorAll('button, a, [role="button"], [role="listitem"]')) {
          if (btn.closest('input-area-v2, bard-sidenav, header, footer, [role="menu"], [role="listbox"], [role="dialog"]')) continue;
          const t = norm(btn.textContent);
          if (!t || t.length < 4 || t.length > 120) continue;
          if (/^(对话|任务|Chat|Tasks?|Agent|问问 Gemini|Ask Gemini|发起新对话|New chat)$/i.test(t)) continue;
          if (btn.querySelector('textarea, [contenteditable="true"]')) continue;
          const r = btn.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          if (r.top >= modeBarBottom && r.bottom <= window.innerHeight - 28) {
            hideEl(btn);
            const listWrap = btn.parentElement;
            if (listWrap && listWrap !== mainRoot && !listWrap.querySelector('input-area-v2, textarea, [contenteditable="true"]')) {
              const allBtns = Array.from(listWrap.querySelectorAll('button, a, [role="button"]'));
              if (allBtns.length > 0 && allBtns.every((x) => x.dataset?.agyHidden === '1')) hideEl(listWrap);
            }
          }
        }
      }
    }

    for (const node of document.querySelectorAll('p, div, span, footer')) {
      const text = norm(node.textContent);
      if (!text || text.length > 260) continue;
      if (node.querySelector('textarea, [contenteditable="true"], main, bard-sidenav')) continue;
      const isDisclaimer = matchesAny(text, [
        /Gemini\s*(?:是一款\s*AI\s*工具|的回复|的回答|can make mistakes)/i,
        /回答未必正确无误|回复未必准确无误/i,
      ]) && (/Google\s*条款|隐私权政策|Google\s*Terms|Privacy\s*Policy/i.test(text) || node.children.length === 0);
      if (isDisclaimer) hideEl(node);
    }
    applyGeminiTheme();
  }

  function applyGeminiTheme() {
    if (!isGeminiFrame) return;
    const dark = geminiTheme === 'dark';
    document.documentElement.dataset.agyTheme = dark ? 'dark' : 'light';
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    if (document.body) {
      document.body.classList.toggle('dark-theme', dark);
      document.body.classList.toggle('light-theme', !dark);
    }
  }

  function mount(host) {
    if (!(host instanceof HTMLElement) || !host.isConnected) return;
    const url = host.dataset.agyGeminiUrl || 'https://gemini.google.com/app';
    const nonce = host.dataset.agyGeminiEmbedNonce || '';
    if (host.dataset.agyGeminiMountedUrl === url && host.dataset.agyGeminiMountedNonce === nonce && host.querySelector('iframe')) return;
    host.replaceChildren();
    host.dataset.agyGeminiMountedUrl = url;
    host.dataset.agyGeminiMountedNonce = nonce;
    const frame = document.createElement('iframe');
    frame.className = 'gemini-web-frame';
    frame.src = url;
    frame.title = 'Gemini 网页版';
    frame.allow = 'clipboard-read; clipboard-write; microphone';
    frame.setAttribute('data-agy-gemini-frame', 'true');
    frame.addEventListener('load', () => host.dispatchEvent(new Event('agy-gemini-frame-load', { bubbles: true })));
    host.appendChild(frame);
    host.dispatchEvent(new Event('agy-gemini-frame-ready', { bubbles: true }));
  }

  function mountAll(root = document) {
    document.documentElement.dataset.agyGeminiEmbed = '1';
    if (root instanceof HTMLElement && root.matches(HOST_SELECTOR)) mount(root);
    if (root.querySelectorAll) for (const host of root.querySelectorAll(HOST_SELECTOR)) mount(host);
  }

  if (isGeminiFrame) {
    window.addEventListener('message', (event) => {
      const parentOrigin = window.location.ancestorOrigins && window.location.ancestorOrigins[0];
      const allowedOrigin = event.origin === 'http://127.0.0.1:7791'
        || event.origin === 'http://localhost:7791'
        || (Boolean(parentOrigin) && event.origin === parentOrigin);
      if (event.source !== window.parent || !allowedOrigin) return;
      if (event.data?.source !== 'agy-gemini-embed') return;
      if (event.data.action === 'theme') {
        geminiTheme = event.data.theme === 'dark' ? 'dark' : 'light';
        applyGeminiTheme();
      }
    });
    window.addEventListener('keydown', (event) => {
      const toggle = !event.ctrlKey && !event.metaKey && !event.altKey && event.shiftKey
        && (event.code === 'KeyT' || String(event.key).toLowerCase() === 't');
      const usage = !event.ctrlKey && !event.metaKey && !event.altKey && event.shiftKey
        && (event.code === 'KeyE' || String(event.key).toLowerCase() === 'e');
      const theme = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
        && (event.code === 'KeyT' || String(event.key).toLowerCase() === 't');
      const close = event.key === 'Escape';
      if (!toggle && !usage && !theme && !close) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat && !theme) return;
      const action = toggle ? 'toggle' : (usage ? 'usage' : (theme ? 'theme-toggle' : 'close'));
      window.parent.postMessage({ source: 'agy-gemini-embed', action }, '*');
    }, true);
    window.parent.postMessage({ source: 'agy-gemini-embed', action: 'ready' }, '*');
  }

  mountAll();
  tidyGeminiPage();
  const observer = new MutationObserver((mutations) => {
    if (isGeminiFrame) {
      if (window.innerWidth === 0) return;
      clearTimeout(tidyTimer);
      tidyTimer = setTimeout(tidyGeminiPage, 180);
      return;
    }
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node instanceof HTMLElement) mountAll(node);
      }
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true });
})();
