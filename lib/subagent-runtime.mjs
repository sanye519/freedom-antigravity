import crypto from 'node:crypto';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

export function createSubagentRuntime({
  trimStoredToolText,
  compactStoredDiffs,
  CFG,
  log,
  settings,
  buildUserNotes,
  hasChromeDevtoolsMcp,
  buildMcpServers,
  agents,
  trimToolText,
  ensureSessionLoaded,
  scheduleSaveSessions,
  getAgent,
  addMetricStep,
  reportedGenerationTokens,
  buildDshTurnMeta,
  publicSwarm,
  ensureSessionSwarm,
  appendSwarmPost,
  emitTo,
  emitSession,
  VALID_EFFORTS,
  listCustomModels,
  parseCustomModel,
  requestSessionNew,
  countRunningSubagents,
  summary,
  notifySessionsListChanged,
  maybeDrainSessionQueue,
  runCustomPrompt,
  recordTokenUsage,
  ensureCdpBrowser,
  subagentPerms,
}) {
  const subagentAborts = new Map();    // subId -> AbortController
  const subagentWaiters = new Map();   // subId -> Set<resolve>

  function publicSubagentSummary(sub) {
    if (!sub) return null;
    return {
      id: sub.id,
      seq: Number(sub.seq || 1),
      source: sub.source || 'mcp',
      description: sub.description || '子代理任务',
      prompt: sub.prompt || '',
      agentType: sub.agentType || 'explore',
      model: sub.model || '',
      thought: sub.thought || '',
      background: Boolean(sub.background),
      status: sub.status || 'running',
      startedAt: Number(sub.startedAt || 0),
      endedAt: Number(sub.endedAt || 0),
      resultText: String(sub.resultText || ''),
      error: sub.error || null,
      usage: sub.usage || null,
      meta: sub.meta || null,
      turnCount: Math.max(1, Number(sub.turnCount || 1)),
      resumable: Boolean(sub.resumable && sub.status === 'completed'),
    };
  }

  function publicSubagentList(s) {
    return [...(s.subagents?.values() || [])].map(publicSubagentSummary);
  }

  function notifySubWaiters(sub) {
    const set = subagentWaiters.get(sub.id);
    if (!set) return;
    const pub = publicSubagentSummary(sub);
    for (const resolve of set) {
      try { resolve(pub); } catch { /* ignore */ }
    }
    set.clear();
    subagentWaiters.delete(sub.id);
  }

  function recordSubEvent(sub, ev) {
    const now = Date.now();
    const list = sub.events;
    const last = list[list.length - 1];
    if (ev.t !== 'thought' && last && last.t === 'thought' && sub._activeThoughtStartPerf) {
      last.durationMs = Math.max(0, Math.round(performance.now() - sub._activeThoughtStartPerf));
      sub._activeThoughtStartPerf = 0;
    }
    if (ev.t === 'chunk' || ev.t === 'thought') {
      if (ev.t === 'chunk' && ev.text) sub.resultText = (sub.resultText || '') + ev.text;
      if (last && last.t === ev.t) {
        last.text += ev.text;
      } else {
        if (ev.t === 'thought') sub._activeThoughtStartPerf = performance.now();
        list.push({ t: ev.t, text: ev.text, ts: ev.ts || now });
        if (list.length > 600) list.splice(0, list.length - 600);
      }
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
      return;
    }
    if (ev.t === 'plan') {
      if (last && last.t === 'plan') last.entries = ev.entries;
      else list.push({ t: 'plan', entries: ev.entries });
      return;
    }
    if (ev.t === 'title' || ev.t === 'commands' || ev.t === 'config' || ev.t === 'mode' || ev.t === 'usage') return;
    let stored = ev;
    if (ev.t === 'tool') {
      stored = {
        ...ev,
        ...(ev.diffs?.length ? {
          diffs: ev.diffs.map((d) => ({
            path: d.path,
            oldText: trimToolText(d.oldText ?? ''),
            newText: trimToolText(d.newText ?? ''),
          })),
        } : {}),
        ...(ev.rawOutput ? { rawOutput: trimToolText(ev.rawOutput) } : {}),
      };
    }
    list.push(stored);
    if (list.length > 600) list.splice(0, list.length - 600);
  }

  function emitSubEvent(parentSession, sub, ev) {
    recordSubEvent(sub, ev);
    emitTo(parentSession, { t: 'subagent_event', agentId: sub.id, ev });
    scheduleSaveSessions(parentSession.id);
  }

  function clearSubagentIdleTimer(sub) {
    if (sub?._idleTimer) {
      clearTimeout(sub._idleTimer);
      sub._idleTimer = null;
    }
  }

  async function releaseSubagentSession(sub) {
    clearSubagentIdleTimer(sub);
    sub.resumable = false;
    const agent = sub?._agent;
    const sid = sub?._sid;
    sub._agent = null;
    sub._sid = null;
    if (!agent || !sid) return;
    subagentPerms.delete(sid);
    try {
      await agent.conn.agent.request('session/close', { sessionId: sid }, { timeout: 5000 });
    } catch (e) {
      log('[subagent:close]', sub.id, e.message);
    }
  }

  function scheduleSubagentIdleClose(parentSession, sub) {
    clearSubagentIdleTimer(sub);
    if (!sub?.resumable || sub.status !== 'completed' || CFG.subagentIdleMs <= 0) return;
    sub._idleTimer = setTimeout(() => {
      closeSubagent(parentSession, sub.id, '闲置超时，已自动释放').catch((e) => log('[subagent:idle-close]', e.message));
    }, CFG.subagentIdleMs);
    sub._idleTimer.unref?.();
  }

  async function closeSubagent(parentSession, subId, reason = '已释放') {
    const sub = parentSession?.subagents?.get(String(subId || ''));
    if (!sub) return false;
    clearSubagentIdleTimer(sub);
    if (sub.status === 'running') {
      stopSubagent(parentSession, sub.id, reason);
      if (sub._promise) await sub._promise.catch(() => {});
    }
    await releaseSubagentSession(sub);
    sub.status = 'closed';
    sub.error = reason;
    sub.endedAt = Date.now();
    const pub = publicSubagentSummary(sub);
    const storedEv = Array.isArray(parentSession.events)
      ? parentSession.events.find((x) => x.t === 'subagent' && x.subagent?.id === sub.id)
      : null;
    if (storedEv) storedEv.subagent = pub;
    emitTo(parentSession, { t: 'subagent_update', subagent: pub });
    scheduleSaveSessions(parentSession.id);
    notifySessionsListChanged();
    notifySubWaiters(sub);
    return true;
  }

  function stopSubagent(parentSession, subId, reason = '已停止') {
    const sub = parentSession?.subagents?.get(String(subId || ''));
    if (!sub || sub.status !== 'running') return false;
    sub._cancelReason = reason;
    const ac = subagentAborts.get(sub.id);
    if (ac) ac.abort();
    if (sub._agent && sub._sid) {
      sub._agent.conn.agent.notify('session/cancel', { sessionId: sub._sid }).catch(() => {});
    }
    if (sub.source === 'native' || sub.source === 'swarm') {
      sub.status = 'cancelled';
      sub.endedAt = Date.now();
      sub.error = reason || '已停止';
      emitSubEvent(parentSession, sub, { t: 'done', ts: sub.endedAt, stopReason: 'cancelled', usage: null });
      const pub = publicSubagentSummary(sub);
      const storedEv = Array.isArray(parentSession.events)
        ? parentSession.events.find((x) => x.t === 'subagent' && x.subagent?.id === sub.id)
        : null;
      if (storedEv) storedEv.subagent = pub;
      emitTo(parentSession, { t: 'subagent_update', subagent: pub });
      if (parentSession.swarm?.active) {
        appendSwarmPost(parentSession, { from: '系统', to: sub.description, text: `已停止子代理「${sub.description}」`, kind: 'system' });
        emitSession(parentSession, { t: 'swarm', swarm: publicSwarm(parentSession), ts: Date.now() });
      }
      scheduleSaveSessions(parentSession.id);
      notifySessionsListChanged();
    }
    return true;
  }

  function waitSubagent(sub, timeoutMs = 300000) {
    if (!sub || sub.status !== 'running') return Promise.resolve(publicSubagentSummary(sub));
    return new Promise((resolve) => {
      let set = subagentWaiters.get(sub.id);
      if (!set) { set = new Set(); subagentWaiters.set(sub.id, set); }
      let t = null;
      const done = (val) => {
        if (t) clearTimeout(t);
        set.delete(done);
        resolve(val);
      };
      if (timeoutMs > 0) {
        t = setTimeout(() => done(publicSubagentSummary(sub)), timeoutMs);
      }
      set.add(done);
    });
  }

  async function runSubagentTask(parentSession, sub) {
    let promptSentPerf = 0;
    const ac = new AbortController();
    subagentAborts.set(sub.id, ac);
    const startPerf = performance.now();
    let firstModelPerf = 0;
    let lastModelPerf = 0;
    const custom = parseCustomModel(sub.model);
    const roleGuard = sub.agentType === 'explore'
      ? '[子代理约束：你是专注调研与审计的子代理，请优先做好阅读、检索与分析，并向主代理输出完整、准确、附带具体文件路径与依据的技术核查结果。]\n\n'
      : (sub.agentType === 'coder'
        ? '[子代理约束：你是独立执行子代理，请完成指定开发/命令任务并在最后向主代理汇总具体改动文件路径、结果与验证情况。]\n\n'
        : '[子代理约束：你是独立子代理，请完成指定任务并向主代理返回完整准确的技术结果与依据。]\n\n');
    const subPrompt = roleGuard + (sub.prompt || sub.description);
    sub.resumable = false;
    emitSubEvent(parentSession, sub, { t: 'user', text: sub.prompt || sub.description, turn: Number(sub.turnCount || 1), ts: Date.now() });

    try {
      let usage = null;
      let subRuntime = null;
      if (custom) {
        subRuntime = {
          id: sub.id,
          isSubagent: true,
          agentType: sub.agentType,
          mode: parentSession.mode === 'plan'
            ? 'plan'
            : ((settings.autoApproveTools !== false || parentSession.mode === 'auto') ? 'auto' : (parentSession.mode || 'auto')),
          cwd: parentSession.cwd,
          model: sub.model,
          thought: sub.thought || null,
          busy: true,
          events: sub.events,
          compactions: sub.compactions || (sub.compactions = []),
          turnStartPerf: startPerf,
          llmStartPerf: startPerf,
          _onEmitTo: (ev) => emitTo(parentSession, { t: 'subagent_event', agentId: sub.id, ev }),
          _onEmitSession: (ev) => {
            if ((ev.t === 'chunk' || ev.t === 'thought') && !firstModelPerf) firstModelPerf = performance.now();
            if (ev.t === 'chunk' || ev.t === 'thought') {
              lastModelPerf = performance.now();
            }
            emitSubEvent(parentSession, sub, ev);
          },
        };
        const notes = buildUserNotes(false, { isSubagent: true });
        const finalPrompt = notes ? `${subPrompt}\n\n${notes}` : subPrompt;
        const r = await runCustomPrompt(subRuntime, custom, finalPrompt, [], ac);
        usage = r?.usage || null;
      } else {
        if (Boolean(settings.account?.loggedOut) && !String(settings.activeGoogleAccountId || '').trim()) {
          throw new Error('当前已退出反重力 CLI 账号，无法调用 Google 模型子代理（请先登录或切换子代理默认模型为自定义模型）');
        }
        let agent = sub._agent;
        let subSid = sub._sid;
        let created = null;
        if (!agent || !subSid) {
          agent = await getAgent(parentSession.cwd);
          if (hasChromeDevtoolsMcp() && settings.browser?.liveStream !== false) {
            await ensureCdpBrowser({ autoLaunch: true }).catch(() => {});
          }
          const mcps = buildMcpServers(parentSession.id, false, { isSubagent: true, cwd: parentSession.cwd });
          created = await requestSessionNew(agent, mcps);
          subSid = created.sessionId;
          sub._agent = agent;
          sub._sid = subSid;
        }
        if (!agent.caps.models.length && created?.models?.availableModels?.length) {
          agent.caps.models = created.models.availableModels;
          agent.caps.modes = created.modes?.availableModes || agent.caps.modes;
        }
        const liveAcpModels = created?.models?.availableModels?.length ? created.models.availableModels : getAllCachedAcpModels();
        if (created && sub.model && !parseCustomModel(sub.model)) {
          const reResolved = resolveSubagentModelAlias(sub.model, sub.thought, liveAcpModels);
          if (reResolved && !parseCustomModel(reResolved) && reResolved !== sub.model) {
            sub.model = reResolved;
            emitTo(parentSession, { t: 'subagent_update', subagent: publicSubagentSummary(sub) });
          }
        }
        subagentPerms.set(subSid, { agentType: sub.agentType, parentMode: parentSession.mode || 'auto' });

        const onSubSink = (ev) => {
          if (ev.t === 'chunk' || ev.t === 'thought') {
            const now = performance.now();
            if (!firstModelPerf) firstModelPerf = now;
            lastModelPerf = now;
          }
          emitSubEvent(parentSession, sub, ev);
        };
        if (!agent.updateSink.has(subSid)) agent.updateSink.set(subSid, new Set());
        agent.updateSink.get(subSid).add(onSubSink);

        try {
          // Keep these writes ordered: concurrent mode/model/thought updates can
          // otherwise make the kernel fall back to its default model.
          if (created && parentSession.mode !== 'plan' && (settings.autoApproveTools !== false || parentSession.mode === 'auto')) {
            await agent.conn.agent.request('session/set_mode', { sessionId: subSid, modeId: 'auto' }, { timeout: 15000 })
              .catch((e) => { log('[subagent:mode] skip', e.message); });
          }
          if (created && sub.model) {
            try {
              const r = await agent.conn.agent.request(
                'session/set_config_option',
                { sessionId: subSid, configId: 'model', value: sub.model },
                { timeout: 20000 },
              );
              const cur = (r?.configOptions || []).find((c) => c.id === 'model')?.currentValue;
              if (cur && cur !== sub.model) {
                sub.model = cur;
                emitTo(parentSession, { t: 'subagent_update', subagent: publicSubagentSummary(sub) });
              }
            } catch (e) { log('[subagent:model] skip', sub.model, e.message); }
          }
          const rawThought = sub.thought || parentSession.thought || settings.defaultThinking || '';
          const subThought = rawThought === 'max' ? 'high' : rawThought;
          if (created && subThought && subThought !== 'off') {
            await agent.conn.agent.request(
              'session/set_config_option',
              { sessionId: subSid, configId: 'thought_level', value: subThought },
              { timeout: 20000 },
            ).catch((e) => { log('[subagent:thought] skip', subThought, e.message); });
          }
          const notes = buildUserNotes(false, { isSubagent: true });
          const promptText = notes ? `${subPrompt}\n\n${notes}` : subPrompt;
          promptSentPerf = performance.now();
          const r = await agent.conn.agent.request('session/prompt', {
            sessionId: subSid,
            prompt: [{ type: 'text', text: promptText }],
          }, { timeout: CFG.promptTimeoutMs });
          usage = r?.usage || null;
        } finally {
          subagentPerms.delete(subSid);
          const set = agent.updateSink.get(subSid);
          if (set) {
            set.delete(onSubSink);
            if (!set.size) agent.updateSink.delete(subSid);
          }

        }
      }

      if (ac.signal.aborted || sub._cancelReason) {
        sub.status = 'cancelled';
        sub.error = sub._cancelReason || '已取消';
      } else {
        sub.status = 'completed';
      }
      sub.endedAt = Date.now();
      if (sub.status !== 'completed') await releaseSubagentSession(sub);
      sub.usage = usage;
      recordTokenUsage({
        id: `subagent:${parentSession.id}:${sub.id}:${sub.endedAt}`,
        sessionId: parentSession.id, source: 'subagent', sourceId: sub.id,
        model: sub.model, ts: sub.endedAt, usage,
      });
      if (usage) {
        parentSession.usageTotals.inputTokens += Number(usage.inputTokens || 0);
        parentSession.usageTotals.outputTokens += Number(usage.outputTokens || 0);
      }
      const donePerf = performance.now();
      const metricHost = custom ? subRuntime : { _metricSteps: [] };
      if (!custom && firstModelPerf && promptSentPerf) {
        addMetricStep(metricHost, {
          ttftMs: Math.max(0, firstModelPerf - promptSentPerf),
          decodeMs: Math.max(0, (lastModelPerf || donePerf) - firstModelPerf),
          outputTokens: null,
        });
      }
      const meta = buildDshTurnMeta(metricHost, usage, { turnOutputTokens: reportedGenerationTokens(usage) });
      sub.meta = meta;
      emitSubEvent(parentSession, sub, { t: 'done', ts: sub.endedAt, stopReason: sub.status === 'cancelled' ? 'cancelled' : 'end_turn', usage, meta });
    } catch (e) {
      const isCancel = e.name === 'AbortError' || ac.signal.aborted || Boolean(sub._cancelReason);
      sub.status = isCancel ? 'cancelled' : 'failed';
      sub.error = isCancel ? (sub._cancelReason || '已取消') : e.message;
      sub.endedAt = Date.now();
      const partialUsage = e?.partialUsage || null;
      let partialMeta = null;
      if (partialUsage) {
        sub.usage = partialUsage;
        recordTokenUsage({
          id: `subagent:${parentSession.id}:${sub.id}:${sub.endedAt}`,
          sessionId: parentSession.id, source: 'subagent', sourceId: sub.id,
          model: sub.model, ts: sub.endedAt, usage: partialUsage,
        });
        if (!parentSession.usageTotals) parentSession.usageTotals = { inputTokens: 0, outputTokens: 0 };
        parentSession.usageTotals.inputTokens += Number(partialUsage.inputTokens || 0);
        parentSession.usageTotals.outputTokens += Number(partialUsage.outputTokens || 0);
        partialMeta = buildDshTurnMeta(custom ? subRuntime : { _metricSteps: [] }, partialUsage, {
          turnOutputTokens: reportedGenerationTokens(partialUsage),
        });
        sub.meta = partialMeta;
      }
      await releaseSubagentSession(sub);
      if (!isCancel) emitSubEvent(parentSession, sub, { t: 'error', message: sub.error });
      emitSubEvent(parentSession, sub, { t: 'done', ts: sub.endedAt, stopReason: isCancel ? 'cancelled' : 'error', usage: partialUsage, meta: partialMeta });
    } finally {
      subagentAborts.delete(sub.id);
      sub.resumable = sub.status === 'completed' && (Boolean(custom) || Boolean(sub._agent && sub._sid));
      scheduleSubagentIdleClose(parentSession, sub);
      const pub = publicSubagentSummary(sub);
      // Update persisted parent event summary so reload reflects final subagent state cleanly
      const storedEv = Array.isArray(parentSession.events)
        ? parentSession.events.find((x) => x.t === 'subagent' && x.subagent?.id === sub.id)
        : null;
      if (storedEv) storedEv.subagent = pub;
      emitTo(parentSession, { t: 'subagent_update', subagent: pub });
      if (parentSession.swarm?.active || sub.source === 'swarm') {
        const sw = ensureSessionSwarm(parentSession);
        if (!sw.memberIds.includes(sub.id)) sw.memberIds.push(sub.id);
        const summaryBody = sub.status === 'completed'
          ? (sub.resultText ? sub.resultText.slice(0, 1200) : `子代理「${sub.description}」已完成`)
          : `状态：${sub.status}${sub.error ? `（${sub.error}）` : ''}`;
        appendSwarmPost(parentSession, {
          from: sub.description || '子代理',
          to: '协调者',
          text: summaryBody,
          kind: sub.status === 'completed' ? 'result' : 'error',
        });
        emitSession(parentSession, { t: 'swarm', swarm: publicSwarm(parentSession), ts: Date.now() });
      }
      scheduleSaveSessions(parentSession.id);
      notifySessionsListChanged();
      notifySubWaiters(sub);
      if (sub.status !== 'cancelled' && !parentSession.busy && countRunningSubagents(parentSession) === 0 && parentSession.queue?.length > 0 && !parentSession._queueAutoPaused) {
        maybeDrainSessionQueue(parentSession);
      }
    }
  }

  function getAllCachedAcpModels() {
    const out = [];
    const seen = new Set();
    for (const ag of agents.values()) {
      for (const m of (ag?.caps?.models || [])) {
        const id = String(m?.modelId || '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push(m);
      }
    }
    return out;
  }

  function resolveSubagentModelAlias(rawModel, preferredThought = '', acpModelsOverride = null) {
    const q = String(rawModel || '').trim();
    if (!q) return '';
    if (parseCustomModel(q)) return q;

    const customList = listCustomModels();
    const acpList = Array.isArray(acpModelsOverride) && acpModelsOverride.length
      ? acpModelsOverride
      : getAllCachedAcpModels();
    const qLow = q.toLowerCase();
    const norm = (str) => String(str || '').toLowerCase().replace(/[\s_./:-]+/g, '');
    const qNorm = norm(q);

    // 1. Exact custom model raw ID or display name
    for (const m of customList) {
      const rawId = m.id.split(':').slice(2).join(':');
      if (m.id.toLowerCase() === qLow || rawId.toLowerCase() === qLow || String(m.displayName || '').toLowerCase() === qLow || String(m.name || '').toLowerCase() === qLow) {
        return m.id;
      }
    }
    // 2. Exact ACP modelId or display name
    for (const m of acpList) {
      const mid = String(m.modelId || '');
      const mname = String(m.name || '');
      if (mid.toLowerCase() === qLow || mname.toLowerCase() === qLow) return mid;
    }
    // 3. ACP base name + thought level suffix (e.g. "gemini-4-neon" -> "gemini-4-neon-high")
    const effPref = (preferredThought && preferredThought !== 'off' && preferredThought !== 'max') ? preferredThought : 'high';
    const acpBaseHits = acpList.filter((m) => {
      const mid = String(m.modelId || '').toLowerCase();
      return mid === `${qLow}-${effPref}` || mid.startsWith(`${qLow}-`);
    });
    if (acpBaseHits.length) {
      const exactEff = acpBaseHits.find((m) => String(m.modelId || '').toLowerCase() === `${qLow}-${effPref}`)
        || acpBaseHits.find((m) => String(m.modelId || '').toLowerCase().endsWith('-high'))
        || acpBaseHits[0];
      return String(exactEff.modelId);
    }
    // 4. Normalized fuzzy match across custom models (e.g. "kimi", "k3.1 pro", "deepseek v4.1 flash", "opencode")
    const customFuzzy = customList.find((m) => {
      const hay = `${m.providerName || ''} ${m.displayName || ''} ${m.id || ''}`;
      return hay.toLowerCase().includes(qLow) || (qNorm.length >= 3 && norm(hay).includes(qNorm));
    });
    if (customFuzzy) return customFuzzy.id;
    // 5. Fuzzy match across ACP models (e.g. "gemini", "gemini 4 hydrogen", "claude", "opus")
    const acpFuzzyList = acpList.filter((m) => {
      const hay = `${m.modelId || ''} ${m.name || ''}`;
      return hay.toLowerCase().includes(qLow) || (qNorm.length >= 3 && norm(hay).includes(qNorm));
    });
    if (acpFuzzyList.length) {
      // Prefer user's defaultModel if it matches this family
      if (settings.defaultModel && acpFuzzyList.some((m) => m.modelId === settings.defaultModel)) {
        return settings.defaultModel;
      }
      const pref = acpFuzzyList.find((m) => String(m.modelId || '').toLowerCase().endsWith(`-${effPref}`))
        || acpFuzzyList.find((m) => String(m.modelId || '').toLowerCase().endsWith('-high'))
        || acpFuzzyList[0];
      return String(pref.modelId);
    }
    return q;
  }

  function resolveSubagentModelAndThought(parentSession, opts = {}) {
    const explicitModel = String(opts.model || '').trim();
    const explicitThought = String(opts.thought || '').trim().toLowerCase();
    const useConfiguredModel = !explicitModel && Boolean(settings.subagentModel);
    const rawModel = explicitModel || settings.subagentModel || parentSession.model || settings.defaultModel || '';
    const hintThought = (explicitThought && VALID_EFFORTS.has(explicitThought))
      ? explicitThought
      : (settings.subagentThinking && VALID_EFFORTS.has(String(settings.subagentThinking).toLowerCase())
        ? String(settings.subagentThinking).toLowerCase()
        : (parentSession.thought || settings.defaultThinking || ''));
    const model = resolveSubagentModelAlias(rawModel, hintThought);
    const isCustomTarget = Boolean(parseCustomModel(model));
    let thought = '';
    if (explicitThought && VALID_EFFORTS.has(explicitThought)) {
      thought = explicitThought;
    } else if (settings.subagentThinking && VALID_EFFORTS.has(String(settings.subagentThinking).toLowerCase()) && !explicitModel) {
      thought = String(settings.subagentThinking).toLowerCase();
    } else if (useConfiguredModel || explicitModel) {
      const customEntry = listCustomModels().find((m) => m.id === model);
      if (customEntry?.defaultEffort) thought = customEntry.defaultEffort;
      else {
        const mLow = model.toLowerCase().match(/-(off|low|medium|high|xhigh|max)$/);
        thought = mLow ? mLow[1] : (parentSession.thought || settings.defaultThinking || '');
      }
    } else {
      thought = parentSession.thought || settings.defaultThinking || '';
    }
    if (!isCustomTarget && thought === 'max') thought = 'high';
    return { model: String(model || ''), thought: String(thought || '') };
  }

  function spawnSubagent(parentSession, opts = {}) {
    ensureSessionLoaded(parentSession);
    if (!parentSession.subagents) parentSession.subagents = new Map();
    parentSession.subagentSeq = Number(parentSession.subagentSeq || parentSession.subagents.size || 0) + 1;
    const { model, thought } = resolveSubagentModelAndThought(parentSession, opts);
    const sub = {
      id: 'sub-' + crypto.randomUUID().slice(0, 8),
      seq: parentSession.subagentSeq,
      source: parentSession.swarm?.active ? 'swarm' : 'mcp',
      description: String(opts.description || '子代理任务').trim().slice(0, 80) || '子代理任务',
      prompt: String(opts.prompt || '').trim().slice(0, 24000),
      agentType: ['explore', 'coder', 'general'].includes(opts.agentType) ? opts.agentType : 'explore',
      model,
      thought,
      background: Boolean(opts.runInBackground),
      status: 'running',
      startedAt: Date.now(),
      endedAt: 0,
      events: [],
      resultText: '',
      error: null,
      usage: null,
      meta: null,
      turnCount: 1,
      resumable: false,
    };
    parentSession.subagents.set(sub.id, sub);
    emitSession(parentSession, { t: 'subagent', subagent: publicSubagentSummary(sub), ts: sub.startedAt });
    if (parentSession.swarm?.active) {
      const sw = ensureSessionSwarm(parentSession);
      if (!sw.memberIds.includes(sub.id)) sw.memberIds.push(sub.id);
      appendSwarmPost(parentSession, {
        from: '协调者',
        to: sub.description,
        text: sub.prompt || `已派发子代理：${sub.description}`,
        kind: 'brief',
      });
      emitSession(parentSession, { t: 'swarm', swarm: publicSwarm(parentSession), ts: sub.startedAt });
    }
    notifySessionsListChanged();
    const promise = runSubagentTask(parentSession, sub);
    sub._promise = promise;
    return { sub, promise };
  }

  function resumeSubagent(parentSession, agentId, opts = {}) {
    ensureSessionLoaded(parentSession);
    const sub = parentSession.subagents?.get(String(agentId || ''));
    if (!sub) throw new Error('未找到指定子代理');
    if (sub.status === 'running') throw new Error('子代理仍在运行，请等待完成或先停止');
    if (sub.status !== 'completed' || !sub.resumable) {
      throw new Error('该子代理已释放或服务已重启，无法续聊；请新建子代理');
    }
    if (!parseCustomModel(sub.model) && (!sub._agent || !sub._agent.alive || !sub._sid)) {
      throw new Error('该子代理的内核会话已释放，无法续聊；请新建子代理');
    }
    const prompt = String(opts.prompt || '').trim().slice(0, 24000);
    if (!prompt) throw new Error('续聊任务不能为空');
    clearSubagentIdleTimer(sub);
    sub.turnCount = Math.max(1, Number(sub.turnCount || 1)) + 1;
    sub.prompt = prompt;
    if (String(opts.description || '').trim()) sub.description = String(opts.description).trim().slice(0, 80);
    sub.background = Boolean(opts.runInBackground);
    sub.status = 'running';
    sub.startedAt = Date.now();
    sub.endedAt = 0;
    sub.resultText = '';
    sub.error = null;
    sub.usage = null;
    sub.meta = null;
    sub._cancelReason = null;
    sub.resumable = false;
    emitTo(parentSession, { t: 'subagent_update', subagent: publicSubagentSummary(sub) });
    if (parentSession.swarm?.active) {
      const sw = ensureSessionSwarm(parentSession);
      appendSwarmPost(parentSession, {
        from: '协调者',
        to: sub.description,
        text: `第 ${sub.turnCount} 轮续聊：${prompt}`,
        kind: 'brief',
      });
      emitSession(parentSession, { t: 'swarm', swarm: publicSwarm(parentSession), ts: sub.startedAt });
    }
    notifySessionsListChanged();
    const promise = runSubagentTask(parentSession, sub);
    sub._promise = promise;
    return { sub, promise };
  }

  return {
    subagentPerms,
    publicSubagentSummary,
    publicSubagentList,
    emitSubEvent,
    closeSubagent,
    stopSubagent,
    waitSubagent,
    runSubagentTask,
    getAllCachedAcpModels,
    spawnSubagent,
    resumeSubagent,
  };
}
