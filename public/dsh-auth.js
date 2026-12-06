(() => {
  'use strict';

  const ONBOARD_KEY = 'agy.onboarded.v1';

  const LIVING_META = [
    { id: 'cityring', name: '微城' },
    { id: 'willow', name: '大海' },
    { id: 'window', name: '星穹' },
    { id: 'vortex', name: '梵高' },
    { id: 'dream', name: '重构' },
    { id: 'off', name: '留白' },
  ];

  const SUN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
  const MOON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

  function isDarkNow() {
    if (typeof UI !== 'undefined' && (UI.theme === 'dark' || UI.theme === 'light')) {
      return UI.theme === 'dark';
    }
    return document.documentElement.dataset.theme === 'dark';
  }

  function applyModeValue(mode) {
    if (typeof UI !== 'undefined') {
      UI.theme = mode;
      if (typeof saveUI === 'function') saveUI();
      if (typeof applyTheme === 'function') applyTheme();
    } else {
      document.documentElement.dataset.theme = mode;
      document.dispatchEvent(new Event('hub:mode'));
    }
    syncModeButtons();
  }

  function syncModeButtons() {
    const dark = isDarkNow();
    for (const id of ['authModeBtn', 'obModeQuickBtn']) {
      const btn = document.getElementById(id);
      if (!btn) continue;
      btn.innerHTML = dark ? SUN_SVG : MOON_SVG;
      const tip = dark ? '切换为五彩斑斓的白' : '切换为五彩斑斓的黑';
      btn.title = tip;
      btn.setAttribute('aria-label', tip);
    }
  }

  function bindModeButton(id, onAfterFlip) {
    const btn = document.getElementById(id);
    if (!btn || btn._modeBound) return;
    btn._modeBound = true;
    btn.addEventListener('click', (ev) => {
      if (typeof playUiSound === 'function') playUiSound('click');
      const next = isDarkNow() ? 'light' : 'dark';
      const r = btn.getBoundingClientRect();
      const cx = ev.clientX || (r.left + r.width / 2);
      const cy = ev.clientY || (r.top + r.height / 2);
      const run = () => {
        applyModeValue(next);
        if (typeof onAfterFlip === 'function') onAfterFlip(next);
      };
      if (window.__agyAmbience?.flipTheme) {
        window.__agyAmbience.flipTheme(cx, cy, run);
      } else {
        run();
      }
    });
  }

  function lockBody() {
    document.body?.setAttribute('data-auth-locked', '1');
  }

  function unlockBody() {
    document.body?.removeAttribute('data-auth-locked');
  }

  function hideAllGates() {
    window.__agyAmbience?.setPreviewBoost?.(false);
    for (const id of ['authGate', 'onboardGate', 'bootSplash']) {
      const elNode = document.getElementById(id);
      if (elNode) elNode.hidden = true;
    }
    unlockBody();
  }

  function showAuthLoginGate() {
    return new Promise((resolve) => {
      const gate = document.getElementById('authGate');
      const card = document.getElementById('authCard');
      const form = document.getElementById('authForm');
      const inp = document.getElementById('authPasscodeInput');
      const eye = document.getElementById('authEyeBtn');
      const errEl = document.getElementById('authError');
      const rememberEl = document.getElementById('authRememberChk');
      const submitBtn = document.getElementById('authSubmitBtn');
      if (!gate || !form || !inp || !submitBtn) {
        unlockBody();
        resolve(true);
        return;
      }

      lockBody();
      syncModeButtons();
      bindModeButton('authModeBtn');

      const inpWrap = document.getElementById('authInputWrap') || inp.parentElement;
      const syncEyeVisibility = () => {
        const hasVal = String(inp.value || '').length > 0;
        if (inpWrap) inpWrap.classList.toggle('has-value', hasVal);
        if (eye) {
          eye.tabIndex = hasVal ? 0 : -1;
          eye.setAttribute('aria-hidden', hasVal ? 'false' : 'true');
        }
        if (!hasVal && inp.type !== 'password') {
          inp.type = 'password';
          eye?.classList.remove('is-visible');
          eye?.setAttribute('aria-label', '显示口令');
        }
      };

      if (eye && !eye._bound) {
        eye._bound = true;
        eye.addEventListener('click', () => {
          if (!String(inp.value || '').length) return;
          const isPwd = inp.type === 'password';
          inp.type = isPwd ? 'text' : 'password';
          eye.setAttribute('aria-label', isPwd ? '隐藏口令' : '显示口令');
          eye.classList.toggle('is-visible', isPwd);
          inp.focus({ preventScroll: true });
        });
      }

      if (!inp._focusBound) {
        inp._focusBound = true;
        inp.addEventListener('focus', () => card?.classList.add('is-focused'));
        inp.addEventListener('blur', () => card?.classList.remove('is-focused'));
        inp.addEventListener('input', syncEyeVisibility);
        inp.addEventListener('change', syncEyeVisibility);
      }

      gate.classList.remove('is-leaving');
      gate.hidden = false;
      document.getElementById('onboardGate')?.setAttribute('hidden', '');
      document.getElementById('bootSplash')?.setAttribute('hidden', '');
      if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
      inp.value = '';
      inp.type = 'password';
      eye?.classList.remove('is-visible');
      syncEyeVisibility();
      requestAnimationFrame(() => inp.focus({ preventScroll: true }));

      let busy = false;
      const triggerError = (msg) => {
        if (errEl) {
          errEl.textContent = msg || '访问口令错误';
          errEl.hidden = false;
        }
        if (card) {
          card.classList.remove('is-shake');
          void card.offsetWidth;
          card.classList.add('is-shake');
        }
        inp.focus();
        inp.select();
      };

      const onSubmit = async (e) => {
        e.preventDefault();
        if (busy) return;
        const val = String(inp.value || '');
        if (!val.trim()) {
          triggerError('请输入访问口令');
          return;
        }
        busy = true;
        submitBtn.disabled = true;
        submitBtn.classList.add('is-loading');
        card?.classList.add('is-verifying');
        if (errEl) errEl.hidden = true;
        try {
          const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              passcode: val,
              remember: rememberEl ? Boolean(rememberEl.checked) : true,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.ok) {
            triggerError(data?.error || '访问口令错误，请重试');
            return;
          }
          if (typeof playUiSound === 'function') playUiSound('shortcut');
          form.removeEventListener('submit', onSubmit);
          gate.classList.add('is-leaving');
          setTimeout(() => {
            gate.hidden = true;
            gate.classList.remove('is-leaving');
            resolve(true);
          }, 280);
        } catch {
          triggerError('网络连接失败，请稍后重试');
        } finally {
          busy = false;
          submitBtn.disabled = false;
          submitBtn.classList.remove('is-loading');
          card?.classList.remove('is-verifying');
        }
      };

      form.addEventListener('submit', onSubmit);
    });
  }

  function showOnboardingGate() {
    return new Promise((resolve) => {
      const gate = document.getElementById('onboardGate');
      const appearanceBox = document.getElementById('obAppearanceGrid');
      const livingBox = document.getElementById('obLivingGrid');
      const ambBox = document.getElementById('obAmbienceGrid');
      const enterBtn = document.getElementById('obEnterBtn');
      if (!gate || !appearanceBox || !livingBox || !enterBtn) {
        try { localStorage.setItem(ONBOARD_KEY, '1'); } catch { /* ignore */ }
        resolve();
        return;
      }

      lockBody();
      window.__agyAmbience?.setPreviewBoost?.(true);

      let pickedMode = isDarkNow() ? 'dark' : 'light';
      let pickedLiving = window.__agyAmbience?.getTheme?.() || localStorage.getItem('hub_living_theme') || 'cityring';
      if (!LIVING_META.some((x) => x.id === pickedLiving)) pickedLiving = 'cityring';
      let pickedAmbience = window.__agyAmbience?.getAmbience?.() || localStorage.getItem('hub_amb_mode') || 'off';
      if (!['rain', 'vinyl', 'vocal', 'off'].includes(pickedAmbience)) pickedAmbience = 'off';

      const modeBtns = [];
      let modeThumb = null;

      const placeModeThumb = (immediate = false) => {
        if (!modeThumb) return;
        const active = modeBtns.find((x) => x.id === pickedMode)?.btn;
        if (!active || !active.offsetWidth) return;
        if (immediate) modeThumb.style.transition = 'none';
        modeThumb.style.width = `${active.offsetWidth}px`;
        modeThumb.style.height = `${active.offsetHeight}px`;
        modeThumb.style.transform = `translate3d(${active.offsetLeft}px, ${active.offsetTop}px, 0)`;
        if (immediate) {
          void modeThumb.offsetWidth;
          modeThumb.style.transition = '';
        }
      };

      const applyPreview = (animateLiving = true) => {
        applyModeValue(pickedMode);
        window.__agyAmbience?.setTheme?.(pickedLiving, { animate: animateLiving, allowAmbience: false });
      };

      const syncChoiceUI = () => {
        for (const item of modeBtns) {
          item.btn.classList.toggle('on', item.id === pickedMode);
          item.btn.setAttribute('aria-pressed', item.id === pickedMode ? 'true' : 'false');
        }
        placeModeThumb(false);
        livingBox.querySelectorAll('.ob-theme-pill').forEach((node) => {
          const active = node.dataset.living === pickedLiving;
          node.classList.toggle('on', active);
          node.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        if (ambBox) {
          ambBox.querySelectorAll('.ob-amb-pill').forEach((node) => {
            const active = node.dataset.ambience === pickedAmbience;
            node.classList.toggle('on', active);
            node.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
        }
      };

      appearanceBox.innerHTML = '';
      modeThumb = document.createElement('span');
      modeThumb.className = 'ob-mode-thumb';
      modeThumb.setAttribute('aria-hidden', 'true');
      appearanceBox.appendChild(modeThumb);

      for (const opt of [
        { id: 'dark', name: '五彩斑斓的黑' },
        { id: 'light', name: '五彩斑斓的白' },
      ]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ob-mode-pill' + (pickedMode === opt.id ? ' on' : '');
        btn.dataset.mode = opt.id;
        btn.setAttribute('aria-pressed', pickedMode === opt.id ? 'true' : 'false');
        const sw = document.createElement('span');
        sw.className = `ob-mode-dot is-${opt.id}`;
        const lbl = document.createElement('span');
        lbl.textContent = opt.name;
        btn.append(sw, lbl);
        btn.addEventListener('click', (ev) => {
          if (typeof playUiSound === 'function') playUiSound('click');
          const prevMode = pickedMode;
          pickedMode = opt.id;
          syncChoiceUI();
          if (prevMode !== pickedMode && window.__agyAmbience?.flipTheme) {
            const r = btn.getBoundingClientRect();
            const cx = ev.clientX || (r.left + r.width / 2);
            const cy = ev.clientY || (r.top + r.height / 2);
            window.__agyAmbience.flipTheme(cx, cy, () => applyModeValue(pickedMode));
          } else {
            applyModeValue(pickedMode);
          }
        });
        modeBtns.push({ id: opt.id, btn });
        appearanceBox.appendChild(btn);
      }

      livingBox.innerHTML = '';
      for (const item of LIVING_META) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ob-theme-pill' + (pickedLiving === item.id ? ' on' : '');
        btn.dataset.living = item.id;
        btn.setAttribute('aria-pressed', pickedLiving === item.id ? 'true' : 'false');
        const dot = document.createElement('span');
        dot.className = `ob-living-dot is-${item.id}`;
        const t = document.createElement('span');
        t.className = 'ob-pill-name';
        t.textContent = item.name;
        btn.append(dot, t);
        btn.addEventListener('click', () => {
          if (typeof playUiSound === 'function') playUiSound('click');
          pickedLiving = item.id;
          syncChoiceUI();
          window.__agyAmbience?.setTheme?.(pickedLiving, { animate: true, allowAmbience: false });
        });
        livingBox.appendChild(btn);
      }

      if (ambBox) {
        const ambFallback = [
          { id: 'rain', name: '雨声', icon: '' },
          { id: 'vinyl', name: '黑胶', icon: '' },
          { id: 'vocal', name: '吟唱', icon: '' },
          { id: 'off', name: '关闭', icon: '' },
        ];
        const ambOpts = window.__agyAmbience?.getAmbienceOptions?.() || ambFallback;
        ambBox.innerHTML = '';
        for (const item of ambOpts) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ob-amb-pill' + (pickedAmbience === item.id ? ' on' : '');
          btn.dataset.ambience = item.id;
          btn.setAttribute('aria-pressed', pickedAmbience === item.id ? 'true' : 'false');
          if (item.icon) {
            const ico = document.createElement('span');
            ico.className = 'ob-amb-ico';
            ico.innerHTML = item.icon;
            btn.appendChild(ico);
          }
          const t = document.createElement('span');
          t.className = 'ob-pill-name';
          t.textContent = item.name;
          btn.appendChild(t);
          btn.addEventListener('click', () => {
            if (typeof playUiSound === 'function') playUiSound('click');
            pickedAmbience = item.id;
            syncChoiceUI();
            window.__agyAmbience?.setAmbience?.(pickedAmbience);
          });
          ambBox.appendChild(btn);
        }
      }

      syncModeButtons();
      bindModeButton('obModeQuickBtn', (next) => {
        pickedMode = next;
        syncChoiceUI();
      });

      applyPreview(false);
      gate.classList.remove('is-leaving');
      gate.hidden = false;
      requestAnimationFrame(() => placeModeThumb(true));

      const finish = () => {
        if (typeof playUiSound === 'function') playUiSound('shortcut');
        try { localStorage.setItem(ONBOARD_KEY, '1'); } catch { /* ignore */ }
        window.__agyAmbience?.setPreviewBoost?.(false);
        window.__agyAmbience?.setAmbience?.(pickedAmbience);
        applyPreview(false);
        gate.classList.add('is-leaving');
        setTimeout(() => {
          gate.hidden = true;
          gate.classList.remove('is-leaving');
          resolve();
        }, 280);
      };
      enterBtn.onclick = finish;
    });
  }

  function playBootSplash() {
    return new Promise((resolve) => {
      const splash = document.getElementById('bootSplash');
      if (!splash || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        unlockBody();
        if (splash) splash.hidden = true;
        resolve();
        return;
      }
      unlockBody();
      splash.classList.remove('is-done');
      splash.hidden = false;
      void splash.offsetWidth;
      splash.classList.add('is-playing');

      let finished = false;
      let timer = 0;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (timer) { clearTimeout(timer); timer = 0; }
        splash.removeEventListener('click', finish);
        window.removeEventListener('keydown', onKey);
        splash.classList.add('is-done');
        setTimeout(() => {
          splash.hidden = true;
          splash.classList.remove('is-playing', 'is-done');
          resolve();
        }, 380);
      };
      const onKey = (e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') finish();
      };
      splash.addEventListener('click', finish);
      window.addEventListener('keydown', onKey);
      timer = setTimeout(finish, 1120);
    });
  }

  async function ensureAuthenticated() {
    let status = { authRequired: false, authenticated: true };
    try {
      const res = await fetch('/api/auth/status', { cache: 'no-store' });
      if (res.ok) status = await res.json();
    } catch {
      hideAllGates();
      return true;
    }

    if (!status?.authRequired || status?.authenticated) {
      hideAllGates();
      return true;
    }

    await showAuthLoginGate();

    let onboarded = false;
    try { onboarded = localStorage.getItem(ONBOARD_KEY) === '1'; } catch { onboarded = false; }
    if (!onboarded) {
      await showOnboardingGate();
    }

    await playBootSplash();
    hideAllGates();
    return true;
  }

  async function lockWorkspace() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch { /* ignore */ }
    window.location.reload();
  }

  window.__agyAuthGate = {
    ensureAuthenticated,
    lockWorkspace,
    playBootSplash,
    showOnboardingGate,
    resetOnboarding() {
      try { localStorage.removeItem(ONBOARD_KEY); } catch { /* ignore */ }
    },
  };
})();
