import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAX_TOOL_TEXT_CHARS = 128 * 1024;
export const MAX_STORED_TOOL_TEXT_CHARS = 16 * 1024;

export function comparePanelSessions(a, b) {
  const ap = Boolean(a?.pinned);
  const bp = Boolean(b?.pinned);
  if (ap !== bp) return bp ? 1 : -1;
  if (ap && bp) {
    const ao = Number.isFinite(Number(a?.pinOrder)) ? Number(a.pinOrder) : Number.MAX_SAFE_INTEGER;
    const bo = Number.isFinite(Number(b?.pinOrder)) ? Number(b.pinOrder) : Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    return ((a?.createdAt || 0) - (b?.createdAt || 0)) || String(a?.id || '').localeCompare(String(b?.id || ''));
  }
  return (b?.updatedAt || b?.createdAt || 0) - (a?.updatedAt || a?.createdAt || 0);
}

export function trimStoredToolText(val) {
  if (typeof val !== 'string' || val.length <= MAX_STORED_TOOL_TEXT_CHARS) return val;
  const omitted = val.length - MAX_STORED_TOOL_TEXT_CHARS;
  return val.slice(0, MAX_STORED_TOOL_TEXT_CHARS) + `\n…[历史记录已省略 ${omitted} 字符，完整内容请查看工作目录]`;
}

export function compactStoredDiffEntry(d) {
  if (!d || typeof d !== 'object') return d;
  if (d.diff != null && d.oldText == null && d.newText == null) {
    return {
      path: d.path,
      diff: trimStoredToolText(String(d.diff)),
      ...(d.added != null ? { added: Number(d.added) } : {}),
      ...(d.removed != null ? { removed: Number(d.removed) } : {}),
    };
  }
  const oldStr = String(d.oldText ?? '');
  const newStr = String(d.newText ?? '');
  if (oldStr.length + newStr.length <= 4096) {
    return { path: d.path, oldText: oldStr, newText: newStr };
  }
  const oldLines = oldStr.split('\n');
  const newLines = newStr.split('\n');
  let p = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (p < minLen && oldLines[p] === newLines[p]) p++;
  let oEnd = oldLines.length - 1;
  let nEnd = newLines.length - 1;
  while (oEnd >= p && nEnd >= p && oldLines[oEnd] === newLines[nEnd]) {
    oEnd--;
    nEnd--;
  }
  const ctxBefore = oldLines.slice(Math.max(0, p - 3), p);
  const ctxAfter = newLines.slice(nEnd + 1, Math.min(newLines.length, nEnd + 4));
  const delLines = oldLines.slice(p, oEnd + 1);
  const addLines = newLines.slice(p, nEnd + 1);
  let added = addLines.length;
  let removed = delLines.length;
  const bodyLines = [];
  if (delLines.length * addLines.length <= 14400) {
    const n = delLines.length;
    const m = addLines.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = delLines[i] === addLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    added = 0;
    removed = 0;
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (delLines[i] === addLines[j]) { bodyLines.push(`  ${delLines[i]}`); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { bodyLines.push(`- ${delLines[i]}`); removed++; i++; }
      else { bodyLines.push(`+ ${addLines[j]}`); added++; j++; }
    }
    while (i < n) { bodyLines.push(`- ${delLines[i++]}`); removed++; }
    while (j < m) { bodyLines.push(`+ ${addLines[j++]}`); added++; }
  } else {
    for (const ln of delLines) bodyLines.push(`- ${ln}`);
    for (const ln of addLines) bodyLines.push(`+ ${ln}`);
  }
  const hunkHead = `@@ -${Math.max(1, p - ctxBefore.length + 1)},${delLines.length + ctxBefore.length + ctxAfter.length} +${Math.max(1, p - ctxBefore.length + 1)},${addLines.length + ctxBefore.length + ctxAfter.length} @@`;
  const lines = [
    hunkHead,
    ...ctxBefore.map((ln) => `  ${ln}`),
    ...bodyLines,
    ...ctxAfter.map((ln) => `  ${ln}`),
  ];
  return {
    path: d.path,
    diff: trimStoredToolText(lines.join('\n')),
    added,
    removed,
  };
}

export function compactStoredDiffs(diffs) {
  if (!Array.isArray(diffs) || !diffs.length) return undefined;
  return diffs.map(compactStoredDiffEntry);
}

export function compactToolEventInPlace(ev) {
  if (!ev || ev.t !== 'tool') return false;
  let changed = false;
  if (Array.isArray(ev.diffs) && ev.diffs.length) {
    const needsDiffCompact = ev.diffs.some((d) => (d?.oldText != null || d?.newText != null)
      && (String(d.oldText || '').length + String(d.newText || '').length > 4096));
    if (needsDiffCompact) {
      ev.diffs = compactStoredDiffs(ev.diffs);
      changed = true;
    }
  }
  if (typeof ev.rawOutput === 'string' && ev.rawOutput.length > MAX_STORED_TOOL_TEXT_CHARS) {
    ev.rawOutput = trimStoredToolText(ev.rawOutput);
    changed = true;
  }
  if (typeof ev.rawInput === 'string' && ev.rawInput.length > MAX_STORED_TOOL_TEXT_CHARS) {
    ev.rawInput = trimStoredToolText(ev.rawInput);
    changed = true;
  }
  return changed;
}

export function findTurnBoundaryStart(events, targetIdx, maxBackwardSpan = 160) {
  if (targetIdx <= 0) return 0;
  const floor = Math.max(0, targetIdx - maxBackwardSpan);
  for (let i = targetIdx; i >= floor; i--) {
    if (events[i]?.t === 'user') return i;
  }
  for (let i = targetIdx; i < events.length; i++) {
    if (events[i]?.t === 'user') return i;
  }
  return targetIdx;
}

export function findTurnBoundaryBeforeOrAt(events, idx) {
  for (let i = Math.min(idx, events.length - 1); i >= 0; i--) {
    if (events[i]?.t === 'user') return i;
  }
  return 0;
}

