import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { json, readBody } from './proxy-http.mjs';

export function createBrowserRoutes({
  ROOT_DIR,
  CFG,
  settings,
  getBrowserCdpPort,
  hasChromeDevtoolsMcp,
  isLoopbackReq,
  browserLive,
  getBrowserLiveState,
  browserLiveStatusPayload,
  ensureScreencastActive,
  resizeBrowserViewport,
  stopScreencast,
}) {
  async function handleBrowserRoute(req, res, url, p) {
    // ── 本机浏览器环境检测与独立启动（Edge / Chrome / Antigravity / CDP） ──
    if (p === '/api/browser/status' && req.method === 'GET') {
      const candidates = [
        { id: 'antigravity', name: 'Google Antigravity', path: path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'Antigravity.exe') },
        { id: 'chrome', name: 'Google Chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
        { id: 'chrome86', name: 'Google Chrome (x86)', path: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' },
        { id: 'edge', name: 'Microsoft Edge', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
        { id: 'edge64', name: 'Microsoft Edge (x64)', path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' },
      ];
      const detected = candidates.filter((c) => c.path && fs.existsSync(c.path));
      const mcpEnabled = hasChromeDevtoolsMcp();
      const stStatus = getBrowserLiveState(url.searchParams.get('session'));
      return json(res, 200, {
        detected,
        mcpEnabled,
        liveStreaming: stStatus.streaming,
        cdpPort: browserLive.port || getBrowserCdpPort(),
        liveUrl: stStatus.targetUrl || '',
        session: stStatus.key,
        headless: settings.browser?.headless !== false,
      });
    }

    if (p === '/api/browser/live/stream' && req.method === 'GET') {
      const st = getBrowserLiveState(url.searchParams.get('session'));
      res.socket?.setNoDelay?.(true);
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        ...(res._corsOrigin ? { 'access-control-allow-origin': res._corsOrigin, vary: 'Origin' } : {}),
      });
      res.write(': connected\n\n');
      if (st.idleStopTimer) { clearTimeout(st.idleStopTimer); st.idleStopTimer = null; }
      const write = (ev) => {
        if (res.writableEnded) return;
        try { res.write(`data: ${JSON.stringify(ev)}\n\n`); } catch { /* ignore */ }
      };
      st.sseClients.add(write);
      write(browserLiveStatusPayload(st));
      if (st.streaming && st.lastFrame) write(st.lastFrame);
      const recentCutoff = Date.now() - 4000;
      if (st.streaming) {
        for (const pev of st.recentPointers) {
          if (pev && pev.receivedAt >= recentCutoff) write(pev);
        }
      }

      const vw = Number(url.searchParams.get('vw') || 0);
      const vh = Number(url.searchParams.get('vh') || 0);
      if (vw > 0 && vh > 0 && typeof resizeBrowserViewport === 'function') {
        resizeBrowserViewport(st.key, vw, vh).catch(() => {});
      }
      const autoStart = url.searchParams.get('autoStart') !== '0';
      if (settings.browser?.liveStream !== false && (!st.streaming || autoStart)) {
        ensureScreencastActive(st.key, { autoLaunch: autoStart }).catch((err) => {
          write({ t: 'error', message: err.message });
        });
      }

      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 20000);
      req.on('close', () => {
        clearInterval(ping);
        st.sseClients.delete(write);
        if (!st.sseClients.size && !st.idleStopTimer) {
          st.idleStopTimer = setTimeout(() => {
            if (!st.sseClients.size) stopScreencast(st, false).catch(() => {});
          }, 400);
        }
      });
      return true;
    }

    if (p === '/api/browser/live/start' && req.method === 'POST') {
      try {
        const b = await readBody(req).catch(() => ({}));
        const st = await ensureScreencastActive(b.session || url.searchParams.get('session'), { autoLaunch: true });
        return json(res, 200, { ok: true, ...st });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (p === '/api/browser/live/stop' && req.method === 'POST') {
      try {
        const b = await readBody(req).catch(() => ({}));
        const st = getBrowserLiveState(b.session || url.searchParams.get('session'));
        await stopScreencast(st, false);
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (p === '/api/browser/live/resize' && req.method === 'POST') {
      try {
        const b = await readBody(req).catch(() => ({}));
        const vp = typeof resizeBrowserViewport === 'function'
          ? await resizeBrowserViewport(b.session || url.searchParams.get('session'), b.width, b.height)
          : null;
        return json(res, 200, { ok: true, viewport: vp });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (p === '/api/browser/live/input' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      const st = getBrowserLiveState(b.session || url.searchParams.get('session'));
      const liveClient = st.client;
      if (!liveClient || !liveClient.isOpen) return json(res, 400, { error: '实时浏览器未连接' });
      try {
        if (b.kind === 'mouse') {
          const x = Math.round(Number(b.x || 0));
          const y = Math.round(Number(b.y || 0));
          const button = b.button || 'left';
          if (b.type === 'click') {
            await liveClient.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }, 3000);
            await liveClient.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 }, 3000);
            await liveClient.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 }, 3000);
          } else {
            await liveClient.call('Input.dispatchMouseEvent', {
              type: String(b.type || 'mouseMoved'),
              x,
              y,
              button,
              clickCount: Number(b.clickCount || 1),
            }, 3000);
          }
        } else if (b.kind === 'wheel') {
          await liveClient.call('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: Math.round(Number(b.x || 0)),
            y: Math.round(Number(b.y || 0)),
            deltaX: Math.round(Number(b.deltaX || 0)),
            deltaY: Math.round(Number(b.deltaY || 0)),
          }, 3000);
        } else if (b.kind === 'text') {
          await liveClient.call('Input.insertText', { text: String(b.text || '') }, 3000);
        } else if (b.kind === 'key') {
          const key = String(b.key || '');
          const code = String(b.code || '');
          const vk = Number(b.keyCode || 0) || undefined;
          await liveClient.call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }, 3000);
          if (key.length === 1) {
            await liveClient.call('Input.dispatchKeyEvent', { type: 'char', text: key }, 3000);
          }
          await liveClient.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }, 3000);
        }
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (p === '/api/browser/launch' && req.method === 'POST') {
      const b = await readBody(req);
      const targetUrl = String(b.url || `http://${CFG.host}:${CFG.port}`).trim();
      const targetId = String(b.browser || '');
      const candidates = [
        { id: 'chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
        { id: 'chrome86', path: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' },
        { id: 'edge', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
        { id: 'edge64', path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' },
        { id: 'antigravity', path: path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'Antigravity.exe') },
      ];
      const chosen = (targetId && candidates.find((c) => c.id === targetId && fs.existsSync(c.path)))
        || candidates.find((c) => c.path && fs.existsSync(c.path));
      if (!chosen) return json(res, 404, { error: '本机未检测到 Chrome / Edge / Antigravity 浏览器' });
      const args = chosen.id === 'antigravity' ? [] : ['--new-window', targetUrl];
      const child = spawn(chosen.path, args, { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      return json(res, 200, { ok: true, launched: chosen.id, url: targetUrl });
    }

    if (p === '/api/gemini/embed' && req.method === 'GET') {
      const extensionDir = path.join(ROOT_DIR, 'extensions', 'gemini-embed');
      return json(res, 200, {
        ok: fs.existsSync(path.join(extensionDir, 'manifest.json')),
        extensionDir,
        installPage: 'edge://extensions/',
        isLocal: isLoopbackReq(req),
      });
    }

    if (p === '/api/gemini/embed' && req.method === 'POST') {
      if (!isLoopbackReq(req)) return json(res, 403, { error: '仅本机访问允许打开扩展安装位置' });
      const body = await readBody(req).catch(() => ({}));
      const extensionDir = path.join(ROOT_DIR, 'extensions', 'gemini-embed');
      if (!fs.existsSync(path.join(extensionDir, 'manifest.json'))) return json(res, 404, { error: '未找到 Gemini 内嵌扩展' });
      if (body.action === 'open-folder') {
        if (process.platform === 'win32') spawn('explorer.exe', [extensionDir], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        else if (process.platform === 'darwin') spawn('open', [extensionDir], { detached: true, stdio: 'ignore' }).unref();
        else spawn('xdg-open', [extensionDir], { detached: true, stdio: 'ignore' }).unref();
        return json(res, 200, { ok: true });
      }
      if (body.action === 'open-install-page') {
        if (process.platform !== 'win32') return json(res, 200, { ok: true, manual: true });
        const candidates = [
          ['msedge.exe', [process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES].filter(Boolean).map((base) => path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe')), 'edge://extensions/'],
          ['chrome.exe', [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean).map((base) => path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe')), 'chrome://extensions/'],
        ];
        for (const [, paths, installPage] of candidates) {
          const executable = paths.find((item) => fs.existsSync(item));
          if (!executable) continue;
          spawn(executable, ['--new-window', installPage], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
          return json(res, 200, { ok: true, installPage });
        }
        return json(res, 404, { error: '未找到 Edge 或 Chrome，请手动打开扩展管理页' });
      }
      return json(res, 400, { error: '不支持的扩展安装操作' });
    }

    return false;
  }

  return {
    handleBrowserRoute,
  };
}
