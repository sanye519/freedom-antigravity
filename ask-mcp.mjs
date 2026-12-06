#!/usr/bin/env node
import http from 'node:http';

function parseArgs(argv) {
  let port = Number(process.env.AGY_ACP_PORT || 7791);
  let session = process.env.AGY_SESSION_ID || '';
  let noSubagents = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) {
      port = Number(argv[i + 1]) || port;
      i++;
    } else if (argv[i] === '--session' && argv[i + 1]) {
      session = String(argv[i + 1]);
      i++;
    } else if (argv[i] === '--no-subagents') {
      noSubagents = true;
    }
  }
  return { port, session, noSubagents };
}

const { port, session, noSubagents } = parseArgs(process.argv.slice(2));

const ASK_TOOL = {
  name: 'ask_user',
  description:
    'Pop up interactive question cards in the Freedom Antigravity web UI. For one question use question/options. When several questions are already known, always pass them together in the questions array: the UI collects every answer first and returns the whole group at once, like Kimi Code.',
  inputSchema: {
    type: 'object',
    properties: {
      question: {
        type: 'string',
        description: 'Clear question ending with a question mark. Include full background context and key facts here (or in body) without abbreviating so the user can make an informed decision; the card header wraps up to 4 lines and scrolls vertically.',
      },
      header: {
        type: 'string',
        description: 'Short card header title within 12 characters.',
      },
      body: {
        type: 'string',
        description: 'Full background context, findings, and trade-offs shown under the question without omitting key details; wraps up to 4 lines and scrolls vertically.',
      },
      multi_select: {
        type: 'boolean',
        description: 'Allow selecting multiple options when true.',
      },
      options: {
        type: 'array',
        description: '2 to 8 option items with label and optional description.',
        minItems: 2,
        maxItems: 8,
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
        description: 'Optional list of questions (each with question, header, body, multi_select, options) when asking multiple questions at once. Write complete background context for each question instead of abbreviating.',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            header: { type: 'string' },
            body: { type: 'string' },
            multi_select: { type: 'boolean' },
            multiSelect: { type: 'boolean' },
            options: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  description: { type: 'string' },
                },
                required: ['label'],
              },
            },
          },
        },
      },
    },
    required: [],
  },
};

const NOTIFY_USER_TOOL = {
  name: 'notify_user',
  description:
    'Show the end user a mid-task progress update card in the web UI without ending your turn; it returns immediately. Use it proactively: (1) early in a multi-step task, describe your approach; (2) when you locate a key problem or reach a phase conclusion (e.g. right after finding the root cause, before starting the fix), briefly report it while you keep working; (3) before a long-running step, say what you are waiting for; (4) when blocked, explain the blocker and your next step. Write title as a one-line headline (plain text, no Markdown, no trailing period, under 60 chars). Write message like a chat update to a colleague: open with two to four sentences of evidence and reasoning, then a few bullet points or key-value lines with file paths and error excerpts; keep it self-contained, under ~1000 chars, and do not narrate individual tool calls. Do not use it to ask questions, request decisions, or deliver the final answer; keep all important findings in your final reply too.',
  inputSchema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'One-line headline of the update: the conclusion or current phase, in the user\'s language, plain text under 60 characters.',
      },
      message: {
        type: 'string',
        description: 'The details behind the title: a short paragraph followed by a few bullet points of light Markdown, in the user\'s language, under ~1000 characters.',
      },
    },
    required: ['title', 'message'],
  },
};

const SUBAGENT_RUN_TOOL = {
  name: 'subagent_run',
  description:
    'Launch an independent subagent (in the current workspace) that appears as a clickable live card in the UI so the user can inspect its progress at any time. Use run_in_background=false (default) for foreground tasks where you want the result before continuing (multiple foreground calls can still be invoked in parallel), or run_in_background=true to start background work and get its agent_id immediately.',
  inputSchema: {
    type: 'object',
    properties: {
      description: {
        type: 'string',
        description: 'Short 3-8 word task summary displayed on the subagent card title.',
      },
      prompt: {
        type: 'string',
        description: 'Complete standalone task prompt for the subagent.',
      },
      agent_type: {
        type: 'string',
        enum: ['explore', 'coder', 'general'],
        description: '"explore" for read-only inspection/greeting, "coder" for editing/running commands, "general" for balanced work.',
      },
      model: {
        type: 'string',
        description: 'Optional model ID override. Omit to use the user-configured subagent default model (or inherit main session model if unset).',
      },
      thinking: {
        type: 'string',
        enum: ['off', 'low', 'medium', 'high', 'xhigh'],
        description: 'Optional thinking effort level override (off/low/medium/high/xhigh). Omit to use configured default.',
      },
      run_in_background: {
        type: 'boolean',
        description: 'Set true to run in background and return agent_id immediately; false (default) waits for completion.',
      },
    },
    required: ['description', 'prompt'],
  },
};