export function sliceSessionTailEvents(events, tailLimit, tailTurns = 0) {
  const list = Array.isArray(events) ? events : [];
  const totalEvents = list.length;
  let totalUserTurns = 0;
  let lastDoneEv = null;
  const metricTurns = [];
  const turnOutline = [];
  for (let i = 0; i < totalEvents; i++) {
    const ev = list[i];
    if (ev?.t === 'user') {
      const rawLabel = ev.rawText !== undefined ? ev.rawText : (ev.text || '');
      const text = String(rawLabel || '').trim().replace(/\s+/g, ' ').slice(0, 140);
      turnOutline.push({
        turnIndex: totalUserTurns,
        eventIndex: i,
        msgId: ev.msgId ? String(ev.msgId) : '',
        ts: Number(ev.ts || 0),
        text,
      });
      totalUserTurns++;
    } else if (ev?.t === 'done') {
      lastDoneEv = ev;
      if (ev.meta && (ev.meta.ttftMs != null || ev.meta.decodeTokens > 0 || ev.meta.outTokens > 0)) {
        metricTurns.push(ev.meta);
      }
    }
  }
  const keepTurns = Math.max(0, Math.floor(Number(tailTurns) || 0));
  if (keepTurns > 0 && (!tailLimit || tailLimit <= 0)) {
    if (totalUserTurns <= keepTurns) {
      return {
        events: list,
        eventsOffset: 0,
        hasMoreHistory: false,
        totalEvents,
        totalUserTurns,
        omittedUserTurns: 0,
        lastDoneEv,
        metricTurns,
        turnOutline,
      };
    }
    const keepFromIdx = totalUserTurns - keepTurns;
    const startIdx = Math.max(0, Number(turnOutline[keepFromIdx]?.eventIndex ?? 0));
    return {
      events: list.slice(startIdx),
      eventsOffset: startIdx,
      hasMoreHistory: startIdx > 0,
      totalEvents,
      totalUserTurns,
      omittedUserTurns: startIdx > 0 ? keepFromIdx : 0,
      lastDoneEv,
      metricTurns,
      turnOutline,
    };
  }
  if (!tailLimit || tailLimit <= 0 || totalEvents <= tailLimit) {
    return {
      events: list,
      eventsOffset: 0,
      hasMoreHistory: false,
      totalEvents,
      totalUserTurns,
      omittedUserTurns: 0,
      lastDoneEv,
      metricTurns,
      turnOutline,
    };
  }
  const rawStart = Math.max(0, totalEvents - tailLimit);
  const startIdx = findTurnBoundaryStart(list, rawStart, Math.min(600, tailLimit * 3));
  let omittedUserTurns = 0;
  for (let i = 0; i < startIdx; i++) {
    if (list[i]?.t === 'user') omittedUserTurns++;
  }
  return {
    events: list.slice(startIdx),
    eventsOffset: startIdx,
    hasMoreHistory: startIdx > 0,
    totalEvents,
    totalUserTurns,
    omittedUserTurns,
    lastDoneEv,
    metricTurns,
    turnOutline,
  };
}

export function sliceSessionHistoryBefore(events, beforeIdx, limit, targetIdx = null) {
  const list = Array.isArray(events) ? events : [];
  const endIdx = Math.max(0, Math.min(list.length, Number(beforeIdx) || 0));
  const batchSize = Math.max(50, Math.min(1000, Number(limit) || 250));
  if (endIdx <= 0) {
    return { events: [], eventsOffset: 0, hasMoreHistory: false, omittedUserTurns: 0 };
  }
  const target = (targetIdx != null && Number.isFinite(Number(targetIdx)))
    ? Math.max(0, Math.floor(Number(targetIdx)))
    : null;
  let startIdx = 0;
  if (target !== null && target < endIdx && (endIdx - target) <= 1000) {
    startIdx = target <= 24 ? 0 : findTurnBoundaryBeforeOrAt(list, target);
  } else {
    const effectiveSpan = (target !== null && target < endIdx) ? 1000 : batchSize;
    const rawStart = Math.max(0, endIdx - effectiveSpan);
    if (rawStart <= 24) {
      startIdx = 0;
    } else {
      const span = Math.min(180, effectiveSpan);
      const floor = Math.max(0, rawStart - span);
      let found = -1;
      for (let i = rawStart; i >= floor; i--) {
        if (list[i]?.t === 'user') { found = i; break; }
      }
      if (found < 0) {
        for (let i = rawStart + 1; i < endIdx; i++) {
          if (list[i]?.t === 'user') { found = i; break; }
        }
      }
      if (found < 0) {
        found = floor > 0 ? findTurnBoundaryBeforeOrAt(list, floor - 1) : 0;
      }
      startIdx = found;
    }
  }
  if (startIdx >= endIdx) startIdx = Math.max(0, endIdx - 1);
  let omittedUserTurns = 0;
  for (let i = 0; i < startIdx; i++) {
    if (list[i]?.t === 'user') omittedUserTurns++;
  }
  return {
    events: list.slice(startIdx, endIdx),
    eventsOffset: startIdx,
    hasMoreHistory: startIdx > 0,
    omittedUserTurns,
  };
}

export const HIDDEN_SEARCH_TOOL_RE = /(?:ask_user|notify_user|exit_plan_mode|提交计划审批|subagent_(?:run|status|stop)|update_steps|invoke_subagent|run_workflow|\bswarm\b)/i;

export function isHiddenSearchTool(title) {
  const t = String(title || '');
  return HIDDEN_SEARCH_TOOL_RE.test(t) || (/agy-ask/i.test(t) && !/read_session/i.test(t));
}

export function buildSearchSnippet(text, idx, qLen) {
  const ctxBefore = 32;
  const ctxAfter = 48;
  const winStart = Math.max(0, idx - ctxBefore);
  const winEnd = Math.min(text.length, idx + qLen + ctxAfter);
  const norm = (str) => String(str || '').replace(/\s+/g, ' ');
  const beforePart = (winStart > 0 ? '…' : '') + norm(text.slice(winStart, idx)).replace(/^ +/, '');
  const hitPart = norm(text.slice(idx, idx + qLen));
  const afterPart = norm(text.slice(idx + qLen, winEnd)).replace(/ +$/, '') + (winEnd < text.length ? '…' : '');
  return {
    snippet: beforePart + hitPart + afterPart,
    matchStart: beforePart.length,
    matchLen: hitPart.length,
  };
}

