import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { findRepeatedOutputCycle } from '../lib/acp-events.mjs';
import { createModelCatalog, formatAcpModels } from '../lib/model-catalog.mjs';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const PORT = Number(process.env.AGY_SMOKE_PORT || 7799);
const BASE_URL = `http://127.0.0.1:${PORT}`;

function collectStaticCheckTargets() {
  const targets = [
    'server.mjs',
    'ask-mcp.mjs',
    'notify-nudge-hook.mjs',
    'tests/smoke.mjs',
  ].map((rel) => path.join(ROOT_DIR, rel));

  const walkJs = (dir, extRe) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkJs(full, extRe);
      else if (entry.isFile() && extRe.test(entry.name)) targets.push(full);
    }
  };
  walkJs(path.join(ROOT_DIR, 'lib'), /\.(?:mjs|js)$/);
  walkJs(path.join(ROOT_DIR, 'public'), /\.js$/);
  walkJs(path.join(ROOT_DIR, 'skills'), /\.(?:mjs|js)$/);
  return targets.filter((fp) => fs.existsSync(fp));
}

function runSyntaxChecks() {
  const files = collectStaticCheckTargets();
  for (const fp of files) {
    execFileSync(process.execPath, ['--check', fp], { stdio: 'pipe' });
  }
  const htmlPath = path.join(ROOT_DIR, 'public', 'dsh.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const scriptPaths = [...html.matchAll(/<script\s+src="(\/[^"?]+)(?:\?[^"]*)?"/gi)].map((m) => m[1]);
  assert.ok(scriptPaths.length >= 4, 'dsh.html lists frontend scripts');
  const combined = scriptPaths
    .map((rel) => fs.readFileSync(path.join(ROOT_DIR, 'public', rel.replace(/^\/+/, '')), 'utf8'))
    .join('\n;\n');
  new vm.Script(combined, { filename: 'dsh-combined-bundle.js' });

  const mobileHtmlPath = path.join(ROOT_DIR, 'public', 'm.html');
  const mobileHtml = fs.readFileSync(mobileHtmlPath, 'utf8');
  const mobileScripts = [...mobileHtml.matchAll(/<script\s+src="(\/[^"?]+)(?:\?[^"]*)?"/gi)].map((m) => m[1]);
  assert.ok(mobileScripts.length >= 4, 'm.html lists frontend scripts');
  const mobileCombined = mobileScripts
    .map((rel) => fs.readFileSync(path.join(ROOT_DIR, 'public', rel.replace(/^\/+/, '')), 'utf8'))
    .join('\n;\n');
  new vm.Script(mobileCombined, { filename: 'mobile-combined-bundle.js' });
  console.log(`[smoke] syntax & global bundle check passed (${files.length} files, ${scriptPaths.length} UI scripts)`);
}

function runModelCatalogChecks() {
  const formatted = formatAcpModels([
    { modelId: 'gemini-test', name: 'Gemini Test', maxContextSize: 123456 },
    { modelId: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen', maxContextSize: 1048576 },
    { modelId: 'kimi-test', name: 'Kimi Test' },
  ]);
  assert.equal(formatted[0].maxContextSize, 123456, 'ACP model explicit context limit');
  assert.equal(formatted[1].maxContextSize, 512000, 'Google official model capped to 512k');
  assert.equal(formatted[2].maxContextSize, 256000, 'ACP model inferred context limit');

  const catalog = createModelCatalog({
    settings: {
      customProviders: [{
        id: 'p_test',
        name: 'Test Provider',
        baseUrl: 'https://example.invalid/v1',
        models: [
          { model: 'custom-test', maxContextSize: 654321 },
          { model: 'k3.1-pro', maxContextSize: 1048576 },
        ],
      }],
    },
  });
  assert.equal(catalog.resolveModelMaxContext('custom:p_test:custom-test'), 654321, 'custom model context limit');
  assert.equal(catalog.resolveModelMaxContext('custom:p_test:k3.1-pro'), 1048576, 'k3.1-pro 1M context limit');
  assert.equal(catalog.listCustomModels()[0].maxContextSize, 654321, 'custom model listing context limit');
  console.log('[smoke] model catalog checks passed');
}

function buildTempFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-smoke-'));
  const dataDir = path.join(root, 'data');
  const sessionsDir = path.join(dataDir, 'sessions');
  const wsDir = path.join(root, 'workspace');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });

  fs.writeFileSync(
    path.join(wsDir, 'sample.csv'),
    'name,score\nalpha,100\nbeta,95\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(dataDir, 'settings.json'),
    JSON.stringify({
      cwd: wsDir,
      workspaces: [wsDir],
      translateThinking: false,
      autoApproveTools: true,
      customProviders: [{
        id: 'smoke',
        name: 'Smoke Provider',
        baseUrl: 'https://example.invalid/v1',
        models: [{ model: 'offline-placeholder', maxContextSize: 128000 }],
      }],
    }, null, 2),
    'utf8',
  );

  const sid = '11111111-2222-4333-8444-555555555555';
  const events = [];
  const baseTs = Date.now() - 3600 * 1000;
  for (let turn = 0; turn < 15; turn++) {
    const ts = baseTs + turn * 60000;
    const isFirst = turn === 0;
    const isLast = turn === 14;
    const userText = isFirst
      ? 'EARLY_SMOKE_KEYWORD check initial setup'
      : (isLast ? 'LATEST_SMOKE_KEYWORD verify final view' : `Turn ${turn + 1} routine message`);
    events.push({
      t: 'user',
      ts,
      msgId: `u-${turn + 1}`,
      text: userText,
      rawText: userText,
    });
    for (let j = 0; j < 18; j++) {
      events.push({
        t: 'tool',
        ts: ts + j * 100 + 10,
        id: `tool-${turn}-${j}`,
        kind: 'read',
        title: (isFirst && j === 0) ? 'Run notify_user hidden tool' : `Read sample file step ${j}`,
        status: 'completed',
        rawOutput: (isFirst && j === 1) ? 'EARLY_TOOL_MARKER output payload' : `ok step ${j}`,
      });
    }
    if (isFirst) {
      events.push({ t: 'thought', ts: ts + 2000, text: 'EARLY_THOUGHT_MARKER reasoning trace' });
      events.push({ t: 'ask', ts: ts + 2200, askId: 'ask-1', question: 'Confirm launch mode?', header: 'HIDDEN_HEADER_ONLY', chosenAnswer: 'Standard' });
    }
    events.push({
      t: 'chunk',
      ts: ts + 2500,
      text: isLast ? 'Final reply LATEST_CHUNK_MARKER completed.' : `Assistant reply for turn ${turn + 1}.`,
    });
    events.push({
      t: 'done',
      ts: ts + 3000,
      usage: { inputTokens: 120, outputTokens: 45 },
      meta: { ttftMs: 320, decodeTokens: 45, outTokens: 45 },
    });
  }

  fs.writeFileSync(
    path.join(sessionsDir, `${sid}.json`),
    JSON.stringify({ id: sid, events }, null, 2),
    'utf8',
  );
  fs.writeFileSync(
    path.join(dataDir, 'sessions-index.json'),
    JSON.stringify([{
      id: sid,
      cwd: wsDir,
      title: 'Smoke Fixture Session',
      model: 'gemini-4-hydrogen',
      mode: 'auto',
      archived: false,
      createdAt: baseTs,
      updatedAt: baseTs + 900000,
      turns: 15,
    }], null, 2),
    'utf8',
  );

  return { root, dataDir, wsDir, sid, sampleCsv: path.join(wsDir, 'sample.csv') };
}

