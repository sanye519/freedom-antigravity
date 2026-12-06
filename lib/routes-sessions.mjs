import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { json, readBody } from './proxy-http.mjs';
import { formatAcpModes, formatAcpModels } from './model-catalog.mjs';
import { handleGiteeAction } from './gitee.mjs';
import {
  comparePanelSessions,
  searchSessionEvents,
  sessionTurnCount,
  sliceSessionHistoryBefore,
  sliceSessionTailEvents,
} from './session-store.mjs';

export function createSessionRoutes({
  BOOT_ID,
  SESSIONS_DIR,
  validCwd,
  log,
  settings,
  saveSettings,
  panelSessions,
  ensureSessionLoaded,
  dirtySessionIds,
  deletedSessionIds,
  scheduleSaveSessions,
  publicSwarm,
  getSessionWaitingOn,
  sessionEventDigest,
  emitTo,
  emitSession,
  isSessionTurnActive,
  listCustomModels,
  parseCustomModel,
  prewarmUpstream = () => Promise.resolve(false),
  applySessionModel,
  createPanelSession,
  publicQueue,
  countRunningSubagents,
  getSessionPermIds,
  getSessionAwaitingKind,
  summary,
  sessionListSse,
  notifySessionsListChanged,
  purgeAgyConversation,
  abortActiveTurn,
  isSessionTaskBusy,
  steerSessionTurn,
  buildGoalStartPrompt,
  buildGoalContinuePrompt,
  launchSessionTurn,
  findSessionByRef,
  readSessionContext,
  compactSessionHistory,
  inspectSessionContext,
  evictSessionEventsIfIdle = () => false,
  buildUserNotes,
  buildEnabledSkillsNote,
  askUserBatchInSession,
  askUserInSession,
  submitPlanApprovalInSession,
  resolvePlanApprovalInSession,
  ensureSessionSwarm,
  appendSwarmPost,
  publicSubagentSummary,
  publicSubagentList,
  closeSubagent,
  stopSubagent,
  waitSubagent,
  spawnSubagent,
  resumeSubagent,
}) {
  async function handleInternalRoute(req, res, url, p) {
    if (p === '/_internal/ask' && req.method === 'POST') {
      req.setTimeout?.(0);
      res.setTimeout?.(0);
      const b = await readBody(req);
      const s = findSessionByRef(b.session)
        || [...panelSessions.values()].find((x) => isSessionTurnActive(x));
      let cancelAsk = null;
      res.once('close', () => {
        if (!res.writableFinished && typeof cancelAsk === 'function') {
          log('[ask] client closed before response');
          cancelAsk('');
        }
      });
      const isBatch = Array.isArray(b.questions) && b.questions.length > 0;
      const questionList = isBatch
        ? b.questions.map((q) => (q && typeof q === 'object' && q.body === undefined && b.body !== undefined ? { ...q, body: b.body } : q))
        : [b];
      if (questionList[0]) {
        questionList[0].fromMcp = true;
        questionList[0].onRegisterCancel = (fn) => { cancelAsk = fn; };
      }
      const r = isBatch
        ? await askUserBatchInSession(s, questionList)
        : await askUserInSession(s, questionList[0]);
      if (res.writableEnded || res.destroyed) return true;
      return json(res, 200, r);
    }

    if (p === '/_internal/notify' && req.method === 'POST') {
      const b = await readBody(req);
      const s = findSessionByRef(b.session);
      if (!s) return json(res, 200, { ok: false, error: '未找到所属会话，进展卡片已取消发送' });
      const title = String(b.title || '').trim().replace(/[\r\n]+/g, ' ').slice(0, 120);
      const message = String(b.message || '').trim().slice(0, 4000);
      if (!title || !message) return json(res, 200, { ok: false, error: 'title/message 不能为空' });
      emitSession(s, {
        t: 'notify',
        ts: Date.now(),
        notifyId: crypto.randomUUID().slice(0, 12),
        title,
        message,
      });
      return json(res, 200, { ok: true });
    }

    if (p === '/_internal/nudge-check' && req.method === 'POST') {
      const b = await readBody(req);
      const convId = String(b.conversationId || b.session || '');
      const s = panelSessions.get(convId)
        || [...panelSessions.values()].find((x) => x.sid === convId);
      if (!s) return json(res, 200, { ok: true, nudge: false });
      const evs = Array.isArray(s.events) ? s.events : [];
      let rounds = 0;
      for (let i = evs.length - 1; i >= 0; i -= 1) {
        const e = evs[i];
        if (!e) continue;
        if (e.t === 'notify' || e.t === 'user') break;
        if (e.t === 'tool') rounds += 1;
      }
      let totalTools = 0;
      for (const e of evs) { if (e && e.t === 'tool') totalTools += 1; }
      const lastNudgeTotal = Number(s._nudgeLastToolTotal || 0);
      const should = rounds >= 8 && (totalTools - lastNudgeTotal) >= 8;
      if (should) s._nudgeLastToolTotal = totalTools;
      return json(res, 200, { ok: true, nudge: should, rounds });
    }

    if (p === '/_internal/subagent/spawn' && req.method === 'POST') {
      req.setTimeout?.(0);
      res.setTimeout?.(0);
      const b = await readBody(req);
      const s = findSessionByRef(b.session)
        || [...panelSessions.values()].find((x) => isSessionTurnActive(x));
      if (!s) return json(res, 200, { ok: false, error: '未找到所属会话' });
      const { sub, promise } = spawnSubagent(s, {
        description: b.description,
        prompt: b.prompt,
        agentType: b.agentType,
        model: b.model,
        thought: b.thought,
        runInBackground: Boolean(b.runInBackground),
      });
      if (sub.background) {
        if (res.writableEnded || res.destroyed) return true;
        return json(res, 200, {
          ok: true,
          agentId: sub.id,
          status: sub.status,
          model: sub.model,
          background: true,
          message: `后台子代理 #${String(sub.seq).padStart(2, '0')}「${sub.description}」已启动，可使用 subagent_status 查询或等待结果。`,
        });
      }
      await promise;
      if (res.writableEnded || res.destroyed) return true;
      return json(res, 200, {
        ok: sub.status === 'completed',
        agentId: sub.id,
        status: sub.status,
        model: sub.model,
        turnCount: sub.turnCount,
        resumable: Boolean(sub.resumable),
        resultText: sub.resultText || '',
        error: sub.error || null,
      });
    }

    if (p === '/_internal/subagent/resume' && req.method === 'POST') {
      req.setTimeout?.(0);
      res.setTimeout?.(0);
      const b = await readBody(req);
      const s = findSessionByRef(b.session)
        || [...panelSessions.values()].find((x) => x.subagents?.has(String(b.agentId || '')));
      if (!s) return json(res, 200, { ok: false, error: '未找到所属会话' });
      let sub;
      let promise;
      try {
        ({ sub, promise } = resumeSubagent(s, b.agentId, {
          description: b.description,
          prompt: b.prompt,
          runInBackground: Boolean(b.runInBackground),
        }));
      } catch (e) {
        return json(res, 200, { ok: false, agentId: b.agentId, error: e.message });
      }
      if (sub.background) {
        if (res.writableEnded || res.destroyed) return true;
        return json(res, 200, {
          ok: true,
          agentId: sub.id,
          status: sub.status,
          model: sub.model,
          turnCount: sub.turnCount,
          background: true,
          message: `子代理「${sub.description}」已开始第 ${sub.turnCount} 轮任务，沿用原上下文。`,
        });
      }
      await promise;
      if (res.writableEnded || res.destroyed) return true;
      return json(res, 200, {
        ok: sub.status === 'completed',
        agentId: sub.id,
        status: sub.status,
        model: sub.model,
        turnCount: sub.turnCount,
        resumable: Boolean(sub.resumable),
        resultText: sub.resultText || '',
        error: sub.error || null,
      });
    }

    if (p === '/_internal/subagent/close' && req.method === 'POST') {
      const b = await readBody(req);
      const s = findSessionByRef(b.session)
        || [...panelSessions.values()].find((x) => x.subagents?.has(String(b.agentId || '')));
      if (!s) return json(res, 200, { ok: false, error: '未找到所属会话' });
      const closed = await closeSubagent(s, b.agentId, '主代理请求释放');
      return json(res, 200, { ok: closed, agentId: b.agentId, error: closed ? null : '未找到指定子代理' });
    }

    if (p === '/_internal/subagent/status' && req.method === 'POST') {
      req.setTimeout?.(0);
      res.setTimeout?.(0);
      const b = await readBody(req);
      const s = findSessionByRef(b.session)
        || [...panelSessions.values()].find((x) => x.subagents?.has(String(b.agentId || '')));
      const sub = s?.subagents?.get(String(b.agentId || ''));
      if (!sub) return json(res, 200, { ok: false, error: '未找到指定子代理' });
      if (b.wait && sub.status === 'running') {
        await waitSubagent(sub, Number(b.timeoutMs || 300000));
      }
      if (res.writableEnded || res.destroyed) return true;
      return json(res, 200, { ok: true, subagent: publicSubagentSummary(sub) });
    }

    if (p === '/_internal/subagent/stop' && req.method === 'POST') {
      const b = await readBody(req);
      const s = findSessionByRef(b.session)
        || [...panelSessions.values()].find((x) => x.subagents?.has(String(b.agentId || '')));
      if (!s) return json(res, 200, { ok: false, error: '未找到所属会话' });
      const stopped = stopSubagent(s, b.agentId, '主代理请求停止');
      return json(res, 200, { ok: stopped, agentId: b.agentId });
    }

    if (p === '/_internal/session/read' && req.method === 'POST') {
      if (settings.crossSessionEnabled === false) {
        return json(res, 200, { ok: false, error: '跨会话上下文读取功能已在设置中关闭' });
      }
      const b = await readBody(req);
      const r = readSessionContext(b.sessionId || b.session_id || '', {
        maxTurns: b.maxTurns ?? b.max_turns,
        fromTurn: b.fromTurn ?? b.from_turn,
        query: b.query,
      });
      return json(res, 200, r);
    }

    if (p === '/_internal/plan/submit' && req.method === 'POST') {
      req.setTimeout?.(0);
      res.setTimeout?.(0);
      const b = await readBody(req);
      const s = findSessionByRef(b.session)
        || [...panelSessions.values()].find((x) => isSessionTurnActive(x));
      if (!s) return json(res, 200, { ok: false, error: '未找到所属会话' });
      let cancelPlan = null;
      res.once('close', () => {
        if (!res.writableFinished && typeof cancelPlan === 'function') {
          cancelPlan({ ok: true, decision: 'pending_post_turn' });
        }
      });
      const ac = new AbortController();
      cancelPlan = () => ac.abort();
      const r = await submitPlanApprovalInSession(s, {
        title: b.title || '',
        plan: b.plan || '',
        fromMcp: true,
        wait: true,
      }, ac.signal);
      if (res.writableEnded || res.destroyed) return true;
      return json(res, 200, r);
    }

    if (p === '/_internal/gitee' && req.method === 'POST') {
      const b = await readBody(req);
      const s = findSessionByRef(b.session)
        || [...panelSessions.values()].find((x) => isSessionTurnActive(x));
      const baseCwd = (b.cwd && validCwd(b.cwd)) ? b.cwd : (s?.cwd || settings.cwd);
      try {
        const r = await handleGiteeAction({ settings, validCwd, baseCwd, body: b });
        if (b.action === 'clone' && r.ok && b.addWorkspace && r.targetDir && validCwd(r.targetDir)) {
          const list = Array.isArray(settings.workspaces) ? [...settings.workspaces] : [];
          if (!list.some((w) => String(w).toLowerCase() === String(r.targetDir).toLowerCase())) {
            list.push(r.targetDir);
            settings.workspaces = list;
            saveSettings();
          }
        }
        return json(res, 200, r);
      } catch (e) {
        return json(res, 200, { ok: false, error: e?.message || 'Gitee 操作失败' });
      }
    }

    return false;
  }

  async function handleSessionRoute(req, res, url, p) {
    if (p === '/api/sessions' && req.method === 'GET') {
      const includeArchived = url.searchParams.get('archived') === '1';
      const list = [...panelSessions.values()]
        .filter((s) => (includeArchived ? true : !s.archived))
        .sort(comparePanelSessions)
        .map(summary);
      return json(res, 200, { data: list });
    }

    if (p === '/api/sessions/reorder-pinned' && req.method === 'POST') {
      const body = await readBody(req);
      const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
      const orderMap = new Map();
      let seq = 1;
      for (const id of ids) {
        const target = panelSessions.get(id);
        if (target && target.pinned && !orderMap.has(id)) {
          orderMap.set(id, seq++);
        }
      }
      const remaining = [...panelSessions.values()]
        .filter((x) => x.pinned && !orderMap.has(x.id))
        .sort(comparePanelSessions);
      for (const x of remaining) {
        orderMap.set(x.id, seq++);
      }
      for (const [id, ord] of orderMap.entries()) {
        const target = panelSessions.get(id);
        if (target) target.pinOrder = ord;
      }
      scheduleSaveSessions();
      notifySessionsListChanged();
      return json(res, 200, { ok: true });
    }

    if (p === '/api/sessions/stream' && req.method === 'GET') {
      req.setTimeout?.(0);
      res.setTimeout?.(0);
      res.socket?.setNoDelay?.(true);
      res.socket?.setKeepAlive?.(true, 15000);
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        ...(res._corsOrigin ? { 'access-control-allow-origin': res._corsOrigin, vary: 'Origin' } : {}),
      });
      res.write('retry: 1000\n: connected\n\n');
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(ping);
        sessionListSse.delete(writeRaw);
      };
      const writeRaw = (chunk) => {
        if (closed || res.writableEnded || res.destroyed || res.socket?.destroyed) {
          cleanup();
          return;
        }
        try { res.write(chunk); } catch { cleanup(); }
      };
      const buildSnapshotPayload = () => {
        const list = [...panelSessions.values()]
          .filter((x) => !x.archived)
          .sort(comparePanelSessions)
          .map(summary);
        return `data: ${JSON.stringify({ t: 'sessions', bootId: BOOT_ID, data: list })}\n\n`;
      };
      sessionListSse.add(writeRaw);
      writeRaw(buildSnapshotPayload());
      const ping = setInterval(() => {
        if (closed || res.writableEnded || res.destroyed || res.socket?.destroyed) {
          cleanup();
          return;
        }
        try {
          const anyBusy = [...panelSessions.values()].some((x) => !x.archived && isSessionTaskBusy(x));
          if (anyBusy) writeRaw(buildSnapshotPayload());
          else writeRaw(`data: ${JSON.stringify({ t: 'ping', ts: Date.now() })}\n\n`);
        } catch { cleanup(); }
      }, 8000);
      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);
      return true;
    }

    if (p === '/api/context/preview' && req.method === 'GET') {
      const qCwd = url.searchParams.get('cwd') || '';
      const qModel = url.searchParams.get('model') || '';
      return json(res, 200, inspectSessionContext(null, {
        buildUserNotes,
        buildEnabledSkillsNote,
        cwd: qCwd,
        model: qModel,
      }));
    }

    if (p === '/api/session' && req.method === 'POST') {
      const body = await readBody(req);
      const reqCwd = body.cwd || settings.cwd;
      const reqKey = path.resolve(String(reqCwd || '')).replace(/[\\/]+$/, '').toLowerCase();
      if (body.cwd && (settings.hiddenWorkspaces || []).some((h) => String(h).toLowerCase() === reqKey)) {
        settings.hiddenWorkspaces = (settings.hiddenWorkspaces || []).filter((h) => String(h).toLowerCase() !== reqKey);
        saveSettings();
      }
      const s = await createPanelSession({
        cwd: reqCwd,
        model: body.model,
        level: body.level ?? body.thought,
        modeId: body.modeId,
      });
      notifySessionsListChanged();
      return json(res, 200, {
        session: summary(s),
        models: [...formatAcpModels(s.agent?.caps.models || []), ...listCustomModels()],
        modes: formatAcpModes(s.agent?.caps.modes || []),
      });
    }

    const histMatch = p.match(/^\/api\/session\/([0-9a-f-]{36})\/history$/);
    if (histMatch && req.method === 'GET') {
      const s = panelSessions.get(histMatch[1]);
      if (!s) return json(res, 404, { error: '会话不存在' });
      ensureSessionLoaded(s);
      const beforeParam = Number(url.searchParams.get('before') || 0);
      const limitParam = Number(url.searchParams.get('limit') || 250);
      const toRaw = url.searchParams.get('to');
      const toParam = (toRaw !== null && toRaw !== '' && Number.isFinite(Number(toRaw))) ? Number(toRaw) : null;
      return json(res, 200, sliceSessionHistoryBefore(s.events, beforeParam, limitParam, toParam));
    }

    const searchMatch = p.match(/^\/api\/session\/([0-9a-f-]{36})\/search$/);
    if (searchMatch && req.method === 'GET') {
      const s = panelSessions.get(searchMatch[1]);
      if (!s) return json(res, 404, { error: '会话不存在' });
      ensureSessionLoaded(s);
      const qParam = String(url.searchParams.get('q') || '');
      const limitParam = Number(url.searchParams.get('limit') || 200);
      return json(res, 200, searchSessionEvents(s.events, qParam, { limit: limitParam }));
    }

    const single = p.match(/^\/api\/session\/([0-9a-f-]{36})$/);
    if (single) {
      const s = panelSessions.get(single[1]);
      if (!s) return json(res, 404, { error: '会话不存在' });
      if (req.method === 'GET') {
        ensureSessionLoaded(s);
        const tailParam = Number(url.searchParams.get('tail') || 0);
        const tailTurnsParam = Number(url.searchParams.get('tailTurns') || 0);
        const sliced = sliceSessionTailEvents(s.events, tailParam, tailTurnsParam);
        return json(res, 200, {
          session: summary(s),
          events: sliced.events,
          eventsOffset: sliced.eventsOffset,
          hasMoreHistory: sliced.hasMoreHistory,
          totalEvents: sliced.totalEvents,
          totalUserTurns: sliced.totalUserTurns,
          omittedUserTurns: sliced.omittedUserTurns,
          lastDoneEv: sliced.lastDoneEv,
          metricTurns: sliced.metricTurns,
          turnOutline: sliced.turnOutline,
          queue: publicQueue(s),
          queuePaused: Boolean(s._queueAutoPaused),
          waitingOn: getSessionWaitingOn(s),
          livePhase: s._livePhase ? { phase: s._livePhase, detail: s._livePhaseDetail || '', startedAt: s._livePhaseStartedAt || 0 } : null,
          steps: Array.isArray(s.steps) ? s.steps : [],
          swarm: publicSwarm(s),
          goal: s.goal || null,
          pendingAskIds: [...s.asks.keys()],
          pendingPermIds: getSessionPermIds(s),
          subagents: publicSubagentList(s),
        });
      }
      if (req.method === 'DELETE') {
        panelSessions.delete(single[1]);
        deletedSessionIds.add(single[1]);
        dirtySessionIds.delete(single[1]);
        for (const [, done] of s.asks) done('');
        s.asks.clear();
        for (const [, sub] of (s.subagents || [])) {
          if (sub.status === 'running' || sub.resumable) await closeSubagent(s, sub.id, '会话已删除');
        }
        if (s.agent && s.sid) {
          try { await s.agent.conn.agent.request('session/close', { sessionId: s.sid }, { timeout: 8000 }); } catch { /* ignore */ }
        }
        // 关闭会话后再删磁盘文件，避免 agy 还握着文件句柄
        if (s.sid) {
          await new Promise((r) => setTimeout(r, 300));
          purgeAgyConversation(s.sid);
        }
        for (const w of s.sse) try { w({ t: 'closed' }); } catch { /* ignore */ }
        scheduleSaveSessions();
        notifySessionsListChanged();
        return json(res, 200, { ok: true, purged: Boolean(s.sid) });
      }
    }

    const subDetailMatch = p.match(/^\/api\/session\/([0-9a-f-]{36})\/subagent\/([a-zA-Z0-9_-]+)(?:\/(stop))?$/);
    if (subDetailMatch) {
      const [, id, subId, subAction] = subDetailMatch;
      const s = panelSessions.get(id);
      if (!s) return json(res, 404, { error: '会话不存在' });
      ensureSessionLoaded(s);
      const sub = s.subagents?.get(subId);
      if (!sub) return json(res, 404, { error: '子代理不存在' });
      if (!subAction && req.method === 'GET') {
        return json(res, 200, {
          subagent: publicSubagentSummary(sub),
          events: sub.events || [],
        });
      }
      if (subAction === 'stop' && req.method === 'POST') {
        const stopped = stopSubagent(s, subId, '用户手动停止');
        return json(res, 200, { ok: stopped, subagent: publicSubagentSummary(sub) });
      }
    }

    const mediaMatch = p.match(/^\/api\/session\/([0-9a-f-]{36})\/media\/([a-zA-Z0-9_-]+)$/);
    if (mediaMatch && req.method === 'GET') {
      const [, sid, attId] = mediaMatch;
      const mediaDir = path.join(SESSIONS_DIR, `${sid}.media`);
      try {
        const hit = fs.existsSync(mediaDir)
          ? fs.readdirSync(mediaDir).find((fn) => fn.startsWith(`${attId}.`))
          : null;
        if (!hit) return json(res, 404, { error: '媒体文件不存在' });
        const ext = path.extname(hit).toLowerCase();
        const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
          : ext === '.webp' ? 'image/webp'
            : ext === '.gif' ? 'image/gif'
              : ext === '.bmp' ? 'image/bmp' : ext === '.avif' ? 'image/avif'
                : 'image/png';
        res.writeHead(200, {
          'content-type': mime,
          'cache-control': 'private, max-age=31536000',
        });
        fs.createReadStream(path.join(mediaDir, hit)).pipe(res);
      } catch {
        json(res, 404, { error: '媒体文件读取失败' });
      }
      return true;
    }

    const m = p.match(/^\/api\/session\/([0-9a-f-]{36})\/(\w+)$/);
    if (m) {
      const [, id, action] = m;
      const s = panelSessions.get(id);
      if (!s) return json(res, 404, { error: '会话不存在' });

      if (action === 'stream' && req.method === 'GET') {
        req.setTimeout?.(0);
        res.setTimeout?.(0);
        res.socket?.setNoDelay?.(true);
        res.socket?.setKeepAlive?.(true, 15000);
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
          ...(res._corsOrigin ? { 'access-control-allow-origin': res._corsOrigin, vary: 'Origin' } : {}),
        });
        res.write('retry: 1000\n: connected\n\n');
        let closed = false;
        const cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(ping);
          s.sse.delete(write);
          if (s.agent && s.sid) {
            const set = s.agent.updateSink.get(s.sid);
            if (set) {
              set.delete(write);
              if (!set.size) s.agent.updateSink.delete(s.sid);
            }
          }
        };
        const write = (ev) => {
          if (closed || res.writableEnded || res.destroyed || res.socket?.destroyed) {
            cleanup();
            return;
          }
          try { res.write(`data: ${JSON.stringify(ev)}\n\n`); } catch { cleanup(); }
        };
        s.sse.add(write);
        if (s.agent && s.sid) {
          if (!s.agent.updateSink.has(s.sid)) s.agent.updateSink.set(s.sid, new Set());
          s.agent.updateSink.get(s.sid).add(write);
        }

        const buildSyncPayload = (type) => {
          const runningSubagents = countRunningSubagents(s);
          const turnBusy = isSessionTurnActive(s);
          return {
            t: type,
            bootId: BOOT_ID,
            turnBusy,
            busy: Boolean(turnBusy || runningSubagents > 0),
            runningSubagents,
            queue: publicQueue(s),
            queuePaused: Boolean(s._queueAutoPaused),
            waitingOn: getSessionWaitingOn(s),
            livePhase: s._livePhase ? { phase: s._livePhase, detail: s._livePhaseDetail || '', startedAt: s._livePhaseStartedAt || 0 } : null,
            eventCount: Array.isArray(s.events) ? s.events.length : 0,
            eventSeq: Number(s._eventSeq || 0),
            eventDigest: sessionEventDigest(s),
            awaitingKind: getSessionAwaitingKind(s),
          };
        };
        write(buildSyncPayload('sync'));

        const ping = setInterval(() => {
          if (closed || res.writableEnded || res.destroyed || res.socket?.destroyed) {
            cleanup();
            return;
          }
          write(buildSyncPayload('heartbeat'));
        }, 5000);
        req.on('close', cleanup);
        res.on('close', cleanup);
        res.on('error', cleanup);
        return true;
      }

      if (action === 'prompt' && req.method === 'POST') {
        const body = await readBody(req);
        const text = String(body.text || '').trim();
        const images = Array.isArray(body.images) ? body.images.slice(0, 20) : [];
        const files = Array.isArray(body.files) ? body.files.slice(0, 20) : [];
        const modelDirective = String(body.modelDirective || '').trim();
        const quote = (body.quote && typeof body.quote === 'object' && body.quote.text)
          ? {
              text: String(body.quote.text).slice(0, 2000),
              sourceMsgId: String(body.quote.sourceMsgId || '').slice(0, 64),
            }
          : null;
        const reqMode = String(body.mode || 'normal');
        if (!text && !images.length && !files.length) return json(res, 400, { error: '空消息' });
        const targetModel = String(s.preferredModel || s.model || settings.defaultModel || '').trim();
        const isLoggedOut = Boolean(settings.account?.loggedOut) && !String(settings.activeGoogleAccountId || '').trim();
        if (isLoggedOut && !parseCustomModel(targetModel)) {
          return json(res, 400, {
            error: '当前已退出反重力 CLI 账号，请先登录后再使用 Google 模型（或切换到其他自定义模型）',
            needAgyLogin: true,
          });
        }

        const item = {
          id: crypto.randomUUID().slice(0, 8),
          text,
          images,
          files,
          modelDirective,
          ...(quote ? { quote } : {}),
          queuedAt: Date.now(),
        };

        if (isSessionTaskBusy(s)) {
          if (reqMode === 'queue' || body.autoQueueIfBusy) {
            if (!Array.isArray(s.queue)) s.queue = [];
            s.queue.push(item);
            emitTo(s, { t: 'queue', queue: publicQueue(s), paused: Boolean(s._queueAutoPaused) });
            scheduleSaveSessions(s.id);
            return json(res, 200, { ok: true, queued: true, itemId: item.id, queue: publicQueue(s) });
          }
          if (reqMode === 'steer') {
            if (s.busy) steerSessionTurn(s, item);
            else {
              s._queueAutoPaused = false;
              launchSessionTurn(s, item);
            }
            return json(res, 200, { ok: true, steered: true, itemId: item.id, queue: publicQueue(s) });
          }
          return json(res, 409, { error: '当前回合正在进行中', busy: true, queue: publicQueue(s) });
        }

        if (body.goalConfig && body.goalConfig.enabled) {
          ensureSessionLoaded(s);
          const gMax = Math.max(1, Math.min(500, Number(body.goalConfig.maxTurns || 100) || 100));
          const gTok = Math.max(20000, Math.min(50000000, Number(body.goalConfig.maxTokens || 10000000) || 10000000));
          s.goal = {
            id: crypto.randomUUID().slice(0, 8),
            objective: String(body.goalConfig.objective || text).slice(0, 300),
            criteria: String(body.goalConfig.criteria || '').trim().slice(0, 400),
            status: 'running',
            turns: 0,
            maxTurns: gMax,
            tokens: 0,
            maxTokens: gTok,
            maxDurationMs: 6 * 60 * 60 * 1000,
            startedAt: Date.now(),
            startTurnIndex: sessionTurnCount(s),
            updatedAt: Date.now(),
            lastReason: '',
            conclusion: '',
          };
          emitSession(s, { t: 'goal', goal: s.goal });
          scheduleSaveSessions(s.id);
        }

        launchSessionTurn(s, item);
        return json(res, 200, { ok: true, title: s.title, goal: s.goal || null });
      }

      if (action === 'queue' && req.method === 'POST') {
        const body = await readBody(req);
        const qAct = String(body.action || 'add');
        if (!Array.isArray(s.queue)) s.queue = [];
        if (qAct === 'remove') {
          const itemId = String(body.itemId || '');
          s.queue = s.queue.filter((x) => x.id !== itemId);
          emitTo(s, { t: 'queue', queue: publicQueue(s) });
          scheduleSaveSessions(s.id);
          return json(res, 200, { ok: true, queue: publicQueue(s) });
        }
        if (qAct === 'recall') {
          const itemId = String(body.itemId || '');
          const idx = s.queue.findIndex((x) => x.id === itemId);
          if (idx < 0) return json(res, 404, { error: '队列消息不存在' });
          const [picked] = s.queue.splice(idx, 1);
          emitTo(s, { t: 'queue', queue: publicQueue(s) });
          scheduleSaveSessions(s.id);
          return json(res, 200, { ok: true, item: picked, queue: publicQueue(s) });
        }
        if (qAct === 'clear') {
          s.queue = [];
          s._queueAutoPaused = false;
          emitTo(s, { t: 'queue', queue: [], paused: false });
          scheduleSaveSessions(s.id);
          return json(res, 200, { ok: true, queue: [] });
        }
        if (qAct === 'reorder') {
          const itemIds = Array.isArray(body.itemIds) ? body.itemIds.map(String) : null;
          if (itemIds && itemIds.length) {
            const byId = new Map(s.queue.map((x) => [x.id, x]));
            const next = [];
            const seen = new Set();
            for (const id of itemIds) {
              const hit = byId.get(id);
              if (hit && !seen.has(id)) { next.push(hit); seen.add(id); }
            }
            for (const x of s.queue) {
              if (!seen.has(x.id)) next.push(x);
            }
            s.queue = next;
          } else if (Number.isInteger(body.fromIndex) && Number.isInteger(body.toIndex)) {
            const from = Math.max(0, Math.min(s.queue.length - 1, body.fromIndex));
            const to = Math.max(0, Math.min(s.queue.length - 1, body.toIndex));
            if (from !== to && s.queue.length > 1) {
              const [moved] = s.queue.splice(from, 1);
              s.queue.splice(to, 0, moved);
            }
          }
          emitTo(s, { t: 'queue', queue: publicQueue(s) });
          scheduleSaveSessions(s.id);
          return json(res, 200, { ok: true, queue: publicQueue(s) });
        }
        if (qAct === 'steer') {
          const itemId = String(body.itemId || '');
          const idx = s.queue.findIndex((x) => x.id === itemId);
          if (idx < 0) return json(res, 404, { error: '队列消息不存在' });
          const [picked] = s.queue.splice(idx, 1);
          s._queueAutoPaused = false;
          if (s.busy) steerSessionTurn(s, picked);
          else {
            emitTo(s, { t: 'queue', queue: publicQueue(s), paused: false });
            scheduleSaveSessions(s.id);
            launchSessionTurn(s, picked);
          }
          return json(res, 200, { ok: true, queue: publicQueue(s) });
        }
        if (qAct === 'flush') {
          s._queueAutoPaused = false;
          if (!isSessionTaskBusy(s) && s.queue.length > 0) {
            const nextItem = s.queue.shift();
            emitTo(s, { t: 'queue', queue: publicQueue(s), paused: false });
            scheduleSaveSessions(s.id);
            launchSessionTurn(s, nextItem);
          } else {
            emitTo(s, { t: 'queue', queue: publicQueue(s), paused: false });
            scheduleSaveSessions(s.id);
          }
          return json(res, 200, { ok: true, queue: publicQueue(s) });
        }
        const text = String(body.text || '').trim();
        const images = Array.isArray(body.images) ? body.images.slice(0, 20) : [];
        const files = Array.isArray(body.files) ? body.files.slice(0, 12) : [];
        const modelDirective = String(body.modelDirective || '').trim();
        const quote = (body.quote && typeof body.quote === 'object' && body.quote.text)
          ? { text: String(body.quote.text).slice(0, 2000), sourceMsgId: String(body.quote.sourceMsgId || '').slice(0, 64) }
          : null;
        if (!text && !images.length && !files.length) return json(res, 400, { error: '空消息' });
        const item = {
          id: crypto.randomUUID().slice(0, 8),
          text,
          images,
          files,
          modelDirective,
          ...(quote ? { quote } : {}),
          queuedAt: Date.now(),
        };
        if (!isSessionTaskBusy(s) && s.queue.length === 0) {
          s._queueAutoPaused = false;
          launchSessionTurn(s, item);
          return json(res, 200, { ok: true, queued: false, launched: true, itemId: item.id, userEvent: s._lastUserEvent || null, queue: [] });
        }
        s.queue.push(item);
        emitTo(s, { t: 'queue', queue: publicQueue(s), paused: Boolean(s._queueAutoPaused) });
        scheduleSaveSessions(s.id);
        return json(res, 200, { ok: true, queued: true, itemId: item.id, queue: publicQueue(s) });
      }

      if (action === 'steer' && req.method === 'POST') {
        const body = await readBody(req);
        const text = String(body.text || '').trim();
        const images = Array.isArray(body.images) ? body.images.slice(0, 20) : [];
        const files = Array.isArray(body.files) ? body.files.slice(0, 12) : [];
        const modelDirective = String(body.modelDirective || '').trim();
        const quote = (body.quote && typeof body.quote === 'object' && body.quote.text)
          ? { text: String(body.quote.text).slice(0, 2000), sourceMsgId: String(body.quote.sourceMsgId || '').slice(0, 64) }
          : null;
        if (!text && !images.length && !files.length) return json(res, 400, { error: '空消息' });
        const item = {
          id: crypto.randomUUID().slice(0, 8),
          text,
          images,
          files,
          modelDirective,
          ...(quote ? { quote } : {}),
          queuedAt: Date.now(),
        };
        s._queueAutoPaused = false;
        if (s.busy) {
          steerSessionTurn(s, item);
        } else {
          launchSessionTurn(s, item);
        }
        return json(res, 200, { ok: true, steered: true, queue: publicQueue(s) });
      }

      if (action === 'compact' && req.method === 'POST') {
        ensureSessionLoaded(s);
        if (isSessionTaskBusy(s)) {
          return json(res, 409, { error: '当前会话正在执行任务，请待本轮结束后再手动压缩上下文' });
        }
        const body = await readBody(req).catch(() => ({}));
        const keepTail = Math.max(1, Math.min(12, Number(body.keepTail || 4) || 4));
        const rec = compactSessionHistory(s, keepTail, 'manual');
        if (!rec) return json(res, 200, { ok: true, compacted: false, message: '当前历史较短，无需压缩' });
        if (!parseCustomModel(s.model) && s.sid) {
          const oldSid = s.sid;
          const oldAgent = s.agent;
          s.sid = null;
          s._appliedModel = null;
          s._appliedThought = null;
          s._needsContextReplay = true;
          if (oldAgent?.alive) {
            oldAgent.conn.agent.request('session/close', { sessionId: oldSid }, { timeout: 5000 }).catch(() => {});
          }
          scheduleSaveSessions(s.id);
        }
        return json(res, 200, { ok: true, compacted: true, record: rec });
      }

      if (action === 'context' && req.method === 'GET') {
        ensureSessionLoaded(s);
        const qModel = url.searchParams.get('model') || '';
        return json(res, 200, inspectSessionContext(s, { buildUserNotes, buildEnabledSkillsNote, model: qModel }));
      }

      if (action === 'collapse' && req.method === 'POST') {
        const evicted = evictSessionEventsIfIdle(s);
        return json(res, 200, { ok: true, evicted });
      }

      if (action === 'goal' && req.method === 'POST') {
        const body = await readBody(req);
        const gAct = String(body.action || '');
        if (gAct === 'dismiss') {
          s.goal = null;
          emitTo(s, { t: 'goal', goal: null });
          scheduleSaveSessions();
          return json(res, 200, { ok: true, goal: null });
        }
        if (gAct === 'cancel') {
          if (s.goal) {
            s.goal.status = 'cancelled';
            s.goal.lastReason = '已取消目标';
            s.goal.updatedAt = Date.now();
            emitTo(s, { t: 'goal', goal: s.goal });
            scheduleSaveSessions();
          }
          if (s.busy) abortActiveTurn(s, 'pause');
          return json(res, 200, { ok: true, goal: s.goal });
        }
        if (gAct === 'pause') {
          if (s.goal) {
            s.goal.status = 'paused';
            s.goal.lastReason = '用户手动暂停';
            s.goal.updatedAt = Date.now();
            emitTo(s, { t: 'goal', goal: s.goal });
            scheduleSaveSessions();
          }
          if (s.busy) abortActiveTurn(s, 'pause');
          return json(res, 200, { ok: true, goal: s.goal });
        }
        if (gAct === 'replace') {
          const obj = String(body.objective || '').trim();
          if (!obj) return json(res, 400, { error: '请输入新的目标内容' });
          const gMax = Math.max(1, Math.min(500, Number(body.maxTurns || s.goal?.maxTurns || 100) || 100));
          s.goal = {
            id: crypto.randomUUID().slice(0, 8),
            objective: obj.slice(0, 300),
            criteria: String(body.criteria || '').trim().slice(0, 400),
            status: 'running',
            turns: 0,
            maxTurns: gMax,
            tokens: 0,
            maxTokens: Number(s.goal?.maxTokens || 10000000),
            maxDurationMs: 6 * 60 * 60 * 1000,
            startedAt: Date.now(),
            startTurnIndex: sessionTurnCount(s),
            updatedAt: Date.now(),
            lastReason: '',
            conclusion: '',
          };
          emitTo(s, { t: 'goal', goal: s.goal });
          scheduleSaveSessions();
          if (!s.busy) {
            launchSessionTurn(s, {
              id: crypto.randomUUID().slice(0, 8),
              text: buildGoalStartPrompt(s.goal),
              images: [],
              files: [],
              modelDirective: '',
              isGoalAuto: true,
            });
          }
          return json(res, 200, { ok: true, goal: s.goal });
        }
        if (gAct === 'resume') {
          if (!s.goal) return json(res, 404, { error: '当前会话无活动目标' });
          if (s.goal.turns >= s.goal.maxTurns) {
            s.goal.maxTurns = Math.min(500, s.goal.turns + 50);
          }
          if (s.goal.tokens >= s.goal.maxTokens) {
            s.goal.maxTokens += 5000000;
          }
          s.goal.startedAt = Date.now() - Math.min(s.goal.maxDurationMs - 60000, Date.now() - s.goal.startedAt);
          s.goal.status = 'running';
          s.goal.lastReason = '';
          s.goal.updatedAt = Date.now();
          emitTo(s, { t: 'goal', goal: s.goal });
          scheduleSaveSessions();
          if (!s.busy) {
            launchSessionTurn(s, {
              id: crypto.randomUUID().slice(0, 8),
              text: buildGoalContinuePrompt(s.goal),
              images: [],
              files: [],
              modelDirective: '',
              isGoalAuto: true,
            });
          }
          return json(res, 200, { ok: true, goal: s.goal });
        }
        return json(res, 400, { error: '不支持的 Goal 操作' });
      }

      if (action === 'answer' && req.method === 'POST') {
        const body = await readBody(req);
        const rawEntry = s.agent?.perm.get(body.permId);
        const resolve = (typeof rawEntry === 'function' ? rawEntry : rawEntry?.done) || s.customPerm?.get(body.permId);
        if (!resolve) return json(res, 404, { error: '该授权请求已失效' });
        s.agent?.perm?.delete(body.permId);
        s.customPerm?.delete(body.permId);
        const stored = s.events.find((x) => x.t === 'perm' && x.permId === body.permId);
        if (stored) stored.chosenOptionId = body.optionId || null;
        scheduleSaveSessions(s.id);
        emitTo(s, { t: 'awaiting', awaitingKind: getSessionAwaitingKind(s) });
        notifySessionsListChanged();
        resolve(body.optionId
          ? { outcome: { outcome: 'selected', optionId: body.optionId } }
          : { outcome: { outcome: 'cancelled' } });
        return json(res, 200, { ok: true });
      }

      if (action === 'ask_answer' && req.method === 'POST') {
        const body = await readBody(req);
        ensureSessionLoaded(s);
        const submitted = Array.isArray(body.answers) && body.answers.length
          ? body.answers.slice(0, 16)
          : [{
            askId: body.askId,
            answer: body.answer,
            question: body.question,
            header: body.header,
          }];
        const followupParts = [];
        let liveCount = 0;
        let answeredCount = 0;
        let alreadyAnswered = false;

        for (const item of submitted) {
          const askId = String(item.askId || '');
          const answer = String(item.answer || '').slice(0, 800);
          const stored = s.events.find((x) => x.t === 'ask' && x.askId === askId);
          const done = s.asks.get(askId);
          const isLiveWaiter = Boolean(
            done
            && isSessionTurnActive(s)
            && (!done.liveDeadline || Date.now() < done.liveDeadline),
          );
          if (done && !isLiveWaiter) {
            try { done(''); } catch { /* ignore */ }
          }
          if (isLiveWaiter) {
            if (stored) stored.chosenAnswer = answer;
            liveCount += 1;
            answeredCount += 1;
            done(answer);
            continue;
          }
          const canAnswerStored = Boolean(stored && (stored.chosenAnswer == null || (answer && stored.chosenAnswer === '')));
          if (canAnswerStored || (!stored && answer && item.question)) {
            if (stored) stored.chosenAnswer = answer;
            answeredCount += 1;
            if (answer) {
              const qText = stored?.question || String(item.question || '');
              const qLabel = stored?.header || String(item.header || qText || '待确认事项');
              followupParts.push(`[之前提问「${qLabel}」]\n原问题：${qText || qLabel}\n我的选择/回答：${answer}`);
            }
          } else if (stored?.chosenAnswer) {
            alreadyAnswered = true;
          }
        }

        scheduleSaveSessions(s.id);
        emitTo(s, { t: 'awaiting', awaitingKind: getSessionAwaitingKind(s) });
        notifySessionsListChanged();
        // Timed-out answers are deliberately combined into one followup/queue item.
        if (followupParts.length) {
          const followText = followupParts.length > 1
            ? `[继续之前的 ${followupParts.length} 个提问，以下答案已一次收齐]\n\n${followupParts.join('\n\n')}`
            : `[继续之前提问]\n${followupParts[0]}`;
          if (!isSessionTurnActive(s)) {
            launchSessionTurn(s, {
              id: crypto.randomUUID().slice(0, 8),
              text: followText,
              images: [],
              files: [],
              modelDirective: '',
            });
            return json(res, 200, { ok: true, mode: 'followup', answeredCount });
          }
          const queuedItem = {
            id: crypto.randomUUID().slice(0, 8),
            text: followText,
            images: [],
            files: [],
            modelDirective: '',
            ts: Date.now(),
          };
          const lastUserIndex = s.events.findLastIndex((x) => x.t === 'user');
          const belongsToActiveTurn = submitted.some((item) => {
            const storedIndex = s.events.findIndex((x) => x.t === 'ask' && x.askId === String(item.askId || ''));
            // Position works for both new timestamped cards and older history that
            // did not store a timestamp on ask events.
            return storedIndex >= 0 && storedIndex > lastUserIndex;
          });
          if (belongsToActiveTurn) {
            // The original MCP wait may expire while this same model turn is still
            // busy. Steer it immediately instead of making the answer wait behind
            // the very task that asked the question.
            steerSessionTurn(s, queuedItem);
            return json(res, 200, { ok: true, mode: 'steered', answeredCount });
          }
          if (!Array.isArray(s.queue)) s.queue = [];
          s.queue.push(queuedItem);
          emitTo(s, { t: 'queue', queue: publicQueue(s), paused: Boolean(s._queueAutoPaused) });
          scheduleSaveSessions(s.id);
          notifySessionsListChanged();
          return json(res, 200, { ok: true, mode: 'queued', answeredCount });
        }
        if (liveCount) return json(res, 200, { ok: true, mode: 'live', answeredCount });
        if (answeredCount) return json(res, 200, { ok: true, mode: 'dismissed', answeredCount });
        if (alreadyAnswered) return json(res, 200, { ok: true, mode: 'already_answered' });
        return json(res, 404, { error: '该提问已失效' });
      }

      if (action === 'model' && req.method === 'POST') {
        const body = await readBody(req);
        try {
          await applySessionModel(s, body.model, body.level ?? body.thought);
          const cm = parseCustomModel(s.model);
          if (cm?.provider?.baseUrl) prewarmUpstream(cm.provider.baseUrl).catch(() => {});
        } catch (e) { return json(res, 500, { error: e.message }); }
        return json(res, 200, { ok: true, model: s.model, thought: s.thought });
      }

      if (action === 'mode' && req.method === 'POST') {
        const body = await readBody(req);
        try {
          if (body.modeId === 'plan' && s.mode && s.mode !== 'plan') {
            s._prePlanMode = s.mode;
          }
          if (s.agent && s.sid) {
            await s.agent.conn.agent.request('session/set_mode', { sessionId: s.sid, modeId: body.modeId }, { timeout: 15000 });
          }
          s.mode = body.modeId;
          scheduleSaveSessions();
        } catch (e) { return json(res, 500, { error: e.message }); }
        return json(res, 200, { ok: true, mode: s.mode });
      }

      if (action === 'plan_decision' && req.method === 'POST') {
        const body = await readBody(req);
        const decision = String(body.decision || 'approve');
        const feedback = String(body.feedback || '').trim();
        let nextMode = s.mode;
        if (decision === 'approve') {
          const candidate = String(body.targetMode || s._prePlanMode || settings.defaultPermissionMode || 'default');
          nextMode = candidate && candidate !== 'plan' ? candidate : 'default';
          if (s.agent && s.sid) {
            await s.agent.conn.agent.request('session/set_mode', { sessionId: s.sid, modeId: nextMode }, { timeout: 15000 }).catch(() => {});
          }
          s.mode = nextMode;
          emitSession(s, { t: 'mode', modeId: nextMode });
        } else if (decision === 'cancel' && body.exitPlan) {
          const candidate = String(body.targetMode || s._prePlanMode || settings.defaultPermissionMode || 'default');
          nextMode = candidate && candidate !== 'plan' ? candidate : 'default';
          if (s.agent && s.sid) {
            await s.agent.conn.agent.request('session/set_mode', { sessionId: s.sid, modeId: nextMode }, { timeout: 15000 }).catch(() => {});
          }
          s.mode = nextMode;
          emitSession(s, { t: 'mode', modeId: nextMode });
        }
        const resPlan = resolvePlanApprovalInSession(s, {
          approvalId: String(body.approvalId || ''),
          decision,
          feedback,
          targetMode: nextMode,
        });
        if (!resPlan.ok) return json(res, 404, { error: resPlan.error || '未找到待审批计划' });
        if (resPlan.live) {
          return json(res, 200, { ok: true, mode: 'live', sessionMode: s.mode });
        }
        if (decision === 'approve') {
          const execPrompt = `[计划已批准] 已退出计划模式并切换为执行模式（${nextMode}）。请严格按照刚才批准的实施方案开始执行并验证。${feedback ? `\n补充说明：${feedback}` : ''}`;
          if (!isSessionTurnActive(s)) {
            launchSessionTurn(s, { id: crypto.randomUUID().slice(0, 8), text: execPrompt, images: [], files: [], modelDirective: '' });
            return json(res, 200, { ok: true, mode: 'followup', sessionMode: s.mode });
          }
          steerSessionTurn(s, { id: crypto.randomUUID().slice(0, 8), text: execPrompt, images: [], files: [], modelDirective: '', ts: Date.now() });
          return json(res, 200, { ok: true, mode: 'steered', sessionMode: s.mode });
        }
        if (decision === 'revise') {
          const revPrompt = `[计划修改意见] 请继续保持在计划模式下，根据以下意见修改方案并重新提交确认：\n${feedback || '请调整方案细节'}`;
          if (!isSessionTurnActive(s)) {
            launchSessionTurn(s, { id: crypto.randomUUID().slice(0, 8), text: revPrompt, images: [], files: [], modelDirective: '' });
            return json(res, 200, { ok: true, mode: 'followup', sessionMode: s.mode });
          }
          steerSessionTurn(s, { id: crypto.randomUUID().slice(0, 8), text: revPrompt, images: [], files: [], modelDirective: '', ts: Date.now() });
          return json(res, 200, { ok: true, mode: 'steered', sessionMode: s.mode });
        }
        return json(res, 200, { ok: true, mode: 'cancelled', sessionMode: s.mode });
      }

      if (action === 'swarm_post' && req.method === 'POST') {
        const body = await readBody(req);
        const text = String(body.text || '').trim();
        if (!text) return json(res, 400, { error: '请输入留言内容' });
        const to = String(body.to || '').trim();
        ensureSessionSwarm(s, '', '蜂群协作');
        appendSwarmPost(s, { from: '用户', to, text, kind: 'user' });
        emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
        scheduleSaveSessions(s.id);
        const directive = `[来自蜂群看板的用户插话${to ? ` → ${to}` : ''}] ${text}`;
        if (!isSessionTurnActive(s)) {
          launchSessionTurn(s, { id: crypto.randomUUID().slice(0, 8), text: directive, images: [], files: [], modelDirective: '' });
          return json(res, 200, { ok: true, dispatched: 'followup' });
        }
        return json(res, 200, { ok: true, dispatched: 'posted' });
      }

      if (action === 'cancel' && req.method === 'POST') {
        abortActiveTurn(s, 'user');
        if (s.goal && s.goal.status === 'running') {
          s.goal.status = 'paused';
          s.goal.lastReason = '已手动停止，可点击继续或取消';
          s.goal.updatedAt = Date.now();
          emitTo(s, { t: 'goal', goal: s.goal });
          scheduleSaveSessions();
        }
        return json(res, 200, { ok: true });
      }

      if (action === 'rename' && req.method === 'POST') {
        const body = await readBody(req);
        s.title = String(body.title || s.title).slice(0, 80);
        s.updatedAt = Date.now();
        scheduleSaveSessions();
        emitTo(s, { t: 'title', title: s.title });
        notifySessionsListChanged();
        return json(res, 200, { ok: true, title: s.title });
      }

      if (action === 'pin' && req.method === 'POST') {
        const body = await readBody(req);
        const nextPinned = Boolean(body.pinned);
        s.pinned = nextPinned;
        if (nextPinned) {
          if (!Number.isFinite(Number(s.pinOrder))) {
            let maxOrder = 0;
            for (const x of panelSessions.values()) {
              if (x.pinned && x.id !== s.id && Number.isFinite(Number(x.pinOrder))) {
                maxOrder = Math.max(maxOrder, Number(x.pinOrder));
              }
            }
            s.pinOrder = maxOrder + 1;
          }
        } else {
          s.pinOrder = null;
        }
        scheduleSaveSessions();
        notifySessionsListChanged();
        return json(res, 200, { ok: true, pinned: s.pinned, pinOrder: s.pinOrder });
      }

      if (action === 'done' && req.method === 'POST') {
        const body = await readBody(req);
        s.done = Boolean(body.done);
        s.updatedAt = Date.now();
        scheduleSaveSessions();
        return json(res, 200, { ok: true, done: s.done });
      }

      if (action === 'emoji' && req.method === 'POST') {
        const body = await readBody(req);
        s.emoji = String(body.emoji || '').trim().slice(0, 12);
        scheduleSaveSessions();
        return json(res, 200, { ok: true, emoji: s.emoji });
      }

      if (action === 'unread' && req.method === 'POST') {
        const body = await readBody(req);
        s.unread = Boolean(body.unread);
        scheduleSaveSessions();
        return json(res, 200, { ok: true, unread: s.unread });
      }

      if (action === 'archive' && req.method === 'POST') {
        const body = await readBody(req);
        s.archived = Boolean(body.archived);
        s.archivedAt = s.archived ? new Date().toISOString() : null;
        s.updatedAt = Date.now();
        scheduleSaveSessions();
        return json(res, 200, { ok: true, archived: s.archived, archivedAt: s.archivedAt });
      }

      if (action === 'fork' && req.method === 'POST') {
        ensureSessionLoaded(s);
        const forked = await createPanelSession({ cwd: s.cwd, model: s.model, level: s.thought, modeId: s.mode });
        forked.title = (s.title + ' (分支)').slice(0, 80);
        forked.events = structuredClone(s.events);
        const srcMedia = path.join(SESSIONS_DIR, `${s.id}.media`);
        if (fs.existsSync(srcMedia)) {
          try {
            const dstMedia = path.join(SESSIONS_DIR, `${forked.id}.media`);
            fs.cpSync(srcMedia, dstMedia, { recursive: true });
            for (const ev of forked.events) {
              if (ev?.t === 'user' && Array.isArray(ev.images)) {
                ev.images = ev.images.map((im) => ({
                  ...im,
                  url: typeof im.url === 'string'
                    ? im.url.replace(`/api/session/${s.id}/media/`, `/api/session/${forked.id}/media/`)
                    : im.url,
                }));
              }
            }
          } catch { /* ignore */ }
        }
        forked.userLog = [...s.userLog];
        forked._turnsCount = s.userLog.length;
        forked.compactions = structuredClone(s.compactions || []);
        forked._needsContextReplay = forked.events.length > 0;
        scheduleSaveSessions(forked.id);
        notifySessionsListChanged();
        return json(res, 200, { session: summary(forked) });
      }

      if (action === 'revert' && req.method === 'POST') {
        ensureSessionLoaded(s);
        const body = await readBody(req);
        const turnIdx = Number(body.turnIndex);
        const fromEndIndex = Number(body.fromEndIndex);
        const reqMsgId = String(body.msgId || '').trim();
        const reqTs = Number(body.ts || 0);
        const reqText = String(body.text || '').trim();
        if (!reqMsgId && !reqText && (!Number.isInteger(turnIdx) || turnIdx < 0) && (!Number.isInteger(fromEndIndex) || fromEndIndex < 0)) {
          return json(res, 400, { error: '无效的撤回消息索引' });
        }
        // Cancel active turn safely & wait briefly for unwind before truncating events
        const activeP = s._activeTurnPromise;
        abortActiveTurn(s, 'revert');
        if (activeP) {
          await Promise.race([activeP, new Promise((r) => setTimeout(r, 1500))]);
        }
        s.queue = [];
        s._queueAutoPaused = false;
        emitTo(s, { t: 'queue', queue: [], paused: false });
        if (s.agent && s.sid) {
          const closingSid = s.sid;
          try { s.agent.updateSink?.delete(closingSid); } catch { /* ignore */ }
          try { await s.agent.conn.agent.request('session/close', { sessionId: closingSid }, { timeout: 4000 }); } catch { /* ignore */ }
          s.sid = null;
          s._appliedModel = null;
          s._appliedThought = null;
          s._skipWarmOnce = true;
          if (activeP) await new Promise((r) => setTimeout(r, 120));
        }
        s.busy = false;
        const userPositions = [];
        for (let i = 0; i < s.events.length; i++) {
          if (s.events[i]?.t === 'user') userPositions.push(i);
        }
        const matchesText = (ev) => {
          if (!reqText) return true;
          const a = String(ev?.rawText !== undefined ? ev.rawText : (ev?.text || '')).trim();
          const b = String(ev?.text || '').trim();
          return a === reqText || b === reqText;
        };
        let cutAt = -1;
        let matchedUserOrder = -1;
        // 1) Exact msgId match
        if (reqMsgId) {
          for (let u = userPositions.length - 1; u >= 0; u--) {
            const ev = s.events[userPositions[u]];
            if (ev?.msgId && String(ev.msgId) === reqMsgId) {
              cutAt = userPositions[u];
              matchedUserOrder = u;
              break;
            }
          }
        }
        // 2) Timestamp + text match (handles sessions whose front events were trimmed)
        if (cutAt < 0 && reqTs > 0) {
          for (let u = userPositions.length - 1; u >= 0; u--) {
            const ev = s.events[userPositions[u]];
            const evTs = Number(ev?.ts || 0);
            if (evTs > 0 && Math.abs(evTs - reqTs) <= 3000 && matchesText(ev)) {
              cutAt = userPositions[u];
              matchedUserOrder = u;
              break;
            }
          }
        }
        // 3) Count from the end (immune to front-of-log truncation!)
        if (cutAt < 0 && Number.isInteger(fromEndIndex) && fromEndIndex >= 0 && fromEndIndex < userPositions.length) {
          const candOrder = userPositions.length - 1 - fromEndIndex;
          const candEv = s.events[userPositions[candOrder]];
          if (matchesText(candEv)) {
            cutAt = userPositions[candOrder];
            matchedUserOrder = candOrder;
          }
        }
        // 4) Reverse exact text match
        if (cutAt < 0 && reqText) {
          for (let u = userPositions.length - 1; u >= 0; u--) {
            if (matchesText(s.events[userPositions[u]])) {
              cutAt = userPositions[u];
              matchedUserOrder = u;
              break;
            }
          }
        }
        // 5) Fallback to original from-start turnIndex (or fromEndIndex without text check)
        if (cutAt < 0 && Number.isInteger(turnIdx) && turnIdx >= 0 && turnIdx < userPositions.length) {
          cutAt = userPositions[turnIdx];
          matchedUserOrder = turnIdx;
        } else if (cutAt < 0 && Number.isInteger(fromEndIndex) && fromEndIndex >= 0 && fromEndIndex < userPositions.length) {
          matchedUserOrder = userPositions.length - 1 - fromEndIndex;
          cutAt = userPositions[matchedUserOrder];
        }
        if (cutAt < 0) return json(res, 404, { error: '未找到要撤回的消息' });
        const removedFromTail = userPositions.length - matchedUserOrder;
        const targetEv = s.events[cutAt];
        const restoredImages = [];
        const mediaDir = path.join(SESSIONS_DIR, `${s.id}.media`);
        if (Array.isArray(targetEv.images) && targetEv.images.length) {
          let filesInDir = [];
          try { if (fs.existsSync(mediaDir)) filesInDir = fs.readdirSync(mediaDir); } catch { /* ignore */ }
          targetEv.images.forEach((im, idx) => {
            if (!im?.id) return;
            const hit = filesInDir.find((fn) => fn.startsWith(`${im.id}.`));
            if (!hit) return;
            try {
              const buf = fs.readFileSync(path.join(mediaDir, hit));
              const ordinal = Number(im.ordinal) || (idx + 1);
              restoredImages.push({
                id: im.id,
                ordinal,
                label: String(im.label || `图片 ${ordinal}`),
                name: String(im.name || `image-${ordinal}.png`),
                mimeType: String(im.mimeType || 'image/png'),
                size: Number(im.size) || buf.length,
                data: buf.toString('base64'),
              });
            } catch { /* ignore */ }
          });
        }
        const restoredFiles = Array.isArray(targetEv.files)
          ? targetEv.files.map((f) => ({ ...f }))
          : [];
        let restoredText = targetEv.rawText !== undefined ? String(targetEv.rawText) : String(targetEv.text || '');
        if (targetEv.rawText === undefined && restoredText === '[图片]' && restoredImages.length) {
          restoredText = '';
        }
        if (targetEv.rawText === undefined && /^\[附带 \d+ 个文件\]$/.test(restoredText) && restoredFiles.length) {
          restoredText = '';
        }
        s.events.splice(cutAt);
        const nextLogLen = Math.max(0, s.userLog.length - removedFromTail);
        s.userLog.splice(nextLogLen);
        s.compactions = (s.compactions || []).filter((c) => c.beforeTurnIndex < nextLogLen);
        const lastUsageEv = [...s.events].reverse().find((ev) => ev.t === 'usage' && ev.raw);
        s.lastCtxUsed = lastUsageEv ? Number(lastUsageEv.raw.used ?? lastUsageEv.raw.inputTokens ?? 0) : 0;
        if (s.goal) {
          if (nextLogLen <= (s.goal.startTurnIndex ?? 0)) {
            s.goal = null;
          } else if (s.goal.status === 'running') {
            s.goal.status = 'paused';
            s.goal.lastReason = '撤回消息后已自动暂停';
            s.goal.updatedAt = Date.now();
          }
          emitTo(s, { t: 'goal', goal: s.goal || null });
        }
        s._needsContextReplay = s.events.length > 0;
        s._turnsCount = s.userLog.length;
        s._nudgeLastToolTotal = 0;
        if (s.userLog.length === 0 && s.events.length === 0) {
          panelSessions.delete(s.id);
          deletedSessionIds.add(s.id);
          dirtySessionIds.delete(s.id);
          for (const [, done] of s.asks) done('');
          s.asks.clear();
          try { if (fs.existsSync(mediaDir)) fs.rmSync(mediaDir, { recursive: true, force: true }); } catch { /* ignore */ }
          scheduleSaveSessions();
          return json(res, 200, { ok: true, deleted: true, restoredText, restoredImages, restoredFiles, events: [], session: null });
        }
        s._eventSeq = Number(s._eventSeq || 0) + 1;
        s.updatedAt = Date.now();
        scheduleSaveSessions(s.id);
        return json(res, 200, { ok: true, deleted: false, restoredText, restoredImages, restoredFiles, events: s.events, session: summary(s) });
      }

      if (action === 'export' && req.method === 'GET') {
        ensureSessionLoaded(s);
        const mdLines = [`# ${s.title}`, '', `- 工作目录: \`${s.cwd}\``, `- 模型: ${s.model || '-'}`, ''];
        for (const ev of s.events) {
          if (ev.t === 'user') mdLines.push(`## 用户\n\n${ev.text || ''}\n`);
          else if (ev.t === 'chunk') mdLines.push(`## 助手\n\n${ev.text || ''}\n`);
          else if (ev.t === 'tool') mdLines.push(`> 工具 \`${ev.title || ev.kind}\` (${ev.status || ''})\n`);
        }
        const content = mdLines.join('\n');
        res.writeHead(200, {
          'content-type': 'text/markdown; charset=utf-8',
          'content-disposition': `attachment; filename="session-${s.id.slice(0, 8)}.md"`,
          'content-length': Buffer.byteLength(content),
        });
        return res.end(content);
      }
    }

    return false;
  }

  return {
    handleInternalRoute,
    handleSessionRoute,
  };
}