const SUBAGENT_RESUME_TOOL = {
  name: 'subagent_resume',
  description:
    'Send a follow-up task to the same completed subagent by its original agent_id, preserving its conversation context. Use this for sequential work such as independent QA first and developer-self-report comparison second. A running subagent cannot accept another task.',
  inputSchema: {
    type: 'object',
    properties: {
      agent_id: { type: 'string', description: 'The original agent_id returned by subagent_run.' },
      description: { type: 'string', description: 'Optional new short task summary for this follow-up round.' },
      prompt: { type: 'string', description: 'The complete follow-up task. Previous context is retained automatically.' },
      run_in_background: { type: 'boolean', description: 'Set true to run in background; false (default) waits for completion.' },
    },
    required: ['agent_id', 'prompt'],
  },
};

const SUBAGENT_CLOSE_TOOL = {
  name: 'subagent_close',
  description:
    'Close a subagent and release its retained conversation resources when no more follow-up tasks are needed. Completed subagents also close automatically after an idle timeout.',
  inputSchema: {
    type: 'object',
    properties: {
      agent_id: { type: 'string', description: 'The agent_id returned by subagent_run.' },
    },
    required: ['agent_id'],
  },
};

const SUBAGENT_STATUS_TOOL = {
  name: 'subagent_status',
  description:
    'Check the status and latest output of a spawned subagent (or wait until it completes).',
  inputSchema: {
    type: 'object',
    properties: {
      agent_id: {
        type: 'string',
        description: 'The agent_id returned by subagent_run.',
      },
      wait: {
        type: 'boolean',
        description: 'If true, wait for the subagent to finish before returning.',
      },
      timeout_ms: {
        type: 'number',
        description: 'Max milliseconds to wait when wait=true (default 300000).',
      },
    },
    required: ['agent_id'],
  },
};

const SUBAGENT_STOP_TOOL = {
  name: 'subagent_stop',
  description: 'Stop a running background subagent cleanly.',
  inputSchema: {
    type: 'object',
    properties: {
      agent_id: {
        type: 'string',
        description: 'The agent_id returned by subagent_run.',
      },
    },
    required: ['agent_id'],
  },
};

const READ_SESSION_TOOL = {
  name: 'read_session',
  description:
    'Read another conversation session by its Session ID (UUID) from Freedom Antigravity, including archived sessions. Use this whenever the user references a Session ID or wants to inspect earlier turns from another conversation.',
  inputSchema: {
    type: 'object',
    properties: {
      session_id: {
        type: 'string',
        description: 'The Session ID (UUID or 8+ char prefix) copied from the session menu.',
      },
      max_turns: {
        type: 'number',
        description: 'Max number of turns to return (default 20, max 60).',
      },
      from_turn: {
        type: 'number',
        description: 'Optional 0-based turn index to start reading from; omit to read the latest turns.',
      },
      query: {
        type: 'string',
        description: 'Optional keyword filter to search matching turns inside that session.',
      },
    },
    required: ['session_id'],
  },
};

const EXIT_PLAN_MODE_TOOL = {
  name: 'exit_plan_mode',
  description:
    'Submit the completed implementation plan to the user for approval before making any code edits or running write commands. Call this when your plan is ready in Plan Mode.',
  inputSchema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Short plan title (under 40 chars).',
      },
      plan: {
        type: 'string',
        description: 'Complete implementation plan in Markdown (goals, steps, target modules, verification, risks).',
      },
    },
    required: [],
  },
};

function postInternal(apiPath, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: apiPath,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
        timeout: 0,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          try {
            resolve(JSON.parse(raw || '{}'));
          } catch {
            resolve({ ok: false, error: raw || 'invalid json response' });
          }
        });
      },
    );
    req.setTimeout(0);
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

let useContentLength = false;

function sendMsg(obj) {
  const json = JSON.stringify(obj);
  if (useContentLength) {
    const len = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
  } else {
    process.stdout.write(json + '\n');
  }
}

