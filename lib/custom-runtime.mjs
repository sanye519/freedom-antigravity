import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  buildExtraProviderHeaders,
  endsWithVersionSegment,
  readStreamText,
} from './proxy-http.mjs';

export function createCustomRuntime({
  validCwd,
  CFG,
  log,
  settings,
  trimToolText,
  addMetricStep,
  buildDshStepMeta,
  readableToolPhaseLabel,
  emitLivePhase,
  updateSessionSteps,
  markModelOutput,
  emitTo,
  emitSession,
  isSessionTurnActive,
  resolveModelMaxContext,
  sanitizeEfforts,
  inferModelEfforts,
  getSessionAwaitingKind,
  submitPlanApprovalInSession,
  publicSwarm,
  ensureSessionSwarm,
  appendSwarmPost,
  sessionListSse,
  notifySessionsListChanged,
  openUpstreamStream,
  estimateTextTokens,
  coalesceHistoryTurns,
  readSessionContext,
  compactSessionHistory,
  scanSkills,
  publicSubagentSummary,
  closeSubagent,
  stopSubagent,
  waitSubagent,
  spawnSubagent,
  resumeSubagent,
}) {
  const providerCapCache = new Map();

  function getProviderCap(key) {
    let cap = providerCapCache.get(key);
    if (!cap) {
      cap = {
        blockedEfforts: new Set(),
        omitThinkParams: false,
        omitStreamOptions: false,
        toolsUnsupported: false,
      };
      providerCapCache.set(key, cap);
    }
    return cap;
  }

  function clearProviderCapCache() {
    providerCapCache.clear();
  }

  function inferHistoryToolName(ev) {
    if (ev?.toolName) return String(ev.toolName);
    const input = ev?.rawInput && typeof ev.rawInput === 'object' ? ev.rawInput : {};
    const title = String(ev?.title || '');
    if (typeof input.command === 'string') return 'run_command';
    if (typeof input.old_text === 'string') return 'edit_file';
    if (typeof input.content === 'string' && input.path) return 'write_file';
    if (typeof input.pattern === 'string') return 'search_files';
    if (input.session_id) return 'read_session';
    if (input.questions || input.question) return 'ask_user';
    if (input.prompt && input.description) return 'subagent_run';
    if (input.agent_id && /停止|stop/i.test(title)) return 'subagent_stop';
    if (input.agent_id) return 'subagent_status';
    if (input.path && /列出目录|list/i.test(title)) return 'list_dir';
    if (input.path && /读取|read/i.test(title)) return 'read_file';
    return '';
  }

  function buildOpenAiMessages(s, currentText, images, includeToolHistory = false) {
    const modelCap = resolveModelMaxContext(s.model);
    const allTurns = coalesceHistoryTurns(s.events);
    const compactions = Array.isArray(s.compactions) ? s.compactions : [];
    let latestComp = compactions[compactions.length - 1] || null;
    let startIdx = latestComp ? latestComp.beforeTurnIndex : 0;
    let activeTurns = allTurns.filter((t) => t.turnIndex >= startIdx);
    const historyToolText = includeToolHistory
      ? activeTurns.flatMap((t) => t.tools || []).map((tool) => `${tool.title || ''}\n${String(tool.rawOutput || '').slice(0, 1600)}`).join('\n')
      : '';
    const est = estimateTextTokens((latestComp?.summary || '') + historyToolText + activeTurns.map((t) => t.user + t.assistant).join('\n'));
    const compactThreshold = Math.round(modelCap * 0.85);
    if (est > compactThreshold && activeTurns.length > 4) {
      compactSessionHistory(s, 4, 'auto');
      latestComp = s.compactions[s.compactions.length - 1] || null;
      startIdx = latestComp ? latestComp.beforeTurnIndex : 0;
      activeTurns = allTurns.filter((t) => t.turnIndex >= startIdx);
    }

    const msgs = [];
    if (latestComp?.summary) {
      msgs.push({
        role: 'user',
        content: `[早期对话已自动压缩摘要]\n${latestComp.summary}`,
      });
      msgs.push({
        role: 'assistant',
        content: '已了解早期对话上下文摘要，将继续基于最新对话执行。',
      });
    }
    for (const t of activeTurns) {
      if (t.user) msgs.push({ role: 'user', content: t.user });
      const toolCalls = includeToolHistory
        ? (t.tools || []).map((tool, idx) => {
            const name = inferHistoryToolName(tool);
            if (!name) return null;
            let args = tool.rawInput;
            if (!args || typeof args !== 'object') args = {};
            return {
              id: String(tool.id || `history_${t.turnIndex}_${idx}`),
              name,
              args,
              output: String(tool.rawOutput || (tool.status === 'failed' ? '工具执行失败' : '工具已执行完成')).slice(0, 1600),
            };
          }).filter(Boolean)
        : [];
      if (t.assistant || toolCalls.length) {
        const assistantMsg = { role: 'assistant', content: t.assistant || (toolCalls.length ? null : '') };
        if (toolCalls.length) {
          assistantMsg.tool_calls = toolCalls.map((tool) => ({
            id: tool.id,
            type: 'function',
            function: { name: tool.name, arguments: JSON.stringify(tool.args) },
          }));
        }
        msgs.push(assistantMsg);
        for (const tool of toolCalls) {
          msgs.push({ role: 'tool', tool_call_id: tool.id, content: tool.output });
        }
      }
    }
    if (msgs.length && msgs[msgs.length - 1].role === 'user') {
      if (images?.length) {
        msgs[msgs.length - 1] = {
          role: 'user',
          content: [
            { type: 'text', text: currentText },
            ...images.map((im) => ({ type: 'image_url', image_url: { url: `data:${im.mimeType};base64,${im.data}` } })),
          ],
        };
      } else if (currentText) {
        msgs[msgs.length - 1] = { role: 'user', content: currentText };
      }
    } else if (currentText || images?.length) {
      msgs.push(images?.length
        ? {
            role: 'user',
            content: [
              { type: 'text', text: currentText || '' },
              ...images.map((im) => ({ type: 'image_url', image_url: { url: `data:${im.mimeType};base64,${im.data}` } })),
            ],
          }
        : { role: 'user', content: currentText });
    }
    return msgs;
  }

  const CUSTOM_AGENT_TOOLS = [
    {
      name: 'read_file',
      description: 'Read a text file on the local machine. Supports optional 1-based start_line and end_line.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute or workspace-relative file path.' },
          start_line: { type: 'integer', description: 'Optional 1-based start line.' },
          end_line: { type: 'integer', description: 'Optional 1-based end line (inclusive).' },
        },
        required: ['path'],
      },
    },
    {
      name: 'list_dir',
      description: 'List files and subdirectories in a local directory.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory path (defaults to current workspace).' },
        },
        required: [],
      },
    },
    {
      name: 'search_files',
      description: 'Search text or regex pattern in files under a local directory.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Text or regex pattern to search.' },
          path: { type: 'string', description: 'Directory or file path (defaults to current workspace).' },
        },
        required: ['pattern'],
      },
    },
    {
      name: 'run_command',
      description: 'Run a shell command in the local workspace (PowerShell on Windows, sh on Unix) and return stdout/stderr/exitCode.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Command string to execute.' },
          cwd: { type: 'string', description: 'Optional working directory.' },
        },
        required: ['command'],
      },
    },
    {
      name: 'write_file',
      description: 'Create or overwrite a text file on the local machine.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Target file path.' },
          content: { type: 'string', description: 'Full file contents to write.' },
        },
        required: ['path', 'content'],
      },
    },
    {
      name: 'edit_file',
      description: 'Replace an exact text block in an existing local file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Target file path.' },
          old_text: { type: 'string', description: 'Exact existing text to match.' },
          new_text: { type: 'string', description: 'Replacement text.' },
        },
        required: ['path', 'old_text', 'new_text'],
      },
    },
    {
      name: 'read_session',
      description: 'Read another conversation session by its Session ID (UUID) from Freedom Antigravity, including archived sessions. Useful when the user pastes a Session ID or asks to review/continue another conversation.',
      parameters: {
        type: 'object',
        properties: {
          session_id: { type: 'string', description: 'The Session ID (UUID or 8+ char prefix) to read.' },
          max_turns: { type: 'integer', description: 'Max number of turns to return (default 20, max 60).' },
          from_turn: { type: 'integer', description: 'Optional 0-based turn index to start reading from; omit to read the latest turns.' },
          query: { type: 'string', description: 'Optional keyword filter to search matching turns within that session.' },
        },
        required: ['session_id'],
      },
    },
    {
      name: 'update_steps',
      description: 'Show a live checklist of 3-10 steps above the composer. Keep it synchronized with reality: mark the current step in_progress when starting it and done immediately after it is actually completed and verified. Before finishing a successful turn, ensure no pending or in_progress steps remain; use failed/skipped honestly when applicable.',
      parameters: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'skipped', 'failed'] },
              },
              required: ['title', 'status'],
            },
          },
        },
        required: ['steps'],
      },
    },
    {
      name: 'web_search',
      description: 'Search the public web and return top results as numbered title/url/snippet entries. Use it for current events, online documentation, or facts you cannot verify from local files. Follow up with fetch_url to read a promising result in full.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query, in the user\'s language or English.' },
          count: { type: 'number', description: 'Max number of results to return (default 8, max 15).' },
        },
        required: ['query'],
      },
    },
    {
      name: 'fetch_url',
      description: 'Fetch a web page by absolute http(s) URL and return its readable text content (HTML stripped, truncated to ~8000 chars). Use it to read pages found via web_search or URLs the user provides.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Absolute http(s) URL to fetch.' },
        },
        required: ['url'],
      },
    },
  ];

  const CUSTOM_PARENT_TOOLS = [
    {
      name: 'subagent_run',
      description: 'Launch an independent subagent (in the current workspace) that appears as a clickable live card in the UI. Supports cross-provider models (e.g. Gemini, Kimi, OpenCode DeepSeek). Set run_in_background=false (default) to wait for result, or true to run in background.',
      parameters: {
        type: 'object',
        properties: {
          description: { type: 'string', description: 'Short 3-8 word task summary displayed on the subagent card title.' },
          prompt: { type: 'string', description: 'Complete standalone task prompt for the subagent.' },
          agent_type: { type: 'string', enum: ['explore', 'coder', 'general'], description: '"explore" for read-only inspection, "coder" for editing/running commands, "general" for balanced work.' },
          model: { type: 'string', description: 'Optional model ID or name override (e.g. gemini-4-hydrogen-high, custom:<provider-id>:k3.1-pro, kimi, gemini, deepseek-v4.1-flash). Omit to use configured default subagent model.' },
          thinking: { type: 'string', enum: ['off', 'low', 'medium', 'high', 'xhigh', 'max'], description: 'Optional thinking effort level override.' },
          run_in_background: { type: 'boolean', description: 'Set true to run in background and return agent_id immediately; false (default) waits for completion.' },
        },
        required: ['description', 'prompt'],
      },
    },
    {
      name: 'subagent_resume',
      description: 'Send a follow-up task to the same completed subagent by agent_id, preserving its conversation context. Wait until the previous run completes; use for sequential QA and other multi-round work.',
      parameters: {
        type: 'object',
        properties: {
          agent_id: { type: 'string', description: 'The original agent_id returned by subagent_run.' },
          description: { type: 'string', description: 'Optional short task summary for this follow-up round.' },
          prompt: { type: 'string', description: 'The complete follow-up task. Previous context is retained automatically.' },
          run_in_background: { type: 'boolean', description: 'Set true to run in background; false (default) waits for completion.' },
        },
        required: ['agent_id', 'prompt'],
      },
    },
    {
      name: 'subagent_close',
      description: 'Release a subagent and its retained context when no more follow-ups are needed. Idle subagents are released automatically.',
      parameters: {
        type: 'object',
        properties: { agent_id: { type: 'string', description: 'The agent_id returned by subagent_run.' } },
        required: ['agent_id'],
      },
    },
    {
      name: 'subagent_status',
      description: 'Check the status and latest output of a spawned subagent (or wait until it completes).',
      parameters: {
        type: 'object',
        properties: {
          agent_id: { type: 'string', description: 'The agent_id returned by subagent_run.' },
          wait: { type: 'boolean', description: 'If true, wait for the subagent to finish before returning.' },
          timeout_ms: { type: 'number', description: 'Max milliseconds to wait when wait=true (default 300000).' },
        },
        required: ['agent_id'],
      },
    },
    {
      name: 'subagent_stop',
      description: 'Stop a running background subagent cleanly.',
      parameters: {
        type: 'object',
        properties: {
          agent_id: { type: 'string', description: 'The agent_id returned by subagent_run.' },
        },
        required: ['agent_id'],
      },
    },
    {
      name: 'ask_user',
      description: 'Pop up interactive question cards and wait for answers. For several known questions, pass one questions array so all answers are collected and returned together.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'Single question ending with a question mark. Include full background context here (or in body) without abbreviating. Omit when using questions.' },
          header: { type: 'string', description: 'Short card header title within 12 characters.' },
          body: { type: 'string', description: 'Full background context, findings, and trade-offs shown under the question without omitting key details.' },
          multi_select: { type: 'boolean', description: 'Allow selecting multiple options when true.' },
          options: {
            type: 'array',
            description: '2 to 8 option items for a single question.',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                description: { type: 'string' },
              },
              required: ['label'],
            },
          },
          questions: {
            type: 'array',
            description: 'Ask several questions in one batch. Each item has question, header, body, multi_select and options.',
            items: {
              type: 'object',
              properties: {
                question: { type: 'string' },
                header: { type: 'string' },
                body: { type: 'string' },
                multi_select: { type: 'boolean' },
                options: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { label: { type: 'string' }, description: { type: 'string' } },
                    required: ['label'],
                  },
                },
              },
              required: ['question', 'options'],
            },
          },
        },
      },
    },
    {
      name: 'notify_user',
      description:
        'Show the user a mid-task progress update card in the web UI without ending your turn; returns immediately. Use it proactively: describe your approach early in a multi-step task; report key findings or phase conclusions while you keep working; say what you are waiting for before long-running steps; explain blockers and next steps. title: one-line plain-text headline under 60 chars. message: 2-4 sentences of evidence/reasoning plus a few bullet points, self-contained, under ~1000 chars. Do not use it to ask questions or deliver the final answer.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'One-line headline of the update (plain text, under 60 chars).' },
          message: { type: 'string', description: 'Details behind the title: short paragraph plus a few bullet points of light Markdown, under ~1000 chars.' },
        },
        required: ['title', 'message'],
      },
    },
    {
      name: 'exit_plan_mode',
      description:
        'Submit your completed implementation plan to the user for approval before making any edits or running write commands. Call this when your plan is ready in Plan Mode.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short plan title (under 40 chars).' },
          plan: { type: 'string', description: 'Complete implementation plan in Markdown (goals, steps, target modules, verification, risks).' },
        },
      },
    },
    {
      name: 'swarm',
      description:
        'Coordinate a multi-agent swarm with a live shared message board. Actions: "title" (set swarm title), "add" (spawn named parallel workers using optional tasks array or n copies and post assignment brief), "post" (post a message to the shared board), "status" (check all swarm members and recent posts), "kill" (stop a swarm member).',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['title', 'add', 'post', 'status', 'kill'], description: 'Swarm action to perform.' },
          title: { type: 'string', description: 'Swarm board title (for action="title").' },
          name: { type: 'string', description: 'Worker name (for action="add" or "kill").' },
          brief: { type: 'string', description: 'Task brief for the worker (for action="add").' },
          tasks: { type: 'array', items: { type: 'string' }, description: 'Optional per-worker slice targets when spawning multiple sharded workers.' },
          n: { type: 'number', description: 'Optional number of copies to spawn (for action="add").' },
          model: { type: 'string', description: 'Optional model ID override for spawned worker(s).' },
          from: { type: 'string', description: 'Sender label (for action="post").' },
          to: { type: 'string', description: 'Target member label (for action="post").' },
          message: { type: 'string', description: 'Message content (for action="post").' },
        },
        required: ['action'],
      },
    },
  ];

  function normalizeAskQuestion(params = {}) {
    const options = Array.isArray(params.options)
      ? params.options.slice(0, 8).map((o) => ({
        label: String(o?.label ?? o).slice(0, 80),
        description: o?.description ? String(o.description).slice(0, 200) : undefined,
      }))
      : [];
    return {
      question: String(params.question || '').slice(0, 1600),
      header: String(params.header || '需要确认').slice(0, 24),
      body: params.body ? String(params.body).slice(0, 2000) : undefined,
      options,
      multiSelect: params.multiSelect === true || params.multiSelect === 'true' || params.multi_select === true || params.multi_select === 'true',
    };
  }

  // A multi-question call has one lifecycle. The UI collects every answer locally and
  // submits the group once, so each answer never becomes a separate queued user turn.
  function askUserBatchInSession(s, questionParams = [], signal = null) {
    const questions = questionParams.slice(0, 12).map(normalizeAskQuestion);
    if (!questions.length || questions.some((q) => q.options.length < 2)) {
      return Promise.resolve({ ok: false, error: '每个问题都需要 2-8 个选项才能弹卡片' });
    }
    if (!s || !isSessionTurnActive(s)) return Promise.resolve({ ok: false, error: '当前没有进行中的回合' });
    if (!s.sse?.size && !sessionListSse.size) return Promise.resolve({ ok: false, error: '页面没有连上' });

    const fromMcp = Boolean(questionParams[0]?.fromMcp);
    const askWaitStart = Date.now();
    const batchId = questions.length > 1 ? crypto.randomUUID().slice(0, 12) : '';
    // ACP MCP tool calls have a hard client deadline. Expired cards remain answerable;
    // their answers are later combined into one followup turn instead of one turn per answer.
    const maxLiveMs = fromMcp
      ? (CFG.askTimeoutMs > 0 ? Math.min(CFG.askTimeoutMs, 170000) : 170000)
      : (CFG.askTimeoutMs > 0 ? CFG.askTimeoutMs : 0);
    const records = questions.map((question, index) => ({
      askId: crypto.randomUUID().slice(0, 12),
      question,
      index,
      settled: false,
      answer: '',
    }));
    s.waitingUserCount = (s.waitingUserCount || 0) + records.length;

    return new Promise((resolve) => {
      let timer = null;
      let batchSettled = false;
      let cancelHook = null;
      const finishBatch = () => {
        if (batchSettled || records.some((r) => !r.settled)) return;
        batchSettled = true;
        if (timer) clearTimeout(timer);
        if (signal && cancelHook) signal.removeEventListener('abort', cancelHook);
        emitTo(s, { t: 'awaiting', awaitingKind: getSessionAwaitingKind(s) });
        notifySessionsListChanged();
        resolve({
          ok: true,
          batchId: batchId || undefined,
          answers: records.map((r) => ({
            askId: r.askId,
            question: r.question.question,
            answer: String(r.answer || '').trim(),
          })),
        });
      };
      const onAbort = () => {
        for (const r of records) s.asks.get(r.askId)?.('');
      };
      cancelHook = onAbort;
      if (signal) {
        if (signal.aborted) {
          for (const r of records) r.settled = true;
          s.waitingUserCount = Math.max(0, (s.waitingUserCount || 0) - records.length);
          finishBatch();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      for (const rec of records) {
        const done = (val) => {
          if (batchSettled || rec.settled) return;
          rec.settled = true;
          rec.answer = String(val || '').slice(0, 800);
          s.asks.delete(rec.askId);
          s.waitingUserCount = Math.max(0, (s.waitingUserCount || 0) - 1);
          finishBatch();
        };
        done.createdAt = askWaitStart;
        done.fromMcp = fromMcp;
        if (maxLiveMs > 0) done.liveDeadline = askWaitStart + maxLiveMs;
        s.asks.set(rec.askId, done);
      }
      if (maxLiveMs > 0) {
        timer = setTimeout(() => {
          log('[ask] live wait expired, keeping cards for batched async followup:', batchId || records[0]?.askId);
          onAbort();
        }, maxLiveMs);
      }
      if (typeof questionParams[0]?.onRegisterCancel === 'function') questionParams[0].onRegisterCancel(onAbort);
      records.forEach((rec, index) => {
        emitSession(s, {
          t: 'ask',
          ts: Date.now(),
          askId: rec.askId,
          ...(batchId ? { batchId, batchIndex: index, batchSize: records.length } : {}),
          ...rec.question,
        });
      });
      emitTo(s, { t: 'awaiting', awaitingKind: getSessionAwaitingKind(s) || 'answer' });
      notifySessionsListChanged();
    });
  }

  async function askUserInSession(s, params = {}, signal = null) {
    const r = await askUserBatchInSession(s, [params], signal);
    if (!r.ok) return r;
    return { ok: true, answer: r.answers?.[0]?.answer || '' };
  }

  function resolveCustomToolPath(cwd, rawPath) {
    const base = validCwd(cwd) ? cwd : settings.cwd;
    const p = String(rawPath || '').trim();
    if (!p) return base;
    return path.isAbsolute(p) ? path.normalize(p) : path.resolve(base, p);
  }

  async function requestCustomToolPermission(s, { toolCallId, title, kind, targetPath, diffs }) {
    if (s.mode === 'plan') {
      return { allowed: false, reason: '当前处于计划模式（只读），禁止执行写入或命令操作' };
    }
    const autoBySetting = settings.autoApproveTools !== false;
    const autoByMode = s.mode === 'auto' || (s.mode === 'accept-edits' && kind === 'edit');
    if (autoBySetting || autoByMode || !s.sse?.size) {
      return { allowed: true };
    }
    if (!s.customPerm) s.customPerm = new Map();
    const permId = crypto.randomUUID().slice(0, 12);
    const options = [
      { optionId: 'allow_once', name: '允许本次', kind: 'allow_once' },
      { optionId: 'reject', name: '拒绝', kind: 'reject' },
    ];
    return new Promise((resolve) => {
      s.waitingUserCount = (s.waitingUserCount || 0) + 1;
      const done = (res) => {
        s.waitingUserCount = Math.max(0, (s.waitingUserCount || 0) - 1);
        s.customPerm.delete(permId);
        const chosen = res?.outcome?.optionId;
        resolve({ allowed: chosen === 'allow_once' || chosen === 'allow_always', reason: '用户拒绝授权' });
      };
      s.customPerm.set(permId, done);
      emitSession(s, {
        t: 'perm',
        permId,
        title,
        toolCall: { id: toolCallId, kind, title, path: targetPath || null, diffs: diffs || null },
        options,
      });
      setTimeout(() => {
        if (s.customPerm?.has(permId)) done({ outcome: { outcome: 'cancelled' } });
      }, CFG.permTimeoutMs);
    });
  }

  const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

  function decodeHtmlEntities(str) {
    return String(str || '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => { try { return String.fromCodePoint(parseInt(n, 16)); } catch { return ''; } })
      .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(Number(n)); } catch { return ''; } });
  }

  async function httpGetText(urlStr, { timeoutMs = 15000, maxBytes = 300 * 1024, signal = null, _hops = 0 } = {}) {
    const res = await openUpstreamStream(urlStr, {
      timeoutMs,
      signal,
      headers: {
        'user-agent': WEB_UA,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.5',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    const status = Number(res.statusCode || 0);
    if (status >= 300 && status < 400 && res.headers?.location && _hops < 4) {
      try { res.resume(); } catch { /* ignore */ }
      const next = new URL(res.headers.location, urlStr).toString();
      return httpGetText(next, { timeoutMs, maxBytes, signal, _hops: _hops + 1 });
    }
    const chunks = [];
    let size = 0;
    try {
      for await (const c of res) {
        chunks.push(c);
        size += c.length;
        if (size >= maxBytes) { try { res.destroy(); } catch { /* ignore */ } break; }
      }
    } catch (e) {
      if (!size) throw e;
    }
    const buf = Buffer.concat(chunks);
    const ct = String(res.headers?.['content-type'] || '');
    const cs = /charset=([\w-]+)/i.exec(ct)?.[1]
      || /charset=["']?([\w-]+)/i.exec(buf.slice(0, 4096).toString('latin1'))?.[1]
      || 'utf-8';
    let text;
    try { text = new TextDecoder(cs).decode(buf); } catch { text = buf.toString('utf8'); }
    return { status, contentType: ct, text, finalUrl: urlStr };
  }

  function parseBingResults(html, limit) {
    const out = [];
    const blocks = String(html || '').split(/<li class="b_algo"/).slice(1);
    for (const blk of blocks) {
      const m = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(blk);
      if (!m) continue;
      const url = decodeHtmlEntities(m[1]);
      const title = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).trim();
      const sm = /<p[^>]*>([\s\S]*?)<\/p>/.exec(blk);
      const snippet = sm ? decodeHtmlEntities(sm[1].replace(/<[^>]+>/g, '')).trim() : '';
      if (title && /^https?:\/\//.test(url)) out.push({ title, url, snippet });
      if (out.length >= limit) break;
    }
    return out;
  }

  function parseDdgResults(html, limit) {
    const out = [];
    const src = String(html || '');
    const snips = [];
    const snipRe = /class="result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
    let sm;
    while ((sm = snipRe.exec(src)) && snips.length < 30) {
      snips.push(decodeHtmlEntities(sm[1].replace(/<[^>]+>/g, '')).trim());
    }
    const tagRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = tagRe.exec(src)) && out.length < limit) {
      let url = decodeHtmlEntities(m[1]);
      const uddg = /[?&]uddg=([^&]+)/.exec(url);
      if (uddg) { try { url = decodeURIComponent(uddg[1]); } catch { /* keep original */ } }
      const title = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).trim();
      if (title && /^https?:\/\//.test(url)) {
        out.push({ title, url, snippet: snips[out.length] || '' });
      }
    }
    return out;
  }

  async function runWebSearch(query, count) {
    const limit = Math.min(Math.max(Number(count) || 8, 1), 15);
    const q = encodeURIComponent(query);
    try {
      const r = await httpGetText(`https://cn.bing.com/search?q=${q}&count=${Math.min(limit + 4, 30)}`, { timeoutMs: 12000 });
      if (r.status === 200) {
        const items = parseBingResults(r.text, limit);
        if (items.length) return { backend: 'bing', items };
      }
    } catch { /* 尝试下一个后端 */ }
    const r2 = await httpGetText(`https://html.duckduckgo.com/html/?q=${q}`, { timeoutMs: 15000 });
    if (r2.status === 200) {
      const items = parseDdgResults(r2.text, limit);
      if (items.length) return { backend: 'duckduckgo', items };
    }
    return { backend: 'bing+duckduckgo', items: [] };
  }

  function htmlToReadableText(html) {
    let t = String(html || '');
    const title = decodeHtmlEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(t)?.[1] || '').trim();
    t = t
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article|table|ul|ol|pre|blockquote)>/gi, '\n')
      .replace(/<br[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ');
    t = decodeHtmlEntities(t);
    t = t.replace(/[ \t\f\v ]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return { title, text: t };
  }

  function customNotifyNudgeText(s) {
    if (s.isSubagent) return null;
    const total = Number(s.turnToolCount || 0);
    const lastNotify = Number(s._notifyAtToolCount || 0);
    const lastNudge = Number(s._nudgeAtToolCount || 0);
    if (total - lastNotify < 8) return null;
    if (total - lastNudge < 8) return null;
    s._nudgeAtToolCount = total;
    return `你已经连续执行了 ${total - lastNotify} 轮工具调用，但一直没向用户同步进展——用户从开工起就没再看到任何消息。`
      + '请立即调用 notify_user 发一条进展卡片：title 用一句话概括目前的结论或所处阶段，'
      + 'message 先两三句讲清已确认的结果和依据，再用要点列出细节和你接下来要做什么。'
      + '发完后继续当前任务，不要因此中断或提前结束回合。';
  }

  async function executeCustomTool(s, name, args, toolCallId, signal) {
    const baseCwd = validCwd(s.cwd) ? s.cwd : settings.cwd;
    try {
      if (name === 'read_file') {
        const target = resolveCustomToolPath(baseCwd, args?.path);
        const raw = await fs.promises.readFile(target, 'utf8');
        const lines = raw.split(/\r?\n/);
        const start = args?.start_line ? Math.max(1, Number(args.start_line)) : 1;
        const end = args?.end_line ? Math.min(lines.length, Number(args.end_line)) : Math.min(lines.length, start + 499);
        const slice = lines.slice(start - 1, end).map((ln, idx) => `${start + idx}: ${ln}`).join('\n');
        return {
          ok: true,
          kind: 'read',
          title: `读取 ${path.basename(target)}`,
          path: target,
          output: slice.slice(0, 60000),
        };
      }

      if (name === 'list_dir') {
        const target = resolveCustomToolPath(baseCwd, args?.path || '.');
        const entries = await fs.promises.readdir(target, { withFileTypes: true });
        const lines = entries.slice(0, 300).map((e) => `${e.isDirectory() ? '[DIR]' : '[FILE]'} ${e.name}`);
        return {
          ok: true,
          kind: 'read',
          title: `列出目录 ${path.basename(target) || target}`,
          path: target,
          output: lines.join('\n') || '(空目录)',
        };
      }

      if (name === 'search_files') {
        const target = resolveCustomToolPath(baseCwd, args?.path || '.');
        const pattern = String(args?.pattern || '').trim();
        if (!pattern) return { ok: false, kind: 'search', title: '搜索文件', path: target, output: '缺少 pattern 参数' };
        const out = await new Promise((resolve) => {
          const proc = spawn('rg', ['-n', '--max-count', '50', '--max-filesize', '1M', '--', pattern, target], {
            cwd: baseCwd,
            windowsHide: true,
          });
          let buf = '';
          let err = '';
          const timer = setTimeout(() => { try { proc.kill(); } catch {} resolve(''); }, 15000);
          proc.stdout.on('data', (c) => { if (buf.length < 48000) buf += c.toString('utf8'); });
          proc.stderr.on('data', (c) => { if (err.length < 4000) err += c.toString('utf8'); });
          proc.on('error', () => {
            clearTimeout(timer);
            resolve('__RG_MISSING__');
          });
          proc.on('close', (code) => {
            clearTimeout(timer);
            resolve(buf.trim() || (code === 1 ? '未找到匹配项' : err.trim() || '未找到匹配项'));
          });
        });
        if (out === '__RG_MISSING__') {
          const hits = [];
          const walk = (dir, depth = 0) => {
            if (depth > 4 || hits.length >= 100) return;
            let ents = [];
            try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const ent of ents) {
              if (hits.length >= 100) break;
              if (ent.name === 'node_modules' || ent.name === '.git') continue;
              const full = path.join(dir, ent.name);
              if (ent.isDirectory()) walk(full, depth + 1);
              else {
                try {
                  const st = fs.statSync(full);
                  if (st.size > 512 * 1024) continue;
                  const txt = fs.readFileSync(full, 'utf8');
                  const lns = txt.split(/\r?\n/);
                  for (let i = 0; i < lns.length; i += 1) {
                    if (lns[i].includes(pattern)) {
                      hits.push(`${full}:${i + 1}: ${lns[i].slice(0, 200)}`);
                      if (hits.length >= 100) break;
                    }
                  }
                } catch { /* ignore */ }
              }
            }
          };
          walk(target);
          return { ok: true, kind: 'search', title: `搜索 ${pattern}`, path: target, output: hits.join('\n') || '未找到匹配项' };
        }
        return { ok: true, kind: 'search', title: `搜索 ${pattern}`, path: target, output: out.slice(0, 48000) };
      }

      if (name === 'run_command') {
        const cmd = String(args?.command || '').trim();
        if (!cmd) return { ok: false, kind: 'execute', title: '执行命令', path: baseCwd, output: '缺少 command 参数' };
        const runCwd = resolveCustomToolPath(baseCwd, args?.cwd || '.');
        const perm = await requestCustomToolPermission(s, {
          toolCallId,
          title: `执行命令: ${cmd.slice(0, 80)}`,
          kind: 'execute',
          targetPath: runCwd,
        });
        if (!perm.allowed) return { ok: false, kind: 'execute', title: `执行命令`, path: runCwd, output: perm.reason };
        const res = await new Promise((resolve) => {
          const isWin = process.platform === 'win32';
          const shellExe = isWin ? 'powershell.exe' : 'sh';
          const shellArgs = isWin
            ? ['-NoProfile', '-Command', `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${cmd}`]
            : ['-c', cmd];
          const proc = spawn(shellExe, shellArgs, {
            cwd: validCwd(runCwd) ? runCwd : baseCwd,
            env: process.env,
            windowsHide: true,
          });
          let out = '';
          let err = '';
          const onAbort = () => { try { proc.kill(); } catch {} };
          if (signal) signal.addEventListener('abort', onAbort, { once: true });
          const timer = setTimeout(() => { try { proc.kill(); } catch {} resolve({ code: -1, out: out + '\n[命令超时 60s]', err }); }, 60000);
          proc.stdout.on('data', (c) => { if (out.length < 48000) out += c.toString('utf8'); });
          proc.stderr.on('data', (c) => { if (err.length < 16000) err += c.toString('utf8'); });
          proc.on('close', (code) => {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve({ code, out, err });
          });
          proc.on('error', (e) => {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve({ code: -1, out: '', err: e.message });
          });
        });
        const combined = [
          `exitCode: ${res.code}`,
          res.out.trim() ? `stdout:\n${res.out.trim()}` : '',
          res.err.trim() ? `stderr:\n${res.err.trim()}` : '',
        ].filter(Boolean).join('\n\n');
        return {
          ok: res.code === 0,
          kind: 'execute',
          title: `运行命令: ${cmd.slice(0, 60)}`,
          path: runCwd,
          output: combined.slice(0, 48000),
        };
      }

      if (name === 'write_file') {
        const target = resolveCustomToolPath(baseCwd, args?.path);
        const nextText = String(args?.content ?? '');
        let oldText = '';
        try { oldText = await fs.promises.readFile(target, 'utf8'); } catch { oldText = ''; }
        const diffs = [{ path: target, oldText, newText: nextText }];
        const perm = await requestCustomToolPermission(s, {
          toolCallId,
          title: `写入文件 ${path.basename(target)}`,
          kind: 'edit',
          targetPath: target,
          diffs,
        });
        if (!perm.allowed) return { ok: false, kind: 'edit', title: `写入 ${path.basename(target)}`, path: target, output: perm.reason };
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(target, nextText, 'utf8');
        return { ok: true, kind: 'edit', title: `写入 ${path.basename(target)}`, path: target, diffs, output: `已写入 ${target} (${nextText.length} 字符)` };
      }

      if (name === 'edit_file') {
        const target = resolveCustomToolPath(baseCwd, args?.path);
        const oldPart = String(args?.old_text ?? '');
        const newPart = String(args?.new_text ?? '');
        const curText = await fs.promises.readFile(target, 'utf8');
        if (!oldPart || !curText.includes(oldPart)) {
          return { ok: false, kind: 'edit', title: `编辑 ${path.basename(target)}`, path: target, output: '未找到完全匹配的 old_text' };
        }
        const nextText = curText.split(oldPart).join(newPart);
        const diffs = [{ path: target, oldText: curText, newText: nextText }];
        const perm = await requestCustomToolPermission(s, {
          toolCallId,
          title: `编辑文件 ${path.basename(target)}`,
          kind: 'edit',
          targetPath: target,
          diffs,
        });
        if (!perm.allowed) return { ok: false, kind: 'edit', title: `编辑 ${path.basename(target)}`, path: target, output: perm.reason };
        await fs.promises.writeFile(target, nextText, 'utf8');
        return { ok: true, kind: 'edit', title: `编辑 ${path.basename(target)}`, path: target, diffs, output: `已更新 ${target}` };
      }

      if (name === 'update_steps') {
        updateSessionSteps(s, args?.steps);
        return { ok: true, kind: 'other', title: '更新步骤进度', path: baseCwd, output: 'OK' };
      }

      if (name === 'read_session') {
        if (settings.crossSessionEnabled === false) {
          const blocked = { ok: false, error: '跨会话上下文读取功能已在设置中关闭' };
          return {
            ok: false,
            kind: 'read',
            title: '读取历史会话',
            path: baseCwd,
            output: JSON.stringify(blocked),
          };
        }
        const refId = String(args?.session_id || args?.sessionId || '').trim();
        const r = readSessionContext(refId, {
          maxTurns: args?.max_turns ?? args?.maxTurns,
          fromTurn: args?.from_turn ?? args?.fromTurn,
          query: args?.query,
        });
        return {
          ok: r.ok,
          kind: 'read',
          title: r.ok ? `读取历史会话: ${r.session.title}` : '读取历史会话',
          path: r.ok ? (r.session.cwd || baseCwd) : baseCwd,
          output: JSON.stringify(r),
        };
      }

      if (name === 'subagent_run') {
        if (s.isSubagent) {
          return { ok: false, kind: 'other', title: '派发子代理', path: baseCwd, output: 'Nested subagents are disabled inside a subagent.' };
        }
        const desc = String(args?.description || '子代理任务').trim() || '子代理任务';
        const { sub, promise } = spawnSubagent(s, {
          description: desc,
          prompt: String(args?.prompt || ''),
          agentType: args?.agent_type || args?.agentType || 'explore',
          model: args?.model || undefined,
          thought: args?.thinking || args?.thought || undefined,
          runInBackground: Boolean(args?.run_in_background ?? args?.runInBackground),
        });
        if (sub.background) {
          return {
            ok: true,
            kind: 'other',
            title: `后台子代理: ${sub.description}`,
            path: baseCwd,
            output: JSON.stringify({
              ok: true,
              agentId: sub.id,
              status: sub.status,
              model: sub.model,
              background: true,
              message: `后台子代理 #${String(sub.seq).padStart(2, '0')}「${sub.description}」已启动，可使用 subagent_status 查询或等待结果。`,
            }),
          };
        }
        await promise;
        return {
          ok: sub.status === 'completed',
          kind: 'other',
          title: `子代理: ${sub.description}`,
          path: baseCwd,
          output: JSON.stringify({
            ok: sub.status === 'completed',
            agentId: sub.id,
            status: sub.status,
            model: sub.model,
            resultText: sub.resultText || '',
            error: sub.error || null,
          }),
        };
      }

      if (name === 'subagent_resume') {
        if (s.isSubagent) return { ok: false, kind: 'other', title: '续聊子代理', path: baseCwd, output: 'Nested subagents are disabled inside a subagent.' };
        const aid = String(args?.agent_id || args?.agentId || '').trim();
        let sub;
        let promise;
        try {
          ({ sub, promise } = resumeSubagent(s, aid, {
            description: args?.description,
            prompt: String(args?.prompt || ''),
            runInBackground: Boolean(args?.run_in_background ?? args?.runInBackground),
          }));
        } catch (e) {
          return { ok: false, kind: 'other', title: '续聊子代理', path: baseCwd, output: JSON.stringify({ ok: false, agentId: aid, error: e.message }) };
        }
        if (sub.background) {
          return { ok: true, kind: 'other', title: `续聊子代理: ${sub.description}`, path: baseCwd, output: JSON.stringify({ ok: true, agentId: sub.id, status: sub.status, turnCount: sub.turnCount, background: true }) };
        }
        await promise;
        return {
          ok: sub.status === 'completed', kind: 'other', title: `续聊子代理: ${sub.description}`, path: baseCwd,
          output: JSON.stringify({ ok: sub.status === 'completed', agentId: sub.id, status: sub.status, model: sub.model, turnCount: sub.turnCount, resumable: Boolean(sub.resumable), resultText: sub.resultText || '', error: sub.error || null }),
        };
      }

      if (name === 'subagent_close') {
        const aid = String(args?.agent_id || args?.agentId || '').trim();
        const closed = await closeSubagent(s, aid, '主代理请求释放');
        return { ok: closed, kind: 'other', title: '释放子代理', path: baseCwd, output: JSON.stringify({ ok: closed, agentId: aid, error: closed ? null : '未找到指定子代理' }) };
      }

      if (name === 'subagent_status') {
        const aid = String(args?.agent_id || args?.agentId || '').trim();
        const sub = s.subagents?.get(aid);
        if (!sub) return { ok: false, kind: 'other', title: '查询子代理状态', path: baseCwd, output: JSON.stringify({ ok: false, error: '未找到指定子代理' }) };
        if (args?.wait && sub.status === 'running') {
          await waitSubagent(sub, Number(args?.timeout_ms || args?.timeoutMs || 300000));
        }
        return {
          ok: true,
          kind: 'other',
          title: `子代理状态: ${sub.description}`,
          path: baseCwd,
          output: JSON.stringify({ ok: true, subagent: publicSubagentSummary(sub) }),
        };
      }

      if (name === 'subagent_stop') {
        const aid = String(args?.agent_id || args?.agentId || '').trim();
        const stopped = stopSubagent(s, aid, '主代理请求停止');
        return {
          ok: stopped,
          kind: 'other',
          title: '停止子代理',
          path: baseCwd,
          output: JSON.stringify({ ok: stopped, agentId: aid }),
        };
      }

      if (name === 'ask_user') {
        const isBatch = Array.isArray(args?.questions) && args.questions.length > 0;
        const questionList = isBatch ? args.questions : [{
          question: args?.question || '',
          header: args?.header || '需要确认',
          body: args?.body,
          multiSelect: Boolean(args?.multi_select ?? args?.multiSelect),
          options: Array.isArray(args?.options) ? args.options : [],
        }];
        const r = await askUserBatchInSession(s, questionList, signal);
        if (!r.ok) {
          return { ok: false, kind: 'other', title: '向用户提问', path: baseCwd, output: `提问卡片发送失败：${r.error || '未知错误'}` };
        }
        const output = isBatch
          ? r.answers.map((a) => `${a.question || '问题'}: ${a.answer || '用户没有回答'}`).join('\n')
          : (r.answers?.[0]?.answer || '用户没有回答');
        return { ok: true, kind: 'other', title: '向用户提问', path: baseCwd, output };
      }

      if (name === 'web_search') {
        const q = String(args?.query || args?.q || '').trim();
        if (!q) return { ok: false, kind: 'search', title: '联网搜索', path: baseCwd, output: '缺少 query 参数' };
        try {
          const r = await runWebSearch(q, args?.count);
          if (!r.items.length) {
            return { ok: true, kind: 'search', title: `搜索 ${q}`, path: baseCwd, output: `未找到与「${q}」相关的结果（后端：${r.backend}）。可换关键词或稍后再试。` };
          }
          const lines = r.items.map((it, i) => `${i + 1}. ${it.title}\n   ${it.url}\n   ${it.snippet || '(无摘要)'}`);
          return {
            ok: true,
            kind: 'search',
            title: `搜索 ${q}`,
            path: baseCwd,
            output: `搜索「${q}」的前 ${r.items.length} 条结果（后端：${r.backend}）：\n\n${lines.join('\n\n')}\n\n需要阅读全文时用 fetch_url 抓取对应 URL。`,
          };
        } catch (e) {
          return { ok: false, kind: 'search', title: `搜索 ${q}`, path: baseCwd, output: `联网搜索失败：${e.message}` };
        }
      }

      if (name === 'fetch_url') {
        const url = String(args?.url || '').trim();
        if (!/^https?:\/\//i.test(url)) {
          return { ok: false, kind: 'fetch', title: '抓取网页', path: baseCwd, output: 'url 必须是 http(s) 绝对地址' };
        }
        try {
          const r = await httpGetText(url, { timeoutMs: 20000, maxBytes: 400 * 1024, signal });
          if (r.status >= 400 || r.status === 0) {
            return { ok: false, kind: 'fetch', title: `抓取 ${url}`, path: url, output: `HTTP ${r.status || '无响应'}：页面无法访问` };
          }
          if (!/html|text|json|xml|javascript/i.test(r.contentType || 'text/html')) {
            return { ok: false, kind: 'fetch', title: `抓取 ${url}`, path: url, output: `不支持的内容类型：${r.contentType}（仅支持网页文本）` };
          }
          const { title, text } = htmlToReadableText(r.text);
          const body = text.length > 8000 ? `${text.slice(0, 8000)}\n…[已截断，原文约 ${text.length} 字符]` : text;
          return {
            ok: true,
            kind: 'fetch',
            title: title ? `抓取 ${title.slice(0, 40)}` : `抓取 ${url}`,
            path: url,
            output: `${title ? `标题：${title}\n` : ''}URL：${r.finalUrl || url}\n\n${body || '(页面无文本内容)'}`,
          };
        } catch (e) {
          return { ok: false, kind: 'fetch', title: `抓取 ${url}`, path: url, output: `抓取失败：${e.message}` };
        }
      }

      if (name === 'notify_user') {
        const title = String(args?.title || '').trim().replace(/[\r\n]+/g, ' ').slice(0, 120);
        const message = String(args?.message || '').trim().slice(0, 4000);
        if (!title || !message) {
          return { ok: false, kind: 'other', title: '进展汇报', path: baseCwd, output: 'title/message 不能为空' };
        }
        s._notifyAtToolCount = Number(s.turnToolCount || 0);
        emitSession(s, {
          t: 'notify',
          ts: Date.now(),
          notifyId: crypto.randomUUID().slice(0, 12),
          title,
          message,
        });
        return { ok: true, kind: 'other', title: '进展汇报', path: baseCwd, output: 'Update shown to the user.' };
      }

      if (name === 'exit_plan_mode') {
        if (s.isSubagent) return { ok: false, kind: 'other', title: '提交计划审批', path: baseCwd, output: 'Subagents cannot submit plan approvals.' };
        const r = await submitPlanApprovalInSession(s, {
          title: String(args?.title || '').trim(),
          plan: String(args?.plan || args?.summary || '').trim(),
          wait: true,
        }, signal);
        if (!r?.ok) {
          return { ok: false, kind: 'other', title: '提交计划审批', path: baseCwd, output: `计划审批提交失败：${r?.error || '未知错误'}` };
        }
        const dec = String(r.decision || '');
        if (dec === 'approve') {
          return { ok: true, kind: 'other', title: '提交计划审批', path: baseCwd, output: `用户已批准计划并退出计划模式（当前模式：${r.targetMode || s.mode || 'default'}），请立即按方案开始实施并验证。${r.feedback ? `\n补充说明：${r.feedback}` : ''}` };
        }
        if (dec === 'revise') {
          return { ok: true, kind: 'other', title: '提交计划审批', path: baseCwd, output: `用户要求修改计划，请保持在计划模式下调整方案后重新提交确认。修改意见：${r.feedback || '请进一步细化方案'}` };
        }
        if (dec === 'cancel') {
          return { ok: true, kind: 'other', title: '提交计划审批', path: baseCwd, output: '用户暂不执行该计划，请等待用户下一步指示。' };
        }
        return { ok: true, kind: 'other', title: '提交计划审批', path: baseCwd, output: '计划审批卡片已展示给用户，请停止当前操作等待用户点击批准或修改意见。' };
      }

      if (name === 'swarm') {
        if (s.isSubagent) return { ok: false, kind: 'other', title: '蜂群协作', path: baseCwd, output: 'Nested swarm actions are disabled inside a subagent.' };
        const act = String(args?.action || '').toLowerCase();
        if (act === 'title') {
          ensureSessionSwarm(s, '', String(args?.title || '蜂群协作'));
          emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
          return { ok: true, kind: 'other', title: `蜂群命名: ${args?.title || '蜂群协作'}`, path: baseCwd, output: JSON.stringify({ ok: true, swarm: publicSwarm(s) }) };
        }
        if (act === 'add') {
          const sw = ensureSessionSwarm(s, args?.brief || '');
          const baseName = String(args?.name || 'worker').trim() || 'worker';
          const rawBrief = String(args?.brief || '').trim();
          const shards = Array.isArray(args?.tasks) && args.tasks.length
            ? args.tasks.map((t, i) => ({ name: `${baseName}-${i + 1}`, brief: `${rawBrief}\n[分片目标] ${t}`.trim() }))
            : (Number(args?.n) > 1
              ? Array.from({ length: Math.min(8, Number(args.n)) }, (_, i) => ({ name: `${baseName}-${i + 1}`, brief: rawBrief }))
              : [{ name: baseName, brief: rawBrief }]);
          const spawned = [];
          for (const sh of shards) {
            const { sub } = spawnSubagent(s, {
              description: `@${sh.name}`,
              prompt: sh.brief || `完成成员 @${sh.name} 的协作任务`,
              agentType: 'coder',
              model: args?.model || undefined,
              runInBackground: true,
            });
            sub.source = 'swarm';
            if (!sw.memberIds.includes(sub.id)) sw.memberIds.push(sub.id);
            spawned.push({ name: sh.name, agentId: sub.id, model: sub.model, status: sub.status });
          }
          emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
          return { ok: true, kind: 'other', title: `蜂群派发 ${spawned.length} 个成员`, path: baseCwd, output: JSON.stringify({ ok: true, spawned, hint: '已后台并行启动，可用 swarm(action="status") 或 subagent_status(wait=true) 跟进结果。' }) };
        }
        if (act === 'post') {
          const msg = String(args?.message || args?.text || '').trim();
          if (!msg) return { ok: false, kind: 'other', title: '蜂群留言', path: baseCwd, output: 'message 不能为空' };
          appendSwarmPost(s, { from: args?.from || '协调者', to: args?.to || '', text: msg, kind: 'message' });
          emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
          return { ok: true, kind: 'other', title: '蜂群留言', path: baseCwd, output: JSON.stringify({ ok: true }) };
        }
        if (act === 'status') {
          const sw = publicSwarm(s) || { title: '蜂群协作', members: [], posts: [] };
          const members = [...(s.subagents?.values() || [])].map((sub) => publicSubagentSummary(sub));
          return { ok: true, kind: 'other', title: '查询蜂群状态', path: baseCwd, output: JSON.stringify({ ok: true, title: sw.title, goal: sw.goal, members, recentPosts: (sw.posts || []).slice(-12) }) };
        }
        if (act === 'kill') {
          const rawName = String(args?.name || '').trim().replace(/^@/, '');
          const targetSub = [...(s.subagents?.values() || [])].find((x) => x.id === rawName || String(x.description || '').replace(/^@/, '') === rawName);
          const stopped = targetSub ? stopSubagent(s, targetSub.id, '蜂群协调者关闭成员') : false;
          if (stopped) {
            appendSwarmPost(s, { from: '协调者', to: targetSub.description, text: `已关闭成员 ${targetSub.description}`, kind: 'system' });
            emitSession(s, { t: 'swarm', swarm: publicSwarm(s), ts: Date.now() });
          }
          return { ok: stopped, kind: 'other', title: '关闭蜂群成员', path: baseCwd, output: JSON.stringify({ ok: stopped, name: rawName }) };
        }
        return { ok: false, kind: 'other', title: '蜂群协作', path: baseCwd, output: `不支持的 action: ${act}` };
      }

      return { ok: false, kind: 'other', title: name, path: baseCwd, output: `未知工具: ${name}` };
    } catch (e) {
      return { ok: false, kind: 'other', title: name, path: baseCwd, output: `工具执行失败: ${e.message}` };
    }
  }

  function estimateCustomMsgTokens(proto, msgs) {
    let chars = 0;
    for (const m of (msgs || [])) {
      if (!m) continue;
      if (typeof m.content === 'string') {
        chars += m.content.length;
      } else if (Array.isArray(m.content)) {
        for (const blk of m.content) {
          if (!blk) continue;
          if (typeof blk.text === 'string') chars += blk.text.length;
          else if (typeof blk.thinking === 'string') chars += blk.thinking.length;
          else if (typeof blk.content === 'string') chars += blk.content.length;
          else if (blk.input) {
            try { chars += JSON.stringify(blk.input).length; } catch { /* ignore */ }
          }
        }
      }
      if (typeof m.reasoning_content === 'string') chars += m.reasoning_content.length;
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          chars += String(tc?.function?.name || '').length + String(tc?.function?.arguments || '').length;
        }
      }
    }
    return Math.max(1, Math.round(chars / 3));
  }

  function compactCustomLoopContext(proto, msgs, modelId, keepTail = 10) {
    if (!Array.isArray(msgs) || msgs.length <= keepTail + 2) return false;
    const modelCap = resolveModelMaxContext(modelId);
    const softLimit = Math.round(modelCap * 0.78);
    const hardLimit = Math.round(modelCap * 0.88);
    let changed = false;

    const cutoff = Math.max(1, msgs.length - keepTail);
    if (estimateCustomMsgTokens(proto, msgs) > softLimit) {
      for (let i = 1; i < cutoff; i += 1) {
        const m = msgs[i];
        if (!m) continue;
        if (proto === 'openai' && m.role === 'tool' && typeof m.content === 'string' && m.content.length > 600) {
          m.content = m.content.slice(0, 450) + `\n…[早期工具输出已自动精简，原长 ${m.content.length} 字符]`;
          changed = true;
        } else if (proto === 'openai' && m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b?.type === 'image_url')) {
          m.content = m.content.map((b) => (b?.type === 'image_url' ? { type: 'text', text: '[早期桌面截图已自动省略]' } : b));
          changed = true;
        } else if (proto === 'anthropic' && m.role === 'user' && Array.isArray(m.content)) {
          for (const blk of m.content) {
            if (blk?.type === 'tool_result' && typeof blk.content === 'string' && blk.content.length > 600) {
              blk.content = blk.content.slice(0, 450) + `\n…[早期工具输出已自动精简，原长 ${blk.content.length} 字符]`;
              changed = true;
            } else if (blk?.type === 'tool_result' && Array.isArray(blk.content) && blk.content.some((x) => x?.type === 'image')) {
              blk.content = blk.content.map((x) => (x?.type === 'image' ? { type: 'text', text: '[早期桌面截图已自动省略]' } : x));
              changed = true;
            }
          }
        }
      }
    }

    if (estimateCustomMsgTokens(proto, msgs) > hardLimit) {
      const firstUserIdx = msgs.findIndex((m) => m?.role === 'user');
      const preserveHead = firstUserIdx >= 0 ? Math.min(firstUserIdx + 1, 3) : 2;
      while (msgs.length > preserveHead + keepTail && estimateCustomMsgTokens(proto, msgs) > hardLimit) {
        const idx = preserveHead;
        const cur = msgs[idx];
        if (!cur) { msgs.splice(idx, 1); changed = true; continue; }
        if (proto === 'openai' && cur.role === 'assistant' && Array.isArray(cur.tool_calls) && cur.tool_calls.length) {
          let end = idx + 1;
          while (end < msgs.length - keepTail && msgs[end]?.role === 'tool') end += 1;
          msgs.splice(idx, end - idx);
          changed = true;
        } else if (proto === 'anthropic' && cur.role === 'assistant' && Array.isArray(cur.content) && cur.content.some((b) => b?.type === 'tool_use')) {
          const hasNextRes = idx + 1 < msgs.length - keepTail && msgs[idx + 1]?.role === 'user';
          msgs.splice(idx, hasNextRes ? 2 : 1);
          changed = true;
        } else {
          msgs.splice(idx, 1);
          changed = true;
        }
      }
    }
    return changed;
  }

  function isTransientCustomStatus(code) {
    return [408, 429, 500, 502, 503, 504, 520, 521, 522, 524, 529].includes(Number(code));
  }

  function throwIfCustomAborted(signal) {
    if (!signal?.aborted) return;
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }

  /**
   * Normalize streaming usage objects from OpenAI, Anthropic, and Google GenAI
   * into uncached input, cache read, cache write, and output token buckets.
   */
  function parseCustomStepUsage(u, prev, proto) {
    if (!u || typeof u !== 'object') return prev || null;
    const prevIn = prev?.inputTokens || 0;
    const prevCr = prev?.cachedReadTokens || 0;
    const prevCw = prev?.cachedWriteTokens || 0;
    const prevOut = prev?.outputTokens || 0;

    const hasAnthropicCache = u.cache_read_input_tokens != null || u.cache_creation_input_tokens != null;
    const hasExplicitCr = hasAnthropicCache
      || u.prompt_tokens_details?.cached_tokens != null
      || u.input_tokens_details?.cached_tokens != null
      || u.cached_tokens != null
      || u.prompt_cache_hit_tokens != null
      || u.cachedContentTokenCount != null;
    const hasExplicitCw = u.cache_creation_input_tokens != null
      || u.prompt_tokens_details?.cache_creation_tokens != null
      || u.input_tokens_details?.cache_creation_tokens != null;

    const nextCr = hasExplicitCr
      ? Math.max(0, Number(
        u.cache_read_input_tokens
        ?? u.prompt_tokens_details?.cached_tokens
        ?? u.input_tokens_details?.cached_tokens
        ?? u.cached_tokens
        ?? u.prompt_cache_hit_tokens
        ?? u.cachedContentTokenCount
        ?? 0,
      ))
      : prevCr;
    const nextCw = hasExplicitCw
      ? Math.max(0, Number(
        u.cache_creation_input_tokens
        ?? u.prompt_tokens_details?.cache_creation_tokens
        ?? u.input_tokens_details?.cache_creation_tokens
        ?? 0,
      ))
      : prevCw;

    const hasExplicitIn = u.prompt_tokens != null || u.input_tokens != null || u.promptTokenCount != null || hasAnthropicCache;
    let nextIn = prevIn;
    if (hasExplicitIn) {
      if (hasAnthropicCache || (proto === 'anthropic' && u.input_tokens != null)) {
        // Anthropic `input_tokens` already excludes cache_read and cache_creation tokens.
        nextIn = Math.max(0, Number(u.input_tokens ?? u.prompt_tokens ?? 0));
      } else {
        // OpenAI / Moonshot / DeepSeek / Google report total prompt tokens including cached tokens.
        const totalPrompt = Math.max(0, Number(u.prompt_tokens ?? u.input_tokens ?? u.promptTokenCount ?? 0));
        nextIn = Math.max(0, totalPrompt - nextCr - nextCw);
      }
    }
    const hasExplicitOut = u.completion_tokens != null || u.output_tokens != null
      || u.candidatesTokenCount != null || u.thoughtsTokenCount != null;
    const nextOut = hasExplicitOut
      ? Math.max(0, Number(u.completion_tokens ?? u.output_tokens ?? u.candidatesTokenCount ?? 0)
        + Number(u.thoughtsTokenCount ?? 0))
      : prevOut;

    return {
      inputTokens: nextIn,
      cachedReadTokens: nextCr,
      cachedWriteTokens: nextCw,
      outputTokens: nextOut,
    };
  }

  function mergeUsageTotals(a, b) {
    if (!a && !b) return null;
    return {
      inputTokens: Number(a?.inputTokens || 0) + Number(b?.inputTokens || 0),
      cachedReadTokens: Number(a?.cachedReadTokens || 0) + Number(b?.cachedReadTokens || 0),
      cachedWriteTokens: Number(a?.cachedWriteTokens || 0) + Number(b?.cachedWriteTokens || 0),
      outputTokens: Number(a?.outputTokens || 0) + Number(b?.outputTokens || 0),
    };
  }

  function isTransientCustomError(err) {
    if (!err || err.name === 'AbortError') return false;
    const hay = `${err.code || ''} ${err.name || ''} ${err.message || ''}`;
    return /ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|TimeoutError|Premature close|socket hang up|network|TLS|aborted/i.test(hay);
  }

  async function runCustomPrompt(s, custom, text, images, abortCtrl) {
    const isSideChat = Boolean(s.isSideChat);
    const p = custom.provider;
    const proto = p.type || 'openai';
    const baseUrl = String(p.baseUrl || '').replace(/\/+$/, '');
    const apiKey = String(p.apiKey || '').trim();
    const baseMsgs = buildOpenAiMessages(s, text, images, !isSideChat && proto === 'openai');

    const metaEfforts = custom.modelMeta && Array.isArray(custom.modelMeta.supportEfforts)
      ? sanitizeEfforts(custom.modelMeta.supportEfforts)
      : inferModelEfforts(custom.model, proto, p.name).supportEfforts;
    const effort = s.thought || custom.modelMeta?.defaultEffort || settings.defaultThinking || null;
    const activeEffort = effort && effort !== 'off' && metaEfforts.length ? effort : null;
    const isOffExplicit = effort === 'off' && metaEfforts.length > 0;
    const budgetMap = { low: 2048, medium: 6000, high: 12000, xhigh: 24000, max: 32000 };
    const budget = activeEffort && budgetMap[activeEffort] ? budgetMap[activeEffort] : 0;
    // 真正发给上游的档位：DeepSeek 的 xhigh 等价于 max（历史配置兜底），其余原样透传
    const isDeepSeekTarget = /deepseek/i.test(String(p.baseUrl || '') + ' ' + String(custom.model || ''));
    const toUpstreamEffort = (lv) => {
      if (!lv) return '';
      if (isDeepSeekTarget && lv === 'xhigh') return 'max';
      return lv;
    };
    let effortLadder = isDeepSeekTarget
      ? ['max', 'high', 'medium', 'low']
      : ['max', 'xhigh', 'high', 'medium', 'low'];
    let effortSent = toUpstreamEffort(activeEffort);
    const capKey = `${proto}|${baseUrl}|${custom.model}`;
    const cachedCap = providerCapCache.get(capKey) || null;
    if (cachedCap && effortSent && cachedCap.blockedEfforts?.has(effortSent)) {
      const curIdx = effortLadder.indexOf(effortSent);
      const nextEffort = effortLadder.slice((curIdx >= 0 ? curIdx : 0) + 1).find((lv) => !cachedCap.blockedEfforts.has(lv));
      effortSent = nextEffort || '';
    }

    const workDir = validCwd(s.cwd) ? s.cwd : settings.cwd;
    const enabledSkills = isSideChat ? [] : scanSkills(workDir).filter((sk) => sk.enabled !== false);
    const skillsHint = enabledSkills.length
      ? `\nEnabled skills (read their SKILL.md via read_file when relevant):\n${enabledSkills.map((sk) => `- ${sk.name}: ${sk.description || sk.name} (${sk.path})`).join('\n')}`
      : '';
    const notifyHint = (s.isSubagent || isSideChat)
      ? ''
      : '\n[Progress updates] You can call notify_user to post a mid-task progress card to the user without ending your turn. Use it when you start a multi-step task (brief approach), when you locate a key problem or reach a phase conclusion (report briefly while continuing to work), before long-running waits, and when blocked (blocker + next step). title: one-line plain-text headline; message: 2-4 sentences of evidence plus a few bullet points, self-contained, in the user\'s language. Never use it to ask questions or as the final answer.';
    const baseTools = isSideChat
      ? []
      : (s.isSubagent ? CUSTOM_AGENT_TOOLS : [...CUSTOM_AGENT_TOOLS, ...CUSTOM_PARENT_TOOLS]);
    const activeCustomTools = settings.crossSessionEnabled === false
      ? baseTools.filter((t) => t.name !== 'read_session')
      : baseTools;
    const toolDesc = activeCustomTools.map((t) => t.name).join(', ');
    const buildSysMsg = () => {
      if (isSideChat) {
        return `You are a fast, concise read-only side-chat assistant inside Freedom Antigravity (workspace: ${workDir}). Answer directly based on the provided main session context, attachments, and conversation history. Keep replies clear and focused; never fabricate tool calls or claim to modify files.`;
      }
      const planModeHint = (!s.isSubagent && s.mode === 'plan')
        ? '\n[Plan Mode Active] You are currently in read-only Plan Mode. Do NOT modify files or execute write/state-changing commands. Thoroughly inspect the workspace read-only, produce a concrete implementation plan, and call exit_plan_mode to submit your plan for user approval (or revision).'
        : '';
      const swarmModeHint = (!s.isSubagent && s.swarm?.active)
        ? '\n[Swarm Mode Active] Multi-agent Swarm Mode is enabled. Use swarm (action="title", "add", "post", "status", "kill") and/or subagent_run to split parallel tasks across members, share updates on the Swarm Board, wait for completion, and synthesize the final verified result.'
        : '';
      return `You are a coding assistant running inside Freedom Antigravity. Current workspace: ${workDir}. OS: ${process.platform}. You have local tools (${toolDesc}) to inspect environment variables, git repos, files, execute commands${s.isSubagent ? '' : ', spawn cross-provider subagents (subagent_run/subagent_resume/subagent_status/subagent_stop/subagent_close), coordinate parallel swarm workers (swarm), ask the user interactive questions (ask_user), submit plans for approval (exit_plan_mode), and post mid-task progress update cards (notify_user)'}. Use them directly whenever relevant. Always call tools through the API tool_calls/tool_use mechanism. Never write pseudo tool syntax such as "[工具: ...]" in assistant text.${planModeHint}${swarmModeHint}${skillsHint}${notifyHint}`;
    };
    let sysMsg = buildSysMsg();
    const openAiMsgs = [{ role: 'system', content: sysMsg }, ...baseMsgs];
    const anthropicMsgs = baseMsgs.map((m) => {
      const role = m.role === 'assistant' ? 'assistant' : 'user';
      if (typeof m.content === 'string') return { role, content: m.content };
      if (Array.isArray(m.content)) {
        const blocks = [];
        for (const b of m.content) {
          if (b?.type === 'text') blocks.push({ type: 'text', text: String(b.text || '') });
          else if (b?.type === 'image_url' && b.image_url?.url) {
            const mm = String(b.image_url.url).match(/^data:([^;]+);base64,(.+)$/i);
            if (mm) {
              blocks.push({ type: 'image', source: { type: 'base64', media_type: mm[1], data: mm[2] } });
            }
          }
        }
        return { role, content: blocks.length ? blocks : text };
      }
      return { role, content: text };
    });

    let totalUsage = null;
    let activeStepUsage = null;
    let lastStepContextTokens = 0;
    let toolsEnabled = !isSideChat && (proto === 'openai' || proto === 'anthropic') && !cachedCap?.toolsUnsupported;
    let omitThinkParams = Boolean(cachedCap?.omitThinkParams || (activeEffort && !effortSent));
    let omitStreamOptions = Boolean(cachedCap?.omitStreamOptions);
    let lengthContCount = 0;
    let pseudoToolRepairCount = 0;
    // There is no hard tool-step ceiling. Long tasks keep the same model/tool context
    // until the model finishes or the user explicitly stops them; 80/120 is only a
    // progress checkpoint, never an artificial end-of-turn.
    const toolProgressBatch = s.isSubagent ? 80 : 120;

    try {
    for (let loopIdx = 0; ; loopIdx += 1) {
      activeStepUsage = null;
      if (loopIdx > 0) {
        sysMsg = buildSysMsg();
        if (openAiMsgs[0]?.role === 'system') openAiMsgs[0].content = sysMsg;
      }
      if (loopIdx > 0 && loopIdx % toolProgressBatch === 0) {
        log('[custom:long-task]', s.id, `toolSteps=${loopIdx}`, 'auto-continuing');
        emitTo(s, {
          t: 'phase',
          phase: 'waiting',
          detail: `已连续执行 ${loopIdx} 步，正在自动继续…`,
          ts: Date.now(),
        });
      }
      if (abortCtrl.signal.aborted) {
        const e = new Error('Aborted');
        e.name = 'AbortError';
        throw e;
      }

      const activeMsgs = proto === 'anthropic' ? anthropicMsgs : (proto === 'openai' ? openAiMsgs : null);
      if (activeMsgs && (lastStepContextTokens > resolveModelMaxContext(s.model) * 0.80 || loopIdx >= 4)) {
        if (compactCustomLoopContext(proto, activeMsgs, s.model, 10)) {
          log('[custom:compact]', s.id, `loop=${loopIdx}`, `estTok=${estimateCustomMsgTokens(proto, activeMsgs)}`);
        }
      }

      const extraProvHeaders = buildExtraProviderHeaders(baseUrl, s.id);
      const buildStepRequest = () => {
        let url;
        let headers;
        let payload;
        if (proto === 'anthropic') {
          const cleanBase = baseUrl.replace(/\/v1$/, '');
          url = `${cleanBase}/v1/messages`;
          headers = {
            'content-type': 'application/json',
            'anthropic-version': '2023-06-01',
            ...extraProvHeaders,
            ...(apiKey ? { 'x-api-key': apiKey } : {}),
          };
          payload = {
            model: custom.model,
            system: sysMsg,
            max_tokens: budget ? Math.max(8192, budget + 4096) : 8192,
            stream: true,
            ...(!omitThinkParams
              ? (isOffExplicit
                ? { thinking: { type: 'disabled' } }
                : (budget ? { thinking: { type: 'enabled', budget_tokens: budget } } : {}))
              : {}),
            ...(toolsEnabled
              ? {
                  tools: activeCustomTools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    input_schema: t.parameters,
                  })),
                }
              : {}),
            messages: anthropicMsgs,
          };
        } else if (proto === 'google-genai') {
          const verBase = endsWithVersionSegment(baseUrl) ? baseUrl : `${baseUrl}/v1beta`;
          url = `${verBase}/models/${encodeURIComponent(custom.model)}:streamGenerateContent?alt=sse`;
          headers = {
            'content-type': 'application/json',
            ...extraProvHeaders,
            ...(apiKey ? { 'x-goog-api-key': apiKey } : {}),
          };
          const isGeminiThinkModel = /2\.5|3\.|thinking|pro/i.test(custom.model);
          payload = {
            contents: baseMsgs.map((m) => ({
              role: m.role === 'assistant' ? 'model' : 'user',
              parts: [{ text: typeof m.content === 'string' ? m.content : text }],
            })),
            ...(!omitThinkParams
              ? (isOffExplicit
                ? { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } }
                : ((isGeminiThinkModel || budget)
                  ? { generationConfig: { thinkingConfig: { includeThoughts: true, ...(budget ? { thinkingBudget: budget } : {}) } } }
                  : {}))
              : {}),
          };
        } else if (proto === 'openai_responses') {
          const cleanBase = endsWithVersionSegment(baseUrl) ? baseUrl : `${baseUrl}/v1`;
          url = `${cleanBase}/responses`;
          headers = {
            'content-type': 'application/json',
            ...extraProvHeaders,
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          };
          const resEff = (effortSent === 'xhigh' || effortSent === 'max') ? 'high' : effortSent;
          payload = {
            model: custom.model,
            input: baseMsgs.map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content : text })),
            stream: true,
            ...(!omitThinkParams && resEff ? { reasoning: { effort: resEff } } : {}),
          };
        } else {
          const chatBase = baseUrl;
          url = `${chatBase}/chat/completions`;
          headers = {
            'content-type': 'application/json',
            ...extraProvHeaders,
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          };
          const isDeepSeek = /deepseek/i.test(baseUrl + ' ' + custom.model);
          const isKimi = /kimi|moonshot/i.test(baseUrl + ' ' + custom.model);
          const thinkExtra = {};
          if (!omitThinkParams) {
            if (isDeepSeek) {
              if (isOffExplicit && !/reasoner|\br1\b/i.test(custom.model)) {
                thinkExtra.thinking = { type: 'disabled' };
              } else if (activeEffort) {
                if (!/reasoner|\br1\b/i.test(custom.model)) thinkExtra.thinking = { type: 'enabled' };
                if (/v4|reasoner|v3\.2|thinking/i.test(custom.model)) {
                  // 原样透传用户选的档位（max 就是 max），不再把 xhigh 折成 high
                  thinkExtra.reasoning_effort = effortSent;
                }
              }
            } else if (isKimi) {
              const cannotDisableKimi = /kimi-k3|k3\.?1|\bk31\b|kimi-k2-thinking/i.test(custom.model);
              if (isOffExplicit && !cannotDisableKimi) thinkExtra.thinking = { type: 'disabled' };
              else if (activeEffort) {
                thinkExtra.reasoning_effort = effortSent === 'xhigh' ? 'max' : effortSent;
              }
            } else if (activeEffort) {
              // 通用 OpenAI 兼容网关多数不认 max/xhigh，最高只给 high
              thinkExtra.reasoning_effort = (effortSent === 'xhigh' || effortSent === 'max') ? 'high' : effortSent;
            }
          }
          payload = {
            model: custom.model,
            messages: openAiMsgs,
            stream: true,
            ...(!omitStreamOptions ? { stream_options: { include_usage: true } } : {}),
            ...(toolsEnabled
              ? {
                  tools: activeCustomTools.map((t) => ({
                    type: 'function',
                    function: { name: t.name, description: t.description, parameters: t.parameters },
                  })),
                  tool_choice: 'auto',
                }
              : {}),
            ...thinkExtra,
          };
        }
        return { url, headers, payload };
      };

      // Immediate zero-delay OpenAI content streaming (no trailing character holdback)
      let inInlineThink = false;
      let stepText = '';
      let stepReasoning = '';
      let stepFirstPerf = 0;
      let finishReason = '';
      let stepSentPerf = 0;
      let stepTtfbMs = null;
      const oaToolCalls = new Map();
      const antBlocks = new Map();
      let stepUsage = null;
      let compactedForOverflow = false;

      const markStepOut = (kind) => {
        const now = performance.now();
        if (!stepFirstPerf) stepFirstPerf = now;
        markModelOutput(s, kind);
        if (kind === 'thought') emitLivePhase(s, 'thinking', '思考中');
        else if (kind === 'chunk') emitLivePhase(s, 'generating', '回复生成中');
        else if (kind === 'tool') emitLivePhase(s, 'tool', '准备调用工具中');
      };
      const pushOpenAiContent = (rawText) => {
        let rest = String(rawText || '');
        while (rest.length) {
          if (!inInlineThink) {
            const openIdx = rest.indexOf('<think>');
            if (openIdx >= 0) {
              const pre = rest.slice(0, openIdx);
              if (pre) { stepText += pre; markStepOut('chunk'); emitSession(s, { t: 'chunk', text: pre }); }
              rest = rest.slice(openIdx + 7);
              inInlineThink = true;
              continue;
            }
            stepText += rest;
            markStepOut('chunk');
            emitSession(s, { t: 'chunk', text: rest });
            rest = '';
          } else {
            const closeIdx = rest.indexOf('</think>');
            if (closeIdx >= 0) {
              const th = rest.slice(0, closeIdx);
              if (th) { stepReasoning += th; markStepOut('thought'); emitSession(s, { t: 'thought', text: th }); }
              rest = rest.slice(closeIdx + 8);
              inInlineThink = false;
              continue;
            }
            stepReasoning += rest;
            markStepOut('thought');
            emitSession(s, { t: 'thought', text: rest });
            rest = '';
          }
        }
      };

      let streamResumeCount = 0;
      for (let retry = 0; retry <= 3; retry += 1) {
        if (abortCtrl.signal.aborted) {
          const e = new Error('Aborted');
          e.name = 'AbortError';
          throw e;
        }
        const { url, headers, payload } = buildStepRequest();
        emitTo(s, { t: 'phase', phase: retry > 0 ? 'retrying' : 'waiting', ...(retry > 0 ? { detail: `流式连接重连 (${retry}/3)` } : {}), ts: Date.now() });

        const httpTiming = {};
        let res;
        try {
          res = await openUpstreamStream(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
            timeoutMs: CFG.promptTimeoutMs,
            signal: abortCtrl.signal,
            timing: httpTiming,
          });
        } catch (err) {
          throwIfCustomAborted(abortCtrl.signal);
          if (retry < 3 && isTransientCustomError(err)) {
            log('[custom:retry-conn]', s.id, `loop=${loopIdx}`, `retry=${retry + 1}`, err.message);
            emitTo(s, { t: 'phase', phase: 'retrying', detail: err.message || '连接波动', ts: Date.now() });
            await new Promise((rWait) => setTimeout(rWait, 1200 * (retry + 1)));
            continue;
          }
          throw err;
        }

        stepSentPerf = httpTiming.reqSentPerf || httpTiming.httpStartPerf || performance.now();
        stepTtfbMs = (httpTiming.headersPerf && stepSentPerf) ? Math.max(0, Math.round(httpTiming.headersPerf - stepSentPerf)) : null;
        if (loopIdx === 0) {
          s.llmStartPerf = stepSentPerf;
          s.prepMs = Math.max(0, Math.round(stepSentPerf - (s.turnStartPerf || stepSentPerf)));
          s.ttfbMs = stepTtfbMs;
        }

        if ((res.statusCode || 500) < 200 || (res.statusCode || 500) >= 300) {
          const errTxt = await readStreamText(res, 4096);
          if (!omitThinkParams && res.statusCode === 400 && /reasoning_effort|reasoning\.effort|thinking_budget|thinkingBudget/i.test(errTxt)) {
            // 上游不认这个档位名：逐级降一档重试，保住“还在思考”，而不是把思考整体关掉
            const cap = getProviderCap(capKey);
            if (effortSent) cap.blockedEfforts.add(effortSent);
            const curIdx = effortLadder.indexOf(effortSent);
            const nextList = effortLadder.slice((curIdx >= 0 ? curIdx : 0) + 1);
            if (nextList.length && loopIdx === 0) {
              effortSent = nextList[0];
              log('[custom:effort-fallback]', s.id, `to=${effortSent}`, errTxt.slice(0, 120));
              continue;
            }
            if (loopIdx === 0) {
              omitThinkParams = true;
              cap.omitThinkParams = true;
              continue;
            }
          }
          if (loopIdx === 0 && !omitStreamOptions && res.statusCode === 400 && /stream_options/i.test(errTxt)) {
            omitStreamOptions = true;
            getProviderCap(capKey).omitStreamOptions = true;
            continue;
          }
          if (loopIdx === 0 && !omitThinkParams && res.statusCode === 400 && /thinking/i.test(errTxt)) {
            omitThinkParams = true;
            getProviderCap(capKey).omitThinkParams = true;
            continue;
          }
          if (loopIdx === 0 && toolsEnabled && res.statusCode === 400 && /tool|function/i.test(errTxt)) {
            toolsEnabled = false;
            getProviderCap(capKey).toolsUnsupported = true;
            continue;
          }
          if (res.statusCode === 400 && activeMsgs && /image_url|vision|multimodal|does not support image|image.*not.*support/i.test(errTxt)) {
            let stripped = false;
            for (const m of activeMsgs) {
              if (!m || !Array.isArray(m.content)) continue;
              if (proto === 'openai' && m.content.some((b) => b?.type === 'image_url')) {
                m.content = m.content.map((b) => (b?.type === 'image_url' ? { type: 'text', text: '[当前模型不支持图片输入，截图已省略]' } : b));
                stripped = true;
              } else if (proto === 'anthropic') {
                for (const blk of m.content) {
                  if (blk?.type === 'tool_result' && Array.isArray(blk.content) && blk.content.some((x) => x?.type === 'image')) {
                    blk.content = blk.content.map((x) => (x?.type === 'image' ? { type: 'text', text: '[当前模型不支持图片输入，截图已省略]' } : x));
                    stripped = true;
                  }
                }
              }
            }
            if (stripped) {
              log('[custom:strip-images]', s.id, `loop=${loopIdx}`);
              continue;
            }
          }
          if (res.statusCode === 400 && !compactedForOverflow && activeMsgs && /context|token|length|too long|exceed/i.test(errTxt)) {
            compactedForOverflow = compactCustomLoopContext(proto, activeMsgs, s.model, 6);
            if (compactedForOverflow) {
              log('[custom:overflow-compact]', s.id, `loop=${loopIdx}`);
              continue;
            }
          }
          if (retry < 3 && isTransientCustomStatus(res.statusCode)) {
            log('[custom:retry-http]', s.id, `loop=${loopIdx}`, `status=${res.statusCode}`, `retry=${retry + 1}`);
            emitTo(s, { t: 'phase', phase: 'retrying', detail: `HTTP ${res.statusCode} 重试中`, ts: Date.now() });
            await new Promise((rWait) => setTimeout(rWait, 1400 * (retry + 1)));
            continue;
          }
          throw new Error(`供应商 HTTP ${res.statusCode}: ${errTxt.slice(0, 200)}`);
        }

        let buf = '';
        const onStreamAbort = () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          try { res.destroy(err); } catch { /* ignore */ }
        };
        abortCtrl.signal.addEventListener('abort', onStreamAbort, { once: true });
        try {
          for await (const chunk of res) {
            throwIfCustomAborted(abortCtrl.signal);
            buf += chunk.toString('utf8');
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line.startsWith('data:')) continue;
              const bodyStr = line.slice(5).trim();
              if (!bodyStr || bodyStr === '[DONE]') continue;
              let j;
              try { j = JSON.parse(bodyStr); } catch { continue; }
              if (j.usage || j.usageMetadata || j.message?.usage || j.response?.usage) {
                const u = j.usage || j.usageMetadata || j.message?.usage || j.response?.usage;
                stepUsage = parseCustomStepUsage(u, stepUsage, proto);
                activeStepUsage = stepUsage;
              }
              if (proto === 'anthropic') {
                if (j.type === 'content_block_start') {
                  const blk = j.content_block;
                  if (blk?.type === 'tool_use') {
                    markStepOut('tool');
                    antBlocks.set(j.index, { kind: 'tool_use', id: blk.id || crypto.randomUUID().slice(0, 10), name: blk.name || '', inputJson: '' });
                  } else if (blk?.type === 'thinking') {
                    antBlocks.set(j.index, { kind: 'thinking', thinking: blk.thinking || '', signature: blk.signature || '' });
                  }
                } else if (j.type === 'content_block_delta') {
                  if (j.delta?.type === 'thinking_delta' && j.delta.thinking) {
                    stepReasoning += j.delta.thinking;
                    markStepOut('thought');
                    emitSession(s, { t: 'thought', text: j.delta.thinking });
                    const tb = antBlocks.get(j.index);
                    if (tb && tb.kind === 'thinking') tb.thinking += j.delta.thinking;
                  } else if (j.delta?.type === 'signature_delta' && j.delta.signature) {
                    const tb = antBlocks.get(j.index);
                    if (tb && tb.kind === 'thinking') tb.signature += j.delta.signature;
                  } else if (j.delta?.type === 'text_delta' && j.delta.text) {
                    stepText += j.delta.text;
                    markStepOut('chunk');
                    emitSession(s, { t: 'chunk', text: j.delta.text });
                  } else if (j.delta?.type === 'input_json_delta' && j.delta.partial_json) {
                    markStepOut('tool');
                    const b = antBlocks.get(j.index);
                    if (b && b.kind === 'tool_use') b.inputJson += j.delta.partial_json;
                  }
                } else if (j.type === 'message_delta' && j.delta?.stop_reason) {
                  finishReason = j.delta.stop_reason;
                }
              } else if (proto === 'google-genai') {
                const cand = j.candidates?.[0];
                if (cand?.finishReason) finishReason = cand.finishReason;
                const parts = cand?.content?.parts || [];
                for (const pt of parts) {
                  if (pt.thought && pt.text) {
                    stepReasoning += pt.text;
                    markStepOut('thought');
                    emitSession(s, { t: 'thought', text: pt.text });
                  } else if (pt.text) {
                    stepText += pt.text;
                    markStepOut('chunk');
                    emitSession(s, { t: 'chunk', text: pt.text });
                  }
                }
              } else if (proto === 'openai_responses') {
                if (j.type === 'response.reasoning_summary_text.delta' && j.delta) {
                  stepReasoning += j.delta;
                  markStepOut('thought');
                  emitSession(s, { t: 'thought', text: j.delta });
                } else if (j.type === 'response.output_text.delta' && j.delta) {
                  stepText += j.delta;
                  markStepOut('chunk');
                  emitSession(s, { t: 'chunk', text: j.delta });
                }
              } else {
                const ch = j.choices?.[0];
                if (ch?.finish_reason) finishReason = ch.finish_reason;
                const delta = ch?.delta;
                if (!delta) continue;
                const reasoningTxt = delta.reasoning_content || delta.reasoning;
                if (reasoningTxt) {
                  stepReasoning += reasoningTxt;
                  markStepOut('thought');
                  emitSession(s, { t: 'thought', text: reasoningTxt });
                }
                if (delta.content) {
                  pushOpenAiContent(delta.content);
                }
                if (Array.isArray(delta.tool_calls)) {
                  markStepOut('tool');
                  for (const tc of delta.tool_calls) {
                    const idx = tc.index ?? 0;
                    let cur = oaToolCalls.get(idx);
                    if (!cur) {
                      cur = { id: tc.id || `tc_${loopIdx}_${idx}`, name: '', arguments: '' };
                      oaToolCalls.set(idx, cur);
                    }
                    if (tc.id) cur.id = tc.id;
                    if (tc.function?.name) cur.name += tc.function.name;
                    if (tc.function?.arguments) cur.arguments += tc.function.arguments;
                  }
                }
              }
            }
          }
          break;
        } catch (streamErr) {
          throwIfCustomAborted(abortCtrl.signal);
          const hasAnyEmitted = Boolean(stepText || stepReasoning || oaToolCalls.size || antBlocks.size);
          // 已输出正文后的中途断流（多为代理抖动）：不判死，把已输出内容并入上下文让模型续写。
          // 仅限 openai 协议且没有未完成的工具调用——半截 tool_calls 参数拼回去会产生畸形调用。
          const canMidStreamResume = hasAnyEmitted
            && proto === 'openai'
            && !oaToolCalls.size
            && isTransientCustomError(streamErr)
            && streamResumeCount < 2;
          if (canMidStreamResume) {
            streamResumeCount += 1;
            retry = Math.max(-1, retry - 1); // 续跑不消耗连接重试次数
            log('[custom:resume-stream]', s.id, `loop=${loopIdx}`, `resume=${streamResumeCount}`, streamErr.message);
            emitTo(s, { t: 'phase', phase: 'retrying', detail: '流式传输中断，正在带上下文续跑', ts: Date.now() });
            openAiMsgs.push({ role: 'assistant', content: stepText || '' });
            openAiMsgs.push({ role: 'user', content: '[系统自动重连：模型响应中途因网络波动断开，已自动带上下文重连。请紧接已输出内容继续，不要重复已输出部分，也不要重复已成功执行的操作。]' });
            await new Promise((rWait) => setTimeout(rWait, 800 * streamResumeCount));
            continue;
          }
          if (!hasAnyEmitted && retry < 3 && isTransientCustomError(streamErr)) {
            log('[custom:retry-stream]', s.id, `loop=${loopIdx}`, `retry=${retry + 1}`, streamErr.message);
            emitTo(s, { t: 'phase', phase: 'retrying', detail: '流式传输中断，正在重连', ts: Date.now() });
            await new Promise((rWait) => setTimeout(rWait, 1200 * (retry + 1)));
            continue;
          }
          throw streamErr;
        } finally {
          abortCtrl.signal.removeEventListener('abort', onStreamAbort);
        }
      }

      throwIfCustomAborted(abortCtrl.signal);

      if (stepUsage) {
        totalUsage = mergeUsageTotals(totalUsage, stepUsage);
        activeStepUsage = null;
        const stepCtx = Number(stepUsage.inputTokens || 0)
          + Number(stepUsage.cachedReadTokens || 0)
          + Number(stepUsage.cachedWriteTokens || 0)
          + Number(stepUsage.outputTokens || 0);
        if (stepCtx > 0) {
          lastStepContextTokens = stepCtx;
          s.lastCtxUsed = stepCtx;
          emitSession(s, {
            t: 'usage',
            raw: { used: stepCtx, size: resolveModelMaxContext(s.model) },
          });
        }
      }

      const pendingCalls = proto === 'anthropic'
        ? [...antBlocks.values()].filter((b) => b.kind === 'tool_use' && b.name)
        : [...oaToolCalls.values()].filter((c) => c.name);

      const stepCompletedPerf = performance.now();
      const stepReading = {
        ttftMs: (stepSentPerf && stepFirstPerf) ? Math.max(0, stepFirstPerf - stepSentPerf) : null,
        decodeMs: stepFirstPerf ? Math.max(0, stepCompletedPerf - stepFirstPerf) : null,
        outputTokens: (stepUsage && typeof stepUsage.outputTokens === 'number' && Number.isFinite(stepUsage.outputTokens))
          ? stepUsage.outputTokens
          : null,
      };
      addMetricStep(s, stepReading);
      const stepMeta = buildDshStepMeta(stepReading, { ttfbMs: stepTtfbMs });

      if (!pendingCalls.length) {
        const pseudoToolText = !isSideChat && proto === 'openai' && /(?:^|\n)\s*\[工具[:：]\s*(?:运行命令|读取|编辑|写入|创建|列出目录|搜索|桌面|run_command|read_file|write_file|edit_file|list_dir|search_files)/i.test(stepText);
        if (pseudoToolText) {
          pseudoToolRepairCount += 1;
          log('[custom:pseudo-tool-repair]', s.id, `loop=${loopIdx}`, `attempt=${pseudoToolRepairCount}`);
          if (pseudoToolRepairCount > 2) {
            throw new Error('模型连续把工具调用写成了普通文字，已停止本轮以避免反复空转。请重新发送“继续”，系统会使用真实工具记录接着执行。');
          }
          emitTo(s, { t: 'phase', phase: 'retrying', detail: '工具调用格式异常，正在自动纠正并继续', ts: Date.now() });
          openAiMsgs.push({ role: 'assistant', content: stepText || '' });
          openAiMsgs.push({
            role: 'user',
            content: '你刚才把工具调用写成了普通文本 “[工具: ...]”，这些命令并没有执行，任务也没有完成。请不要结束回合，不要复述这些伪工具文字；现在必须通过 API 的 tool_calls 字段真正调用所需工具，收到工具结果后继续完成原任务。',
          });
          continue;
        }
        const hitLenCap = /^(length|max_tokens|MAX_TOKENS)$/i.test(String(finishReason || ''));
        if (hitLenCap && lengthContCount < 3 && (proto === 'openai' || proto === 'anthropic')) {
          lengthContCount += 1;
          if (proto === 'anthropic') {
            if (stepText) anthropicMsgs.push({ role: 'assistant', content: stepText });
            anthropicMsgs.push({ role: 'user', content: '你的上一条输出因达到单次输出长度上限被截断，请紧接上文未完成的内容继续输出，不要重复已输出部分。' });
          } else {
            const contMsg = { role: 'assistant', content: stepText || '' };
            if (stepReasoning) contMsg.reasoning_content = stepReasoning;
            openAiMsgs.push(contMsg);
            openAiMsgs.push({ role: 'user', content: '你的上一条输出因达到单次输出长度上限被截断，请紧接上文未完成的内容继续输出，不要重复已输出部分。' });
          }
          continue;
        }
        return { stopReason: 'end_turn', usage: totalUsage, contextUsed: lastStepContextTokens };
      }


      if (proto === 'anthropic') {
        const assistantBlocks = [];
        for (const tb of antBlocks.values()) {
          if (tb.kind === 'thinking' && tb.thinking && tb.signature) {
            assistantBlocks.push({ type: 'thinking', thinking: tb.thinking, signature: tb.signature });
          }
        }
        if (stepText) assistantBlocks.push({ type: 'text', text: stepText });
        for (const b of pendingCalls) {
          let parsedInput = {};
          let parseErr = '';
          try {
            parsedInput = b.inputJson ? JSON.parse(b.inputJson) : {};
          } catch (err) {
            parseErr = err?.message || 'invalid json';
            parsedInput = {};
          }
          b.parsedInput = parsedInput;
          b.parseErr = parseErr;
          assistantBlocks.push({ type: 'tool_use', id: b.id, name: b.name, input: parsedInput });
        }
        anthropicMsgs.push({ role: 'assistant', content: assistantBlocks });

        const runOneAntTool = async (b) => {
          throwIfCustomAborted(abortCtrl.signal);
          markModelOutput(s, 'tool');
          s.turnToolCount = (s.turnToolCount || 0) + 1;
          const kindGuess = (b.name === 'run_command') ? 'execute' : (b.name === 'write_file' || b.name === 'edit_file' ? 'edit' : (b.name === 'web_search' ? 'search' : (b.name === 'fetch_url' ? 'fetch' : (b.name.startsWith('subagent_') || b.name === 'ask_user' || b.name === 'notify_user' ? 'other' : 'read'))));
          emitSession(s, { t: 'tool', id: b.id, toolName: b.name, title: `${b.name}`, kind: kindGuess, status: 'in_progress', rawInput: b.parsedInput });
          const toolRes = b.parseErr
            ? { ok: false, title: b.name, diffs: null, output: `工具参数 JSON 解析失败 (${b.parseErr})，请检查格式或分步减小单次输出后重新调用。` }
            : await executeCustomTool(s, b.name, b.parsedInput, b.id, abortCtrl.signal);
          if (abortCtrl.signal.aborted) {
            emitSession(s, { t: 'tool_update', id: b.id, status: 'cancelled', title: b.name, rawOutput: '已停止' });
            throwIfCustomAborted(abortCtrl.signal);
          }
          emitSession(s, {
            t: 'tool_update',
            id: b.id,
            status: toolRes.ok ? 'completed' : 'failed',
            title: toolRes.title,
            diffs: toolRes.diffs || null,
            rawOutput: trimToolText(toolRes.output),
            ...(toolRes.images?.length ? { images: toolRes.images } : {}),
          });
          const antContent = toolRes.images?.length
            ? [
                { type: 'text', text: toolRes.output || '(已捕获图片)' },
                ...toolRes.images.map((im) => ({
                  type: 'image',
                  source: { type: 'base64', media_type: im.mimeType || 'image/png', data: im.data },
                })),
              ]
            : toolRes.output;
          return { type: 'tool_result', tool_use_id: b.id, content: antContent, ...(toolRes.ok ? {} : { is_error: true }) };
        };
        const allParallelSafe = pendingCalls.length > 1 && pendingCalls.every((b) => b.name === 'subagent_run' || b.name === 'read_file' || b.name === 'list_dir' || b.name === 'search_files' || b.name === 'web_search' || b.name === 'fetch_url');
        const resultBlocks = allParallelSafe
          ? await Promise.all(pendingCalls.map(runOneAntTool))
          : await (async () => {
            const out = [];
            for (const b of pendingCalls) {
              throwIfCustomAborted(abortCtrl.signal);
              out.push(await runOneAntTool(b));
            }
            return out;
          })();
        const antNudge = customNotifyNudgeText(s);
        if (antNudge) resultBlocks.push({ type: 'text', text: `[系统提醒] ${antNudge}` });
        anthropicMsgs.push({ role: 'user', content: resultBlocks });
      } else {
        const assistantToolCalls = pendingCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: c.arguments || '{}' },
        }));
        const assistantMsg = {
          role: 'assistant',
          content: stepText || null,
          tool_calls: assistantToolCalls,
        };
        if (stepReasoning) assistantMsg.reasoning_content = stepReasoning;
        openAiMsgs.push(assistantMsg);

        const stepOaImages = [];
        const runOneOaTool = async (c) => {
          throwIfCustomAborted(abortCtrl.signal);
          let parsedArgs = {};
          let parseErr = '';
          try {
            parsedArgs = c.arguments ? JSON.parse(c.arguments) : {};
          } catch (err) {
            parseErr = err?.message || 'invalid json';
            parsedArgs = {};
          }
          markModelOutput(s, 'tool');
          s.turnToolCount = (s.turnToolCount || 0) + 1;
          const kindGuess = (c.name === 'run_command') ? 'execute' : (c.name === 'write_file' || c.name === 'edit_file' ? 'edit' : (c.name === 'web_search' ? 'search' : (c.name === 'fetch_url' ? 'fetch' : (c.name.startsWith('subagent_') || c.name === 'ask_user' || c.name === 'notify_user' ? 'other' : 'read'))));
          emitLivePhase(s, 'tool', readableToolPhaseLabel(c.name, kindGuess), c.id);
          emitSession(s, { t: 'tool', id: c.id, toolName: c.name, title: `${c.name}`, kind: kindGuess, status: 'in_progress', rawInput: parsedArgs });
          const toolRes = parseErr
            ? { ok: false, title: c.name, diffs: null, output: `工具参数 JSON 解析失败 (${parseErr})，请检查格式或分步减小单次输出后重新调用。` }
            : await executeCustomTool(s, c.name, parsedArgs, c.id, abortCtrl.signal);
          if (abortCtrl.signal.aborted) {
            emitSession(s, { t: 'tool_update', id: c.id, status: 'cancelled', title: c.name, rawOutput: '已停止' });
            throwIfCustomAborted(abortCtrl.signal);
          }
          emitSession(s, {
            t: 'tool_update',
            id: c.id,
            status: toolRes.ok ? 'completed' : 'failed',
            title: toolRes.title,
            diffs: toolRes.diffs || null,
            rawOutput: trimToolText(toolRes.output),
            ...(toolRes.images?.length ? { images: toolRes.images } : {}),
          });
          if (toolRes.images?.length) {
            for (const im of toolRes.images) stepOaImages.push(im);
          }
          return {
            role: 'tool',
            tool_call_id: c.id,
            content: toolRes.output,
          };
        };
        const allParallelSafe = pendingCalls.length > 1 && pendingCalls.every((c) => c.name === 'subagent_run' || c.name === 'read_file' || c.name === 'list_dir' || c.name === 'search_files' || c.name === 'web_search' || c.name === 'fetch_url');
        const oaResults = allParallelSafe
          ? await Promise.all(pendingCalls.map(runOneOaTool))
          : await (async () => {
            const out = [];
            for (const c of pendingCalls) {
              throwIfCustomAborted(abortCtrl.signal);
              out.push(await runOneOaTool(c));
            }
            return out;
          })();
        for (const msg of oaResults) openAiMsgs.push(msg);
        const oaNudge = customNotifyNudgeText(s);
        if (oaNudge) openAiMsgs.push({ role: 'user', content: `[系统提醒] ${oaNudge}` });
        if (stepOaImages.length) {
          openAiMsgs.push({
            role: 'user',
            content: [
              { type: 'text', text: '[工具返回的图片如下，请结合图片继续分析或操作]' },
              ...stepOaImages.slice(0, 4).map((im) => ({
                type: 'image_url',
                image_url: { url: `data:${im.mimeType || 'image/png'};base64,${im.data}` },
              })),
            ],
          });
        }
      }
      if (stepMeta) {
        emitSession(s, { t: 'step_meta', ts: Date.now(), meta: stepMeta });
      }
    }
    } catch (err) {
      const partialUsage = mergeUsageTotals(totalUsage, activeStepUsage);
      if (partialUsage && err && typeof err === 'object') {
        err.partialUsage = partialUsage;
      }
      throw err;
    }

  }

  return {
    askUserBatchInSession,
    askUserInSession,
    runCustomPrompt,
    clearProviderCapCache,
  };
}
