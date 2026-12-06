import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';
import { defaultAgyExe, validCwd } from './keystore-settings.mjs';
import { classifyAttachmentKind, formatAttachmentBytes, inspectSavedAttachment, isInsideRootPath } from './routes-fs-attachments.mjs';

export function createAcpRuntime({
  UPLOADS_DIR,
  CFG,
  log,
  settings,
  saveSettings,
  syncAgyTokenStores,
  pushDebug,
  askOn,
  buildUserNotes,
  hasChromeDevtoolsMcp,
  hasExtraMcps,
  buildMcpServers,
  panelSessions,
  ensureSessionLoaded,
  scheduleSaveSessions,
  addMetricStep,
  reportedGenerationTokens,
  buildDshTurnMeta,
  resetTurnMetrics,
  finalizeSessionStepsOnCleanDone,
  publicSwarm,
  ensureSessionSwarm,
  emitTo,
  emitSession,
  clearUnsolicitedBusy,
  isSessionTurnActive,
  handleUpdate,
  handlePermission,
  resolveModelMaxContext,
  listCustomModels,
  parseCustomModel,
  publicQueue,
  countRunningSubagents,
  getSessionAwaitingKind,
  notifySessionsListChanged,
  submitPlanApprovalInSession,
  saveSessionImages,
  coalesceHistoryTurns,
  buildReferencedSessionsContext,
  runCustomPrompt,
  bustModelCaches,
  recordTokenUsage,
  customAborts,
  ensureCdpBrowser,
  subagentPerms,
  stopSubagent,
  bindWarmSlot,
}) {
  const agents = new Map();
  const pendingAgents = new Map();
  let sideChatAgent = null;
  let pendingSideChatAgent = null;
  const sideChatAcpSessions = new Map();     // tabId -> { agent, sideSid, cwd, modelId, thought, mainSid, mainTurnCursor, lastUsedAt, busy }
  const sideChatCustomSnapshots = new Map(); // tabId -> { mainSid, cwd, initialCtxText, mainTurnCursor, lastUsedAt }
  const SIDE_CHAT_TTL_MS = 20 * 60 * 1000;
  const SIDE_CHAT_MAX_SESSIONS = 12;

  async function getAgent(cwd) {
    const key = path.resolve(validCwd(cwd) ? cwd : settings.cwd);
    const existing = agents.get(key);
    if (existing && existing.alive) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    if (existing && !existing.alive) agents.delete(key);
    if (pendingAgents.has(key)) return pendingAgents.get(key);

    const p = createAgent(key).then((a) => {
      a.lastUsedAt = Date.now();
      agents.set(key, a);
      pendingAgents.delete(key);
      evictAgents(key);
      return a;
    }, (err) => {
      pendingAgents.delete(key);
      throw err;
    });
    pendingAgents.set(key, p);
    return p;
  }

  function isAgentInUse(agent) {
    if (!agent) return false;
    for (const s of panelSessions.values()) {
      if (s.agent === agent && isSessionTaskBusy(s)) return true;
      for (const sub of (s.subagents?.values() || [])) {
        if (sub && sub.status === 'running' && sub._agent === agent) return true;
      }
    }
    return false;
  }

  function evictAgents(protectedKey = '') {
    if (agents.size <= CFG.maxAgents) return;
    const sorted = [...agents.entries()].sort((x, y) => x[1].lastUsedAt - y[1].lastUsedAt);
    const defaultKey = path.resolve(settings.cwd);
    const safeProtected = protectedKey ? path.resolve(protectedKey) : '';
    while (agents.size > CFG.maxAgents && sorted.length) {
      const [k, a] = sorted.shift();
      if (k === defaultKey || k === safeProtected || pendingAgents.has(k) || isAgentInUse(a)) continue;
      agents.delete(k);
      try { a.proc.kill(); } catch { /* ignore */ }
      log('[agent] evicted', k);
    }
  }

  function restartAgentForCwd(cwd) {
    const key = path.resolve(cwd);
    const a = agents.get(key);
    if (!a) return false;
    agents.delete(key);
    try { a.alive = false; a.proc?.kill(); } catch { /* ignore */ }
    log('[agent] recovery restart', key);
    return true;
  }

  function isRecoverableStartError(err) {
    const msg = String(err?.message || err || '');
    return /Failed to start Antigravity conversation|not logged into Antigravity|session.*not found|conversation.*not found|Failed to create conversation|ACP connection closed|initialized by another opener/i.test(msg);
  }

  function isTransientPromptError(err) {
    const msg = String(err?.message || err || '');
    return /API error.*EOF|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|network socket disconnected|fetch failed/i.test(msg);
  }

  function closeSideChatAcpEntry(tabId) {
    const key = String(tabId || '').trim();
    if (!key) return;
    sideChatCustomSnapshots.delete(key);
    const entry = sideChatAcpSessions.get(key);
    if (!entry) return;
    sideChatAcpSessions.delete(key);
    subagentPerms.delete(entry.sideSid);
    try {
      const set = entry.agent?.updateSink?.get(entry.sideSid);
      if (set) entry.agent.updateSink.delete(entry.sideSid);
    } catch { /* ignore */ }
    try {
      entry.agent?.conn?.agent?.request('session/close', { sessionId: entry.sideSid }, { timeout: 4000 }).catch(() => {});
    } catch { /* ignore */ }
  }

  function pruneSideChatPools() {
    const now = Date.now();
    for (const [key, entry] of [...sideChatAcpSessions.entries()]) {
      if (!entry.busy && (!entry.agent?.alive || (now - entry.lastUsedAt) > SIDE_CHAT_TTL_MS)) {
        closeSideChatAcpEntry(key);
      }
    }
    while (sideChatAcpSessions.size > SIDE_CHAT_MAX_SESSIONS) {
      let oldestKey = null;
      let oldestTs = Infinity;
      for (const [key, entry] of sideChatAcpSessions.entries()) {
        if (!entry.busy && entry.lastUsedAt < oldestTs) {
          oldestTs = entry.lastUsedAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      closeSideChatAcpEntry(oldestKey);
    }
    for (const [key, snap] of [...sideChatCustomSnapshots.entries()]) {
      if ((now - snap.lastUsedAt) > SIDE_CHAT_TTL_MS) {
        sideChatCustomSnapshots.delete(key);
      }
    }
    while (sideChatCustomSnapshots.size > SIDE_CHAT_MAX_SESSIONS) {
      let oldestKey = null;
      let oldestTs = Infinity;
      for (const [key, snap] of sideChatCustomSnapshots.entries()) {
        if (snap.lastUsedAt < oldestTs) {
          oldestTs = snap.lastUsedAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      sideChatCustomSnapshots.delete(oldestKey);
    }
  }

  async function getSideChatAgent(forceRecreate = false, targetCwd = '') {
    const baseCwd = validCwd(targetCwd)
      ? path.resolve(targetCwd)
      : (validCwd(settings.cwd) ? path.resolve(settings.cwd) : path.resolve(os.homedir()));
    const cwdChanged = Boolean(sideChatAgent && path.resolve(sideChatAgent.cwd || '') !== baseCwd);
    if (forceRecreate || cwdChanged) {
      const old = sideChatAgent;
      sideChatAgent = null;
      for (const [key, entry] of [...sideChatAcpSessions.entries()]) {
        if (entry.agent === old) closeSideChatAcpEntry(key);
      }
      if (old?.proc) {
        try { old.proc.kill(); } catch { /* ignore */ }
      }
    }
    if (sideChatAgent && sideChatAgent.alive && path.resolve(sideChatAgent.cwd || '') === baseCwd) {
      sideChatAgent.lastUsedAt = Date.now();
      return sideChatAgent;
    }
    if (pendingSideChatAgent && !cwdChanged && !forceRecreate) return pendingSideChatAgent;
    const p = createAgent(baseCwd).then((a) => {
      sideChatAgent = a;
      if (pendingSideChatAgent === p) pendingSideChatAgent = null;
      return a;
    }, (err) => {
      if (pendingSideChatAgent === p) pendingSideChatAgent = null;
      throw err;
    });
    pendingSideChatAgent = p;
    return p;
  }

  async function restartAllAgents() {
    try { await syncAgyTokenStores(); } catch { /* ignore */ }
    bustModelCaches();
    for (const key of [...sideChatAcpSessions.keys()]) {
      closeSideChatAcpEntry(key);
    }
    sideChatCustomSnapshots.clear();
    for (const [, a] of agents) {
      try { a.proc.kill(); } catch { /* ignore */ }
    }
    agents.clear();
    pendingAgents.clear();
    if (sideChatAgent?.proc) {
      try { sideChatAgent.proc.kill(); } catch { /* ignore */ }
    }
    sideChatAgent = null;
    pendingSideChatAgent = null;
    for (const s of panelSessions.values()) {
      s.agent = null;
      s.sid = null;
      if (s.events?.some((e) => e?.t === 'user' || e?.t === 'chunk') || Number(s._turnsCount || 0) > 0) {
        s._needsContextReplay = true;
      }
    }
  }

  async function handleReadTextFile({ params }) {
    const filePath = String(params?.path || '');
    const raw = await fs.promises.readFile(filePath, 'utf8');
    if (params?.line == null && params?.limit == null) return { content: raw };
    const lines = raw.split(/\r?\n/);
    const start = Math.max(0, (Number(params.line) || 1) - 1);
    const limit = params.limit != null ? Math.max(0, Number(params.limit)) : lines.length;
    return { content: lines.slice(start, start + limit).join('\n') };
  }

  async function handleWriteTextFile({ params }) {
    const filePath = String(params?.path || '');
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, String(params?.content ?? ''), 'utf8');
    return {};
  }

  async function createAgent(cwd) {
    const t0 = Date.now();
    const exe = settings.agyExe || defaultAgyExe();
    const env = { ...process.env };
    if (CFG?.port && !env.AGY_ACP_PORT) env.AGY_ACP_PORT = String(CFG.port);
    if (settings.proxy) {
      env.HTTPS_PROXY = settings.proxy;
      env.HTTP_PROXY = settings.proxy;
      env.https_proxy = settings.proxy;
      env.http_proxy = settings.proxy;
      const bypassList = '127.0.0.1,localhost,::1,.local,.bilibili.com,.bilivideo.com,.hdslb.com,.cn,.baidu.com,api.deepseek.com,api.kimi.com,api.moonshot.cn,open.bigmodel.cn,api.minimaxi.com,dashscope.aliyuncs.com';
      env.NO_PROXY = bypassList;
      env.no_proxy = bypassList;
    }

    const proc = spawn(exe, ['acp', '--stdio'], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe),
    });

    const agent = {
      cwd, proc, conn: null, lastUsedAt: Date.now(),
      caps: { models: [], modes: [], commands: [] },
      updateSink: new Map(),
      perm: new Map(),
      alive: true,
    };

    const spawnErrPromise = new Promise((_, reject) => {
      proc.once('error', (err) => {
        agent.alive = false;
        log('[agy:spawn-err]', cwd, err.message);
        reject(new Error(`启动 agy 失败 (${exe}): ${err.message}`));
      });
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d) => {
      const t = d.trim();
      if (t) {
        log('[agy:err]', cwd, t.slice(0, 300));
        pushDebug('acp', 'stderr', { cwd, text: t.slice(0, 500) });
        if (/attempt\s*\d+|EOF|retrying|429|timeout|reset|ECONN|socket hang up/i.test(t)) {
          for (const s of panelSessions.values()) {
            if (s.agent === agent && s.busy) {
              emitTo(s, { t: 'phase', phase: 'retrying', detail: t.slice(0, 120), ts: Date.now() });
            }
          }
        }
      }
    });

    proc.on('exit', (code) => {
      agent.alive = false;
      if (agents.get(cwd) === agent) agents.delete(cwd);
      log('[agy:exit]', cwd, code);
      pushDebug('acp', 'exit', { cwd, code });
      for (const [, entry] of agent.perm) {
        const fn = typeof entry === 'function' ? entry : entry?.done;
        if (typeof fn === 'function') fn({ outcome: { outcome: 'cancelled' } });
      }
      agent.perm.clear();
      for (const s of panelSessions.values()) {
        if (s.subagents && s.subagents.size > 0) {
          for (const sub of s.subagents.values()) {
            if (sub && sub._agent === agent) {
              sub._agent = null;
              sub._sid = null;
              sub.resumable = false;
            }
          }
        }
        if (s.agent !== agent) continue;
        s.agent = null;
        s.sid = null;
        if (s.events?.some((e) => e?.t === 'user' || e?.t === 'chunk') || Number(s._turnsCount || 0) > 0) {
          s._needsContextReplay = true;
        }
        for (const [, done] of s.asks) done('');
        s.asks.clear();
        clearUnsolicitedBusy(s);
        if (s.activeTools) s.activeTools.clear();
        if (s.busy) {
          s.busy = false;
          emitSession(s, { t: 'error', message: 'agy 进程已退出' });
          emitSession(s, { t: 'done', stopReason: 'error', usage: null });
        }
        notifySessionsListChanged();
      }
    });

    const app = acp.client({ name: 'agy-acp-panel' })
      .onRequest('session/request_permission', (ctx) => handlePermission(agent, ctx))
      .onRequest('fs/read_text_file', handleReadTextFile)
      .onRequest('fs/write_text_file', handleWriteTextFile)
      .onNotification('session/update', (ctx) => handleUpdate(agent, ctx));

    const stream = acp.ndJsonStream(Writable.toWeb(proc.stdin), Readable.toWeb(proc.stdout));
    const conn = app.connect(stream);
    agent.conn = conn;

    try {
      const initRes = await Promise.race([
        conn.agent.request('initialize', {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
        }, { timeout: 60000 }),
        spawnErrPromise,
      ]);
      agent.caps.authMethods = Array.isArray(initRes?.authMethods) ? initRes.authMethods : [];
    } catch (err) {
      agent.alive = false;
      try { proc.kill(); } catch { /* ignore */ }
      throw err;
    }

    log('[agent] ready', cwd, `${Date.now() - t0}ms`);
    return agent;
  }

  function bustWarmSessions() {
    for (const a of agents.values()) {
      a.warmSession = null;
      a.warmCreatedAt = 0;
    }
  }

  function warmNextSession(agent) {
    if (!agent?.alive || agent.warmPromise || agent.warmSession) return;
    const warmSlot = 'slot_' + crypto.randomUUID().slice(0, 8);
    agent.warmPromise = agent.conn.agent.request('session/new', { cwd: agent.cwd, mcpServers: buildMcpServers('', true, { warmSlot }) }, { timeout: 60000 })
      .then(async (r) => {
        if (!agent.alive || !r?.sessionId) return null;
        if (!agent.caps.models.length) {
          agent.caps.models = r.models?.availableModels || [];
          agent.caps.modes = r.modes?.availableModes || [];
        }
        r.__warmSlot = warmSlot;
        const targetMode = settings.defaultPlanMode ? 'plan' : settings.defaultPermissionMode;
        if (targetMode && targetMode !== r.modes?.currentModeId) {
          try {
            await agent.conn.agent.request('session/set_mode', { sessionId: r.sessionId, modeId: targetMode }, { timeout: 15000 });
            r.__warmMode = targetMode;
          } catch { /* ignore */ }
        } else if (r.modes?.currentModeId) {
          r.__warmMode = r.modes.currentModeId;
        }
        const idleNow = [...panelSessions.values()].every((x) => !x.busy);
        const defModel = settings.defaultModel && !parseCustomModel(settings.defaultModel) ? settings.defaultModel : null;
        const defThought = settings.defaultThinking || null;
        if (idleNow && defModel && agent.alive) {
          try {
            const mr = await agent.conn.agent.request(
              'session/set_config_option',
              { sessionId: r.sessionId, configId: 'model', value: defModel },
              { timeout: 15000 },
            );
            const curM = (mr?.configOptions || []).find((c) => c.id === 'model')?.currentValue;
            r.__warmModel = curM || defModel;
            agent._activeModel = r.__warmModel;
            if (defThought && agent.alive) {
              try {
                await agent.conn.agent.request(
                  'session/set_config_option',
                  { sessionId: r.sessionId, configId: 'thought_level', value: defThought },
                  { timeout: 15000 },
                );
                r.__warmThought = defThought;
                agent._activeThought = defThought;
              } catch { /* ignore */ }
            }
          } catch { /* ignore */ }
        }
        if (!agent.alive) return null;
        agent.warmSession = r;
        agent.warmCreatedAt = Date.now();
        return r;
      })
      .catch(() => null)
      .finally(() => { agent.warmPromise = null; });
  }

  async function ensureCaps(agent) {
    if (agent.caps.models.length) return agent.caps;
    const r = agent.warmSession || await agent.conn.agent.request('session/new', { cwd: agent.cwd, mcpServers: buildMcpServers('', true) }, { timeout: 120000 });
    agent.caps.models = r.models?.availableModels || [];
    agent.caps.modes = r.modes?.availableModes || [];
    if (!agent.warmSession && !hasExtraMcps()) {
      agent.warmSession = r;
      agent.warmCreatedAt = Date.now();
    }
    log('[caps]', agent.cwd, 'models=' + agent.caps.models.length, 'modes=' + agent.caps.modes.length);
    return agent.caps;
  }

  async function applySessionModel(s, model, level) {
    if (model) s.preferredModel = model;
    if (level !== undefined && level !== null && level !== '') s.preferredThought = level;
    else if (model && level === '') s.preferredThought = null;
    if (parseCustomModel(model)) {
      s.model = model;
      s.thought = level || null;
      s._appliedModel = model;
      s._appliedThought = s.thought;
      scheduleSaveSessions();
      return;
    }
    if (!s.agent || !s.sid) {
      if (model) s.model = model;
      if (level) s.thought = level;
      scheduleSaveSessions();
      return;
    }
    // ACP config writes share session state. Apply model and thought sequentially so
    // a thought/mode response cannot overwrite the model selected by the user.
    if (model && (s._appliedModel !== model || s.agent._activeModel !== model)) {
      const r = await s.agent.conn.agent.request(
        'session/set_config_option',
        { sessionId: s.sid, configId: 'model', value: model },
        { timeout: 20000 },
      );
      const cur = (r?.configOptions || []).find((c) => c.id === 'model')?.currentValue;
      s.model = cur || model;
      s.preferredModel = s.model;
      s._appliedModel = s.model;
      s.agent._activeModel = s.model;
    }
    if (level && (s._appliedThought !== level || s.agent._activeThought !== level)) {
      try {
        await s.agent.conn.agent.request(
          'session/set_config_option',
          { sessionId: s.sid, configId: 'thought_level', value: level },
          { timeout: 20000 },
        );
        s.thought = level;
        s.preferredThought = level;
        s._appliedThought = level;
        s.agent._activeThought = level;
      } catch (e) { log('[thought_level] skip', e.message); }
    }
    scheduleSaveSessions();
  }

  async function requestSessionNew(agent, mcps, attempts = 3) {
    for (let i = 0; i < attempts; i += 1) {
      try {
        return await agent.conn.agent.request(
          'session/new',
          { cwd: agent.cwd, mcpServers: mcps },
          { timeout: 120000 },
        );
      } catch (e) {
        const msg = String(e?.message || e);
        const retryable = /initialized by another opener|Failed to start Antigravity conversation|Failed to create conversation/i.test(msg);
        if (i === attempts - 1 || !retryable) throw e;
        log('[session:new] retry', i + 1, msg.slice(0, 160));
        await new Promise((r) => setTimeout(r, 350 * (i + 1)));
      }
    }
    return null;
  }

  async function bindAcpSession(s, opts = {}) {
    const agent = opts.dedicatedAgent || await getAgent(s.cwd);
    if (!opts.dedicatedAgent) s.agent = agent;
    if (hasChromeDevtoolsMcp() && settings.browser?.liveStream !== false) {
      // Launch headless browser in background so it does not block the first prompt
      ensureCdpBrowser({ autoLaunch: true }).catch(() => {});
    }
    const mcps = buildMcpServers(s.id, false, { cwd: s.cwd });
    const skipWarm = Boolean(opts.skipWarm || s._skipWarmOnce);
    s._skipWarmOnce = false;
    const warmFresh = Boolean(agent.warmSession && (!agent.warmCreatedAt || (Date.now() - agent.warmCreatedAt) < 180000));
    if (agent.warmSession && !warmFresh) {
      agent.warmSession = null;
      agent.warmCreatedAt = 0;
    }
    const canUseWarm = !skipWarm
      && [...panelSessions.values()].filter((x) => x.busy && x.id !== s.id).length === 0;
    let r = null;
    let fromWarm = false;
    if (canUseWarm && agent.warmSession) {
      r = agent.warmSession;
      agent.warmSession = null;
      agent.warmCreatedAt = 0;
      fromWarm = true;
    } else if (canUseWarm && agent.warmPromise) {
      try { await agent.warmPromise; } catch { /* ignore */ }
      if (agent.warmSession && (!agent.warmCreatedAt || (Date.now() - agent.warmCreatedAt) < 180000)) {
        r = agent.warmSession;
        agent.warmSession = null;
        agent.warmCreatedAt = 0;
        fromWarm = true;
      }
    }
    if (!r && s.sid) {
      try {
        const lr = await agent.conn.agent.request(
          'session/load',
          { sessionId: s.sid, cwd: agent.cwd, mcpServers: mcps },
          { timeout: 120000 },
        );
        if (lr && typeof lr === 'object') {
          r = { ...lr, sessionId: s.sid };
          log('[session:load] restored', s.id, s.sid);
        }
      } catch (e) {
        log('[session:load] fallback to new', s.id, e?.message || e);
        s.sid = null;
        s._needsContextReplay = true;
      }
    }
    if (!r) {
      r = await requestSessionNew(agent, mcps);
      fromWarm = false;
    }
    if (!agent.caps.models.length) {
      agent.caps.models = r.models?.availableModels || [];
      agent.caps.modes = r.modes?.availableModes || [];
    }
    s.agent = agent;
    s.sid = r.sessionId;
    if (fromWarm && r.__warmSlot && typeof bindWarmSlot === 'function') {
      bindWarmSlot(r.__warmSlot, s.id);
    }
    scheduleSaveSessions(s.id);
    // Re-attach existing SSE listeners to the new agent's updateSink
    if (s.sse.size) {
      if (!agent.updateSink.has(s.sid)) agent.updateSink.set(s.sid, new Set());
      const set = agent.updateSink.get(s.sid);
      for (const w of s.sse) set.add(w);
    }
    const targetMode = s.mode || (settings.defaultPlanMode ? 'plan' : settings.defaultPermissionMode);
    const currentKnownMode = fromWarm ? (r.__warmMode || r.modes?.currentModeId) : r.modes?.currentModeId;
    if (targetMode && targetMode !== currentKnownMode) {
      try {
        await agent.conn.agent.request('session/set_mode', { sessionId: s.sid, modeId: targetMode }, { timeout: 15000 });
        s.mode = targetMode;
      } catch (e) { log('[mode] fail', e.message); }
    } else if (targetMode) {
      s.mode = targetMode;
    }
    if (fromWarm && r.__warmModel) {
      s._appliedModel = r.__warmModel;
      agent._activeModel = r.__warmModel;
      if (r.__warmThought) {
        s._appliedThought = r.__warmThought;
        agent._activeThought = r.__warmThought;
      }
    }
    if (s.model && !parseCustomModel(s.model)) {
      await applySessionModel(s, s.model, s.thought).catch((e) => { log('[model:bind] fail', e.message); });
    }
    setTimeout(() => warmNextSession(agent), 30);
    return r;
  }

  async function createPanelSession(opts = {}) {
    const id = crypto.randomUUID();
    const cwd = path.resolve(validCwd(opts.cwd) ? opts.cwd : settings.cwd);
    const targetModel = opts.model || settings.defaultModel || null;
    const targetLevel = opts.level || settings.defaultThinking || null;
    const targetMode = opts.modeId || (settings.defaultPlanMode ? 'plan' : settings.defaultPermissionMode) || 'default';

    const s = {
      id, sid: null, agent: null, cwd,
      title: '新会话',
      model: targetModel,
      thought: targetLevel,
      preferredModel: targetModel,
      preferredThought: targetLevel,
      mode: targetMode,
      pinned: false,
      done: false,
      emoji: '',
      unread: false,
      archived: false,
      archivedAt: null,
      sse: new Set(),
      events: [],
      userLog: [],
      _turnsCount: 0,
      _eventsLoaded: true,
      busy: false,
      turnStart: 0,
      asks: new Map(),
      usageTotals: { inputTokens: 0, outputTokens: 0 },
      lastCtxUsed: 0,
      compactions: [],
      steps: [],
      swarm: null,
      bgTasks: new Map(),
      subagents: new Map(),
      subagentSeq: 0,
      queue: [],
      goal: null,
      _activeTurnPromise: null,
      _turnCancelMode: null,
      _turnTextBuf: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    panelSessions.set(id, s);

    if (!parseCustomModel(targetModel)) {
      try {
        const r = await bindAcpSession(s);
        if (!s.model) {
          const cfgModel = (r.configOptions || []).find((c) => c.id === 'model')?.currentValue;
          s.model = r.models?.currentModelId || cfgModel || null;
        }
      } catch (e) {
        if (!listCustomModels().length) {
          panelSessions.delete(id);
          throw e;
        }
        log('[session:acp-fallback]', e.message);
      }
    }

    scheduleSaveSessions(id);
    return s;
  }

  function abortActiveTurn(s, mode = 'user') {
    s._turnCancelMode = mode;
    clearUnsolicitedBusy(s);
    if (s.activeTools) s.activeTools.clear();
    if (s._turnBgWaitAbort) {
      try { s._turnBgWaitAbort.abort(); } catch { /* ignore */ }
      s._turnBgWaitAbort = null;
    }
    for (const [askId, done] of s.asks) {
      if (mode === 'user' || mode === 'revert' || mode === 'steer') {
        const stored = Array.isArray(s.events) ? s.events.find((x) => x.t === 'ask' && x.askId === askId) : null;
        if (stored && stored.chosenAnswer == null) stored.chosenAnswer = '';
        emitTo(s, { t: 'ask_dismiss', askId });
      }
      done('');
    }
    s.asks.clear();
    if (s.customPerm) {
      for (const [, done] of [...s.customPerm]) done({ outcome: { outcome: 'cancelled' } });
      s.customPerm.clear();
    }
    if (s.agent?.perm && s.sid) {
      for (const [permId, entry] of [...s.agent.perm]) {
        if (typeof entry === 'function' || entry?.sid === s.sid) {
          const fn = typeof entry === 'function' ? entry : entry.done;
          s.agent.perm.delete(permId);
          if (typeof fn === 'function') fn({ outcome: { outcome: 'cancelled' } });
        }
      }
    }
    for (const [, sub] of (s.subagents || [])) {
      if (sub.status === 'running' && (mode === 'user' || mode === 'revert' || !sub.background)) {
        stopSubagent(s, sub.id, mode === 'user' ? '主会话已取消' : '主会话已重置');
      }
    }
    const ac = customAborts.get(s.id);
    if (ac) ac.abort();
    if (s.agent && s.sid) {
      s.agent.conn.agent.notify('session/cancel', { sessionId: s.sid }).catch(() => {});
    }
    if (typeof s._onTurnCancelSignal === 'function') {
      try { s._onTurnCancelSignal(mode); } catch { /* ignore */ }
    }
    notifySessionsListChanged();
  }

  function isSessionTaskBusy(s) {
    return Boolean(s && (isSessionTurnActive(s) || countRunningSubagents(s) > 0));
  }

  function maybeDrainSessionQueue(s, { forceSteer = false } = {}) {
    if (!s || !Array.isArray(s.queue) || s.queue.length === 0) return false;
    if (!forceSteer && isSessionTaskBusy(s)) return false;
    if (!forceSteer && s._queueAutoPaused) return false;
    const nextItem = s.queue.shift();
    s._queueAutoPaused = false;
    emitTo(s, { t: 'queue', queue: publicQueue(s), paused: false });
    scheduleSaveSessions(s.id);
    launchSessionTurn(s, nextItem);
    return true;
  }

  function shouldContinueTurnForBgWait(s, r) {
    if (!s || s._turnCancelMode) return false;
    const sr = r?.stopReason || 'end_turn';
    if (sr !== 'end_turn') return false;
    const tailText = String(s._turnTextAfterLastTool || '').trim();
    if (s._turnPendingSchedule && tailText.length < 24) return true;
    if (s._turnPendingNativeBg && tailText.length === 0) return true;
    return false;
  }

  function waitForBgTurnWindow(s, waitMs) {
    return new Promise((resolve) => {
      const ac = new AbortController();
      s._turnBgWaitAbort = ac;
      let settled = false;
      let sawActivity = false;
      let mainTimer = null;
      let quietTimer = null;
      const finish = (aborted) => {
        if (settled) return;
        settled = true;
        if (mainTimer) clearTimeout(mainTimer);
        if (quietTimer) clearTimeout(quietTimer);
        if (s._turnBgWaitAbort === ac) s._turnBgWaitAbort = null;
        s._onUnsolicitedTurnActivity = null;
        resolve({ aborted: Boolean(aborted), sawActivity });
      };
      const scheduleQuietSettle = () => {
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = setTimeout(() => {
          if (s.activeTools && s.activeTools.size > 0) {
            scheduleQuietSettle();
            return;
          }
          finish(false);
        }, 3200);
      };
      s._onUnsolicitedTurnActivity = () => {
        sawActivity = true;
        if (mainTimer) { clearTimeout(mainTimer); mainTimer = null; }
        scheduleQuietSettle();
      };
      ac.signal.addEventListener('abort', () => finish(true), { once: true });
      mainTimer = setTimeout(() => finish(false), Math.max(1500, Number(waitMs) || 5000));
    });
  }

  function steerSessionTurn(s, item) {
    if (!Array.isArray(s.queue)) s.queue = [];
    s._queueAutoPaused = false;
    s.queue.unshift(item);
    emitTo(s, { t: 'queue', queue: publicQueue(s), paused: false });
    scheduleSaveSessions(s.id);
    abortActiveTurn(s, 'steer');
  }

  function buildGoalStartPrompt(goal, userText) {
    const crit = goal.criteria ? `\n完成标准：${goal.criteria}` : '';
    return [
      `[Goal 状态机已启动 · 第 1/${goal.maxTurns} 轮]`,
      `目标：${goal.objective}${crit}`,
      `执行约定：请自主分步推进并验证。每轮结束时若全部标准已达成并验证，请在回复末尾输出 [[GOAL_DONE: 简明完成结论]]；若遇权限/外部依赖等卡点无法继续，请输出 [[GOAL_STUCK: 原因说明]]；若尚未完成请直接汇报本轮进度，系统会自动发起下一轮推进。`,
      userText ? `\n当前补充指令：\n${userText}` : '',
    ].filter(Boolean).join('\n');
  }

  function buildGoalContinuePrompt(goal) {
    const nextTurn = (goal.turns || 0) + 1;
    const crit = goal.criteria ? `\n完成标准：${goal.criteria}` : '';
    return [
      `[Goal 自动推进 · 第 ${nextTurn}/${goal.maxTurns} 轮]`,
      `目标：${goal.objective}${crit}`,
      `请基于目前状态继续推进下一步并验证：若全部完成请总结并在末尾输出 [[GOAL_DONE: 简明结论]]；若受阻无法推进请输出 [[GOAL_STUCK: 原因说明]]；否则继续推进本轮步骤。`,
    ].join('\n');
  }

  function updateGoalAfterTurn(s, { turnText, stopReason, usage, cancelMode }) {
    const g = s.goal;
    if (!g || g.status !== 'running') return;
    g.turns = Number(g.turns || 0) + 1;
    const turnTok = Number(usage?.inputTokens || 0) + Number(usage?.outputTokens || 0);
    g.tokens = Number(g.tokens || 0) + turnTok;
    g.updatedAt = Date.now();

    const txt = String(turnText || '');
    const doneMatch = txt.match(/\[\[GOAL_DONE(?::\s*([^\]]*))?\]\]/i) || txt.match(/(?:^|\n)\s*GOAL_DONE\s*(?::\s*(.+))?$/);
    const stuckMatch = txt.match(/\[\[GOAL_STUCK(?::\s*([^\]]*))?\]\]/i);

    if (doneMatch) {
      g.status = 'completed';
      g.conclusion = String(doneMatch[1] || '目标已完成并验证').trim().slice(0, 400);
      g.lastReason = g.conclusion;
      emitTo(s, { t: 'goal', goal: g });
      return;
    }
    if (stuckMatch) {
      g.status = 'stuck';
      g.lastReason = String(stuckMatch[1] || '执行受阻，等待人工介入').trim().slice(0, 300);
      emitTo(s, { t: 'goal', goal: g });
      return;
    }
    if (cancelMode === 'user' || cancelMode === 'pause' || stopReason === 'cancelled' || stopReason === 'error' || stopReason === 'repetition') {
      g.status = 'paused';
      g.lastReason = stopReason === 'repetition'
        ? '检测到重复输出已自动中止，可点击继续推进'
        : (stopReason === 'error' ? '回合执行异常，已自动暂停' : '已暂停，可点击继续推进');
      emitTo(s, { t: 'goal', goal: g });
      return;
    }
    if (g.turns >= g.maxTurns) {
      g.status = 'paused';
      g.lastReason = `已达到最大轮次上限 (${g.maxTurns} 轮)，自动暂停以控制额度`;
      emitTo(s, { t: 'goal', goal: g });
      return;
    }
    if (g.tokens >= g.maxTokens) {
      g.status = 'paused';
      g.lastReason = `已达到 Token 上限 (${Math.round(g.tokens / 1000)}k)，自动暂停以控制额度`;
      emitTo(s, { t: 'goal', goal: g });
      return;
    }
    if (Date.now() - g.startedAt >= g.maxDurationMs) {
      g.status = 'paused';
      g.lastReason = '已达到运行时长上限，自动暂停以控制额度';
      emitTo(s, { t: 'goal', goal: g });
      return;
    }
    emitTo(s, { t: 'goal', goal: g });
  }

  function launchSessionTurn(s, item) {
    ensureSessionLoaded(s);
    const text = String(item?.text || '').trim();
    const images = Array.isArray(item?.images) ? item.images.slice(0, 20) : [];
    const files = Array.isArray(item?.files) ? item.files.slice(0, 20) : [];
    const modelDirective = String(item?.modelDirective || '').trim();
    const isGoalAuto = Boolean(item?.isGoalAuto);

    const fileRefs = files.map((f, idx) => {
      let resolvedSize = Number(f?.size || 0);
      const resolvedContent = !f?.url && typeof f?.content === 'string' && f.content ? f.content.slice(0, 200000) : '';
      const savedPath = String(f?.savedPath || '').trim();
      const isUploadedAtt = Boolean(savedPath && String(f?.url || '').startsWith('/api/attachments/') && isInsideRootPath(savedPath, UPLOADS_DIR));
      if (isUploadedAtt && fs.existsSync(savedPath)) {
        try {
          const fresh = inspectSavedAttachment({
            id: String(f?.id || ''),
            name: String(f?.name || path.basename(savedPath)),
            mimeType: f?.mimeType,
            savedPath,
            sourcePath: f?.sourcePath || '',
            includeImageData: false,
          });
          resolvedSize = Number(fresh.size || resolvedSize);
          if (typeof fresh.content === 'string' && fresh.content) f.content = fresh.content;
        } catch { /* ignore */ }
      }
      if (resolvedSize) f.size = resolvedSize;
      return {
        id: String(f?.id || `file-${Date.now().toString(36)}-${idx + 1}`),
        name: String(f?.name || 'file').slice(0, 140),
        size: resolvedSize,
        mimeType: String(f?.mimeType || 'application/octet-stream').slice(0, 100),
        kind: String(f?.kind || classifyAttachmentKind(f?.name, f?.mimeType)),
        ...(savedPath ? { savedPath } : {}),
        ...(f?.sourcePath ? { sourcePath: String(f.sourcePath) } : {}),
        ...(f?.url ? { url: String(f.url) } : {}),
        ...(resolvedContent ? { content: resolvedContent } : {}),
        ...(Number(f?.archiveTotal || 0) > 0 ? { archiveTotal: Number(f.archiveTotal) } : {}),
      };
    });

    const fileAttachmentBlock = files.length
      ? files.map((f) => {
        const name = String(f?.name || 'file').slice(0, 140);
        const size = Number(f?.size || 0);
        const sizeTxt = size ? formatAttachmentBytes(size) : '';
        const savedPath = String(f?.savedPath || '').trim();
        const sourcePath = String(f?.sourcePath || '').trim();
        const kind = String(f?.kind || classifyAttachmentKind(name, f?.mimeType));
        const raw = typeof f?.content === 'string' ? f.content.slice(0, 200000) : '';
        const metaBits = [sizeTxt, f?.mimeType && f.mimeType !== 'application/octet-stream' ? f.mimeType : ''].filter(Boolean);
        const pathPart = savedPath ? ` | 本地路径: ${savedPath}` : (sourcePath ? ` | 原路径: ${sourcePath}` : '');
        const header = `[附件${kind === 'folder' ? '文件夹' : '文件'}: ${name}${metaBits.length ? ` (${metaBits.join(', ')})` : ''}${pathPart}]`;
        if (raw) {
          return `${header}\n\`\`\`\n${raw}\n\`\`\``;
        }
        const extraLines = [];
        if (Array.isArray(f?.archiveEntries) && f.archiveEntries.length) {
          const total = Number(f?.archiveTotal || f.archiveEntries.length);
          extraLines.push(`压缩包内含 ${total} 项（部分预览）：${f.archiveEntries.slice(0, 20).join(', ')}${total > 20 ? ' …' : ''}`);
        }
        if (savedPath) {
          extraLines.push(kind === 'folder'
            ? '该文件夹位于上述本地路径，你可以直接读取或检索其中的文件。'
            : '该文件已真实保存到上述本地路径，你可以直接使用文件或终端工具读取、解压或处理它。');
        }
        return extraLines.length ? `${header}\n${extraLines.join('\n')}` : header;
      }).join('\n\n')
      : '';

    const effectiveText = (!isGoalAuto && s.goal && s.goal.status === 'running' && s.goal.turns === 0)
      ? buildGoalStartPrompt(s.goal, text)
      : text;

    const modelInputText = [
      modelDirective,
      effectiveText,
      fileAttachmentBlock,
    ].filter(Boolean).join('\n\n');

    const displaySummary = isGoalAuto
      ? `目标自动推进 · 第 ${(s.goal?.turns || 0) + 1}/${s.goal?.maxTurns || 10} 轮`
      : (text || (files.length ? `[附带 ${files.length} 个文件]` : '[图片]'));

    s.userLog.push(displaySummary);
    if (!isGoalAuto && s.title === '新会话' && settings.autoSessionTitle !== false) {
      s.title = (text || files[0]?.name || '图片对话').replace(/\s+/g, ' ').slice(0, 28) || '新会话';
      emitTo(s, { t: 'title', title: s.title });
    }
    resetTurnMetrics(s);
    clearUnsolicitedBusy(s);
    s.busy = true;
    s._queueAutoPaused = false;
    s._turnCancelMode = null;
    s._turnPlanApprovalEmitted = false;
    if (!item?._isAutoResume && !s.isSubagent) {
      s.interruptedTurn = {
        startedAt: Date.now(),
        text: text.slice(0, 1200),
        isGoalAuto: Boolean(isGoalAuto),
        goalWasRunning: Boolean(s.goal && s.goal.status === 'running'),
      };
      s._hasInterruptedTurn = true;
      s._interruptedTurnConsumed = false;
    } else {
      s.interruptedTurn = null;
      s._hasInterruptedTurn = false;
      s._interruptedTurnConsumed = true;
    }
    notifySessionsListChanged();
    const imageRefs = saveSessionImages(s.id, images);
    s.turnStart = Date.now();
    s.turnStartPerf = performance.now();
    const userEv = {
      t: 'user',
      msgId: String(item?.id || crypto.randomUUID().slice(0, 8)),
      text: displaySummary,
      ...(text !== displaySummary ? { rawText: text } : {}),
      ...(item?.quote ? { quote: item.quote } : {}),
      ts: s.turnStart,
      ...(isGoalAuto ? { isGoalAuto: true, goalTurn: (s.goal?.turns || 0) + 1 } : {}),
      imagesCount: images.length || undefined,
      images: imageRefs.length ? imageRefs : undefined,
      filesCount: files.length || undefined,
      files: fileRefs.length ? fileRefs : undefined,
    };
    s._lastUserEvent = userEv;
    emitSession(s, userEv);

    const isSwarmInvocation = Boolean((modelDirective && /蜂群模式/.test(modelDirective)) || /^\s*\/swarm(?:\s|$)/i.test(text));
    if (isSwarmInvocation) {
      ensureSessionSwarm(s, text, '蜂群协作');
      emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
    }
    const isPlanActive = s.mode === 'plan';
    const isSwarmActive = Boolean(isSwarmInvocation || s.swarm?.active);
    const acpEffectiveInputText = (!parseCustomModel(s.model) && isSwarmInvocation && !/^\s*\/swarm\b/i.test(modelInputText))
      ? `/swarm\n${modelInputText}`
      : modelInputText;

    const refSessionPrefix = settings.crossSessionEnabled !== false
      ? buildReferencedSessionsContext(s, acpEffectiveInputText)
      : '';
    const custom = parseCustomModel(s.model);
    const p = (async () => {
      let stopReason = 'end_turn';
      let usage = null;
      let errCaught = null;
      let turnEndedIncomplete = false;
      const quotaRefreshTimer = setInterval(() => {
        if (!s.busy) return;
        emitTo(s, { t: 'quota_hint', ts: Date.now() });
      }, 45000);
      try {
        let r;
        if (custom) {
          if (s.sid) {
            s._needsCustomBridgeReplay = true;
            if (s._customBridgeStartTurn == null) {
              s._customBridgeStartTurn = Math.max(0, coalesceHistoryTurns(s.events, Math.max(0, s.events.length - 1)).length);
            }
          }
          const ac = new AbortController();
          customAborts.set(s.id, ac);
          const customNotes = buildUserNotes(true, { cwd: s.cwd, includeSkillsHint: true, planMode: isPlanActive, swarmMode: isSwarmActive });
          const customBody = refSessionPrefix ? (refSessionPrefix + (modelInputText || '')) : modelInputText;
          const customPromptText = customNotes
            ? (customBody ? customBody + '\n\n' + customNotes : customNotes)
            : customBody;
          try {
            r = await runCustomPrompt(s, custom, customPromptText, images, ac);
          } finally {
            customAborts.delete(s.id);
          }
        } else {
          if (Boolean(settings.account?.loggedOut) && !String(settings.activeGoogleAccountId || '').trim()) {
            throw new Error('当前已退出反重力 CLI 账号，请先登录后再使用 Google 模型（或切换到其他自定义模型）');
          }
          const initialNeedsReplay = Boolean(s._needsContextReplay);
          const initialNeedsCustomBridge = Boolean(s._needsCustomBridgeReplay && !initialNeedsReplay);
          const buildPromptBlocks = (withReplay, withCustomBridge) => {
            let ctxPrefix = '';
            if (withReplay) {
              const compactions = Array.isArray(s.compactions) ? s.compactions : [];
              const latestComp = compactions[compactions.length - 1] || null;
              const allTurns = coalesceHistoryTurns(s.events, Math.max(0, s.events.length - 1));
              const activeTurns = allTurns
                .filter((t) => !latestComp || t.turnIndex >= latestComp.beforeTurnIndex)
                .slice(-12);
              const replayParts = [];
              if (latestComp?.summary) replayParts.push(`[早期上下文摘要]\n${latestComp.summary}`);
              for (const t of activeTurns) {
                if (t.user) replayParts.push(`User: ${t.user}`);
                if (t.assistant) replayParts.push(`Assistant: ${t.assistant.slice(0, 1800)}`);
              }
              if (replayParts.length) {
                ctxPrefix = `[已回退并恢复的上下文历史]\n${replayParts.join('\n')}\n\n[当前用户输入]\n`;
              }
            } else if (withCustomBridge) {
              const allTurns = coalesceHistoryTurns(s.events, Math.max(0, s.events.length - 1));
              const startIdx = Math.max(0, Number(s._customBridgeStartTurn || 0));
              const bridgeTurns = allTurns.slice(startIdx).slice(-8);
              const bridgeParts = [];
              for (const t of bridgeTurns) {
                if (t.user) bridgeParts.push(`User: ${t.user}`);
                if (t.assistant) bridgeParts.push(`Assistant: ${t.assistant.slice(0, 2000)}`);
              }
              if (bridgeParts.length) {
                ctxPrefix = `[跨模型对话同步：以下回合刚由其他自定义渠道模型在同一会话中完成，请无缝衔接继续]\n${bridgeParts.join('\n')}\n\n[当前用户输入]\n`;
              }
            }
            const out = [];
            const fullUser = ctxPrefix + refSessionPrefix + (acpEffectiveInputText || '');
            const rawNotes = buildUserNotes(true, { cwd: s.cwd, includeSkillsHint: true, planMode: isPlanActive, swarmMode: isSwarmActive });
            const notesHash = rawNotes
              ? crypto.createHash('sha1').update(rawNotes).digest('hex').slice(0, 12)
              : '';
            const needNotes = Boolean(rawNotes) && (
              withReplay
              || withCustomBridge
              || !s.sid
              || s._lastNotesSid !== s.sid
              || s._lastNotesHash !== notesHash
              || Number(s._turnsSinceNotes || 0) >= 5
            );
            const acpNotes = needNotes ? rawNotes : '';
            const promptText = acpNotes ? (fullUser ? fullUser + '\n\n' + acpNotes : acpNotes) : fullUser;
            if (promptText) out.push({ type: 'text', text: promptText });
            for (const im of images) {
              if (im?.data && im?.mimeType) out.push({ type: 'image', data: im.data, mimeType: im.mimeType });
            }
            return { blocks: out, injectedNotes: needNotes, notesHash };
          };

          const resetStepMetrics = (nowPerf) => {
            s.llmStartPerf = nowPerf;
            s.prepMs = Math.max(0, Math.round(nowPerf - (s.turnStartPerf || nowPerf)));
            // Reset live model timing right before session/prompt so any session/load replay never produces 0ms TTFT
            s.firstChunkPerf = 0;
            s.firstThoughtPerf = 0;
            s.lastThoughtPerf = 0;
            s._acpStepStartPerf = nowPerf;
            s._acpStepFirstPerf = 0;
            s._acpStepFirstStreamPerf = 0;
            s._acpStepLastStreamPerf = 0;
            s._acpStepToolEmitPerf = 0;
            s._acpStepHasStream = false;
            s._lastPromptActivityPerf = nowPerf;
          };

          const STREAM_IDLE_CONTINUE_PROMPT = '[系统自动重连：上一步模型响应连续 90 秒无输出，已自动取消卡住的请求并重连。请从刚才中断处继续完成本回合剩余任务，切勿重复已成功执行的操作。]';

          const buildMidTurnRecoveryBlocks = () => {
            const compactions = Array.isArray(s.compactions) ? s.compactions : [];
            const latestComp = compactions[compactions.length - 1] || null;
            const allTurns = coalesceHistoryTurns(s.events);
            const activeTurns = allTurns
              .filter((t) => !latestComp || t.turnIndex >= latestComp.beforeTurnIndex)
              .slice(-12);
            const replayParts = [];
            if (latestComp?.summary) replayParts.push(`[早期上下文摘要]\n${latestComp.summary}`);
            for (const t of activeTurns) {
              if (t.user) replayParts.push(`User: ${t.user}`);
              if (Array.isArray(t.tools) && t.tools.length) {
                const toolLines = t.tools.slice(-12).map((tl) => `- ${tl.title || 'tool'}${tl.path ? ` (${tl.path})` : ''} [${tl.status || 'done'}]`);
                replayParts.push(`[已执行工具]\n${toolLines.join('\n')}`);
              }
              if (t.assistant) replayParts.push(`Assistant: ${t.assistant.slice(0, 1800)}`);
            }
            const body = replayParts.length
              ? `[已回退并恢复的上下文历史]\n${replayParts.join('\n')}\n\n${STREAM_IDLE_CONTINUE_PROMPT}`
              : `${modelInputText ? `[原请求]\n${modelInputText}\n\n` : ''}${STREAM_IDLE_CONTINUE_PROMPT}`;
            const acpNotes = buildUserNotes(true, { cwd: s.cwd, includeSkillsHint: true, planMode: s.mode === 'plan', swarmMode: Boolean(s.swarm?.active) });
            const fullText = acpNotes ? `${body}\n\n${acpNotes}` : body;
            return [{ type: 'text', text: fullText }];
          };

          const hasLiveLocalBlocker = () => {
            if (s._bindingAcp || s._turnCancelMode) return true;
            if (s._swarmWaiting || s._turnPendingNativeBg || s._turnPendingSchedule) return true;
            if (s.activeTools && s.activeTools.size > 0) return true;
            if (s.subagents && s.subagents.size > 0) {
              for (const sub of s.subagents.values()) {
                if (sub && sub.status === 'running') return true;
              }
            }
            if (s.bgTasks && s.bgTasks.size > 0) {
              for (const task of s.bgTasks.values()) {
                if (task && task.status === 'running') return true;
              }
            }
            if ((s.waitingUserCount && s.waitingUserCount > 0) || (s.asks && s.asks.size > 0)) return true;
            if (s.agent?.perm && s.sid) {
              for (const entry of s.agent.perm.values()) {
                if (typeof entry === 'function' || entry?.sid === s.sid) return true;
              }
            }
            return false;
          };

          const sendPromptRpc = (promptBlocks) => new Promise((resolve, reject) => {
            if (s._turnCancelMode) {
              const e = new Error('已中断');
              e.name = 'AbortError';
              return reject(e);
            }
            const startPerf = performance.now();
            s._lastPromptActivityPerf = startPerf;
            let settled = false;
            let graceTimer = null;
            let idleTimer = null;
            let idleGraceTimer = null;
            let idleTimedOut = false;
            let idleTriggeredMs = 0;
            const makeStreamIdleError = (canContinueSameSid, stuckSid = null) => {
              const idleSec = Math.max(1, Math.round((idleTriggeredMs || CFG.streamIdleTimeoutMs) / 1000));
              const e = new Error(`模型响应连续 ${idleSec} 秒无输出`);
              e.code = 'STREAM_IDLE_TIMEOUT';
              e.canContinueSameSid = Boolean(canContinueSameSid);
              e.stuckSid = stuckSid || null;
              e.idleMs = idleTriggeredMs || CFG.streamIdleTimeoutMs;
              return e;
            };
            const cleanupCancelHook = () => {
              if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
              if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
              if (idleGraceTimer) { clearTimeout(idleGraceTimer); idleGraceTimer = null; }
              s._onTurnCancelSignal = null;
            };
            s._onTurnCancelSignal = (cancelMode) => {
              if (settled || graceTimer) return;
              if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
              if (idleGraceTimer) { clearTimeout(idleGraceTimer); idleGraceTimer = null; }
              const graceMs = cancelMode === 'steer' ? 2500 : 400;
              graceTimer = setTimeout(() => {
                if (settled) return;
                settled = true;
                cleanupCancelHook();
                log('[turn:cancel-force]', s.id, cancelMode);
                if (s.agent && s.sid) {
                  const stuckSid = s.sid;
                  try { s.agent.updateSink?.delete(stuckSid); } catch { /* ignore */ }
                  s.agent.conn?.agent?.request('session/close', { sessionId: stuckSid }, { timeout: 2500 }).catch(() => {});
                  s.sid = null;
                  s._appliedModel = null;
                  s._appliedThought = null;
                  s._needsContextReplay = true;
                }
                const e = new Error('已中断');
                e.name = 'AbortError';
                reject(e);
              }, graceMs);
            };

            const idleLimitMs = Number(CFG.streamIdleTimeoutMs || 0);
            if (idleLimitMs > 0) {
              const checkIntervalMs = Math.min(2000, Math.max(50, Math.floor(idleLimitMs / 4)));
              idleTimer = setInterval(() => {
                if (settled || idleTimedOut || s._turnCancelMode) return;
                const nowPerf = performance.now();
                if (hasLiveLocalBlocker()) {
                  s._lastPromptActivityPerf = nowPerf;
                  return;
                }
                const lastPerf = s._lastPromptActivityPerf || startPerf;
                const idleMs = nowPerf - lastPerf;
                if (idleMs < idleLimitMs) return;

                idleTimedOut = true;
                idleTriggeredMs = idleMs;
                if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
                const curSid = s.sid;
                log('[turn:stream-idle]', s.id, `idleMs=${Math.round(idleMs)}`, `tools=${s.turnToolCount || 0}`, curSid || 'no-sid');
                if (s.agent?.conn?.agent && curSid) {
                  s.agent.conn.agent.notify('session/cancel', { sessionId: curSid }).catch(() => {});
                }
                idleGraceTimer = setTimeout(() => {
                  if (settled || s._turnCancelMode) return;
                  settled = true;
                  cleanupCancelHook();
                  log('[turn:stream-idle-force]', s.id, curSid || 'no-sid');
                  if (s.agent && curSid) {
                    try { s.agent.updateSink?.delete(curSid); } catch { /* ignore */ }
                    s.agent.conn?.agent?.request('session/close', { sessionId: curSid }, { timeout: 2500 }).catch(() => {});
                  }
                  s.sid = null;
                  s._appliedModel = null;
                  s._appliedThought = null;
                  reject(makeStreamIdleError(false, curSid));
                }, 1500);
              }, checkIntervalMs);
            }

            s.agent.conn.agent.request('session/prompt', {
              sessionId: s.sid,
              prompt: promptBlocks,
            }, { timeout: CFG.promptTimeoutMs }).then((resVal) => {
              if (settled) return;
              settled = true;
              cleanupCancelHook();
              if (idleTimedOut && !s._turnCancelMode) {
                return reject(makeStreamIdleError(Boolean(s.agent?.alive && s.sid), s.sid));
              }
              resolve(resVal);
            }, (errVal) => {
              if (settled) return;
              settled = true;
              cleanupCancelHook();
              if (idleTimedOut && !s._turnCancelMode) {
                const canKeep = Boolean(s.agent?.alive && s.sid && !isRecoverableStartError(errVal));
                return reject(makeStreamIdleError(canKeep, s.sid));
              }
              reject(errVal);
            });
          });

          let needReplayNow = initialNeedsReplay;
          let needCustomBridgeNow = initialNeedsCustomBridge;
          let midTurnStreamIdleRecovery = false;
          let streamIdleRecoveries = 0;
          const maxStreamIdleRecoveries = 5;
          let lastStartErr = null;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              if (s._turnCancelMode) {
                const e = new Error('已中断');
                e.name = 'AbortError';
                throw e;
              }
              if (!s.agent || !s.agent.alive || !s.sid) {
                emitTo(s, { t: 'phase', phase: (attempt === 0 && !midTurnStreamIdleRecovery) ? 'preparing' : 'retrying', detail: (attempt === 0 && !midTurnStreamIdleRecovery) ? undefined : '正在重建会话连接…', ts: Date.now() });
                s._bindingAcp = true;
                try {
                  await bindAcpSession(s, { skipWarm: attempt > 0 || midTurnStreamIdleRecovery || Boolean(s._skipWarmOnce) });
                } finally {
                  s._bindingAcp = false;
                }
              } else if (s.model && (s._appliedModel !== s.model || s.agent._activeModel !== s.model || (s.thought && (s._appliedThought !== s.thought || s.agent._activeThought !== s.thought)))) {
                await applySessionModel(s, s.model, s.thought).catch((e) => { log('[model:rebind] fail', e.message); });
              }
              if (s._turnCancelMode) {
                const e = new Error('已中断');
                e.name = 'AbortError';
                throw e;
              }
              if (s._needsContextReplay) needReplayNow = true;
              const built = midTurnStreamIdleRecovery
                ? {
                    blocks: (s._needsContextReplay
                      ? buildMidTurnRecoveryBlocks()
                      : [{ type: 'text', text: STREAM_IDLE_CONTINUE_PROMPT }]),
                    injectedNotes: false,
                    notesHash: s._lastNotesHash || '',
                  }
                : buildPromptBlocks(needReplayNow, needCustomBridgeNow && !needReplayNow);
              resetStepMetrics(performance.now());
              emitTo(s, { t: 'phase', phase: 'waiting', ts: Date.now() });
              r = await sendPromptRpc(built.blocks);
              if (!midTurnStreamIdleRecovery) {
                if (built.injectedNotes) {
                  s._lastNotesSid = s.sid;
                  s._lastNotesHash = built.notesHash;
                  s._turnsSinceNotes = 0;
                } else {
                  s._turnsSinceNotes = Number(s._turnsSinceNotes || 0) + 1;
                }
              }
              s._needsContextReplay = false;
              s._needsCustomBridgeReplay = false;
              s._customBridgeStartTurn = null;
              lastStartErr = null;
              break;
            } catch (e) {
              lastStartErr = e;
              // A transient network failure is safe to retry only before the model
              // produced content or ran a tool. Never duplicate side effects mid-turn.
              const noModelSideEffects = !(s.turnToolCount > 0) && !String(s._turnTextBuf || '').trim() && !s._acpStepHasStream;
              if (e?.code === 'STREAM_IDLE_TIMEOUT' && !s._turnCancelMode && streamIdleRecoveries < maxStreamIdleRecoveries) {
                streamIdleRecoveries += 1;
                // 指数退避：代理切节点/重启后立刻重连大概率再撞墙，逐级拉长等待窗口
                const idleBackoffMs = Math.min(8000, 350 * (2 ** (streamIdleRecoveries - 1)));
                attempt = Math.max(-1, attempt - 1);
                log('[turn:stream-idle-recover]', s.id, `recovery=${streamIdleRecoveries}/${maxStreamIdleRecoveries}`, `midTurn=${!noModelSideEffects}`, `sameSid=${Boolean(e.canContinueSameSid)}`);
                emitTo(s, { t: 'phase', phase: 'retrying', detail: `90 秒无输出，自动重连 (${streamIdleRecoveries}/${maxStreamIdleRecoveries})`, ts: Date.now() });
                await syncAgyTokenStores().catch(() => {});

                if (noModelSideEffects) {
                  if (s.agent && s.sid) {
                    try { s.agent.updateSink?.delete(s.sid); } catch { /* ignore */ }
                    s.agent.conn?.agent?.request('session/close', { sessionId: s.sid }, { timeout: 2500 }).catch(() => {});
                  }
                  s.sid = null;
                  s._appliedModel = null;
                  s._appliedThought = null;
                  s._skipWarmOnce = true;
                  needReplayNow = Boolean(s.events.length > 1 || initialNeedsReplay || s._needsContextReplay);
                  const cwdKey = path.resolve(s.cwd);
                  const otherBusy = [...panelSessions.values()].some((x) => x !== s && x.busy && x.cwd && path.resolve(x.cwd) === cwdKey);
                  if (!e.canContinueSameSid && !otherBusy) {
                    restartAgentForCwd(s.cwd);
                    s.agent = null;
                  }
                  await new Promise((resWait) => setTimeout(resWait, idleBackoffMs));
                  continue;
                }

                midTurnStreamIdleRecovery = true;
                if (e.canContinueSameSid && s.agent?.alive && s.sid) {
                  s._needsContextReplay = false;
                  await new Promise((resWait) => setTimeout(resWait, idleBackoffMs));
                  continue;
                }
                const cwdKey = path.resolve(s.cwd);
                const otherBusy = [...panelSessions.values()].some((x) => x !== s && x.busy && x.cwd && path.resolve(x.cwd) === cwdKey);
                s.sid = e.stuckSid || null;
                s._appliedModel = null;
                s._appliedThought = null;
                s._skipWarmOnce = true;
                if (!otherBusy) {
                  restartAgentForCwd(s.cwd);
                  s.agent = null;
                } else {
                  s.agent = null;
                }
                await new Promise((resWait) => setTimeout(resWait, idleBackoffMs));
                continue;
              }
              const safeTransientRetry = noModelSideEffects && isTransientPromptError(e);
              if (s._turnCancelMode || attempt >= 2 || (!isRecoverableStartError(e) && !safeTransientRetry)) {
                if (needReplayNow || initialNeedsReplay || !noModelSideEffects) s._needsContextReplay = true;
                throw e;
              }
              log('[turn:recover]', s.id, `attempt=${attempt + 1}`, e?.message || e);
              emitTo(s, { t: 'phase', phase: 'retrying', detail: '正在重新建立会话连接…', ts: Date.now() });
              await syncAgyTokenStores().catch(() => {});
              if (s.agent && s.sid) {
                try { s.agent.updateSink?.delete(s.sid); } catch { /* ignore */ }
                s.agent.conn?.agent?.request('session/close', { sessionId: s.sid }, { timeout: 2500 }).catch(() => {});
              }
              s.sid = null;
              s._appliedModel = null;
              s._appliedThought = null;
              s._skipWarmOnce = true;
              needReplayNow = Boolean(s.events.length > 1 || initialNeedsReplay || s._needsContextReplay);
              const cwdKey = path.resolve(s.cwd);
              const otherBusy = [...panelSessions.values()].some((x) => x !== s && x.busy && x.cwd && path.resolve(x.cwd) === cwdKey);
              if (!otherBusy) {
                restartAgentForCwd(s.cwd);
                s.agent = null;
                await new Promise((resWait) => setTimeout(resWait, 250 * (attempt + 1)));
              } else {
                if (s.agent) {
                  s.agent.warmSession = null;
                  s.agent.warmCreatedAt = 0;
                }
                await new Promise((resWait) => setTimeout(resWait, 450 * (attempt + 1)));
                if (attempt >= 1) {
                  try {
                    const freshAgent = await createAgent(cwdKey);
                    s._bindingAcp = true;
                    try {
                      await bindAcpSession(s, { skipWarm: true, dedicatedAgent: freshAgent });
                    } finally {
                      s._bindingAcp = false;
                    }
                  } catch { /* fall through to normal bind on next attempt */ }
                }
              }
            }
          }
          if (lastStartErr) throw lastStartErr;
          // Guard against ACP yielding early on one-shot `schedule` / background command wait with empty reply.
          // Without this guard, `session/prompt` resolves with `end_turn` immediately and prematurely drains `s.queue`!
          let bgContinuations = 0;
          while (shouldContinueTurnForBgWait(s, r) && bgContinuations < 6) {
            bgContinuations += 1;
            const schedSec = Number(s._turnPendingSchedule?.durationSec || 0);
            const waitMs = schedSec > 0
              ? Math.min(Math.max(schedSec, 4), 18) * 1000
              : 5000;
            log('[turn:bg-wait]', s.id, `round=${bgContinuations}`, `waitMs=${waitMs}`, s._turnPendingSchedule?.timerCondition || 'bg-task');
            emitTo(s, { t: 'phase', phase: 'waiting', detail: '等待后台任务完成后继续…', ts: Date.now() });
            const waited = await waitForBgTurnWindow(s, waitMs);
            if (waited.aborted || s._turnCancelMode) {
              const abortErr = new Error('已中断');
              abortErr.name = 'AbortError';
              throw abortErr;
            }
            if (waited.sawActivity && String(s._turnTextAfterLastTool || '').trim().length >= 24) {
              s._turnPendingSchedule = null;
              s._turnPendingNativeBg = false;
              break;
            }
            s._turnPendingSchedule = null;
            s._turnPendingNativeBg = false;
            s._turnTextAfterLastTool = '';
            emitTo(s, { t: 'phase', phase: 'waiting', detail: '正在核实后台任务结果…', ts: Date.now() });
            const contText = '[系统自动续接：之前等待的后台任务/定时检查窗口已到，请使用 manage_task 等工具核实结果并继续完成当前回合，完成后给出完整汇报；请勿仅调用 schedule 空回复提前结束回合。]';
            for (let bgIdleTry = 0; ; bgIdleTry += 1) {
              try {
                resetStepMetrics(performance.now());
                r = await sendPromptRpc([{ type: 'text', text: bgIdleTry === 0 ? contText : STREAM_IDLE_CONTINUE_PROMPT }]);
                break;
              } catch (bgErr) {
                if (bgErr?.code !== 'STREAM_IDLE_TIMEOUT' || s._turnCancelMode || bgIdleTry >= 2) throw bgErr;
                emitTo(s, { t: 'phase', phase: 'retrying', detail: `90 秒无输出，自动重连 (${bgIdleTry + 1}/2)`, ts: Date.now() });
                if (!bgErr.canContinueSameSid || !s.agent?.alive || !s.sid) {
                  const cwdKey = path.resolve(s.cwd);
                  const otherBusy = [...panelSessions.values()].some((x) => x !== s && x.busy && x.cwd && path.resolve(x.cwd) === cwdKey);
                  s.sid = bgErr.stuckSid || null;
                  s._appliedModel = null;
                  s._appliedThought = null;
                  s._skipWarmOnce = true;
                  if (!otherBusy) restartAgentForCwd(s.cwd);
                  s.agent = null;
                  s._bindingAcp = true;
                  try {
                    await bindAcpSession(s, { skipWarm: true });
                  } finally {
                    s._bindingAcp = false;
                  }
                }
                await new Promise((resWait) => setTimeout(resWait, 250));
              }
            }
          }
          if (shouldContinueTurnForBgWait(s, r)) {
            turnEndedIncomplete = true;
          }
        }

        if (s._turnCancelMode === 'revert') return;

        stopReason = s._turnCancelMode === 'repetition'
          ? 'repetition'
          : (r?.stopReason || 'end_turn');
        if (stopReason === 'repetition') {
          emitSession(s, {
            t: 'error',
            message: '检测到模型连续重复输出死循环，已自动安全中止本轮（可点继续或分段生成）。',
          });
        }
        usage = r?.usage || null;
        if (usage) {
          s.usageTotals.inputTokens += Number(usage.inputTokens || 0);
          s.usageTotals.outputTokens += Number(usage.outputTokens || 0);
          // Note: ACP session/prompt response `usage.inputTokens` sums all multi-step tool iterations
          // inside a single turn (e.g. 6 steps x 100k = 600k), whereas `usage_update` reports real
          // single-request context occupancy. Never overwrite `lastCtxUsed` from cumulative turn totals.
          if (custom) {
            const postUsed = Number(r?.contextUsed || 0);
            const modelCap = resolveModelMaxContext(s.model);
            if (postUsed > 0) {
              s.lastCtxUsed = postUsed;
              emitSession(s, {
                t: 'usage',
                raw: { used: postUsed, size: modelCap },
              });
            }
          } else if (!s.turnHadUsageUpdate && (s.turnToolCount || 0) === 0) {
            const inTok = Number(usage.inputTokens || 0);
            const outTok = Number(usage.outputTokens || 0);
            const postUsed = inTok > 0 ? (inTok + outTok) : outTok;
            const modelCap = resolveModelMaxContext(s.model);
            const prev = Number(s.lastCtxUsed || 0);
            if (prev > 20000 && postUsed > 0 && postUsed < prev * 0.78) {
              emitSession(s, {
                t: 'ctx_compacted',
                before: prev,
                after: postUsed,
                size: modelCap,
                source: 'turn',
                ts: Date.now(),
              });
            }
            if (postUsed > 0 && (postUsed < prev * 0.85 || Math.abs(postUsed - prev) > 2000 || !prev)) {
              s.lastCtxUsed = postUsed;
              emitSession(s, {
                t: 'usage',
                raw: { used: postUsed, size: modelCap },
              });
            }
          }
        }

        finalizeSessionStepsOnCleanDone(s, stopReason, turnEndedIncomplete);
        const doneAt = Date.now();
        const donePerf = performance.now();
        const thoughtEndPerf = s.firstChunkPerf || s.lastThoughtPerf || 0;
        const thoughtMs = (s.firstThoughtPerf && thoughtEndPerf && thoughtEndPerf > s.firstThoughtPerf)
          ? Math.round(thoughtEndPerf - s.firstThoughtPerf)
          : null;
        // dsh 口径：首 token = 首步请求发出到首个真实输出；速度 = 真实 outputTokens ÷ 解码时长。
        if (!custom && s._acpStepHasStream && s._acpStepFirstStreamPerf) {
          const startP = s._acpStepStartPerf || s.llmStartPerf || s.turnStartPerf || donePerf;
          const firstP = s._acpStepFirstStreamPerf;
          const endP = Math.max(
            s._acpStepLastStreamPerf || firstP,
            (s._acpStepToolEmitPerf && s._acpStepToolEmitPerf >= firstP) ? s._acpStepToolEmitPerf : 0,
          );
          addMetricStep(s, {
            ttftMs: Math.max(0, firstP - startP),
            decodeMs: Math.max(0, endP - firstP),
            outputTokens: null,
          });
        }
        const meta = buildDshTurnMeta(s, usage, {
          turnOutputTokens: reportedGenerationTokens(usage),
          prepMs: s.prepMs || 0,
          ttfbMs: s.ttfbMs,
          thoughtMs,
        });
        recordTokenUsage({
          id: `main:${s.id}:${doneAt}`, sessionId: s.id, model: s.model, ts: doneAt, usage,
        });
        if (s._turnCancelMode !== 'steer') {
          emitSession(s, {
            t: 'done',
            ts: doneAt,
            model: s.model,
            stopReason,
            usage,
            meta,
          });
        }
      } catch (e) {
        errCaught = e;
        if (s._turnCancelMode !== 'revert') {
          log('[prompt:err]', e.message);
          const isRepetition = s._turnCancelMode === 'repetition';
          const isCancel = !isRepetition && (e.name === 'AbortError' || s._turnCancelMode === 'steer' || s._turnCancelMode === 'user' || s._turnCancelMode === 'pause');
          stopReason = isRepetition ? 'repetition' : (isCancel ? 'cancelled' : 'error');
          const partialUsage = e?.partialUsage || null;
          let partialMeta = null;
          if (partialUsage) {
            const errAt = Date.now();
            if (!s.usageTotals) s.usageTotals = { inputTokens: 0, outputTokens: 0 };
            s.usageTotals.inputTokens += Number(partialUsage.inputTokens || 0);
            s.usageTotals.outputTokens += Number(partialUsage.outputTokens || 0);
            recordTokenUsage({
              id: `main:${s.id}:${errAt}`, sessionId: s.id, model: s.model, ts: errAt, usage: partialUsage,
            });
            partialMeta = buildDshTurnMeta(s, partialUsage, {
              turnOutputTokens: reportedGenerationTokens(partialUsage),
              prepMs: s.prepMs || 0,
              ttfbMs: s.ttfbMs,
            });
          }
          if (!isCancel) {
            emitSession(s, {
              t: 'error',
              message: isRepetition
                ? '检测到模型连续重复输出死循环，已自动安全中止本轮（可点继续或分段生成）。'
                : e.message,
            });
          }
          // 用户主动停止是正常控制操作，不再额外发送一条错误通知。
          if (s._turnCancelMode !== 'steer') {
            emitSession(s, { t: 'done', ts: Date.now(), model: s.model, stopReason, usage: partialUsage, meta: partialMeta });
          }
        }
      } finally {
        clearInterval(quotaRefreshTimer);
        const cancelMode = s._turnCancelMode;
        const turnText = s._turnTextBuf || '';
        s._turnCancelMode = null;
        s.busy = false;
        s._activeTurnPromise = null;
        s.interruptedTurn = null;
        s._hasInterruptedTurn = false;
        s._interruptedTurnConsumed = true;
        // Release any live ask waiters tied to this finished turn without marking them dismissed,
        // so clicking a question card minutes or hours later triggers a fresh followup turn cleanly.
        if (s.asks && s.asks.size > 0) {
          for (const [, done] of [...s.asks]) {
            try { done(''); } catch { /* ignore */ }
          }
          s.asks.clear();
          s.waitingUserCount = 0;
          emitTo(s, { t: 'awaiting', awaitingKind: getSessionAwaitingKind(s) });
        }
        if (s.planWaiters && s.planWaiters.size > 0) {
          for (const [aid, done] of [...s.planWaiters]) {
            try { done({ ok: true, approvalId: aid, decision: 'pending_post_turn' }); } catch { /* ignore */ }
          }
          s.planWaiters.clear();
        }
        resetTurnMetrics(s);
        notifySessionsListChanged();

        if (cancelMode !== 'revert' && s.goal && s.goal.status === 'running' && cancelMode !== 'steer') {
          updateGoalAfterTurn(s, { turnText, stopReason: stopReason, usage, cancelMode });
        }
        scheduleSaveSessions(s.id);

        const isSteer = cancelMode === 'steer';
        const isExplicitCancel = cancelMode === 'revert' || cancelMode === 'user' || cancelMode === 'pause';
        const turnFinishedCleanly = Boolean(
          !errCaught
          && !isExplicitCancel
          && stopReason === 'end_turn'
          && !turnEndedIncomplete,
        );
        if (turnFinishedCleanly && s.mode === 'plan' && !s.isSubagent && !s._turnPlanApprovalEmitted && turnText.trim().length >= 40) {
          const evList = Array.isArray(s.events) ? s.events : [];
          const lastUserIdx = evList.findLastIndex((x) => x?.t === 'user');
          const hasPendingAsk = evList.slice(lastUserIdx + 1).some((x) => x?.t === 'ask' && x.chosenAnswer == null);
          if (!hasPendingAsk && typeof submitPlanApprovalInSession === 'function') {
            submitPlanApprovalInSession(s, { title: '实施方案待批准', plan: '', wait: false }).catch(() => {});
          }
        }
        if (turnFinishedCleanly && s.swarm?.active && s.subagents?.size) {
          let swarmChanged = false;
          for (const sub of s.subagents.values()) {
            if (sub?.source === 'swarm' && String(sub.id || '').startsWith('swarm-') && sub.status === 'running') {
              sub.status = 'completed';
              sub.endedAt = Date.now();
              swarmChanged = true;
              const pub = {
                id: sub.id, seq: sub.seq, source: sub.source, description: sub.description,
                prompt: sub.prompt, agentType: sub.agentType, model: sub.model, thought: sub.thought,
                background: sub.background, status: sub.status, startedAt: sub.startedAt, endedAt: sub.endedAt,
                resultText: sub.resultText, error: sub.error, usage: sub.usage, meta: sub.meta,
                turnCount: sub.turnCount || 1, resumable: false,
              };
              const storedEv = Array.isArray(s.events) ? s.events.find((x) => x.t === 'subagent' && x.subagent?.id === sub.id) : null;
              if (storedEv) storedEv.subagent = pub;
              emitTo(s, { t: 'subagent_update', subagent: pub });
            }
          }
          if (swarmChanged) {
            emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
            notifySessionsListChanged();
          }
        }
        if (isSteer) {
          s._queueAutoPaused = false;
          maybeDrainSessionQueue(s, { forceSteer: true });
        } else if (turnFinishedCleanly) {
          if (s.queue && s.queue.length > 0) {
            if (countRunningSubagents(s) === 0) {
              maybeDrainSessionQueue(s);
            }
          } else if (s.goal && s.goal.status === 'running' && countRunningSubagents(s) === 0) {
            launchSessionTurn(s, {
              id: crypto.randomUUID().slice(0, 8),
              text: buildGoalContinuePrompt(s.goal),
              images: [],
              files: [],
              modelDirective: '',
              isGoalAuto: true,
            });
          }
        } else if (s.queue && s.queue.length > 0 && cancelMode !== 'revert') {
          s._queueAutoPaused = true;
          emitTo(s, { t: 'queue', queue: publicQueue(s), paused: true });
          scheduleSaveSessions(s.id);
        }
        evictAgents();
      }
    })();

    s._activeTurnPromise = p;
    return p;
  }

  /** Auto-resume any non-archived sessions whose active turn was interrupted by server shutdown/restart. */
  function resumeInterruptedSessionsOnBoot() {
    if (settings.autoResumeOnRestart === false) return 0;
    const candidates = [];
    for (const s of panelSessions.values()) {
      if (!s || s.isSubagent || s.archived) continue;
      if (s.interruptedTurn || s._hasInterruptedTurn) candidates.push(s);
    }
    if (!candidates.length) return 0;
    let resumed = 0;
    for (const s of candidates) {
      ensureSessionLoaded(s);
      const info = s.interruptedTurn;
      s.interruptedTurn = null;
      s._hasInterruptedTurn = false;
      s._interruptedTurnConsumed = true;
      scheduleSaveSessions(s.id);
      if (!info) continue;
      if (info.startedAt && (Date.now() - Number(info.startedAt) > 24 * 3600 * 1000)) continue;
      if (s.busy || isSessionTurnActive(s)) continue;

      if (info.goalWasRunning && s.goal && s.goal.status === 'paused') {
        s.goal.status = 'running';
        s.goal.lastReason = '服务重启后已自动继续目标推进';
        s.goal.updatedAt = Date.now();
        emitTo(s, { t: 'goal', goal: s.goal });
      }
      emitSession(s, {
        t: 'notice',
        kind: 'info',
        message: '检测到服务重启中断了上一轮任务，已自动恢复上下文并继续执行。',
        ts: Date.now(),
      });
      const snippet = String(info.text || '').trim();
      const resumePrompt = snippet
        ? `[系统提示：服务刚发生重启，中断了你上一轮正在执行的任务（原任务摘要：「${snippet.slice(0, 300)}」）。请结合历史上下文与已有执行记录，直接从断点处继续完成，不要重复已经完成的步骤或重新询问已确认的内容。]`
        : '[系统提示：服务刚发生重启，中断了你上一轮正在执行的任务。请结合历史上下文直接从断点处继续完成未竟工作。]';
      const delay = resumed * 450;
      resumed += 1;
      setTimeout(() => {
        if (!panelSessions.has(s.id) || s.busy || isSessionTurnActive(s)) return;
        launchSessionTurn(s, { text: resumePrompt, _isAutoResume: true }).catch((e) => {
          log('[boot:auto-resume]', s.id, e.message);
        });
      }, delay);
    }
    if (resumed > 0) log('[boot] auto-resuming', resumed, 'interrupted session(s)');
    return resumed;
  }

  return {
    agents,
    pendingAgents,
    sideChatAcpSessions,
    sideChatCustomSnapshots,
    getAgent,
    isAgentInUse,
    evictAgents,
    restartAgentForCwd,
    closeSideChatAcpEntry,
    pruneSideChatPools,
    getSideChatAgent,
    restartAllAgents,
    bustWarmSessions,
    warmNextSession,
    ensureCaps,
    applySessionModel,
    requestSessionNew,
    bindAcpSession,
    createPanelSession,
    abortActiveTurn,
    isSessionTaskBusy,
    maybeDrainSessionQueue,
    steerSessionTurn,
    buildGoalStartPrompt,
    buildGoalContinuePrompt,
    updateGoalAfterTurn,
    launchSessionTurn,
    resumeInterruptedSessionsOnBoot,
  };
}