export function searchSessionEvents(events, rawQuery, opts = {}) {
  const query = String(rawQuery || '').trim();
  if (!query) return { query: '', total: 0, truncated: false, matches: [] };
  const list = Array.isArray(events) ? events : [];
  const needle = query.toLowerCase();
  const maxMatches = Math.max(1, Math.min(300, Number(opts.limit) || 200));
  const maxPerEvent = 20;
  const step = Math.max(1, needle.length);

  const matches = [];
  let total = 0;
  let truncated = false;
  let turnIndex = -1;
  let turnEventIndex = 0;
  let turnMsgId = '';
  let turnTs = 0;
  let perTurnOcc = { user: 0, ai: 0, thought: 0, notify: 0, ask: 0, error: 0 };

  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    if (!ev || typeof ev !== 'object') continue;
    if (ev.t === 'user') {
      turnIndex += 1;
      turnEventIndex = i;
      turnMsgId = ev.msgId ? String(ev.msgId) : '';
      turnTs = Number(ev.ts || 0);
      perTurnOcc = { user: 0, ai: 0, thought: 0, notify: 0, ask: 0, error: 0 };
    }

    let kind = '';
    let toolId = '';
    let text = '';
    if (ev.t === 'user') {
      kind = 'user';
      text = [ev.quote?.text ? String(ev.quote.text) : '', String(ev.text || ev.rawText || '')].filter(Boolean).join('\n');
    } else if (ev.t === 'chunk') {
      kind = 'ai';
      text = String(ev.text || '');
    } else if (ev.t === 'thought') {
      kind = 'thought';
      text = String(ev.text || '');
    } else if (ev.t === 'notify') {
      kind = 'notify';
      text = [ev.title, ev.message].filter(Boolean).join('\n');
    } else if (ev.t === 'tool') {
      if (isHiddenSearchTool(ev.title)) continue;
      kind = 'tool';
      toolId = ev.id ? String(ev.id) : '';
      const diffPaths = Array.isArray(ev.diffs) ? ev.diffs.map((d) => d?.path).filter(Boolean) : [];
      text = [ev.title, ...diffPaths, String(ev.rawOutput || '').slice(0, 20000)].filter(Boolean).join('\n');
    } else if (ev.t === 'ask') {
      kind = 'ask';
      text = [ev.question || ev.header, ev.chosenAnswer, ev.text].filter(Boolean).join('\n');
    } else if (ev.t === 'error') {
      kind = 'error';
      text = String(ev.message || ev.text || '');
    } else {
      continue;
    }

    if (!text) continue;
    const low = text.toLowerCase();
    let pos = 0;
    let eventHits = 0;
    while (eventHits < maxPerEvent) {
      const hitAt = low.indexOf(needle, pos);
      if (hitAt < 0) break;
      pos = hitAt + step;
      eventHits += 1;
      total += 1;
      const occInKind = kind === 'tool' ? (eventHits - 1) : (perTurnOcc[kind] || 0);
      if (kind !== 'tool') perTurnOcc[kind] = occInKind + 1;

      if (matches.length < maxMatches) {
        const { snippet, matchStart, matchLen } = buildSearchSnippet(text, hitAt, needle.length);
        matches.push({
          matchIndex: matches.length,
          turnIndex,
          turnEventIndex,
          turnMsgId,
          eventIndex: i,
          kind,
          toolId,
          occInKind,
          snippet,
          matchStart,
          matchLen,
          ts: Number(ev.ts || turnTs || 0),
        });
      } else {
        truncated = true;
      }
    }
  }

  return { query, total, truncated, matches };
}

export function trimToolText(val) {
  if (typeof val !== 'string' || val.length <= MAX_TOOL_TEXT_CHARS) return val;
  return val.slice(0, MAX_TOOL_TEXT_CHARS) + '\n…[已截断超长输出，完整内容未全量落盘]';
}

