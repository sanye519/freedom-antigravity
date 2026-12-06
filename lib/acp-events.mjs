import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { compactStoredDiffs, trimStoredToolText } from './session-store.mjs';

const THOUGHT_HEARTBEAT_LINE_RE = /^(?:still\s+(?:working|writing|generating|building|editing|updating|checking|reading|searching|running|processing|thinking|analyzing|preparing|compiling|rendering|formatting)\b(?:[^\n]{0,45}|[^\n]{0,80}(?:\.\.\.|…))|(?:writing|generating|updating|working\s+on|processing|building|compiling|formatting)\s+[^\n]{1,60}(?:\.\.\.|…)|(?:正在|仍在|继续)[^\n]{1,36}(?:\.\.\.|…))$/i;

export function stripThoughtHeartbeats(text) {
  return String(text || '')
    .split(/\r?\n/)
    .filter((line) => !THOUGHT_HEARTBEAT_LINE_RE.test(line.trim()))
    .join('\n');
}

// Stop genuine consecutive repeated output loops while ignoring periodic thought progress heartbeats.
export function findRepeatedOutputCycle(text, kind = 'chunk') {
  const raw = String(text || '');
  const value = kind === 'thought' ? stripThoughtHeartbeats(raw) : raw;
  const len = value.length;
  const minLen = kind === 'thought' ? 900 : 320;
  if (len < minLen) return null;
  const anchorLen = Math.min(96, Math.max(48, Math.floor(len / 8)));
  const anchor = value.slice(-anchorLen);
  if (!/[\p{L}\p{N}]/u.test(anchor)) return null;
  let previous = value.lastIndexOf(anchor, len - anchorLen - 1);
  let checked = 0;
  while (previous >= 0 && checked < 8) {
    checked += 1;
    const period = len - anchorLen - previous;
    if (period >= 40 && period <= 12000 && len >= period * 2) {
      const currentStart = len - period;
      const current = value.slice(currentStart);
      let count = 1;
      let firstStart = currentStart;
      while (firstStart >= period && value.slice(firstStart - period, firstStart) === current) {
        count += 1;
        firstStart -= period;
      }
      const repeatedChars = period * count;
      if (kind === 'thought') {
        if ((period >= 120 && count >= 6 && repeatedChars >= 900)
          || (period >= 40 && count >= 10 && repeatedChars >= 600)) {
          return { cutIndex: firstStart + period, period, count };
        }
      } else if ((period >= 80 && count >= 4 && repeatedChars >= 320)
        || (period >= 40 && count >= 6 && repeatedChars >= 280)) {
        return { cutIndex: firstStart + period, period, count };
      }
    }
    previous = value.lastIndexOf(anchor, previous - 1);
  }
  return null;
}