async function waitForHealth(timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE_URL}/health`);
      if (r.ok) return await r.json();
    } catch (e) {
      lastErr = e;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${BASE_URL}/health: ${lastErr?.message || 'unknown error'}`);
}

async function fetchJson(reqPath, opts = {}) {
  const r = await fetch(`${BASE_URL}${reqPath}`, opts);
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* ignore */ }
  return { status: r.status, ok: r.ok, body, text };
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  const waited = await Promise.race([
    new Promise((resolve) => child.once('exit', () => resolve(true))),
    new Promise((resolve) => setTimeout(() => resolve(false), 2000)),
  ]);
  if (!waited && child.exitCode === null) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

async function runLiveSmoke() {
  const fixture = buildTempFixture();
  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      AGY_ACP_PORT: String(PORT),
      AGY_ACP_ISOLATED: '1',
      AGY_ACP_DATA_DIR: fixture.dataDir,
      AGY_AUTH_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderrBuf = '';
  child.stderr.on('data', (d) => { stderrBuf += d.toString(); if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000); });

  try {
    const health = await waitForHealth(8000);
    assert.equal(health.ok, true, '/health ok');

    // 1. Static shell & all referenced UI scripts
    const homeRes = await fetch(`${BASE_URL}/`);
    const homeHtml = await homeRes.text();
    assert.equal(homeRes.status, 200, '/ status 200');
    assert.ok(homeHtml.length > 500, '/ html non-empty');

    const cssRes = await fetch(`${BASE_URL}/dsh.css`);
    const cssText = await cssRes.text();
    assert.equal(cssRes.status, 200, '/dsh.css status 200');
    assert.ok(cssText.length > 500, '/dsh.css non-empty');

    const uiScriptUrls = [...homeHtml.matchAll(/<script\s+src="(\/[^"]+)"/gi)].map((m) => m[1]);
    assert.ok(uiScriptUrls.length >= 4, 'HTML declares script tags');
    for (const srcUrl of uiScriptUrls) {
      const r = await fetch(`${BASE_URL}${srcUrl}`);
      const txt = await r.text();
      assert.equal(r.status, 200, `${srcUrl} status 200`);
      assert.ok(txt.length > 100, `${srcUrl} non-empty`);
    }

    const mobileRes = await fetch(`${BASE_URL}/m`);
    const mobileHtml = await mobileRes.text();
    assert.equal(mobileRes.status, 200, '/m status 200');
    assert.ok(mobileHtml.includes('/m.webmanifest'), '/m links PWA manifest');
    const mfRes = await fetch(`${BASE_URL}/m.webmanifest`);
    assert.equal(mfRes.status, 200, '/m.webmanifest status 200');
    const swRes = await fetch(`${BASE_URL}/m-sw.js`);
    assert.equal(swRes.status, 200, '/m-sw.js status 200');

    // 2. State & sessions list
    const stRes = await fetchJson('/api/state');
    assert.equal(stRes.status, 200, '/api/state 200');
    assert.ok(Array.isArray(stRes.body?.models), '/api/state models array');

    const listRes = await fetchJson('/api/sessions');
    assert.equal(listRes.status, 200, '/api/sessions 200');
    assert.ok(listRes.body?.data?.some((x) => x.id === fixture.sid), 'synthetic session listed');

    // 3. Partial tail session load + outline + history pagination
    const tailRes = await fetchJson(`/api/session/${fixture.sid}?tail=100`);
    assert.equal(tailRes.status, 200, '/api/session?tail=100 200');
    assert.equal(tailRes.body.hasMoreHistory, true, 'hasMoreHistory true');
    assert.ok(tailRes.body.eventsOffset > 0, 'eventsOffset > 0');
    assert.equal(tailRes.body.turnOutline?.length, 15, 'turnOutline has 15 turns');

    const tailTurnsRes = await fetchJson(`/api/session/${fixture.sid}?tailTurns=2`);
    assert.equal(tailTurnsRes.status, 200, '/api/session?tailTurns=2 200');
    assert.equal(tailTurnsRes.body.hasMoreHistory, true, 'tailTurns=2 hasMoreHistory true');
    assert.equal(tailTurnsRes.body.omittedUserTurns, 13, 'tailTurns=2 keeps latest 2 turns');
    assert.equal(tailTurnsRes.body.events?.filter((e) => e?.t === 'user').length, 2, 'tailTurns=2 returns 2 user turns');

    const histRes = await fetchJson(`/api/session/${fixture.sid}/history?before=${tailRes.body.eventsOffset}&limit=100`);
    assert.equal(histRes.status, 200, '/api/session/history 200');
    assert.ok(histRes.body.events?.length > 0, 'history batch non-empty');

    const ctxRes = await fetchJson(`/api/session/${fixture.sid}/context`);
    assert.equal(ctxRes.status, 200, '/api/session/:id/context 200');
    assert.equal(ctxRes.body?.sessionId, fixture.sid, '/context returns matching sessionId');
    assert.equal(ctxRes.body?.maxContext, 512000, '/context reports 512k maxContext for Google model');
    assert.equal(ctxRes.body?.autoCompactTokens, 512000, '/context reports 512k autoCompactTokens for Google model');
    assert.ok(Array.isArray(ctxRes.body?.items), '/context returns items breakdown');

    const collapseRes = await fetchJson(`/api/session/${fixture.sid}/collapse`, { method: 'POST' });
    assert.equal(collapseRes.status, 200, '/api/session/:id/collapse 200');
    assert.equal(collapseRes.body?.ok, true, '/collapse ok');

    // 4. Lightweight full-session search
    const earlySearch = await fetchJson(`/api/session/${fixture.sid}/search?q=EARLY_SMOKE_KEYWORD`);
    assert.equal(earlySearch.status, 200, '/search early 200');
    assert.ok(earlySearch.body.total >= 1, 'early user keyword found');
    assert.ok(earlySearch.body.matches[0].turnEventIndex < tailRes.body.eventsOffset, 'hit is in unloaded history');

    const toolSearch = await fetchJson(`/api/session/${fixture.sid}/search?q=EARLY_TOOL_MARKER`);
    assert.equal(toolSearch.status, 200, '/search tool 200');
    assert.equal(toolSearch.body.matches?.[0]?.kind, 'tool', 'tool keyword found');

    const emptySearch = await fetchJson(`/api/session/${fixture.sid}/search?q=`);
    assert.equal(emptySearch.status, 200);
    assert.equal(emptySearch.body.total, 0, 'empty query returns 0');

    const hiddenToolSearch = await fetchJson(`/api/session/${fixture.sid}/search?q=${encodeURIComponent('Run notify_user')}`);
    assert.equal(hiddenToolSearch.status, 200);
    assert.equal(hiddenToolSearch.body.total, 0, 'hidden internal tool excluded');

    // 5. Skills, Token Ledger, Quota, Browser Status
    const skillsRes = await fetchJson(`/api/skills?cwd=${encodeURIComponent(fixture.wsDir)}`);
    assert.equal(skillsRes.status, 200, '/api/skills 200');
    assert.ok(Array.isArray(skillsRes.body?.skills), 'skills array');

    const dNow = new Date();
    const todayStr = `${dNow.getFullYear()}-${String(dNow.getMonth() + 1).padStart(2, '0')}-${String(dNow.getDate()).padStart(2, '0')}`;
    const ledgerBadRes = await fetchJson('/api/token-usage');
    assert.equal(ledgerBadRes.status, 400, '/api/token-usage without range -> 400');
    const ledgerRes = await fetchJson(`/api/token-usage?start=${todayStr}&end=${todayStr}`);
    assert.equal(ledgerRes.status, 200, '/api/token-usage 200');
    assert.equal(ledgerRes.body?.ok, true, '/api/token-usage ok');

    const quotaRes = await fetchJson('/api/quota');
    assert.equal(quotaRes.status, 200, '/api/quota 200');
    assert.ok(quotaRes.body?.gateway && quotaRes.body?.account, '/api/quota payload complete');

    const browserRes = await fetchJson('/api/browser/status');
    assert.equal(browserRes.status, 200, '/api/browser/status 200');
    assert.ok(Array.isArray(browserRes.body?.detected), 'browser detected array');

    // 6. Workspace FS list + Document/Spreadsheet preview
    const fsListRes = await fetchJson(`/api/fs/list?cwd=${encodeURIComponent(fixture.wsDir)}`);
    assert.equal(fsListRes.status, 200, '/api/fs/list 200');
    assert.ok(fsListRes.body?.entries?.some((e) => e.name === 'sample.csv'), 'sample.csv listed');

    const prevRes = await fetchJson(`/api/fs/local-preview?path=${encodeURIComponent(fixture.sampleCsv)}`);
    assert.equal(prevRes.status, 200, '/api/fs/local-preview 200');
    assert.equal(prevRes.body?.ok, true, 'csv preview ok');

    // 7. Provider HTTP validation (proxy-http + readBody + json)
    const badProvRes = await fetchJson('/api/providers/models', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'ftp://invalid.example', type: 'openai', apiKey: '' }),
    });
    assert.equal(badProvRes.status, 400, '/api/providers/models invalid scheme -> 400');
    assert.equal(badProvRes.body?.ok, false);

    // 8. Wave 2 routes: settings, fs dirs/tree/read, gemini embed, attachments upload+get, internal session read
    const settingsRes = await fetchJson('/api/settings');
    assert.equal(settingsRes.status, 200, '/api/settings 200');
    assert.ok(settingsRes.body?.settings?.cwd, 'settings.cwd present');
    assert.ok(settingsRes.body?.settings?.translateEngine, 'settings.translateEngine present');

    const dirsRes = await fetchJson(`/api/fs/dirs?path=${encodeURIComponent(fixture.wsDir)}`);
    assert.equal(dirsRes.status, 200, '/api/fs/dirs 200');
    assert.ok(Array.isArray(dirsRes.body?.dirs), 'dirs array');

    const treeRes = await fetchJson(`/api/fs/tree?cwd=${encodeURIComponent(fixture.wsDir)}`);
    assert.equal(treeRes.status, 200, '/api/fs/tree 200');
    assert.ok(Array.isArray(treeRes.body?.nodes) && treeRes.body.nodes.some((n) => n.name === 'sample.csv'), 'tree lists sample.csv');

    const fsReadRes = await fetchJson(`/api/fs/read?cwd=${encodeURIComponent(fixture.wsDir)}&file=sample.csv`);
    assert.equal(fsReadRes.status, 200, '/api/fs/read 200');
    assert.ok(String(fsReadRes.body?.content || '').includes('alpha'), 'fs/read sample.csv content');

    const embedRes = await fetchJson('/api/gemini/embed');
    assert.equal(embedRes.status, 200, '/api/gemini/embed 200');
    assert.equal(typeof embedRes.body?.isLocal, 'boolean', 'gemini/embed isLocal boolean');
    assert.equal(embedRes.body?.remoteStreamAvailable, undefined, 'gemini/embed drops remoteStreamAvailable');
    const removedStreamRes = await fetch(`${BASE_URL}/api/gemini-web/live/stream`);
    assert.equal(removedStreamRes.status, 404, '/api/gemini-web/live/stream removed (404)');
    const removedStartRes = await fetch(`${BASE_URL}/api/gemini-web/live/start`, { method: 'POST' });
    assert.equal(removedStartRes.status, 404, '/api/gemini-web/live/start removed (404)');

    const uploadPayload = 'hello-wave2-smoke';
    const uploadRes = await fetchJson('/api/attachments/upload', {
      method: 'POST',
      headers: { 'x-file-name': 'note.txt', 'x-file-mime': 'text/plain' },
      body: uploadPayload,
    });
    assert.equal(uploadRes.status, 200, '/api/attachments/upload 200');
    assert.equal(uploadRes.body?.ok, true, 'attachment upload ok');
    assert.ok(uploadRes.body?.attachment?.url, 'attachment url returned');

    const attFetch = await fetch(`${BASE_URL}${uploadRes.body.attachment.url}`);
    const attText = await attFetch.text();
    assert.equal(attFetch.status, 200, 'uploaded attachment GET 200');
    assert.equal(attText, uploadPayload, 'uploaded attachment body round-trips cleanly');

    const internalReadRes = await fetchJson('/_internal/session/read', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: fixture.sid, max_turns: 3 }),
    });
    assert.equal(internalReadRes.status, 200, '/_internal/session/read 200');
    assert.equal(internalReadRes.body?.ok, true, 'internal session read ok');
    assert.equal(internalReadRes.body?.turns?.length, 3, 'internal session read returned 3 turns');

    // 9. Wave 3 session lifecycle & SSE stream
    const createdRes = await fetchJson('/api/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: fixture.wsDir }),
    });
    assert.equal(createdRes.status, 200, 'POST /api/session 200');
    const newId = createdRes.body?.session?.id;
    assert.ok(newId, 'created session has id');

    const afterCreateList = await fetchJson('/api/sessions');
    assert.equal(afterCreateList.status, 200);
    assert.ok(afterCreateList.body?.data?.some((x) => x.id === newId), 'created session listed in /api/sessions');

    const notifyRes = await fetchJson('/_internal/notify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: newId, title: 'Smoke Note', message: 'Wave 3 notify check' }),
    });
    assert.equal(notifyRes.status, 200, '/_internal/notify 200');
    assert.equal(notifyRes.body?.ok, true, '/_internal/notify ok');

    const sseAc = new AbortController();
    const sseTimer = setTimeout(() => sseAc.abort(), 3000);
    try {
      const sseRes = await fetch(`${BASE_URL}/api/sessions/stream`, { signal: sseAc.signal });
      assert.equal(sseRes.status, 200, '/api/sessions/stream 200');
      assert.ok(String(sseRes.headers.get('content-type') || '').includes('text/event-stream'), 'SSE content-type');
      const reader = sseRes.body.getReader();
      let sseChunkText = '';
      while (!sseChunkText.includes('"sessions"')) {
        const { value, done } = await reader.read();
        if (done) break;
        sseChunkText += new TextDecoder().decode(value);
      }
      assert.ok(sseChunkText.includes('"sessions"'), 'SSE stream emitted initial sessions event');
    } finally {
      clearTimeout(sseTimer);
      try { sseAc.abort(); } catch { /* ignore */ }
    }

    const delRes = await fetchJson(`/api/session/${newId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200, 'DELETE /api/session 200');
    const afterDelList = await fetchJson('/api/sessions');
    assert.equal(afterDelList.status, 200);
    assert.ok(!afterDelList.body?.data?.some((x) => x.id === newId), 'deleted session removed from /api/sessions');

    // 10. Fixed pinned session ordering + reorder-pinned
    const p1 = (await fetchJson('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: fixture.wsDir }) })).body?.session?.id;
    const p2 = (await fetchJson('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: fixture.wsDir }) })).body?.session?.id;
    assert.ok(p1 && p2, 'two test sessions created for pin order');
    await fetchJson(`/api/session/${p1}/pin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pinned: true }) });
    await fetchJson(`/api/session/${p2}/pin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pinned: true }) });
    await new Promise((r) => setTimeout(r, 20));
    // Updating p2 timestamp must NOT jump p2 ahead of p1
    await fetchJson(`/api/session/${p2}/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Pinned Two Updated' }) });
    const pinnedList1 = (await fetchJson('/api/sessions')).body?.data?.filter((x) => x.pinned) || [];
    assert.ok(pinnedList1.findIndex((x) => x.id === p1) < pinnedList1.findIndex((x) => x.id === p2), 'pinned order stays fixed after p2 update');

    const reord = await fetchJson('/api/sessions/reorder-pinned', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [p2, p1] }),
    });
    assert.equal(reord.status, 200, 'reorder-pinned 200');
    const pinnedList2 = (await fetchJson('/api/sessions')).body?.data?.filter((x) => x.pinned) || [];
    assert.ok(pinnedList2.findIndex((x) => x.id === p2) < pinnedList2.findIndex((x) => x.id === p1), 'reorder-pinned updates order');
    await fetchJson(`/api/session/${p1}`, { method: 'DELETE' });
    await fetchJson(`/api/session/${p2}`, { method: 'DELETE' });

    // 11. Gitee token masking & on-demand skill/internal endpoint
    const saveGitee = await fetchJson('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ gitee: { token: 'smoke_secret_token_9876', baseUrl: 'https://gitee.com' } }),
    });
    assert.equal(saveGitee.status, 200, 'save gitee token 200');
    assert.equal(saveGitee.body?.settings?.gitee?.tokenSet, true, 'gitee tokenSet true');
    assert.equal(saveGitee.body?.settings?.gitee?.token, '••••9876', 'gitee token masked in publicSettings');
    const giteeStatus = await fetchJson('/_internal/gitee', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status' }),
    });
    assert.equal(giteeStatus.status, 200, '/_internal/gitee status 200');
    assert.equal(giteeStatus.body?.configured, true, 'gitee internal status configured');
    assert.equal(JSON.stringify(giteeStatus.body).includes('smoke_secret_token_9876'), false, 'raw token never returned by /_internal/gitee');
    assert.ok(skillsRes.body?.skills?.some((sk) => sk.name === 'gitee-repo'), 'gitee-repo skill discovered');

    // 12. Logged-out state hides Google ACP models and blocks Google model execution
    const setLoggedOut = await fetchJson('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: { loggedOut: true } }),
    });
    assert.equal(setLoggedOut.status, 200, 'set loggedOut 200');
    const stLoggedOut = await fetchJson('/api/state');
    assert.equal(stLoggedOut.status, 200, '/api/state while loggedOut 200');
    assert.equal(stLoggedOut.body?.agyReady, false, 'agyReady false when loggedOut');
    assert.equal(
      (stLoggedOut.body?.models || []).some((m) => !m.custom),
      false,
      'no non-custom Google ACP models exposed when loggedOut',
    );
    const sGoogle = await fetchJson('/api/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: fixture.wsDir, model: 'gemini-4-hydrogen-high' }),
    });
    const gSid = sGoogle.body?.session?.id;
    assert.ok(gSid, 'google model session created for loggedOut test');
    const blockedPrompt = await fetchJson(`/api/session/${gSid}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(blockedPrompt.status, 400, 'Google model prompt blocked when loggedOut');
    assert.equal(blockedPrompt.body?.needAgyLogin, true, 'needAgyLogin flag returned');
    const blockedSide = await fetchJson('/api/side-chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'hi', model: 'gemini-4-hydrogen-high', cwd: fixture.wsDir }),
    });
    assert.equal(blockedSide.status, 400, 'Google model side-chat blocked when loggedOut');
    assert.equal(blockedSide.body?.needAgyLogin, true, 'side-chat needAgyLogin flag returned');
    await fetchJson(`/api/session/${gSid}`, { method: 'DELETE' });

    console.log('[smoke] live API smoke suite passed (all assertions green)');
  } catch (err) {
    if (stderrBuf) console.error('[smoke] child stderr:\n' + stderrBuf);
    throw err;
  } finally {
    await stopChild(child);
    try { fs.rmSync(fixture.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function runAuthSmoke() {
  const authPort = PORT + 1;
  const authBase = `http://127.0.0.1:${authPort}`;
  const fixture = buildTempFixture();
  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      AGY_ACP_PORT: String(authPort),
      AGY_ACP_ISOLATED: '1',
      AGY_ACP_DATA_DIR: fixture.dataDir,
      AGY_ACCESS_PASSCODE: 'smoke-pass-check-9',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  try {
    const deadline = Date.now() + 8000;
    let health = null;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`${authBase}/health`);
        if (r.ok) { health = await r.json(); break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(health?.ok, true, 'auth server /health ok');

    const unauthState = await fetch(`${authBase}/api/state`);
    assert.equal(unauthState.status, 401, 'unauthenticated /api/state returns 401');

    const badLogin = await fetch(`${authBase}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passcode: 'wrong-pass' }),
    });
    assert.equal(badLogin.status, 401, 'wrong passcode login returns 401');

    const okLogin = await fetch(`${authBase}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passcode: 'smoke-pass-check-9', remember: true }),
    });
    assert.equal(okLogin.status, 200, 'valid passcode login returns 200');
    const cookieHeader = String(okLogin.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookieHeader.includes('agy_auth='), 'login sets agy_auth cookie');

    const authedState = await fetch(`${authBase}/api/state`, { headers: { cookie: cookieHeader } });
    assert.equal(authedState.status, 200, 'authenticated /api/state returns 200');

    const logoutRes = await fetch(`${authBase}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: cookieHeader },
    });
    assert.equal(logoutRes.status, 200, 'logout returns 200');
    assert.ok(String(logoutRes.headers.get('set-cookie') || '').includes('Max-Age=0'), 'logout clears cookie');
    console.log('[smoke] auth gate smoke suite passed');
  } finally {
    await stopChild(child);
    try { fs.rmSync(fixture.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function runRepetitionGuardChecks() {
  const hbThought = 'Preparing styles...\n\n' + 'Still writing promo.css styles...\n\n'.repeat(16);
  assert.equal(findRepeatedOutputCycle(hbThought, 'thought'), null, 'thought heartbeats should not trip repetition guard');

  const twiceThought = 'x'.repeat(850) + '\n' + 'Checking layout block A for the intro scene alignment and font loading with explicit detail.\n'.repeat(2);
  assert.equal(findRepeatedOutputCycle(twiceThought, 'thought'), null, 'two similar reasoning lines should not trip repetition guard');

  const runawayThought = 'This is a stuck thought paragraph repeating infinitely in a loop right now without progress. '.repeat(12);
  assert.ok(findRepeatedOutputCycle(runawayThought, 'thought'), 'true runaway thought loop should still trigger repetition stop');

  const twiceChunk = '- Check list item alpha with explicit length over eighty characters for formatting\n'.repeat(2) + 'Done checking.';
  assert.equal(findRepeatedOutputCycle(twiceChunk, 'chunk'), null, 'two normal list lines should not trip chunk guard');

  const runawayChunk = 'Looping output line stuck repeating indefinitely without stopping.\n'.repeat(8);
  assert.ok(findRepeatedOutputCycle(runawayChunk, 'chunk'), 'true runaway chunk loop should trigger repetition stop');
  console.log('[smoke] repetition guard checks passed');
}

runSyntaxChecks();
runModelCatalogChecks();
runRepetitionGuardChecks();
await runLiveSmoke();
await runAuthSmoke();