async function handleRequest(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  // Notifications have no id and expect no reply
  if (id === undefined || id === null) return;

  if (method === 'initialize') {
    return sendMsg({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'agy-ask', version: '1.0.0' },
      },
    });
  }

  if (method === 'ping') {
    return sendMsg({ jsonrpc: '2.0', id, result: {} });
  }

  if (method === 'tools/list') {
    const tools = noSubagents
      ? [ASK_TOOL, READ_SESSION_TOOL]
      : [ASK_TOOL, READ_SESSION_TOOL, NOTIFY_USER_TOOL, EXIT_PLAN_MODE_TOOL, SUBAGENT_RUN_TOOL, SUBAGENT_RESUME_TOOL, SUBAGENT_STATUS_TOOL, SUBAGENT_STOP_TOOL, SUBAGENT_CLOSE_TOOL];
    return sendMsg({
      jsonrpc: '2.0',
      id,
      result: { tools },
    });
  }

  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    if (name === 'ask_user') {
      const toBool = (v) => v === true || v === 'true' || v === 1;
      try {
        if (Array.isArray(args.questions) && args.questions.length > 0) {
          // One request owns the whole group; answers return after the final card.
          const r = await postInternal('/_internal/ask', {
            session,
            questions: args.questions,
            header: args.header || '需要确认',
            body: args.body,
          });
          if (!r.ok) {
            return sendMsg({
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: `提问卡片发送失败：${r.error || '未知错误'}` }],
                isError: true,
              },
            });
          }
          const answers = Array.isArray(r.answers)
            ? r.answers.map((a) => `${a?.question || '问题'}: ${String(a?.answer || '').trim() || '用户没有回答'}`)
            : [];
          return sendMsg({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: answers.join('\n') || '用户没有回答' }],
            },
          });
        }

        const r = await postInternal('/_internal/ask', {
          session,
          question: args.question || '',
          header: args.header || '需要确认',
          body: args.body,
          multiSelect: toBool(args.multi_select ?? args.multiSelect),
          options: Array.isArray(args.options) ? args.options : [],
        });
        if (!r.ok) {
          return sendMsg({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: `提问卡片发送失败：${r.error || '未知错误'}` }],
              isError: true,
            },
          });
        }
        const ans = String(r.answer || '').trim();
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: ans || '用户没有回答' }],
          },
        });
      } catch (err) {
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `提问卡片通信失败：${err.message}` }],
            isError: true,
          },
        });
      }
    }

    if (name === 'notify_user') {
      const title = String(args.title || '').trim();
      const message = String(args.message || '').trim();
      if (!title || /[\r\n]/.test(title)) {
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: 'title 必须是单行非空文本。' }], isError: true },
        });
      }
      if (!message) {
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: 'message 不能为空。' }], isError: true },
        });
      }
      try {
        const r = await postInternal('/_internal/notify', {
          session,
          title: title.slice(0, 120),
          message: message.slice(0, 4000),
        });
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{
              type: 'text',
              text: r.ok ? 'Update shown to the user.' : `进展卡片发送失败：${r.error || '未知错误'}`,
            }],
            ...(r.ok ? {} : { isError: true }),
          },
        });
      } catch (err) {
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `进展卡片通信失败：${err.message}` }], isError: true },
        });
      }
    }

    if (name === 'exit_plan_mode') {
      try {
        const r = await postInternal('/_internal/plan/submit', {
          session,
          title: String(args.title || '').trim(),
          plan: String(args.plan || args.summary || '').trim(),
        });
        const dec = String(r.decision || '');
        let replyText = 'Plan submitted for user approval.';
        if (dec === 'approve') {
          replyText = `用户已批准计划并退出计划模式（当前模式：${r.targetMode || 'default'}），请立即按方案开始实施并验证。${r.feedback ? `\n补充说明：${r.feedback}` : ''}`;
        } else if (dec === 'revise') {
          replyText = `用户要求修改计划，请保持在计划模式下调整方案后重新提交确认。修改意见：${r.feedback || '请进一步细化方案'}`;
        } else if (dec === 'cancel') {
          replyText = '用户暂不执行该计划，请等待用户下一步指示。';
        } else if (dec === 'pending_post_turn') {
          replyText = '计划审批卡片已展示给用户。请停止当前输出，等待用户在卡片上点击「批准并执行」或提出修改意见。';
        }
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: replyText }],
            ...(r.ok ? {} : { isError: true }),
          },
        });
      } catch (err) {
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `提交计划审批失败：${err.message}` }], isError: true },
        });
      }
    }

    if (name === 'subagent_run') {
      if (noSubagents) {
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: 'Nested subagents are disabled inside a subagent.' }],
            isError: true,
          },
        });
      }
      try {
        const r = await postInternal('/_internal/subagent/spawn', {
          session,
          description: args.description || '子代理任务',
          prompt: args.prompt || '',
          agentType: args.agent_type || args.agentType || 'explore',
          model: args.model || undefined,
          thought: args.thinking || args.thought || undefined,
          runInBackground: Boolean(args.run_in_background ?? args.runInBackground),
        });
        if (!r.ok) {
          return sendMsg({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: `子代理启动失败：${r.error || '未知错误'}` }], isError: true },
          });
        }
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(r) }] },
        });
      } catch (err) {
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `子代理通信失败：${err.message}` }], isError: true },
        });
      }
    }

    if (name === 'subagent_resume') {
      if (noSubagents) {
        return sendMsg({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Nested subagents are disabled inside a subagent.' }], isError: true } });
      }
      try {
        const r = await postInternal('/_internal/subagent/resume', {
          session,
          agentId: args.agent_id || args.agentId || '',
          description: args.description || undefined,
          prompt: args.prompt || '',
          runInBackground: Boolean(args.run_in_background ?? args.runInBackground),
        });
        return sendMsg({
          jsonrpc: '2.0', id,
          result: { content: [{ type: 'text', text: JSON.stringify(r) }], ...(r.ok ? {} : { isError: true }) },
        });
      } catch (err) {
        return sendMsg({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `续聊子代理失败：${err.message}` }], isError: true } });
      }
    }

    if (name === 'subagent_close') {
      try {
        const r = await postInternal('/_internal/subagent/close', {
          session,
          agentId: args.agent_id || args.agentId || '',
        });
        return sendMsg({
          jsonrpc: '2.0', id,
          result: { content: [{ type: 'text', text: JSON.stringify(r) }], ...(r.ok ? {} : { isError: true }) },
        });
      } catch (err) {
        return sendMsg({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `释放子代理失败：${err.message}` }], isError: true } });
      }
    }

    if (name === 'subagent_status') {
      try {
        const rawTimeout = Number(args.timeout_ms || args.timeoutMs || 115000);
        const safeTimeout = Math.max(1000, Math.min(115000, Number.isFinite(rawTimeout) ? rawTimeout : 115000));
        const r = await postInternal('/_internal/subagent/status', {
          session,
          agentId: args.agent_id || args.agentId || '',
          wait: Boolean(args.wait),
          timeoutMs: safeTimeout,
        });
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(r) }],
            ...(r.ok ? {} : { isError: true }),
          },
        });
      } catch (err) {
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `获取子代理状态失败：${err.message}` }], isError: true },
        });
      }
    }

    if (name === 'subagent_stop') {
      try {
        const r = await postInternal('/_internal/subagent/stop', {
          session,
          agentId: args.agent_id || args.agentId || '',
        });
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(r) }],
            ...(r.ok ? {} : { isError: true }),
          },
        });
      } catch (err) {
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `停止子代理失败：${err.message}` }], isError: true },
        });
      }
    }

    if (name === 'read_session') {
      try {
        const r = await postInternal('/_internal/session/read', {
          sessionId: args.session_id || args.sessionId || '',
          maxTurns: args.max_turns ?? args.maxTurns,
          fromTurn: args.from_turn ?? args.fromTurn,
          query: args.query,
        });
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(r) }],
            ...(r.ok ? {} : { isError: true }),
          },
        });
      } catch (err) {
        return sendMsg({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `读取历史会话失败：${err.message}` }], isError: true },
        });
      }
    }

    return sendMsg({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: `Unknown tool: ${name}` }],
        isError: true,
      },
    });
  }

  return sendMsg({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}

let inBuf = Buffer.alloc(0);

function pumpBuffer() {
  while (inBuf.length > 0) {
    // Support Content-Length framed MCP if client sends headers
    const headPreview = inBuf.slice(0, 32).toString('utf8');
    if (/^Content-Length:\s*\d+/i.test(headPreview)) {
      useContentLength = true;
      const sepIdx = inBuf.indexOf('\r\n\r\n');
      const altIdx = sepIdx >= 0 ? sepIdx : inBuf.indexOf('\n\n');
      const sepLen = sepIdx >= 0 ? 4 : 2;
      if (altIdx < 0) return;
      const headerStr = inBuf.slice(0, altIdx).toString('utf8');
      const m = headerStr.match(/Content-Length:\s*(\d+)/i);
      const len = m ? Number(m[1]) : 0;
      if (inBuf.length < altIdx + sepLen + len) return;
      const bodyBuf = inBuf.slice(altIdx + sepLen, altIdx + sepLen + len);
      inBuf = inBuf.slice(altIdx + sepLen + len);
      try {
        handleRequest(JSON.parse(bodyBuf.toString('utf8')));
      } catch { /* ignore */ }
      continue;
    }

    // Standard newline-delimited JSON-RPC stdio
    const nl = inBuf.indexOf(10);
    if (nl < 0) return;
    const line = inBuf.slice(0, nl).toString('utf8').trim();
    inBuf = inBuf.slice(nl + 1);
    if (!line) continue;
    try {
      handleRequest(JSON.parse(line));
    } catch { /* ignore */ }
  }
}

process.stdin.on('data', (chunk) => {
  inBuf = Buffer.concat([inBuf, chunk]);
  pumpBuffer();
});
process.stdin.on('end', () => process.exit(0));