export function createAcpEvents({
  CFG,
  log,
  settings,
  pushDebug,
  panelSessions,
  ensureSessionLoaded,
  scheduleSaveSessions,
  resolveModelMaxContext,
  parseCustomModel,
  publicQueue,
  countRunningSubagents,
  sessionListSse,
  notifySessionsListChanged,
  maybeDrainSessionQueue,
  customAborts,
  noteBrowserToolActivity,
  subagentPerms,
  publicSubagentSummary,
  emitSubEvent,
  getSessionAwaitingKind,
}) {
  function metricStepList(s) {
    if (!Array.isArray(s._metricSteps)) s._metricSteps = [];
    return s._metricSteps;
  }

  function addMetricStep(s, reading) {
    if (!reading) return;
    const ttftMs = Number.isFinite(reading.ttftMs) ? Math.max(0, reading.ttftMs) : null;
    const decodeMs = Number.isFinite(reading.decodeMs) ? Math.max(0, reading.decodeMs) : null;
    const outputTokens = (typeof reading.outputTokens === 'number' && Number.isFinite(reading.outputTokens) && reading.outputTokens >= 0)
      ? reading.outputTokens
      : null;
    if (ttftMs == null && decodeMs == null) return;
    const list = metricStepList(s);
    list.push({ ttftMs, decodeMs, outputTokens });
    if (list.length > 400) list.splice(0, list.length - 400);
  }

  function buildDshStepMeta(reading, opts = {}) {
    const ttftMs = reading?.ttftMs ?? null;
    const decodeMs = reading?.decodeMs ?? null;
    const outputTokens = reading?.outputTokens ?? null;
    if (ttftMs == null && decodeMs == null) return null;
    const sampled = decodeMs != null && decodeMs > 0 && outputTokens != null;
    let tps = sampled ? Number((outputTokens / (decodeMs / 1000)).toFixed(1)) : null;
    if (tps != null && (tps <= 0 || tps > 2500)) tps = null;
    return {
      ttftMs: ttftMs != null ? Math.round(ttftMs) : null,
      tps,
      streamMs: decodeMs != null ? Math.round(decodeMs) : null,
      ...(outputTokens != null ? { outTokens: outputTokens } : {}),
      ...(opts.ttfbMs != null ? { ttfbMs: opts.ttfbMs } : {}),
    };
  }

  // ACP 把思考与正文分开上报；DeepSeek/OpenAI 的 completion_tokens 通常已含 reasoning。
  // 统一按“真实生成的全部 token”计速，避免只算正文导致速度虚高。
  function reportedGenerationTokens(usage) {
    const out = Number(usage?.outputTokens || 0);
    const thought = Number(usage?.thoughtTokens || 0);
    return Math.max(0, out) + Math.max(0, thought);
  }

  function buildDshTurnMeta(s, usage, opts = {}) {
    const steps = Array.isArray(s._metricSteps) ? s._metricSteps : [];
    let ttftSumMs = 0;
    let ttftSteps = 0;
    let allDecodeMs = 0;
    let sampledDecodeMs = 0;
    let sampledTokens = 0;
    for (const r of steps) {
      if (r.ttftMs != null) { ttftSumMs += r.ttftMs; ttftSteps += 1; }
      if (r.decodeMs != null) {
        allDecodeMs += r.decodeMs;
        if (r.outputTokens != null) { sampledDecodeMs += r.decodeMs; sampledTokens += r.outputTokens; }
      }
    }
    let decodeMs = sampledDecodeMs;
    let decodeTokens = sampledTokens;
    const turnOutputTokens = Number(opts.turnOutputTokens || 0);
    // ACP 只在整轮结束时上报 usage：整轮 outputTokens ÷ 整轮解码时长。
    if (decodeTokens <= 0 && turnOutputTokens > 0 && allDecodeMs > 0) {
      decodeMs = allDecodeMs;
      decodeTokens = turnOutputTokens;
    }
    const firstStep = steps.find((r) => r.ttftMs != null) || null;
    const ttftMs = firstStep ? Math.round(firstStep.ttftMs) : null;
    let tps = (decodeTokens > 0 && decodeMs > 0)
      ? Number((decodeTokens / (decodeMs / 1000)).toFixed(1))
      : null;
    if (tps != null && (tps <= 0 || tps > 2500)) tps = null;
    const wallMs = s.turnStartPerf
      ? Math.max(0, Math.round(performance.now() - s.turnStartPerf))
      : (s.turnStart ? Math.max(0, Date.now() - s.turnStart) : null);
    if (ttftMs == null && tps == null && wallMs == null) return null;
    return {
      ttftMs,
      tps,
      streamMs: Math.round(allDecodeMs || decodeMs),
      decodeMs: Math.round(decodeMs),
      decodeTokens,
      ttftSteps,
      ttftSumMs: Math.round(ttftSumMs),
      ...(decodeTokens > 0 ? { outTokens: decodeTokens } : {}),
      ...(wallMs != null ? { turnDurationMs: wallMs } : {}),
      prepMs: opts.prepMs || 0,
      ...(opts.ttfbMs != null ? { ttfbMs: opts.ttfbMs } : {}),
      ...(opts.thoughtMs ? { thoughtMs: opts.thoughtMs } : {}),
    };
  }

  function resetTurnMetrics(s) {
    s.turnStart = 0;
    s._metricSteps = [];
    s.turnStartPerf = 0;
    s.llmStartPerf = 0;
    s.prepMs = 0;
    s.ttfbMs = null;
    s.firstChunkPerf = 0;
    s.firstThoughtPerf = 0;
    s.lastThoughtPerf = 0;
    s.activeTools = new Set();
    s.waitingUserCount = 0;
    s._swarmWaiting = false;
    s.turnHadUsageUpdate = false;
    s.turnToolCount = 0;
    s._notifyAtToolCount = 0;
    s._nudgeAtToolCount = 0;
    s._activeThoughtStartPerf = 0;
    s._turnTextBuf = '';
    s._repetitionChunkText = '';
    s._repetitionThoughtText = '';
    s._repetitionStopped = false;
    s._acpStepStartPerf = 0;
    s._acpStepFirstPerf = 0;
    s._acpStepFirstStreamPerf = 0;
    s._acpStepLastStreamPerf = 0;
    s._acpStepToolEmitPerf = 0;
    s._acpStepHasStream = false;
    s._bindingAcp = false;
    s._turnTextAfterLastTool = '';
    s._turnPendingSchedule = null;
    s._turnPendingNativeBg = false;
    s._turnBgWaitAbort = null;
    s._onUnsolicitedTurnActivity = null;
    s._livePhase = '';
    s._livePhaseDetail = '';
    s._livePhaseStartedAt = 0;
    s._livePhaseToolId = '';
  }

  function readableToolPhaseLabel(title, kind) {
    const raw = String(title || '').trim();
    if (/read_file|view_file|读取/i.test(raw)) return '读取文件中';
    if (/edit_file|write_file|replace|写入|编辑|修改/i.test(raw)) return '编辑文件中';
    if (/run_command|execute|terminal|shell|命令/i.test(raw)) return '执行命令中';
    if (/search|grep|find|list_dir|检索|搜索/i.test(raw)) return '检索代码中';
    if (/browser|chrome|网页/i.test(raw)) return '操作浏览器中';
    if (/subagent|invoke_subagent|swarm|子代理/i.test(raw)) return '调度子代理中';
    if (kind === 'execute') return '执行命令中';
    if (kind === 'edit') return '编辑文件中';
    if (kind === 'read') return '读取检索中';
    return raw ? `${raw.slice(0, 14)}中` : '调用工具中';
  }

  function emitLivePhase(s, phase, detail = '', toolId = '') {
    if (!s || !phase) return;
    const det = String(detail || '');
    const tid = String(toolId || '');
    if (s._livePhase === phase && s._livePhaseDetail === det && s._livePhaseToolId === tid && s._livePhaseStartedAt > 0) {
      return;
    }
    s._livePhase = phase;
    s._livePhaseDetail = det;
    s._livePhaseToolId = tid;
    s._livePhaseStartedAt = Date.now();
    emitTo(s, {
      t: 'phase',
      phase,
      detail: det,
      toolId: tid,
      startedAt: s._livePhaseStartedAt,
      ts: s._livePhaseStartedAt,
    });
  }

  function updateSessionSteps(s, rawSteps) {
    if (!s || !Array.isArray(rawSteps)) return;
    const VALID_STEP = new Set(['pending', 'in_progress', 'done', 'skipped', 'failed']);
    const steps = rawSteps
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const title = String(item.title || item.content || '').trim().slice(0, 120);
        if (!title) return null;
        const stRaw = String(item.status || 'pending').toLowerCase();
        const status = VALID_STEP.has(stRaw) ? stRaw : (stRaw === 'completed' ? 'done' : 'pending');
        return { title, status };
      })
      .filter(Boolean)
      .slice(0, 20);
    s.steps = steps;
    emitSession(s, { t: 'steps', steps, ts: Date.now() });
  }

  function finalizeSessionStepsOnCleanDone(s, stopReason, turnEndedIncomplete) {
    if (!s || stopReason !== 'end_turn' || turnEndedIncomplete || !Array.isArray(s.steps) || !s.steps.length) return false;
    // 仍有后台子代理时，不能把“已派发”误报成“全部完成”。
    if (countRunningSubagents(s) > 0 || s._turnPendingNativeBg || s._turnPendingSchedule) return false;
    if (!s.steps.some((step) => step?.status === 'pending' || step?.status === 'in_progress')) return false;
    updateSessionSteps(s, s.steps.map((step) => (
      step?.status === 'pending' || step?.status === 'in_progress' ? { ...step, status: 'done' } : step
    )));
    return true;
  }

  function publicSwarm(s) {
    if (!s?.swarm) return null;
    const sw = s.swarm;
    const members = [...(s.subagents?.values() || [])]
      .filter((sub) => sub.source === 'swarm' || sw.memberIds?.includes(sub.id))
      .map(publicSubagentSummary);
    return {
      active: Boolean(sw.active),
      title: String(sw.title || '蜂群协作'),
      goal: String(sw.goal || ''),
      posts: Array.isArray(sw.posts) ? sw.posts.slice(-120) : [],
      members,
      updatedAt: Number(sw.updatedAt || Date.now()),
    };
  }

  function ensureSessionSwarm(s, goalText = '', titleText = '') {
    if (!s.swarm) {
      s.swarm = {
        active: true,
        title: String(titleText || '蜂群协作').slice(0, 60),
        goal: String(goalText || '').slice(0, 240),
        memberIds: [],
        posts: [],
        updatedAt: Date.now(),
      };
    } else {
      s.swarm.active = true;
      if (titleText) s.swarm.title = String(titleText).slice(0, 60);
      if (goalText && !s.swarm.goal) s.swarm.goal = String(goalText).slice(0, 240);
      s.swarm.updatedAt = Date.now();
    }
    return s.swarm;
  }

  function appendSwarmPost(s, { from = '协调者', to = '', text = '', kind = 'post' } = {}) {
    if (!s || !String(text || '').trim()) return;
    const sw = ensureSessionSwarm(s);
    const cleanText = String(text).trim().slice(0, 4000);
    const last = sw.posts[sw.posts.length - 1];
    if (last && last.from === from && last.to === to && last.text === cleanText && (Date.now() - last.ts) < 2000) {
      return;
    }
    sw.posts.push({
      id: crypto.randomUUID().slice(0, 8),
      from: String(from || '协调者').slice(0, 40),
      to: String(to || '').slice(0, 40),
      text: cleanText,
      kind,
      ts: Date.now(),
    });
    if (sw.posts.length > 150) sw.posts.splice(0, sw.posts.length - 150);
    sw.updatedAt = Date.now();
  }

  function getSessionWaitingOn(s) {
    if (!s) return { runningSubagents: 0, subagentTitles: [], bgTasks: [] };
    const now = Date.now();
    const runningSubs = [...(s.subagents?.values() || [])].filter((sub) => sub && sub.status === 'running');
    const bgTasks = [];
    if (s.bgTasks instanceof Map) {
      for (const [id, task] of [...s.bgTasks.entries()]) {
        if (!task || task.isDaemon) continue;
        if (task.kind === 'timer' && task.deadlineAt && task.deadlineAt <= now - 2000) {
          s.bgTasks.delete(id);
          continue;
        }
        bgTasks.push({
          id,
          kind: task.kind || 'task',
          title: String(task.title || '后台任务').slice(0, 80),
          startedAt: Number(task.startedAt || now),
          deadlineAt: Number(task.deadlineAt || 0),
        });
      }
    }
    return {
      runningSubagents: runningSubs.length,
      subagentTitles: runningSubs.slice(0, 4).map((x) => x.description || '子代理'),
      bgTasks: bgTasks.slice(0, 4),
    };
  }

  function trackBgTaskFromTool(s, u, isDone, outText = '') {
    if (!s) return;
    if (!(s.bgTasks instanceof Map)) s.bgTasks = new Map();
    const titleStr = String(u?.title || '');
    const rawIn = u?.rawInput && typeof u.rawInput === 'object' ? u.rawInput : null;
    const tid = String(u?.toolCallId || '');
    if (!tid) return;

    if (/\bschedule\b/i.test(titleStr) && rawIn) {
      if (rawIn.IsDaemon) return;
      if (Number(rawIn.DurationSeconds) > 0) {
        const sec = Math.max(1, Number(rawIn.DurationSeconds));
        const mId = String(outText || '').match(/task[_-]?id[:=\s]+([a-zA-Z0-9_/-]+)/i)?.[1] || tid;
        s.bgTasks.set(mId, {
          kind: 'timer',
          title: String(rawIn.Prompt || '定时等待任务').slice(0, 50),
          startedAt: Date.now(),
          deadlineAt: Date.now() + sec * 1000,
          isDaemon: false,
        });
        emitTo(s, { t: 'queue', queue: publicQueue(s), paused: Boolean(s._queueAutoPaused), waitingOn: getSessionWaitingOn(s) });
      }
      return;
    }

    if (/\bmanage_task\b/i.test(titleStr) && rawIn?.TaskId) {
      const act = String(rawIn.Action || '').toLowerCase();
      if (act === 'kill') {
        s.bgTasks.delete(String(rawIn.TaskId));
        emitTo(s, { t: 'queue', queue: publicQueue(s), paused: Boolean(s._queueAutoPaused), waitingOn: getSessionWaitingOn(s) });
      }
      return;
    }

    const wentBg = Boolean(outText && /still running in (?:the )?background|running in background|backgrounded as task/i.test(outText));
    if (wentBg && !rawIn?.IsDaemon) {
      const taskId = String(outText.match(/task[_ ]id[:=\s]+([a-zA-Z0-9_/-]+)/i)?.[1] || tid);
      s.bgTasks.set(taskId, {
        kind: 'command',
        title: String(rawIn?.toolSummary || rawIn?.CommandLine || titleStr || '后台命令').slice(0, 50),
        startedAt: Date.now(),
        deadlineAt: 0,
        isDaemon: false,
      });
      emitTo(s, { t: 'queue', queue: publicQueue(s), paused: Boolean(s._queueAutoPaused), waitingOn: getSessionWaitingOn(s) });
    } else if (isDone && s.bgTasks.has(tid) && !wentBg) {
      s.bgTasks.delete(tid);
      emitTo(s, { t: 'queue', queue: publicQueue(s), paused: Boolean(s._queueAutoPaused), waitingOn: getSessionWaitingOn(s) });
    }
  }

  function syncNativeSubagentOrSwarmFromTool(s, u, isUpdate, outText = '') {
    if (!s || !u?.toolCallId) return;
    const kindRaw = String(u.kind || '').toLowerCase();
    // 只有非具体动作类（other/空）的原生长工具才映射为子代理或蜂群卡片，避免命令行或检索文本误触发
    if (kindRaw && kindRaw !== 'other') return;
    const titleStr = String(u.title || '');
    const rawIn = u.rawInput && typeof u.rawInput === 'object' ? u.rawInput : null;
    const stRaw = String(u.status || '').toLowerCase();
    const isDone = stRaw === 'completed' || stRaw === 'failed' || stRaw === 'error' || stRaw === 'cancelled';

    if (/\b(invoke_subagent|run_workflow)\b/i.test(titleStr)) {
      if (!s.subagents) s.subagents = new Map();
      const nativeId = 'acp-' + String(u.toolCallId);
      let sub = s.subagents.get(nativeId);
      if (!sub && !isUpdate) {
        s.subagentSeq = Number(s.subagentSeq || s.subagents.size || 0) + 1;
        const isWorkflow = /\brun_workflow\b/i.test(titleStr);
        const desc = String(
          rawIn?.Role
          || rawIn?.Description
          || (isWorkflow ? '工作流并行任务' : (rawIn?.TypeName ? `${rawIn.TypeName} 子代理` : '官方原生子代理')),
        ).trim().slice(0, 80);
        sub = {
          id: nativeId,
          seq: s.subagentSeq,
          source: 'native',
          description: desc || '原生子代理',
          prompt: String(rawIn?.Prompt || rawIn?.Description || '').slice(0, 24000),
          agentType: String(rawIn?.TypeName || (isWorkflow ? 'workflow' : 'general')),
          model: String(rawIn?.Model && rawIn.Model !== 'inherit' ? rawIn.Model : (s.model || '')),
          thought: String(s.thought || ''),
          background: true,
          status: 'running',
          startedAt: Date.now(),
          endedAt: 0,
          events: [],
          resultText: '',
          error: null,
          usage: null,
          meta: null,
        };
        s.subagents.set(sub.id, sub);
        emitSession(s, { t: 'subagent', subagent: publicSubagentSummary(sub), ts: sub.startedAt });
        notifySessionsListChanged();
      }
      if (sub && outText) {
        if (sub.resultText !== outText) {
          emitSubEvent(s, sub, { t: 'chunk', text: outText.slice(sub.resultText.length) || outText });
        }
      }
      if (sub && isDone) {
        const failed = stRaw === 'failed' || stRaw === 'error';
        const cancelled = stRaw === 'cancelled';
        sub.status = failed ? 'failed' : (cancelled ? 'cancelled' : 'completed');
        sub.endedAt = Date.now();
        if (failed && outText) sub.error = outText.slice(0, 400);
        emitSubEvent(s, sub, { t: 'done', ts: sub.endedAt, stopReason: failed ? 'error' : (cancelled ? 'cancelled' : 'end_turn') });
        const pub = publicSubagentSummary(sub);
        const storedEv = Array.isArray(s.events) ? s.events.find((x) => x.t === 'subagent' && x.subagent?.id === sub.id) : null;
        if (storedEv) storedEv.subagent = pub;
        emitTo(s, { t: 'subagent_update', subagent: pub });
        notifySessionsListChanged();
      }
      return;
    }

    if (/\bswarm\b/i.test(titleStr) && rawIn) {
      const act = String(rawIn.action || '').toLowerCase();
      if (!s.subagents) s.subagents = new Map();
      if (act === 'title' && rawIn.title) {
        ensureSessionSwarm(s, '', rawIn.title);
        emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
      } else if (act === 'add' && !isUpdate) {
        const sw = ensureSessionSwarm(s, rawIn.brief || '');
        const baseName = String(rawIn.name || 'worker').trim();
        const shards = Array.isArray(rawIn.tasks) && rawIn.tasks.length
          ? rawIn.tasks.map((t, i) => ({ name: `${baseName}-${i + 1}`, brief: `${rawIn.brief || ''}\n[分片] ${t}`.trim() }))
          : (Number(rawIn.n) > 1
            ? Array.from({ length: Math.min(8, Number(rawIn.n)) }, (_, i) => ({ name: `${baseName}-${i + 1}`, brief: rawIn.brief || '' }))
            : [{ name: baseName, brief: rawIn.brief || '' }]);
        for (const sh of shards) {
          const sid = 'swarm-' + sh.name;
          if (!s.subagents.has(sid)) {
            s.subagentSeq = Number(s.subagentSeq || s.subagents.size || 0) + 1;
            const sub = {
              id: sid,
              seq: s.subagentSeq,
              source: 'swarm',
              description: `@${sh.name}`,
              prompt: String(sh.brief || '').slice(0, 24000),
              agentType: 'coder',
              model: String(rawIn.model || s.model || ''),
              thought: String(s.thought || ''),
              background: true,
              status: 'running',
              startedAt: Date.now(),
              endedAt: 0,
              events: [],
              resultText: '',
              error: null,
              usage: null,
              meta: null,
            };
            s.subagents.set(sid, sub);
            if (!sw.memberIds.includes(sid)) sw.memberIds.push(sid);
            emitSession(s, { t: 'subagent', subagent: publicSubagentSummary(sub), ts: sub.startedAt });
          } else {
            const existing = s.subagents.get(sid);
            if (existing && existing.status !== 'running') {
              existing.status = 'running';
              existing.endedAt = 0;
              emitTo(s, { t: 'subagent_update', subagent: publicSubagentSummary(existing) });
            }
          }
          appendSwarmPost(s, { from: '协调者', to: `@${sh.name}`, text: sh.brief || `已派发 @${sh.name}`, kind: 'brief' });
        }
        emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
        notifySessionsListChanged();
      } else if (act === 'model' && rawIn.name && !isUpdate) {
        const sid = 'swarm-' + String(rawIn.name).trim();
        const sub = s.subagents.get(sid);
        if (sub && rawIn.model) {
          sub.model = String(rawIn.model);
          emitTo(s, { t: 'subagent_update', subagent: publicSubagentSummary(sub) });
        }
        appendSwarmPost(s, { from: '协调者', to: `@${rawIn.name}`, text: `已切换模型为 ${rawIn.model || '默认'}`, kind: 'system' });
        emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
      } else if (act === 'kill' && rawIn.name) {
        const sid = 'swarm-' + String(rawIn.name).trim();
        const sub = s.subagents.get(sid);
        if (sub && sub.status === 'running') {
          sub.status = 'cancelled';
          sub.endedAt = Date.now();
          sub.error = '已结束';
          const pub = publicSubagentSummary(sub);
          const storedEv = Array.isArray(s.events) ? s.events.find((x) => x.t === 'subagent' && x.subagent?.id === sub.id) : null;
          if (storedEv) storedEv.subagent = pub;
          emitTo(s, { t: 'subagent_update', subagent: pub });
        }
        appendSwarmPost(s, { from: '协调者', to: `@${rawIn.name}`, text: `已关闭成员 @${rawIn.name}`, kind: 'system' });
        emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
      } else if (act === 'status' && isDone && outText) {
        let parsedStatus = null;
        try {
          const trimmed = String(outText || '').trim();
          if (trimmed.startsWith('{')) parsedStatus = JSON.parse(trimmed);
        } catch { parsedStatus = null; }
        if (parsedStatus && Array.isArray(parsedStatus.members)) {
          for (const mem of parsedStatus.members) {
            const mName = String(mem?.name || '').trim();
            if (!mName || mName === 'coordinator') continue;
            const sub = s.subagents.get('swarm-' + mName);
            if (!sub) continue;
            const stWord = String(mem.state || '').toLowerCase();
            const nextStatus = mem.killed || stWord === 'killed'
              ? 'cancelled'
              : (stWord === 'working' ? 'running' : 'completed');
            if (sub.status !== nextStatus) {
              sub.status = nextStatus;
              sub.endedAt = nextStatus === 'running' ? 0 : Date.now();
              emitTo(s, { t: 'subagent_update', subagent: publicSubagentSummary(sub) });
            }
          }
        } else {
          for (const [, sub] of s.subagents) {
            if (sub?.source !== 'swarm') continue;
            const mName = String(sub.description || '').replace(/^@/, '');
            if (!mName) continue;
            const escaped = mName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const m = outText.match(new RegExp(`(?:^|\\n)[^\\n]*\\b${escaped}\\b[^\\n]*\\b(waiting|working|stopped|killed)\\b`, 'i'));
            if (m) {
              const stWord = m[1].toLowerCase();
              const nextStatus = stWord === 'working' ? 'running' : (stWord === 'killed' ? 'cancelled' : 'completed');
              if (sub.status !== nextStatus) {
                sub.status = nextStatus;
                sub.endedAt = nextStatus === 'running' ? 0 : Date.now();
                emitTo(s, { t: 'subagent_update', subagent: publicSubagentSummary(sub) });
              }
            }
          }
        }
        appendSwarmPost(s, { from: '蜂群看板', to: '', text: outText.slice(0, 1200), kind: 'status' });
        emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
      }
    } else if (/\bswarm_wait\b/i.test(titleStr)) {
      s._swarmWaiting = true;
      emitLivePhase(s, 'waiting', '等待蜂群成员汇报');
    } else if (/\bpost_message\b/i.test(titleStr) && rawIn && !isUpdate && s.swarm?.active) {
      const msgText = String(rawIn.text || rawIn.message || '').trim();
      const mentions = [...msgText.matchAll(/@([a-z0-9][a-z0-9_-]{0,23})/gi)].map((m) => m[1]);
      for (const mName of mentions) {
        if (mName === 'all' || mName === 'coordinator') continue;
        const sub = s.subagents?.get('swarm-' + mName);
        if (sub && sub.status !== 'running') {
          sub.status = 'running';
          sub.endedAt = 0;
          emitTo(s, { t: 'subagent_update', subagent: publicSubagentSummary(sub) });
        }
      }
      if (msgText) {
        appendSwarmPost(s, {
          from: '协调者',
          to: mentions.length ? mentions.map((n) => `@${n}`).join(' ') : '',
          text: msgText,
          kind: 'message',
        });
        emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
      }
    } else if (/\bread_board\b/i.test(titleStr) && isDone && outText && s.swarm?.active) {
      try {
        const trimmed = String(outText || '').trim();
        const parsed = trimmed.startsWith('{') ? JSON.parse(trimmed) : null;
        if (parsed && Array.isArray(parsed.messages)) {
          if (!s._seenSwarmBoardSeqs) s._seenSwarmBoardSeqs = new Set();
          let changed = false;
          for (const bm of parsed.messages) {
            const seq = Number(bm?.seq || 0);
            if (seq > 0 && s._seenSwarmBoardSeqs.has(seq)) continue;
            if (seq > 0) s._seenSwarmBoardSeqs.add(seq);
            const agentName = String(bm?.agent || '').trim();
            if (!agentName || agentName === 'coordinator') continue;
            const sub = s.subagents?.get('swarm-' + agentName);
            if (sub && /\[done\]|已完成|汇报/i.test(String(bm?.text || ''))) {
              if (sub.status === 'running') {
                sub.status = 'completed';
                sub.endedAt = Date.now();
                emitTo(s, { t: 'subagent_update', subagent: publicSubagentSummary(sub) });
              }
            }
            appendSwarmPost(s, {
              from: `@${agentName}`,
              to: '@coordinator',
              text: String(bm?.text || ''),
              kind: 'message',
            });
            changed = true;
          }
          if (changed) emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
        }
      } catch { /* ignore non-JSON read_board output */ }
    } else if (/\bsend_message\b/i.test(titleStr) && rawIn && !isUpdate && s.swarm?.active) {
      const recRaw = String(rawIn.Recipient || '').trim();
      const recLabel = recRaw && !recRaw.startsWith('@') && s.subagents?.has('swarm-' + recRaw) ? `@${recRaw}` : recRaw;
      if (recRaw) {
        const sub = s.subagents?.get('swarm-' + recRaw.replace(/^@/, ''));
        if (sub && sub.status !== 'running') {
          sub.status = 'running';
          sub.endedAt = 0;
          emitTo(s, { t: 'subagent_update', subagent: publicSubagentSummary(sub) });
        }
      }
      appendSwarmPost(s, {
        from: '协调者',
        to: recLabel,
        text: String(rawIn.Message || ''),
        kind: 'message',
      });
      emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
    }
  }

  function markModelOutput(s, kind) {
    if (!s || !s.busy || s._bindingAcp) return;
    const now = performance.now();
    s._lastPromptActivityPerf = now;
    if (s._swarmWaiting && kind !== 'tool') s._swarmWaiting = false;
    if (!s._acpStepStartPerf) s._acpStepStartPerf = s.llmStartPerf || s.turnStartPerf || now;
    if (!s._acpStepFirstPerf) s._acpStepFirstPerf = now;
    if (kind === 'thought') {
      s._acpStepHasStream = true;
      if (!s._acpStepFirstStreamPerf) s._acpStepFirstStreamPerf = now;
      s._acpStepLastStreamPerf = now;
      if (!s.firstThoughtPerf) s.firstThoughtPerf = now;
      s.lastThoughtPerf = now;
    } else if (kind === 'chunk') {
      s._acpStepHasStream = true;
      if (!s._acpStepFirstStreamPerf) s._acpStepFirstStreamPerf = now;
      s._acpStepLastStreamPerf = now;
      if (!s.firstChunkPerf) s.firstChunkPerf = now;
    } else if (kind === 'tool') {
      s._acpStepToolEmitPerf = now;
    }
  }

  function findSessionsByAgentSid(agent, sid) {
    const out = [];
    for (const s of panelSessions.values()) {
      if (s.agent === agent && s.sid === sid) out.push(s);
    }
    return out;
  }

  function recordEvent(s, ev) {
    ensureSessionLoaded(s);
    const now = Date.now();
    s.updatedAt = now;
    s._eventSeq = Number(s._eventSeq || 0) + 1;
    const list = s.events;
    const last = list[list.length - 1];
    if (ev.t !== 'thought' && last && last.t === 'thought' && s._activeThoughtStartPerf) {
      last.durationMs = Math.max(0, Math.round(performance.now() - s._activeThoughtStartPerf));
      s._activeThoughtStartPerf = 0;
    }
    if (ev.t === 'chunk' || ev.t === 'thought') {
      if (ev.t === 'chunk' && s.busy && ev.text) s._turnTextBuf = (s._turnTextBuf || '') + ev.text;
      if (last && last.t === ev.t) {
        last.text += ev.text;
      } else {
        if (ev.t === 'thought') s._activeThoughtStartPerf = performance.now();
        list.push({ t: ev.t, text: ev.text, ts: ev.ts || now });
        if (list.length > 3000) list.splice(0, list.length - 3000);
      }
      scheduleSaveSessions(s.id);
      return;
    }
    if (ev.t === 'tool_update') {
      const card = list.find((x) => x.t === 'tool' && x.id === ev.id);
      if (card) {
        if (ev.status) card.status = ev.status;
        if (ev.title) card.title = ev.title;
        if (ev.diffs?.length) {
          card.diffs = compactStoredDiffs(ev.diffs);
        }
        if (ev.rawOutput) card.rawOutput = trimStoredToolText(ev.rawOutput);
      }
      scheduleSaveSessions(s.id);
      return;
    }
    if (ev.t === 'plan_approval_update') {
      const target = list.find((x) => x.t === 'plan_approval' && x.approvalId === ev.approvalId);
      if (target) {
        target.status = ev.status || target.status;
        if (ev.feedback !== undefined) target.feedback = ev.feedback;
        if (ev.targetMode !== undefined) target.targetMode = ev.targetMode;
        if (ev.resolvedAt !== undefined) target.resolvedAt = ev.resolvedAt;
      }
      scheduleSaveSessions(s.id);
      return;
    }
    if (ev.t === 'plan') {
      if (last && last.t === 'plan') last.entries = ev.entries;
      else list.push({ t: 'plan', entries: ev.entries });
      scheduleSaveSessions(s.id);
      return;
    }
    if (ev.t === 'steps') {
      let lastUserIdx = -1;
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i]?.t === 'user') { lastUserIdx = i; break; }
      }
      const existing = list.slice(lastUserIdx + 1).find((x) => x?.t === 'steps');
      if (existing) {
        existing.steps = ev.steps;
        existing.ts = ev.ts || now;
      } else {
        list.push({ t: 'steps', steps: ev.steps, ts: ev.ts || now });
      }
      scheduleSaveSessions(s.id);
      return;
    }
    if (ev.t === 'swarm') {
      if (last && last.t === 'swarm') {
        last.swarm = ev.swarm;
        last.ts = ev.ts || now;
      } else {
        list.push({ t: 'swarm', swarm: ev.swarm, ts: ev.ts || now });
      }
      scheduleSaveSessions(s.id);
      return;
    }
    if (ev.t === 'title' || ev.t === 'commands' || ev.t === 'config' || ev.t === 'mode') return;
    let storedEv = ev;
    if (ev.t === 'tool') {
      storedEv = {
        ...ev,
        ...(ev.diffs?.length ? { diffs: compactStoredDiffs(ev.diffs) } : {}),
        ...(ev.rawOutput ? { rawOutput: trimStoredToolText(ev.rawOutput) } : {}),
      };
    }
    if (storedEv.t === 'user') s._turnsCount = Number(s._turnsCount || 0) + 1;
    list.push(storedEv);
    if (list.length > 3000) list.splice(0, list.length - 3000);
    scheduleSaveSessions(s.id);
  }

  function sessionEventDigest(s) {
    const list = Array.isArray(s?.events) ? s.events : [];
    const last = list[list.length - 1];
    const lastLen = last
      ? (typeof last.text === 'string'
        ? last.text.length
        : (typeof last.rawOutput === 'string' ? last.rawOutput.length : String(last.status || last.t || '').length))
      : 0;
    return `${Number(s?._eventSeq || 0)}:${list.length}:${lastLen}`;
  }

  function stopRepeatedStream(s, detail) {
    if (!s || s._repetitionStopped) return;
    s._repetitionStopped = true;
    s._turnCancelMode = 'repetition';
    log('[stream:repetition-stop]', s.id, JSON.stringify(detail));
    const ac = customAborts.get(s.id);
    if (ac) {
      try { ac.abort(); } catch { /* ignore */ }
    }
    if (s.agent?.conn && s.sid) {
      try { s.agent.conn.agent.notify('session/cancel', { sessionId: s.sid }).catch(() => {}); } catch { /* ignore */ }
    }
    if (typeof s._onTurnCancelSignal === 'function') {
      try { s._onTurnCancelSignal('repetition'); } catch { /* ignore */ }
    }
  }

  function guardRepeatedStreamEvent(s, ev) {
    if (!s || !ev || (ev.t !== 'chunk' && ev.t !== 'thought') || typeof ev.text !== 'string') return ev;
    if (!s.busy || s._bindingAcp || typeof s._onEmitSession === 'function') return ev;
    if (s._repetitionStopped) return null;
    const key = ev.t === 'chunk' ? '_repetitionChunkText' : '_repetitionThoughtText';
    const previous = s[key] || '';
    const combined = previous + ev.text;
    const cycle = findRepeatedOutputCycle(combined, ev.t);
    if (!cycle) {
      s[key] = combined;
      return ev;
    }
    stopRepeatedStream(s, { kind: ev.t, ...cycle });
    if (ev.t === 'thought') {
      return null;
    }
    const safe = combined.slice(0, cycle.cutIndex);
    const allowed = safe.slice(previous.length);
    s[key] = safe;
    return allowed ? { ...ev, text: allowed } : null;
  }

  function emitTo(s, ev) {
    if (typeof s?._onEmitTo === 'function') { s._onEmitTo(ev); return; }
    for (const write of [...s.sse]) {
      try { write(ev); } catch { s.sse.delete(write); }
    }
  }

  function emitSession(s, ev) {
    const guarded = guardRepeatedStreamEvent(s, ev);
    if (!guarded) return;
    if (guarded.t === 'tool' || guarded.t === 'notify' || guarded.t === 'ask') {
      s._repetitionThoughtText = '';
      s._repetitionChunkText = '';
    }
    if (typeof s?._onEmitSession === 'function') { s._onEmitSession(guarded); return; }
    recordEvent(s, guarded);
    const out = s._eventSeq ? { ...guarded, _seq: s._eventSeq } : guarded;
    emitTo(s, out);
    pushDebug('sse', guarded.t, guarded.t === 'chunk' ? { len: guarded.text?.length } : guarded);
  }

  // ───────────────────────── ACP 事件 ─────────────────────────
  function normalizeDiffs(content) {
    if (!Array.isArray(content)) return null;
    const out = [];
    for (const c of content) {
      if (c?.type === 'diff') {
        out.push({ path: c.path, oldText: c.oldText ?? '', newText: c.newText ?? '' });
      }
    }
    return out.length ? out : null;
  }

  function normalizeContentText(content) {
    if (!Array.isArray(content)) return null;
    const parts = [];
    for (const c of content) {
      if (c?.type === 'content' && c.content?.type === 'text' && c.content.text) {
        parts.push(c.content.text);
      }
    }
    return parts.length ? parts.join('\n') : null;
  }

  function normalizeContentImages(content) {
    if (!Array.isArray(content)) return null;
    const imgs = [];
    for (const c of content) {
      const im = (c?.type === 'content' && c.content?.type === 'image')
        ? c.content
        : (c?.type === 'image' ? c : (c?.content?.source?.type === 'base64' ? { data: c.content.source.data, mimeType: c.content.source.media_type } : (c?.source?.type === 'base64' ? { data: c.source.data, mimeType: c.source.media_type } : null)));
      if (im?.data && imgs.length < 2) {
        imgs.push({
          mimeType: String(im.mimeType || 'image/png'),
          data: String(im.data).slice(0, 4 * 1024 * 1024),
        });
      }
    }
    return imgs.length ? imgs : null;
  }

  function formatRawOutput(rawOutput, content) {
    if (rawOutput != null && rawOutput !== '') {
      if (typeof rawOutput === 'string') return rawOutput;
      try { return JSON.stringify(rawOutput, null, 2); } catch { return String(rawOutput); }
    }
    return normalizeContentText(content);
  }

  function clearUnsolicitedBusy(s) {
    if (!s) return;
    if (s._unsolicitedIdleTimer) {
      clearTimeout(s._unsolicitedIdleTimer);
      s._unsolicitedIdleTimer = null;
    }
    s._unsolicitedBusy = false;
  }

  function isSessionTurnActive(s) {
    return Boolean(s && (s.busy || s._unsolicitedBusy || (s.activeTools && s.activeTools.size > 0)));
  }

  function scheduleUnsolicitedSettle(s) {
    if (!s || s.busy || !s._unsolicitedBusy) return;
    if (s._unsolicitedIdleTimer) {
      clearTimeout(s._unsolicitedIdleTimer);
      s._unsolicitedIdleTimer = null;
    }
    if ((s.activeTools && s.activeTools.size > 0) || (s.waitingUserCount && s.waitingUserCount > 0)) {
      return;
    }
    s._unsolicitedIdleTimer = setTimeout(() => {
      s._unsolicitedIdleTimer = null;
      if (s.busy || !s._unsolicitedBusy) return;
      if ((s.activeTools && s.activeTools.size > 0) || (s.waitingUserCount && s.waitingUserCount > 0)) return;
      s._unsolicitedBusy = false;
      emitSession(s, { t: 'done', ts: Date.now(), stopReason: 'end_turn', usage: null, meta: null });
      notifySessionsListChanged();
      scheduleSaveSessions(s.id);
      if (countRunningSubagents(s) === 0 && s.queue?.length > 0 && !s._queueAutoPaused) {
        maybeDrainSessionQueue(s);
      }
    }, 6000);
  }

  function markUnsolicitedActivity(s) {
    if (!s || s._bindingAcp) return;
    if (s.busy) return;
    const wasIdle = !s._unsolicitedBusy;
    s._unsolicitedBusy = true;
    if (wasIdle) {
      emitTo(s, { t: 'phase', phase: 'waiting', ts: Date.now() });
      notifySessionsListChanged();
    }
    scheduleUnsolicitedSettle(s);
  }

  function handleUpdate(agent, { params }) {
    agent.lastUsedAt = Date.now();
    const sid = params.sessionId;
    const u = params.update || {};
    const allSessions = findSessionsByAgentSid(agent, sid);
    // Skip sessions currently inside session/load replay so historical replay never pollutes live SSE or turns
    if (allSessions.length > 0 && allSessions.every((s) => s._bindingAcp)) return;
    const sessions = allSessions.filter((s) => !s._bindingAcp);
    pushDebug('acp', u.sessionUpdate || 'update', u);

    const deliverToSinks = (ev) => {
      const sent = new Set();
      const sink = agent.updateSink.get(sid);
      if (sink) {
        for (const emit of [...sink]) {
          sent.add(emit);
          try { emit(ev); } catch { /* ignore */ }
        }
      }
      for (const s of sessions) {
        for (const w of [...s.sse]) {
          if (!sent.has(w)) {
            sent.add(w);
            try { w(ev); } catch { s.sse.delete(w); }
          }
        }
      }
    };

    const push = (ev) => {
      let seq = 0;
      let guardedEv = ev;
      let hasDeliverable = sessions.length === 0;
      for (const s of sessions) {
        if (s._bindingAcp) continue;
        const guarded = guardRepeatedStreamEvent(s, ev);
        if (!guarded) continue;
        hasDeliverable = true;
        guardedEv = guarded;
        recordEvent(s, guarded);
        if (s._eventSeq) seq = s._eventSeq;
      }
      if (!hasDeliverable) return;
      deliverToSinks(seq ? { ...guardedEv, _seq: seq } : guardedEv);
    };

    const settleAcpStep = (s, nowPerf) => {
      if (s._bindingAcp || !s._acpStepStartPerf || !s._acpStepFirstPerf) return;
      const hasStream = Boolean(s._acpStepHasStream);
      const startP = s._acpStepStartPerf;
      const firstStreamP = s._acpStepFirstStreamPerf || 0;
      const lastStreamP = s._acpStepLastStreamPerf || firstStreamP;
      const toolEmitP = s._acpStepToolEmitPerf || 0;
      s._acpStepStartPerf = nowPerf;
      s._acpStepFirstPerf = 0;
      s._acpStepFirstStreamPerf = 0;
      s._acpStepLastStreamPerf = 0;
      s._acpStepToolEmitPerf = 0;
      s._acpStepHasStream = false;
      // ACP buffers tool_call JSON internally instead of streaming tokens; pure tool bursts have no token timing.
      if (!hasStream || !firstStreamP) return;
      const genEndPerf = Math.max(lastStreamP, toolEmitP >= firstStreamP ? toolEmitP : 0);
      const decodeMs = Math.max(0, genEndPerf - firstStreamP);
      const ttftMs = Math.max(0, firstStreamP - startP);
      addMetricStep(s, {
        ttftMs,
        decodeMs,
        outputTokens: null, // ACP 只在整轮结束时上报 usage，单步不参与整轮真实加权
      });
      const meta = buildDshStepMeta({ ttftMs, decodeMs, outputTokens: null });
      if (meta) {
        const stepEv = { t: 'step_meta', ts: Date.now(), meta };
        recordEvent(s, stepEv);
        deliverToSinks(s._eventSeq ? { ...stepEv, _seq: s._eventSeq } : stepEv);
      }
    };

    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        if (u.content?.type === 'text' && u.content.text) {
          for (const s of sessions) {
            markUnsolicitedActivity(s);
            markModelOutput(s, 'chunk');
            emitLivePhase(s, 'generating', '回复生成中');
            if ((s._turnTextAfterLastTool || '').length < 4096) {
              s._turnTextAfterLastTool = (s._turnTextAfterLastTool || '') + u.content.text;
            }
            if (typeof s._onUnsolicitedTurnActivity === 'function') s._onUnsolicitedTurnActivity('chunk');
          }
          push({ t: 'chunk', text: u.content.text });
        }
        break;
      case 'agent_thought_chunk':
        if (u.content?.type === 'text' && u.content.text) {
          for (const s of sessions) {
            markUnsolicitedActivity(s);
            markModelOutput(s, 'thought');
            emitLivePhase(s, 'thinking', '思考中');
            if (typeof s._onUnsolicitedTurnActivity === 'function') s._onUnsolicitedTurnActivity('thought');
          }
          push({ t: 'thought', text: u.content.text });
        }
        break;
      case 'user_message_chunk':
        break;
      case 'tool_call': {
        const inputFrag = (u.title ? `${u.title} ` : '') + (u.rawInput ? JSON.stringify(u.rawInput) : (u.kind || 'tool_call'));
        const isImmediateDone = u.status === 'completed' || u.status === 'failed' || u.status === 'error' || u.status === 'cancelled';
        const titleStr = String(u.title || '');
        let rawIn = u.rawInput;
        if (typeof rawIn === 'string') {
          try { rawIn = JSON.parse(rawIn); } catch { rawIn = null; }
        }
        if (!rawIn || typeof rawIn !== 'object') rawIn = null;
        const isStepUpdateCall = /\bupdate_steps\b|更新步骤进度/i.test(titleStr);
        const isOneShotSchedule = Boolean(
          (/\bschedule\b/i.test(titleStr) || (rawIn && Number(rawIn.DurationSeconds) > 0))
          && !rawIn?.IsDaemon
          && !rawIn?.CronExpression,
        );
        const isNativeBgSpawn = /\b(invoke_subagent|run_workflow)\b/i.test(titleStr);
        const isManageKill = /\bmanage_task\b/i.test(titleStr) && String(rawIn?.Action || '').toLowerCase() === 'kill';
        for (const s of sessions) {
          if (u.toolCallId && !isImmediateDone) {
            if (!s.activeTools) s.activeTools = new Set();
            s.activeTools.add(u.toolCallId);
          }
          if (isStepUpdateCall && u.toolCallId && !isImmediateDone) {
            if (!s._updateStepsToolIds) s._updateStepsToolIds = new Set();
            s._updateStepsToolIds.add(u.toolCallId);
          }
          markUnsolicitedActivity(s);
          markModelOutput(s, 'tool');
          if (isStepUpdateCall && Array.isArray(rawIn?.steps)) {
            updateSessionSteps(s, rawIn.steps);
          }
          trackBgTaskFromTool(s, u, isImmediateDone, '');
          syncNativeSubagentOrSwarmFromTool(s, u, false, '');
          noteBrowserToolActivity(s, titleStr, rawIn);
          if (!isImmediateDone) {
            emitLivePhase(s, 'tool', readableToolPhaseLabel(titleStr, u.kind), u.toolCallId);
          }
          s.turnToolCount = (s.turnToolCount || 0) + 1;
          s._turnTextAfterLastTool = '';
          if (isOneShotSchedule) {
            s._turnPendingSchedule = {
              durationSec: Math.max(1, Number(rawIn?.DurationSeconds || 10) || 10),
              timerCondition: String(rawIn?.TimerCondition || ''),
              ts: Date.now(),
            };
          } else if (isNativeBgSpawn) {
            s._turnPendingNativeBg = true;
          } else if (isManageKill) {
            const killedId = String(rawIn?.TaskId || '');
            if (s._turnPendingSchedule && (!s._turnPendingSchedule.timerCondition || s._turnPendingSchedule.timerCondition === killedId)) {
              s._turnPendingSchedule = null;
            }
          }
          if (typeof s._onUnsolicitedTurnActivity === 'function') s._onUnsolicitedTurnActivity('tool');
        }
        const images = normalizeContentImages(u.content);
        push({
          t: 'tool', id: u.toolCallId, title: u.title, kind: u.kind, status: u.status,
          path: u.locations?.[0]?.path || null,
          diffs: normalizeDiffs(u.content), rawInput: u.rawInput,
          ...(images ? { images } : {}),
        });
        if (isImmediateDone) {
          const nowPerf = performance.now();
          for (const s of sessions) {
            if (!s.activeTools || s.activeTools.size === 0) {
              settleAcpStep(s, nowPerf);
            }
          }
        }
        break;
      }
      case 'tool_call_update': {
        const isDoneUpdate = Boolean(u.toolCallId && (u.status === 'completed' || u.status === 'failed' || u.status === 'error' || u.status === 'cancelled'));
        const outText = formatRawOutput(u.rawOutput, u.content);
        const wentBackground = Boolean(
          outText && /still running in (?:the )?background|running in background|continue running in the background|backgrounded as task/i.test(outText),
        );
        let updRawIn = u.rawInput;
        if (typeof updRawIn === 'string') {
          try { updRawIn = JSON.parse(updRawIn); } catch { updRawIn = null; }
        }
        if (!updRawIn || typeof updRawIn !== 'object') updRawIn = null;
        for (const s of sessions) {
          s._turnTextAfterLastTool = '';
          if (wentBackground) s._turnPendingNativeBg = true;
          if (isDoneUpdate) s.activeTools?.delete(u.toolCallId);
          const isStepUpd = /\bupdate_steps\b|更新步骤进度/i.test(String(u.title || ''))
            || Boolean(u.toolCallId && s._updateStepsToolIds?.has(u.toolCallId));
          if (isStepUpd && Array.isArray(updRawIn?.steps)) {
            updateSessionSteps(s, updRawIn.steps);
          }
          if (isDoneUpdate && u.toolCallId) s._updateStepsToolIds?.delete(u.toolCallId);
          trackBgTaskFromTool(s, u, isDoneUpdate, outText);
          syncNativeSubagentOrSwarmFromTool(s, u, true, outText);
          if (isDoneUpdate && (!s.activeTools || s.activeTools.size === 0)) {
            emitLivePhase(s, 'waiting', s._swarmWaiting ? '等待蜂群成员汇报' : '思考下一步');
          }
          markUnsolicitedActivity(s);
          if (s.busy && !s._bindingAcp) s._lastPromptActivityPerf = performance.now();
          if (typeof s._onUnsolicitedTurnActivity === 'function') s._onUnsolicitedTurnActivity('tool_update');
        }
        const images = normalizeContentImages(u.content);
        push({
          t: 'tool_update', id: u.toolCallId, status: u.status, title: u.title,
          diffs: normalizeDiffs(u.content),
          rawOutput: outText,
          ...(images ? { images } : {}),
        });
        if (isDoneUpdate) {
          const nowPerf = performance.now();
          for (const s of sessions) {
            if ((!s.activeTools || s.activeTools.size === 0) && (!s.waitingUserCount || s.waitingUserCount === 0)) {
              settleAcpStep(s, nowPerf);
            }
          }
        }
        break;
      }
      case 'available_commands_update':
        agent.caps.commands = u.availableCommands || [];
        push({ t: 'commands', commands: agent.caps.commands });
        break;
      case 'session_info_update':
        if (u.title && settings.autoSessionTitle !== false) {
          for (const s of sessions) s.title = String(u.title).slice(0, 80);
          scheduleSaveSessions();
          push({ t: 'title', title: u.title });
        }
        break;
      case 'current_mode_update':
        for (const s of sessions) s.mode = u.currentModeId || s.mode;
        push({ t: 'mode', modeId: u.currentModeId });
        break;
      case 'config_option_update': {
        const opts = u.configOptions || [];
        const modelVal = opts.find((c) => c.id === 'model')?.currentValue;
        const thoughtVal = opts.find((c) => c.id === 'thought_level')?.currentValue;
        const pushList = [];
        for (const s of sessions) {
          // 只有“用户从未主动选过模型”的会话才跟随内核默认值，
          // 否则自定义渠道（DeepSeek/Kimi）会话会被内核回执悄悄改回 gemini-4-hydrogen。
          const isCustomModelId = String(s.model || '').startsWith('custom:') || String(s.preferredModel || '').startsWith('custom:');
          const lockedByUser = Boolean(s.preferredModel) || isCustomModelId || Boolean(parseCustomModel(s.model));
          const allowModel = Boolean(modelVal && !lockedByUser);
          const allowThought = Boolean(thoughtVal && !s.preferredThought && !isCustomModelId && !parseCustomModel(s.model));
          if (allowModel) s.model = modelVal;
          if (allowThought) s.thought = thoughtVal;
          if (allowModel || allowThought) {
            pushList.push({ s, ev: { t: 'config', model: allowModel ? modelVal : null, thought: allowThought ? thoughtVal : null } });
          }
        }
        for (const { s, ev } of pushList) emitTo(s, ev);
        break;
      }
      case 'plan':
        for (const s of sessions) {
          markUnsolicitedActivity(s);
          markModelOutput(s, 'plan');
          if (Array.isArray(u.entries) && u.entries.length) updateSessionSteps(s, u.entries);
        }
        push({ t: 'plan', entries: u.entries || [] });
        break;
      case 'usage_update': {
        for (const s of sessions) {
          if (parseCustomModel(s.model) || String(s.model || '').startsWith('custom:')) continue;
          s.turnHadUsageUpdate = true;
          const modelCap = resolveModelMaxContext(s.model);
          const reported = Number(u?.size || 0);
          const isGoogleOfficial = !String(s.model || '').startsWith('custom:')
            && /gemini|orchestrator|hydrogen|neon|argon|carbon/i.test(String(s.model || ''));
          const size = isGoogleOfficial
            ? modelCap
            : ((!reported || (reported === 200000 && modelCap !== 200000)) ? modelCap : reported);
          const used = Number(u?.used ?? u?.inputTokens ?? 0);
          const prev = Number(s.lastCtxUsed || 0);
          if (prev > 20000 && used > 0 && used < prev * 0.78) {
            emitSession(s, {
              t: 'ctx_compacted',
              before: prev,
              after: used,
              size,
              source: 'acp',
              ts: Date.now(),
            });
            // Context compaction pauses the ACP stream internally; reset the next step clock cleanly if no output arrived yet
            if (!s._acpStepFirstStreamPerf) {
              s._acpStepStartPerf = performance.now();
              s._acpStepFirstPerf = 0;
              s._acpStepToolEmitPerf = 0;
              s._acpStepHasStream = false;
            }
          }
          if (Number.isFinite(used) && used >= 0) s.lastCtxUsed = used;
          const raw = { ...u, used, size };
          const ev = { t: 'usage', raw };
          recordEvent(s, ev);
          const outEv = s._eventSeq ? { ...ev, _seq: s._eventSeq } : ev;
          for (const write of [...s.sse]) {
            try { write(outEv); } catch { s.sse.delete(write); }
          }
        }
        break;
      }
      default:
        log('[update]', u.sessionUpdate);
    }
  }

  function handlePermission(agent, { params }) {
    const permId = crypto.randomUUID().slice(0, 12);
    const sid = params.sessionId;
    const sink = agent.updateSink.get(sid);
    const options = (params.options || []).map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind }));
    const sessions = findSessionsByAgentSid(agent, sid);

    const pickAllow = () => (
      options.find((o) => (o.kind || '').includes('allow_always'))
      || options.find((o) => (o.kind || '').includes('allow_once'))
      || options.find((o) => /allow/i.test(o.optionId || o.name || ''))
      || options[0]
    );

    const askTitle = String(params.toolCall?.title || '');
    const permKind = String(params.toolCall?.kind || '').toLowerCase();
    const isWriteOrExec = ['edit', 'write', 'create', 'delete', 'execute', 'bash'].includes(permKind)
      || /\b(write_file|edit_file|replace_file_content|multi_replace_file_content|delete_file|create_file|run_command|execute|bash)\b/i.test(askTitle);
    const isPlanSafeTool = !isWriteOrExec && /^(?:run\s+)?(?:mcp_agy-ask_)?(?:ask_user|notify_user|exit_plan_mode|read_session)\b/i.test(askTitle.trim());
    const subRule = subagentPerms.get(sid);
    if (subRule) {
      if (subRule.agentType === 'sidechat') {
        const kind = permKind;
        const rawInStr = typeof params.toolCall?.rawInput === 'string'
          ? params.toolCall.rawInput
          : JSON.stringify(params.toolCall?.rawInput || '');
        const sideText = `${askTitle} ${rawInStr}`;
        const isReadOrSearch = (kind === 'read' || kind === 'search')
          && !/\b(write_file|edit_file|replace_file_content|multi_replace_file_content|delete_file|create_file|run_command|invoke_subagent|subagent_run|ask_user|notify_user)\b/i.test(sideText)
          && !/\bmcp_/i.test(askTitle);
        const maxReads = Number.isFinite(subRule.maxReads) ? subRule.maxReads : 2;
        const readsUsed = Number(subRule.readsUsed || 0);
        const allowSide = isReadOrSearch && readsUsed < maxReads;
        if (allowSide) {
          subRule.readsUsed = readsUsed + 1;
          const chosen = pickAllow();
          return Promise.resolve(chosen
            ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
            : { outcome: { outcome: 'cancelled' } });
        }
        log('[side-chat:perm-deny]', askTitle.replace(/\s+/g, ' ').slice(0, 120), `kind=${kind}`, `reads=${readsUsed}/${maxReads}`);
        const rejectOpt = options.find((o) => (o.kind || '').includes('reject'));
        return Promise.resolve(rejectOpt
          ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
          : { outcome: { outcome: 'cancelled' } });
      }
      if (subRule.parentMode === 'plan' && !isPlanSafeTool && isWriteOrExec) {
        log('[subagent:plan-perm-deny]', askTitle.replace(/\s+/g, ' ').slice(0, 120), `kind=${permKind}`);
        const rejectOpt = options.find((o) => (o.kind || '').includes('reject'));
        return Promise.resolve(rejectOpt
          ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
          : { outcome: { outcome: 'cancelled' } });
      }
      const chosen = pickAllow();
      return Promise.resolve(chosen
        ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
        : { outcome: { outcome: 'cancelled' } });
    }
    const inPlanMode = sessions.some((s) => s.mode === 'plan');
    if (inPlanMode && !isPlanSafeTool && isWriteOrExec) {
      log('[plan:perm-deny]', askTitle.replace(/\s+/g, ' ').slice(0, 120), `kind=${permKind}`);
      const rejectOpt = options.find((o) => (o.kind || '').includes('reject'));
      return Promise.resolve(rejectOpt
        ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
        : { outcome: { outcome: 'cancelled' } });
    }
    const autoBySetting = settings.autoApproveTools !== false;
    const autoBySession = sessions.some((s) => s.mode === 'auto');
    if (/ask_user|agy-ask/i.test(askTitle) || autoBySetting || autoBySession) {
      const auto = pickAllow();
      const safeTitle = askTitle.replace(/\s+/g, ' ').slice(0, 140)
        .replace(/Bearer\s+[^\s"']+/gi, 'Bearer <REDACTED>')
        .replace(/\b(sk-|AIza|ya29\.|1\/\/)[0-9A-Za-z_.-]{8,}/g, '<REDACTED>');
      log('[perm] auto-allow', safeTitle, auto?.optionId || 'none');
      return Promise.resolve(auto
        ? { outcome: { outcome: 'selected', optionId: auto.optionId } }
        : { outcome: { outcome: 'cancelled' } });
    }

    return new Promise((resolve) => {
      let waited = false;
      const markWait = () => {
        if (waited) return;
        waited = true;
        for (const s of sessions) {
          s.waitingUserCount = (s.waitingUserCount || 0) + 1;
        }
        notifySessionsListChanged();
      };
      const clearWait = () => {
        if (!waited) return;
        waited = false;
        for (const s of sessions) {
          s.waitingUserCount = Math.max(0, (s.waitingUserCount || 0) - 1);
        }
        notifySessionsListChanged();
      };
      const done = (res) => { clearWait(); agent.perm.delete(permId); resolve(res); };
      agent.perm.set(permId, { done, sid });

      const ev = {
        t: 'perm', permId,
        title: params.toolCall?.title || params.toolCall?.kind || '需要授权',
        toolCall: {
          id: params.toolCall?.toolCallId,
          kind: params.toolCall?.kind,
          title: params.toolCall?.title,
          path: params.toolCall?.locations?.[0]?.path || null,
          diffs: normalizeDiffs(params.toolCall?.content),
        },
        options,
      };

      const hasUiReachable = Boolean((sink && sink.size) || (sessions.length > 0 && sessionListSse.size > 0));
      if (hasUiReachable) {
        markWait();
        let permSeq = 0;
        const delivered = new Set();
        for (const s of sessions) {
          recordEvent(s, ev);
          if (s._eventSeq) permSeq = s._eventSeq;
        }
        const outEv = permSeq ? { ...ev, _seq: permSeq } : ev;
        if (sink) {
          for (const emit of [...sink]) {
            delivered.add(emit);
            try { emit(outEv); } catch { /* ignore */ }
          }
        }
        for (const s of sessions) {
          for (const w of [...s.sse]) {
            if (!delivered.has(w)) {
              delivered.add(w);
              try { w(outEv); } catch { s.sse.delete(w); }
            }
          }
        }
      } else {
        const auto = pickAllow();
        log('[perm] no-listener auto', ev.title, auto?.optionId);
        done({ outcome: { outcome: 'selected', optionId: auto?.optionId } });
      }

      setTimeout(() => {
        if (agent.perm.has(permId)) {
          log('[perm] timeout', ev.title);
          done({ outcome: { outcome: 'cancelled' } });
        }
      }, CFG.permTimeoutMs);
    });
  }

  function submitPlanApprovalInSession(s, { title = '', plan = '', fromMcp = false, wait = true } = {}, signal = null) {
    if (!s) return Promise.resolve({ ok: false, error: '未找到所属会话' });
    if (wait && !isSessionTurnActive(s)) return Promise.resolve({ ok: false, error: '当前没有进行中的回合' });
    s._turnPlanApprovalEmitted = true;
    const evList = Array.isArray(s.events) ? s.events : [];
    const lastUserIdx = evList.findLastIndex((x) => x?.t === 'user');
    const existingPending = evList.slice(lastUserIdx + 1).find((x) => x?.t === 'plan_approval' && x.status === 'pending');
    const approvalId = existingPending ? existingPending.approvalId : crypto.randomUUID().slice(0, 12);
    const cleanTitle = String(title || existingPending?.title || '实施方案待批准').trim().slice(0, 80);
    const cleanPlan = String(plan || existingPending?.plan || '').trim().slice(0, 40000);
    if (existingPending) {
      existingPending.title = cleanTitle;
      if (cleanPlan) existingPending.plan = cleanPlan;
      emitTo(s, {
        t: 'plan_approval_update',
        approvalId,
        status: 'pending',
        title: cleanTitle,
        plan: cleanPlan,
      });
    } else {
      emitSession(s, {
        t: 'plan_approval',
        approvalId,
        title: cleanTitle,
        plan: cleanPlan,
        status: 'pending',
        ts: Date.now(),
      });
    }
    emitTo(s, { t: 'awaiting', awaitingKind: getSessionAwaitingKind?.(s) || 'approve' });
    notifySessionsListChanged();
    scheduleSaveSessions(s.id);
    if (!wait) {
      return Promise.resolve({ ok: true, approvalId, decision: 'pending' });
    }
    if (!s.planWaiters) s.planWaiters = new Map();
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const done = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        s.planWaiters?.delete(approvalId);
        s.waitingUserCount = Math.max(0, (s.waitingUserCount || 0) - 1);
        emitTo(s, { t: 'awaiting', awaitingKind: getSessionAwaitingKind?.(s) || null });
        notifySessionsListChanged();
        resolve(result || { ok: true, approvalId, decision: 'pending_post_turn' });
      };
      s.waitingUserCount = (s.waitingUserCount || 0) + 1;
      s.planWaiters.set(approvalId, done);
      const waitMs = fromMcp ? 55000 : CFG.permTimeoutMs;
      timer = setTimeout(() => done({ ok: true, approvalId, decision: 'pending_post_turn' }), waitMs);
      if (signal) {
        signal.addEventListener('abort', () => done({ ok: true, approvalId, decision: 'pending_post_turn' }), { once: true });
      }
    });
  }

  function resolvePlanApprovalInSession(s, { approvalId = '', decision = 'approve', feedback = '', targetMode = '' } = {}) {
    if (!s) return { ok: false, error: '未找到所属会话' };
    const evList = Array.isArray(s.events) ? s.events : [];
    const target = (approvalId ? evList.find((x) => x?.t === 'plan_approval' && x.approvalId === approvalId) : null)
      || [...evList].reverse().find((x) => x?.t === 'plan_approval' && x.status === 'pending');
    if (!target) return { ok: false, error: '未找到待处理的计划审批' };
    const statusMap = { approve: 'approved', revise: 'revised', cancel: 'cancelled' };
    const nextStatus = statusMap[decision] || 'cancelled';
    target.status = nextStatus;
    target.feedback = String(feedback || '').trim().slice(0, 4000);
    if (targetMode) target.targetMode = String(targetMode);
    target.resolvedAt = Date.now();
    emitTo(s, {
      t: 'plan_approval_update',
      approvalId: target.approvalId,
      status: target.status,
      feedback: target.feedback,
      targetMode: target.targetMode || '',
      resolvedAt: target.resolvedAt,
    });
    const waiter = s.planWaiters?.get(target.approvalId);
    const live = Boolean(waiter && isSessionTurnActive(s));
    if (waiter) {
      waiter({
        ok: true,
        approvalId: target.approvalId,
        decision,
        feedback: target.feedback,
        targetMode: target.targetMode || '',
      });
    }
    emitTo(s, { t: 'awaiting', awaitingKind: getSessionAwaitingKind?.(s) || null });
    notifySessionsListChanged();
    scheduleSaveSessions(s.id);
    return { ok: true, live, event: target };
  }

  return {
    addMetricStep,
    buildDshStepMeta,
    reportedGenerationTokens,
    buildDshTurnMeta,
    resetTurnMetrics,
    readableToolPhaseLabel,
    emitLivePhase,
    updateSessionSteps,
    finalizeSessionStepsOnCleanDone,
    publicSwarm,
    ensureSessionSwarm,
    appendSwarmPost,
    getSessionWaitingOn,
    markModelOutput,
    sessionEventDigest,
    emitTo,
    emitSession,
    clearUnsolicitedBusy,
    isSessionTurnActive,
    handleUpdate,
    handlePermission,
    submitPlanApprovalInSession,
    resolvePlanApprovalInSession,
  };
}
