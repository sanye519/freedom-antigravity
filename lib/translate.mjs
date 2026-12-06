import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function normalizeTranslateEngine(value) {
  return String(value || '').trim().toLowerCase() === 'argos' ? 'argos' : 'hunyuan';
}


export function createTranslateService({ ROOT_DIR, settings, log }) {
  const TRANSLATE_PORT = Number(process.env.AGY_TRANSLATE_PORT || 7792);
  const HUNYUAN_PORT = Number(process.env.AGY_HUNYUAN_PORT || 7795);
  const HUNYUAN_DIR = process.env.AGY_HUNYUAN_DIR || path.join(os.homedir(), '.agy-translation-lab');
  const HUNYUAN_BIN = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const HUNYUAN_EXE = process.env.AGY_HUNYUAN_EXE || path.join(HUNYUAN_DIR, 'runtime', 'llama', HUNYUAN_BIN);
  const HUNYUAN_MODEL = process.env.AGY_HUNYUAN_MODEL || path.join(HUNYUAN_DIR, 'models', 'Hunyuan-MT-7B.Q4_K_M.gguf');
  let translateProc = null;
  let hunyuanProc = null;
  let translateStarting = null;
  const translateFailedUntil = { hunyuan: 0, argos: 0 };


  async function probeHttp(url, timeoutMs = 600) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return false;
      if (url.endsWith('/health')) {
        const j = await r.json();
        return Boolean(j && (j.ok || j.status === 'ok'));
      }
      return true;
    } catch { return false; }
  }

  async function probeTranslationHealth(engine, timeoutMs = 1200) {
    try {
      const r = await fetch(`http://127.0.0.1:${TRANSLATE_PORT}/health?engine=${engine}`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return false;
      const data = await r.json();
      return Boolean(data?.ok && normalizeTranslateEngine(data.engine) === engine);
    } catch { return false; }
  }

  function translationInstalled(engine) {
    const script = path.join(ROOT_DIR, 'translate-server.py');
    if (!fs.existsSync(script)) return false;
    return engine === 'argos' || (fs.existsSync(HUNYUAN_EXE) && fs.existsSync(HUNYUAN_MODEL));
  }

  function spawnTranslationProcess(command, args, name, cwd) {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.on('data', (d) => log(`[translate:${name}]`, String(d).trim().slice(-400)));
    child.stderr.on('data', (d) => log(`[translate:${name}]`, String(d).trim().slice(-400)));
    return child;
  }

  async function ensureTranslateSidecar(requestedEngine) {
    const engine = normalizeTranslateEngine(requestedEngine || settings.translateEngine);
    if (!translationInstalled(engine)) return false;
    if (await probeTranslationHealth(engine, engine === 'argos' ? 3000 : 700)) return true;
    if (translateStarting) {
      await translateStarting;
      return ensureTranslateSidecar(engine);
    }
    if (Date.now() < translateFailedUntil[engine]) return false;
    translateStarting = (async () => {
      if (engine === 'hunyuan') {
        const modelRunning = await probeHttp(`http://127.0.0.1:${HUNYUAN_PORT}/health`, 600);
        if (!modelRunning && (!hunyuanProc || hunyuanProc.exitCode !== null)) {
          hunyuanProc = spawnTranslationProcess(HUNYUAN_EXE, [
            '--model', HUNYUAN_MODEL, '--host', '127.0.0.1', '--port', String(HUNYUAN_PORT),
            '--device', process.env.AGY_HUNYUAN_DEVICE || 'Vulkan0', '--gpu-layers', '99',
            '--ctx-size', '8192', '--threads', '8', '--parallel', '1', '--jinja', '--cache-reuse', '256',
          ], 'hunyuan', path.dirname(HUNYUAN_EXE));
          hunyuanProc.on('exit', (code) => {
            log('[translate:hunyuan] exit', code);
            hunyuanProc = null;
          });
        }
      }
      if (!translateProc || translateProc.exitCode !== null) {
        const adapterScript = path.join(ROOT_DIR, 'translate-server.py');
        translateProc = spawn(process.env.AGY_PYTHON || 'python', [adapterScript], {
          cwd: ROOT_DIR, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
          env: { ...process.env, AGY_TRANSLATE_PORT: String(TRANSLATE_PORT), AGY_HUNYUAN_URL: `http://127.0.0.1:${HUNYUAN_PORT}` },
        });
        translateProc.stdout.on('data', (d) => log('[translate:adapter]', String(d).trim().slice(-400)));
        translateProc.stderr.on('data', (d) => log('[translate:adapter]', String(d).trim().slice(-400)));
        translateProc.on('exit', (code) => { log('[translate:adapter] exit', code); translateProc = null; });
      }
      const start = Date.now();
      const startupTimeout = engine === 'argos' ? 30000 : 90000;
      while (Date.now() - start < startupTimeout) {
        if (await probeTranslationHealth(engine, engine === 'argos' ? 3000 : 700)) {
          translateFailedUntil[engine] = 0;
          log(`[translate] ${engine === 'argos' ? 'Argos' : 'Hunyuan-MT-7B'} ready`, Date.now() - start, 'ms');
          return true;
        }
        if ((hunyuanProc && hunyuanProc.exitCode !== null) || (translateProc && translateProc.exitCode !== null)) break;
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
      translateFailedUntil[engine] = Date.now() + 30000;
      return false;
    })();
    try { return await translateStarting; } finally { translateStarting = null; }
  }


  async function localTranslate(text, requestedEngine, opts = {}) {
    if (!opts.ignoreThinkingToggle && settings.translateThinking === false) return null;
    const engine = normalizeTranslateEngine(requestedEngine || settings.translateEngine);
    if (!await ensureTranslateSidecar(engine)) return null;
    try {
      const r = await fetch(`http://127.0.0.1:${TRANSLATE_PORT}/translate`, {
        method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ text, engine }), signal: AbortSignal.timeout(engine === 'argos' ? 30000 : 245000),
      });
      if (!r.ok) return null;
      const data = await r.json();
      if (!data?.ok || typeof data.translated !== 'string') return null;
      return { translated: data.translated, srcLang: data.srcLang || 'en', engine: data.engine || engine, cached: Boolean(data.cached) };
    } catch (e) {
      log('[translate:request]', e?.message || e);
      return null;
    }
  }


  function stopTranslateSidecars() {
    try { if (translateProc && translateProc.exitCode === null) translateProc.kill(); } catch { /* ignore */ }
    try { if (hunyuanProc && hunyuanProc.exitCode === null) hunyuanProc.kill(); } catch { /* ignore */ }
  }

  return {
    normalizeTranslateEngine,
    probeTranslationHealth,
    translationInstalled,
    ensureTranslateSidecar,
    localTranslate,
    stopTranslateSidecars,
  };
}