export function writeFileAtomicSync(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

export function sessionTurnCount(s) {
  return s._eventsLoaded ? s.userLog.length : Number(s._turnsCount ?? s.userLog.length ?? 0);
}

// 删除会话时把 agy 自己存的会话文件一并清掉（brain 目录 + conversations 数据库）
export const AGY_DATA_DIR = path.join(os.homedir(), '.gemini', 'antigravity-cli');

export const PSEUDO_TOOL_LINE_RE = /(^|\n)\s*\[工具[:：]\s*(?:运行命令|读取|编辑|写入|创建|列出目录|搜索|桌面|run_command|read_file|write_file|edit_file|list_dir|search_files)[^\n]*/gi;
export function stripPseudoToolLines(text) {
  return String(text || '').replace(PSEUDO_TOOL_LINE_RE, '$1').replace(/\n{3,}/g, '\n\n').trim();
}

export function estimateTextTokens(str) {
  const s = String(str || '');
  if (!s) return 0;
  // 兼容中英文的保守 token 估算
  return Math.ceil(s.length / 2.6);
}

export function coalesceHistoryTurns(events, maxLen = null) {
  const slice = typeof maxLen === 'number' ? events.slice(0, maxLen) : events;
  const turns = [];
  let cur = null;
  for (const ev of slice) {
    if (ev.t === 'user') {
      cur = { turnIndex: turns.length, user: String(ev.text || ''), assistant: '', tools: [] };
      turns.push(cur);
    } else if (ev.t === 'chunk' && ev.text) {
      if (!cur) {
        cur = { turnIndex: 0, user: '', assistant: '', tools: [] };
        turns.push(cur);
      }
      cur.assistant += ev.text;
    } else if (ev.t === 'tool' && cur) {
      // Keep real tool records separate from assistant prose. Feeding pseudo syntax such as
      // "[工具: ...]" back as an assistant message teaches Kimi/DeepSeek to imitate it in
      // plain text instead of emitting an actual tool call on the next turn.
      cur.tools.push(ev);
    }
  }
  for (const turn of turns) turn.assistant = stripPseudoToolLines(turn.assistant);
  return turns;
}

export function summarizeTurnsCompact(turns, prevSummary = '') {
  const lines = [];
  if (prevSummary) lines.push(prevSummary.slice(0, 1200));
  for (const t of turns) {
    if (t.user) lines.push(`用户#${t.turnIndex + 1}: ${t.user.replace(/\s+/g, ' ').slice(0, 220)}`);
    if (t.assistant) lines.push(`助手#${t.turnIndex + 1}: ${t.assistant.replace(/\s+/g, ' ').slice(0, 320)}`);
  }
  return lines.join('\n').slice(0, 4000);
}

export function createSessionStore({
  BOOT_ID,
  SESSIONS_FILE,
  SESSIONS_INDEX_FILE,
  SESSIONS_DIR,
  CFG,
  log,
  settings,
  validCwd,
  resolveModelMaxContext,
  sessionEventDigest,
  emitSession,
  isSessionTurnActive,
}) {
  const panelSessions = new Map();

  function makeSessionIndexRecord(s) {
    return {
      id: s.id,
      sid: s.sid,
      cwd: s.cwd,
      title: s.title,
      model: s.model,
      thought: s.thought,
      preferredModel: s.preferredModel || (String(s.model || '').startsWith('custom:') ? s.model : null),
      preferredThought: s.preferredThought || (String(s.model || '').startsWith('custom:') ? (s.thought || null) : null),
      mode: s.mode,
      pinned: Boolean(s.pinned),
      pinOrder: s.pinned && Number.isFinite(Number(s.pinOrder)) ? Number(s.pinOrder) : null,
      done: Boolean(s.done),
      emoji: s.emoji || '',
      unread: Boolean(s.unread),
      archived: Boolean(s.archived),
      archivedAt: s.archivedAt || null,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt || s.createdAt,
      turns: sessionTurnCount(s),
      usageTotals: s.usageTotals || { inputTokens: 0, outputTokens: 0 },
      lastCtxUsed: Number(s.lastCtxUsed || 0),
      goal: s.goal || null,
      hasInterruptedTurn: Boolean(s.interruptedTurn || (s._eventsLoaded === false && s._hasInterruptedTurn)),
    };
  }

  function normalizeStoredSubagent(raw) {
    if (!raw || !raw.id) return null;
    return {
      id: String(raw.id),
      seq: Number(raw.seq || 1),
      source: String(raw.source || 'mcp'),
      description: String(raw.description || '子代理任务'),
      prompt: String(raw.prompt || ''),
      agentType: String(raw.agentType || 'explore'),
      model: String(raw.model || ''),
      thought: String(raw.thought || ''),
      background: Boolean(raw.background),
      status: raw.status === 'running' ? 'cancelled' : String(raw.status || 'completed'),
      startedAt: Number(raw.startedAt || Date.now()),
      endedAt: Number(raw.endedAt || Date.now()),
      events: Array.isArray(raw.events) ? raw.events : [],
      resultText: String(raw.resultText || ''),
      error: raw.status === 'running' ? '服务重启后已停止' : (raw.error || null),
      usage: raw.usage || null,
      meta: raw.meta || null,
      turnCount: Math.max(1, Number(raw.turnCount || 1)),
      resumable: false,
    };
  }

  function makeSessionBodyRecord(s) {
    return {
      id: s.id,
      sid: s.sid || null,
      compactions: Array.isArray(s.compactions) ? s.compactions : [],
      steps: Array.isArray(s.steps) ? s.steps : [],
      swarm: s.swarm || null,
      queue: Array.isArray(s.queue) ? s.queue : [],
      queuePaused: Boolean(s._queueAutoPaused),
      interruptedTurn: s.interruptedTurn || null,
      events: Array.isArray(s.events) ? s.events : [],
      subagents: [...(s.subagents?.values() || [])].map((sub) => ({
        id: sub.id,
        seq: sub.seq,
        source: sub.source || 'mcp',
        description: sub.description,
        prompt: sub.prompt,
        agentType: sub.agentType,
        model: sub.model,
        thought: sub.thought || '',
        background: Boolean(sub.background),
        status: sub.status,
        startedAt: sub.startedAt,
        endedAt: sub.endedAt,
        events: [],
        resultText: sub.resultText,
        error: sub.error,
        usage: sub.usage,
        meta: sub.meta,
        turnCount: Number(sub.turnCount || 1),
        resumable: Boolean(sub.resumable),
      })),
    };
  }

  function buildRuntimeSession(item, loadedBody) {
    const evs = Array.isArray(loadedBody?.events)
      ? loadedBody.events
      : (Array.isArray(item.events) ? item.events : []);
    const comps = Array.isArray(loadedBody?.compactions)
      ? loadedBody.compactions
      : (Array.isArray(item.compactions) ? item.compactions : []);
    const subMap = new Map();
    const rawSubs = Array.isArray(loadedBody?.subagents) ? loadedBody.subagents : [];
    for (const rs of rawSubs) {
      const norm = normalizeStoredSubagent(rs);
      if (norm) subMap.set(norm.id, norm);
    }
    const hasInlineEvents = Boolean(loadedBody) || Array.isArray(item.events);
    return {
      id: item.id,
      sid: item.sid || loadedBody?.sid || null, // stale ACP process is gone after restart; session/load first
      agent: null,
      cwd: validCwd(item.cwd) ? item.cwd : settings.cwd,
      title: item.title || '新会话',
      model: item.model || null,
      thought: item.thought || null,
      preferredModel: item.preferredModel || (String(item.model || '').startsWith('custom:') ? item.model : null),
      preferredThought: item.preferredThought || (String(item.model || '').startsWith('custom:') ? (item.thought || null) : null),
      mode: item.mode || settings.defaultPermissionMode || 'default',
      pinned: Boolean(item.pinned),
      pinOrder: item.pinned && Number.isFinite(Number(item.pinOrder)) ? Number(item.pinOrder) : null,
      done: Boolean(item.done),
      emoji: item.emoji || '',
      unread: Boolean(item.unread),
      archived: Boolean(item.archived),
      archivedAt: item.archivedAt || null,
      sse: new Set(),
      events: evs,
      userLog: evs.filter((e) => e.t === 'user').map((e) => e.text || ''),
      _turnsCount: Number(item.turns ?? evs.filter((e) => e.t === 'user').length ?? 0),
      _eventsLoaded: hasInlineEvents,
      busy: false,
      turnStart: 0,
      asks: new Map(),
      usageTotals: item.usageTotals || { inputTokens: 0, outputTokens: 0 },
      lastCtxUsed: Number(item.lastCtxUsed || 0),
      compactions: comps,
      steps: Array.isArray(loadedBody?.steps) ? loadedBody.steps : [],
      swarm: loadedBody?.swarm || null,
      bgTasks: new Map(),
      subagents: subMap,
      subagentSeq: subMap.size,
      queue: Array.isArray(loadedBody?.queue) ? loadedBody.queue : [],
      _queueAutoPaused: Boolean(loadedBody?.queuePaused),
      goal: item.goal
        ? (item.goal.status === 'running'
          ? { ...item.goal, status: 'paused', lastReason: '服务重启后已自动暂停，可点击继续' }
          : item.goal)
        : null,
      _activeTurnPromise: null,
      _turnCancelMode: null,
      _turnTextBuf: '',
      interruptedTurn: loadedBody?.interruptedTurn || null,
      _hasInterruptedTurn: Boolean(item.hasInterruptedTurn || loadedBody?.interruptedTurn),
      _interruptedTurnConsumed: false,
      _needsContextReplay: !(item.sid || loadedBody?.sid) && evs.some((e) => e?.t === 'user' || e?.t === 'chunk'),
      createdAt: item.createdAt || Date.now(),
      updatedAt: item.updatedAt || item.createdAt || Date.now(),
    };
  }

  function ensureSessionLoaded(s) {
    if (!s || s._eventsLoaded) return s;
    const f = path.join(SESSIONS_DIR, `${s.id}.json`);
    try {
      if (fs.existsSync(f)) {
        const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
        const evs = Array.isArray(parsed?.events) ? parsed.events : [];
        let compacted = false;
        for (const ev of evs) {
          if (compactToolEventInPlace(ev)) compacted = true;
        }
        s.events = evs;
        s.userLog = evs.filter((e) => e.t === 'user').map((e) => e.text || '');
        s._turnsCount = s.userLog.length;
        if (compacted) scheduleSaveSessions(s.id);
        s.compactions = Array.isArray(parsed?.compactions) ? parsed.compactions : [];
        if (Array.isArray(parsed?.steps)) s.steps = parsed.steps;
        if (parsed?.swarm) s.swarm = parsed.swarm;
        if (Array.isArray(parsed?.queue) && (!Array.isArray(s.queue) || s.queue.length === 0)) {
          s.queue = parsed.queue;
          if (typeof parsed?.queuePaused === 'boolean' && s.queue.length > 0) s._queueAutoPaused = parsed.queuePaused;
        }
        if (!s.sid && parsed?.sid) s.sid = String(parsed.sid);
        if (!s.sid && !s._needsContextReplay) {
          s._needsContextReplay = evs.some((e) => e?.t === 'user' || e?.t === 'chunk');
        }
        if (parsed?.interruptedTurn && !s._interruptedTurnConsumed && !s.interruptedTurn) {
          s.interruptedTurn = parsed.interruptedTurn;
          s._hasInterruptedTurn = true;
        } else if (!parsed?.interruptedTurn) {
          s._hasInterruptedTurn = false;
        }
        if (Array.isArray(parsed?.subagents)) {
          if (!s.subagents) s.subagents = new Map();
          for (const rs of parsed.subagents) {
            const norm = normalizeStoredSubagent(rs);
            if (norm && !s.subagents.has(norm.id)) s.subagents.set(norm.id, norm);
          }
          s.subagentSeq = Math.max(s.subagentSeq || 0, s.subagents.size);
        }
      }
    } catch (e) {
      log('[sessions:lazy-load]', s.id, e.message);
    }
    s._eventsLoaded = true;
    s._lastAccessAt = Date.now();
    trimInactiveLoadedSessions(s.id);
    return s;
  }

  function evictSessionEventsIfIdle(s) {
    if (!s || !s._eventsLoaded || !Array.isArray(s.events)) return false;
    if (dirtySessionIds.has(s.id)) return false;
    if (s.busy || isSessionTurnActive(s)) return false;
    if (s.asks?.size || (s.sse && s.sse.size > 0)) return false;
    if (countRunningSubagents(s) > 0) return false;
    if (s.events.length <= 120) return false;
    s._turnsCount = Array.isArray(s.userLog) ? s.userLog.length : (s._turnsCount || 0);
    s.events = [];
    s.userLog = [];
    s._eventsLoaded = false;
    return true;
  }

  function trimInactiveLoadedSessions(keepSid) {
    const loaded = [];
    for (const item of panelSessions.values()) {
      if (!item || item.id === keepSid || !item._eventsLoaded) continue;
      if (item.events?.length > 120) loaded.push(item);
    }
    if (loaded.length <= 4) return;
    loaded.sort((a, b) => Number(a._lastAccessAt || a.updatedAt || 0) - Number(b._lastAccessAt || b.updatedAt || 0));
    const overflow = loaded.length - 4;
    for (let i = 0; i < overflow; i++) {
      evictSessionEventsIfIdle(loaded[i]);
    }
  }

  let saveTimer = null;
  let indexDirty = false;
  const dirtySessionIds = new Set();
  const deletedSessionIds = new Set();

  function scheduleSaveSessions(sessionId) {
    indexDirty = true;
    if (sessionId) dirtySessionIds.add(sessionId);
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persistSessionsSync();
    }, 500);
  }

  function persistSessionsSync() {
    try {
      for (const delId of deletedSessionIds) {
        try {
          const f = path.join(SESSIONS_DIR, `${delId}.json`);
          if (fs.existsSync(f)) fs.unlinkSync(f);
          const mediaDir = path.join(SESSIONS_DIR, `${delId}.media`);
          if (fs.existsSync(mediaDir)) fs.rmSync(mediaDir, { recursive: true, force: true });
        } catch { /* ignore */ }
      }
      deletedSessionIds.clear();

      for (const sid of dirtySessionIds) {
        const s = panelSessions.get(sid);
        if (!s || s._eventsLoaded === false) continue;
        const bodyFile = path.join(SESSIONS_DIR, `${sid}.json`);
        writeFileAtomicSync(bodyFile, JSON.stringify(makeSessionBodyRecord(s)));
      }
      for (const s of panelSessions.values()) {
        if (s._eventsLoaded !== false && s.interruptedTurn && !dirtySessionIds.has(s.id)) {
          const bodyFile = path.join(SESSIONS_DIR, `${s.id}.json`);
          writeFileAtomicSync(bodyFile, JSON.stringify(makeSessionBodyRecord(s)));
          indexDirty = true;
        }
      }
      dirtySessionIds.clear();

      if (indexDirty || !fs.existsSync(SESSIONS_INDEX_FILE)) {
        const indexArr = [...panelSessions.values()].map(makeSessionIndexRecord);
        writeFileAtomicSync(SESSIONS_INDEX_FILE, JSON.stringify(indexArr));
        indexDirty = false;
      }
    } catch (e) { log('[sessions:save]', e.message); }
  }

  function ensureLegacyPinnedOrders() {
    let maxOrder = 0;
    const missing = [];
    for (const s of panelSessions.values()) {
      if (!s.pinned) continue;
      if (Number.isFinite(Number(s.pinOrder))) {
        maxOrder = Math.max(maxOrder, Number(s.pinOrder));
      } else {
        missing.push(s);
      }
    }
    if (!missing.length) return;
    missing.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
    for (const s of missing) {
      maxOrder += 1;
      s.pinOrder = maxOrder;
    }
    indexDirty = true;
  }

  function restoreSessions() {
    try {
      if (fs.existsSync(SESSIONS_INDEX_FILE)) {
        const arr = JSON.parse(fs.readFileSync(SESSIONS_INDEX_FILE, 'utf8'));
        if (!Array.isArray(arr)) return;
        for (const item of arr) {
          if (!item?.id) continue;
          panelSessions.set(item.id, buildRuntimeSession(item, null));
        }
        ensureLegacyPinnedOrders();
        return;
      }
      // 自动兼容迁移旧版单文件 data/sessions.json -> sessions-index.json + data/sessions/<id>.json
      if (!fs.existsSync(SESSIONS_FILE)) return;
      const arr = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        if (!item?.id) continue;
        const s = buildRuntimeSession(item, item);
        panelSessions.set(s.id, s);
        dirtySessionIds.add(s.id);
      }
      ensureLegacyPinnedOrders();
      indexDirty = true;
      persistSessionsSync();
      try { fs.unlinkSync(SESSIONS_FILE); } catch { /* ignore */ }
      log('[sessions:migrated]', panelSessions.size, 'session(s) to split storage');
    } catch (e) { log('[sessions:load]', e.message); }
  }

  function publicQueue(s) {
    return (s.queue || []).map((q) => ({
      id: q.id,
      text: q.text || '',
      imagesCount: q.images?.length || 0,
      filesCount: q.files?.length || 0,
      queuedAt: q.queuedAt || Date.now(),
    }));
  }

  function countRunningSubagents(s) {
    if (!s?.subagents || !s.subagents.size) return 0;
    let n = 0;
    for (const sub of s.subagents.values()) {
      if (sub && sub.status === 'running') n += 1;
    }
    return n;
  }

  function getSessionPermIds(s) {
    const ids = [];
    if (s?.agent?.perm && s.sid) {
      for (const [permId, entry] of s.agent.perm) {
        if (typeof entry === 'function' || entry?.sid === s.sid) ids.push(permId);
      }
    }
    if (s?.customPerm) {
      for (const permId of s.customPerm.keys()) ids.push(permId);
    }
    return ids;
  }

  function getSessionAwaitingKind(s) {
    if (!s) return null;
    if (s.asks?.size) return 'answer';
    if (getSessionPermIds(s).length > 0) return 'approve';
    if (Array.isArray(s.events)) {
      if (s.events.some((e) => e?.t === 'ask' && e.chosenAnswer == null)) return 'answer';
      if (s.events.some((e) => e?.t === 'plan_approval' && e.status === 'pending')) return 'approve';
    }
    return null;
  }

  function summary(s) {
    const runningSubagents = countRunningSubagents(s);
    const turnBusy = isSessionTurnActive(s);
    return {
      id: s.id, sid: s.sid, cwd: s.cwd, title: s.title,
      model: s.model, thought: s.thought, mode: s.mode,
      pinned: Boolean(s.pinned),
      pinOrder: s.pinned && Number.isFinite(Number(s.pinOrder)) ? Number(s.pinOrder) : null,
      done: Boolean(s.done),
      emoji: s.emoji || '', unread: Boolean(s.unread),
      archived: Boolean(s.archived), archivedAt: s.archivedAt || null,
      busy: Boolean(turnBusy || runningSubagents > 0),
      turnBusy,
      runningSubagents,
      turns: sessionTurnCount(s),
      awaitingKind: getSessionAwaitingKind(s),
      usageTotals: s.usageTotals || { inputTokens: 0, outputTokens: 0 },
      lastCtxUsed: Number(s.lastCtxUsed || 0),
      goal: s.goal || null,
      queueCount: (s.queue || []).length,
      eventCount: Array.isArray(s.events) ? s.events.length : 0,
      eventSeq: Number(s._eventSeq || 0),
      eventDigest: sessionEventDigest(s),
      createdAt: s.createdAt, updatedAt: s.updatedAt || s.createdAt,
    };
  }

  const sessionListSse = new Set();
  let sessionsBroadcastTimer = null;

  function broadcastSessionsNow() {
    sessionsBroadcastTimer = null;
    if (!sessionListSse.size) return;
    const list = [...panelSessions.values()]
      .filter((s) => !s.archived)
      .sort(comparePanelSessions)
      .map(summary);
    const payload = `data: ${JSON.stringify({ t: 'sessions', bootId: BOOT_ID, data: list })}\n\n`;
    for (const w of sessionListSse) {
      try { w(payload); } catch { /* ignore */ }
    }
  }

  function notifySessionsListChanged() {
    if (!sessionListSse.size || sessionsBroadcastTimer) return;
    sessionsBroadcastTimer = setTimeout(broadcastSessionsNow, 120);
  }

  function purgeAgyConversation(conversationId) {
    const id = String(conversationId || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      if (id) log('[purge] skip, bad id', id.slice(0, 40));
      return 0;
    }
    let removed = 0;
    const brain = path.join(AGY_DATA_DIR, 'brain', id);
    try {
      if (fs.existsSync(brain)) { fs.rmSync(brain, { recursive: true, force: true }); removed++; }
    } catch (e) { log('[purge:brain]', e.message); }
    for (const suffix of ['.db', '.db-wal', '.db-shm']) {
      const p = path.join(AGY_DATA_DIR, 'conversations', id + suffix);
      try {
        if (fs.existsSync(p)) { fs.rmSync(p, { force: true }); removed++; }
      } catch (e) { log('[purge:conv]', e.message); }
    }
    if (removed) log('[purge] removed', removed, 'artifact(s) for', id.slice(0, 8));
    return removed;
  }

  function saveSessionImages(sessionId, images) {
    if (!sessionId || !Array.isArray(images) || !images.length) return [];
    const mediaDir = path.join(SESSIONS_DIR, `${sessionId}.media`);
    const extMap = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'image/bmp': 'bmp',
      'image/avif': 'avif',
    };
    const refs = [];
    try { fs.mkdirSync(mediaDir, { recursive: true }); } catch { return refs; }
    images.forEach((im, idx) => {
      if (!im?.data || !im?.mimeType) return;
      // Always mint a unique server-side media ID so counters from different devices/reloads can never overwrite earlier images.
      const id = `img-${Date.now().toString(36)}-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const mimeType = String(im.mimeType || 'image/png').split(';')[0].trim().toLowerCase();
      const ext = extMap[mimeType] || 'png';
      try {
        const buf = Buffer.from(String(im.data), 'base64');
        fs.writeFileSync(path.join(mediaDir, `${id}.${ext}`), buf);
        const ordinal = Number(im.ordinal) || (idx + 1);
        refs.push({
          id,
          ordinal,
          label: String(im.label || `图片 ${ordinal}`),
          name: String(im.name || `image-${ordinal}.${ext}`),
          mimeType,
          size: Number(im.size) || buf.length,
          url: `/api/session/${sessionId}/media/${id}`,
        });
      } catch { /* ignore broken base64 */ }
    });
    return refs;
  }

  const warmSlotToPanel = new Map();

  function bindWarmSlot(slotId, panelId) {
    const k = String(slotId || '').trim().toLowerCase();
    const v = String(panelId || '').trim();
    if (!k || !v) return;
    warmSlotToPanel.delete(k);
    warmSlotToPanel.set(k, v);
    while (warmSlotToPanel.size > 200) {
      const oldest = warmSlotToPanel.keys().next().value;
      if (oldest) warmSlotToPanel.delete(oldest);
      else break;
    }
  }

  function findSessionByRef(refId) {
    const clean = String(refId || '').trim().toLowerCase();
    if (!clean) return null;
    const mappedId = warmSlotToPanel.get(clean);
    if (mappedId && panelSessions.has(mappedId)) return panelSessions.get(mappedId);
    const exact = panelSessions.get(clean)
      || [...panelSessions.values()].find((x) => String(x.id || '').toLowerCase() === clean || String(x.sid || '').toLowerCase() === clean);
    if (exact) return exact;
    if (clean.length >= 8) {
      return [...panelSessions.values()].find((x) =>
        String(x.id || '').toLowerCase().startsWith(clean) || String(x.sid || '').toLowerCase().startsWith(clean)
      ) || null;
    }
    return null;
  }

  function readSessionContext(refId, opts = {}) {
    const target = findSessionByRef(refId);
    if (!target) {
      return { ok: false, error: `未找到 Session ID 为 ${String(refId || '').trim()} 的历史会话（可能已被删除）` };
    }
    ensureSessionLoaded(target);
    const allTurns = coalesceHistoryTurns(target.events);
    const query = String(opts.query || '').trim().toLowerCase();
    const maxTurns = Math.max(1, Math.min(60, Number(opts.maxTurns || opts.max_turns || 20) || 20));
    const maxChars = Math.max(1000, Math.min(40000, Number(opts.maxChars || 20000) || 20000));

    let selected = allTurns;
    if (query) {
      selected = allTurns.filter((t) =>
        String(t.user || '').toLowerCase().includes(query) || String(t.assistant || '').toLowerCase().includes(query)
      );
    }
    const hasFrom = opts.fromTurn !== undefined && opts.fromTurn !== null && opts.fromTurn !== '';
    if (hasFrom) {
      const startIdx = Math.max(0, Number(opts.fromTurn) || 0);
      selected = selected.slice(startIdx, startIdx + maxTurns);
    } else {
      selected = selected.slice(-maxTurns);
    }

    const perUserCap = selected.length > 8 ? 900 : 1800;
    const perAsstCap = selected.length > 8 ? 1400 : 2800;
    const turnsOut = [];
    let usedChars = 0;
    for (const t of selected) {
      const uTxt = String(t.user || '').trim().slice(0, perUserCap);
      const aTxt = String(t.assistant || '').trim().slice(0, perAsstCap);
      const addLen = uTxt.length + aTxt.length + 32;
      if (usedChars + addLen > maxChars && turnsOut.length > 0) break;
      usedChars += addLen;
      turnsOut.push({
        turn: t.turnIndex + 1,
        user: uTxt,
        assistant: aTxt,
        tools: (t.tools || []).slice(-12).map((tool) => ({
          title: String(tool.title || tool.toolName || '工具').slice(0, 160),
          status: tool.status || 'completed',
          output: String(tool.rawOutput || '').slice(0, 500),
        })),
      });
    }
    const compactions = Array.isArray(target.compactions) ? target.compactions : [];
    const latestComp = compactions[compactions.length - 1] || null;

    return {
      ok: true,
      session: {
        id: target.id,
        title: target.title || '新会话',
        cwd: target.cwd || '',
        model: target.model || '',
        archived: Boolean(target.archived),
        createdAt: target.createdAt || null,
        updatedAt: target.updatedAt || null,
      },
      totalTurns: allTurns.length,
      returnedTurns: turnsOut.length,
      compactionSummary: latestComp?.summary ? String(latestComp.summary).slice(0, 3000) : '',
      turns: turnsOut,
    };
  }

  function buildSideChatMainContext(s, fromTurn = 0) {
    if (!s) return { text: '', totalTurns: 0 };
    ensureSessionLoaded(s);
    const allTurns = coalesceHistoryTurns(s.events);
    const totalTurns = allTurns.length;
    const cursor = Math.max(0, Number(fromTurn) || 0);
    if (cursor > 0 && cursor >= totalTurns) {
      return { text: '', totalTurns };
    }

    const collectTurnFiles = (turn) => {
      const out = [];
      const seen = new Set();
      for (const tool of (turn?.tools || [])) {
        const pStr = String(tool?.path || '').trim();
        if (!pStr || seen.has(pStr)) continue;
        seen.add(pStr);
        out.push(pStr);
        if (out.length >= 5) break;
      }
      return out;
    };

    if (cursor > 0) {
      const delta = allTurns.slice(cursor).slice(-6);
      const lines = [];
      let used = 0;
      const budget = 4500;
      for (const t of delta) {
        const uTxt = String(t.user || '').trim().slice(0, 500);
        const aTxt = String(t.assistant || '').trim().slice(0, 800);
        const files = collectTurnFiles(t);
        const block = [
          `Turn #${t.turnIndex + 1}:`,
          uTxt ? `User: ${uTxt}` : '',
          aTxt ? `Assistant: ${aTxt}` : '',
          files.length ? `[涉及文件: ${files.join(', ')}]` : '',
        ].filter(Boolean).join('\n');
        if (!block) continue;
        if (used + block.length > budget && lines.length > 0) break;
        lines.push(block);
        used += block.length + 1;
      }
      return { text: lines.join('\n\n'), totalTurns };
    }

    const recent = allTurns.slice(-10);
    const lines = [];
    let used = 0;
    const budget = 10000;
    recent.forEach((t, idx) => {
      const isFreshTail = idx >= recent.length - 3;
      const uCap = isFreshTail ? 900 : 400;
      const aCap = isFreshTail ? 1400 : 600;
      const uTxt = String(t.user || '').trim().slice(0, uCap);
      const aTxt = String(t.assistant || '').trim().slice(0, aCap);
      const files = idx === recent.length - 1 ? collectTurnFiles(t) : [];
      const block = [
        `Turn #${t.turnIndex + 1}:`,
        uTxt ? `User: ${uTxt}` : '',
        aTxt ? `Assistant: ${aTxt}` : '',
        files.length ? `[涉及文件: ${files.join(', ')}]` : '',
      ].filter(Boolean).join('\n');
      if (!block) return;
      if (used + block.length > budget && lines.length > 0) return;
      lines.push(block);
      used += block.length + 1;
    });
    return { text: lines.join('\n\n'), totalTurns };
  }

  function buildReferencedSessionsContext(currentSession, rawText) {
    const text = String(rawText || '');
    if (!text) return '';
    const matches = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi);
    if (!matches || !matches.length) return '';
    const seen = new Set();
    const blocks = [];
    for (const rawId of matches) {
      const key = rawId.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (currentSession && (String(currentSession.id || '').toLowerCase() === key || String(currentSession.sid || '').toLowerCase() === key)) {
        continue;
      }
      const target = findSessionByRef(key);
      if (!target) continue;
      if (currentSession && target.id === currentSession.id) continue;
      const data = readSessionContext(target.id, { maxTurns: 16, maxChars: 14000 });
      if (!data.ok) continue;
      const lines = [
        `[系统已自动读取用户引用的历史会话（Session ID: ${data.session.id}）]`,
        `标题：${data.session.title}｜工作区：${data.session.cwd || '默认'}｜总回合数：${data.totalTurns}${data.session.archived ? '｜状态：已归档' : ''}`,
      ];
      if (data.compactionSummary) {
        lines.push(`早期对话摘要：\n${data.compactionSummary}`);
      }
      if (data.turns.length) {
        lines.push(`最近 ${data.turns.length} 个回合内容：`);
        for (const t of data.turns) {
          if (t.user) lines.push(`用户#${t.turn}: ${t.user}`);
          if (t.assistant) lines.push(`助手#${t.turn}: ${t.assistant}`);
        }
      } else {
        lines.push('（该会话暂无历史消息内容）');
      }
      if (data.totalTurns > data.turns.length) {
        lines.push(`（以上展示最近 ${data.turns.length}/${data.totalTurns} 个回合，如需查看更早回合或按关键词检索，请调用 read_session 工具）`);
      }
      blocks.push(lines.join('\n'));
      if (blocks.length >= 3) break;
    }
    if (!blocks.length) return '';
    return `${blocks.join('\n\n')}\n\n[当前用户输入]\n`;
  }

  function compactSessionHistory(s, keepTail = 4, source = 'manual') {
    ensureSessionLoaded(s);
    const allTurns = coalesceHistoryTurns(s.events);
    const compactions = Array.isArray(s.compactions) ? s.compactions : (s.compactions = []);
    const latestComp = compactions[compactions.length - 1] || null;
    const startIdx = latestComp ? latestComp.beforeTurnIndex : 0;
    const activeTurns = allTurns.filter((t) => t.turnIndex >= startIdx);
    if (activeTurns.length <= keepTail) return null;

    const cutCount = activeTurns.length - keepTail;
    const toSummarize = activeTurns.slice(0, cutCount);
    const kept = activeTurns.slice(cutCount);
    const beforeUsed = estimateTextTokens(
      (latestComp?.summary || '') + activeTurns.map((t) => t.user + t.assistant).join('\n'),
    );
    const nextSummary = summarizeTurnsCompact(toSummarize, latestComp?.summary || '');
    const nextStartIdx = kept[0].turnIndex;
    const afterUsed = estimateTextTokens(
      nextSummary + kept.map((t) => t.user + t.assistant).join('\n'),
    );
    const modelCap = resolveModelMaxContext(s.model);
    const rec = {
      beforeTurnIndex: nextStartIdx,
      summary: nextSummary,
      beforeUsed: Math.max(beforeUsed, Number(s.lastCtxUsed || 0)),
      afterUsed,
      ts: Date.now(),
    };
    compactions.push(rec);
    s.lastCtxUsed = afterUsed;
    emitSession(s, {
      t: 'ctx_compacted',
      before: rec.beforeUsed,
      after: rec.afterUsed,
      size: modelCap,
      source,
      ts: rec.ts,
    });
    emitSession(s, {
      t: 'usage',
      raw: { used: afterUsed, size: modelCap },
    });
    scheduleSaveSessions(s.id);
    return rec;
  }

  /** Estimate token usage breakdown across context categories for UI inspection. */
  function inspectSessionContext(s, { buildUserNotes, buildEnabledSkillsNote, cwd: overrideCwd, model: overrideModel } = {}) {
    if (s) ensureSessionLoaded(s);
    const targetCwd = s?.cwd || (validCwd(overrideCwd) ? overrideCwd : settings.cwd);
    const targetModel = overrideModel || s?.model || settings.defaultModel || '';
    const maxContext = resolveModelMaxContext(targetModel);
    const isCustomModel = String(targetModel).startsWith('custom:');
    const isGoogleOfficial = !isCustomModel && /gemini|orchestrator|hydrogen|neon|argon|carbon/i.test(String(targetModel));
    const autoCompactTokens = isGoogleOfficial ? Math.min(maxContext, 512000) : Math.round(maxContext * 0.85);

    const rulesText = typeof buildUserNotes === 'function'
      ? buildUserNotes(true, {
        sessionId: s?.id || null,
        cwd: targetCwd,
        planMode: s?.mode === 'plan',
        swarmMode: Boolean(s?.swarm),
      })
      : '';
    const skillsText = typeof buildEnabledSkillsNote === 'function' ? buildEnabledSkillsNote(targetCwd) : '';

    const rulesTokens = estimateTextTokens(rulesText);
    const skillsTokens = estimateTextTokens(skillsText);

    const compactions = Array.isArray(s?.compactions) ? s.compactions : [];
    const latestComp = compactions[compactions.length - 1] || null;
    const startIdx = latestComp ? latestComp.beforeTurnIndex : 0;
    const compactionTokens = estimateTextTokens(latestComp?.summary || '');

    const events = Array.isArray(s?.events) ? s.events : [];
    const allTurns = coalesceHistoryTurns(events);
    const activeTurns = allTurns.filter((t) => t.turnIndex >= startIdx);

    let messagesTokens = 0;
    let toolsTokens = 0;
    let toolCallsCount = 0;
    for (const turn of activeTurns) {
      messagesTokens += estimateTextTokens(turn.user) + estimateTextTokens(turn.assistant);
      for (const tool of (turn.tools || [])) {
        toolCallsCount += 1;
        toolsTokens += estimateTextTokens(tool.title)
          + estimateTextTokens(tool.detail)
          + estimateTextTokens(tool.output)
          + estimateTextTokens(typeof tool.rawInput === 'string' ? tool.rawInput : (tool.rawInput ? JSON.stringify(tool.rawInput) : ''));
      }
    }

    // Count images & file attachments from active turns
    let seenTurns = 0;
    let imageCount = 0;
    let fileCount = 0;
    let fileMetaChars = 0;
    for (const ev of events) {
      if (ev.t === 'user') seenTurns += 1;
      if (seenTurns - 1 < startIdx) continue;
      if (Array.isArray(ev.images) && ev.images.length) imageCount += ev.images.length;
      if (Array.isArray(ev.files) && ev.files.length) {
        fileCount += ev.files.length;
        for (const f of ev.files) fileMetaChars += String(f?.name || '').length + String(f?.path || '').length + 60;
      }
    }
    const attachmentsTokens = (imageCount * 1024) + (fileMetaChars ? Math.ceil(fileMetaChars / 2.6) : 0);

    const estimatedPartsTotal = rulesTokens + skillsTokens + compactionTokens + messagesTokens + toolsTokens + attachmentsTokens;
    const reportedUsed = Number(s?.lastCtxUsed || 0);
    const totalTokens = reportedUsed > 0 ? reportedUsed : estimatedPartsTotal;
    const scale = (reportedUsed > 0 && estimatedPartsTotal > reportedUsed && estimatedPartsTotal > 0)
      ? (reportedUsed / estimatedPartsTotal)
      : 1;
    const scaled = (v) => (scale < 1 ? Math.round(v * scale) : v);
    const sRules = scaled(rulesTokens);
    const sSkills = scaled(skillsTokens);
    const sComp = scaled(compactionTokens);
    const sMsgs = scaled(messagesTokens);
    const sTools = scaled(toolsTokens);
    const sAtt = scaled(attachmentsTokens);
    const scaledSum = sRules + sSkills + sComp + sMsgs + sTools + sAtt;
    const overheadTokens = reportedUsed > scaledSum ? (reportedUsed - scaledSum) : 0;

    const rawItems = [
      { id: 'rules', label: '系统规则与工作区约定', tokens: sRules, color: 'rules' },
      { id: 'skills', label: '已启用技能列表', tokens: sSkills, color: 'skills' },
      { id: 'compaction', label: '历史压缩摘要', tokens: sComp, color: 'compaction' },
      { id: 'messages', label: '近期对话文本', tokens: sMsgs, color: 'messages', detail: `${activeTurns.length} 轮` },
      { id: 'tools', label: '工具调用与输出', tokens: sTools, color: 'tools', detail: toolCallsCount ? `${toolCallsCount} 次` : '' },
      { id: 'attachments', label: '图片与文件引用', tokens: sAtt, color: 'attachments', detail: [fileCount ? `${fileCount} 文件` : '', imageCount ? `${imageCount} 图` : ''].filter(Boolean).join(' · ') },
      { id: 'overhead', label: '模型内核系统提示', tokens: overheadTokens, color: 'overhead' },
    ];

    const sumForPct = rawItems.reduce((acc, it) => acc + it.tokens, 0) || 1;
    const items = rawItems.map((it) => ({
      ...it,
      pctOfUsed: Number(((it.tokens / sumForPct) * 100).toFixed(1)),
      pctOfWindow: maxContext > 0 ? Number(((it.tokens / maxContext) * 100).toFixed(1)) : 0,
    }));

    return {
      sessionId: s?.id || null,
      model: targetModel,
      maxContext,
      autoCompactTokens,
      reportedUsed,
      estimatedTotal: estimatedPartsTotal,
      totalTokens,
      activeTurns: activeTurns.length,
      totalTurns: allTurns.length,
      canCompact: activeTurns.length > 4,
      compactionCount: compactions.length,
      items,
    };
  }

  return {
    panelSessions,
    dirtySessionIds,
    deletedSessionIds,
    sessionListSse,
    ensureSessionLoaded,
    scheduleSaveSessions,
    persistSessionsSync,
    restoreSessions,
    publicQueue,
    countRunningSubagents,
    getSessionPermIds,
    getSessionAwaitingKind,
    summary,
    broadcastSessionsNow,
    notifySessionsListChanged,
    purgeAgyConversation,
    saveSessionImages,
    bindWarmSlot,
    findSessionByRef,
    readSessionContext,
    buildSideChatMainContext,
    buildReferencedSessionsContext,
    compactSessionHistory,
    inspectSessionContext,
    evictSessionEventsIfIdle,
  };
}
