#!/usr/bin/env node
/**
 * agy PostInvocation hook：进展汇报兜底提醒（对齐 Kimi Code 的 notify nudge）。
 *
 * agy 内核在每次工具调用批次结束后调用本脚本（stdin 收 JSON）。
 * 脚本询问反重力cli 网关：自上次 notify_user / 用户消息以来是否已连续执行
 * 8 轮以上工具调用且期间没提醒过；是则返回 injectSteps 系统消息，提醒模型
 * 立即调用 notify_user 向用户同步进展。任何异常都输出 {}（fail-open，不影响任务）。
 */
import http from 'node:http';

function parsePort(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) return Number(argv[i + 1]) || 0;
  }
  return Number(process.env.AGY_ACP_PORT || 0);
}

const port = parsePort(process.argv.slice(2));

function done(obj) {
  process.stdout.write(JSON.stringify(obj || {}));
  process.exit(0);
}

let buf = '';
process.stdin.on('data', (c) => { buf += c.toString(); });
process.stdin.on('end', () => {
  if (!port) return done({});
  let input = {};
  try { input = JSON.parse(buf || '{}'); } catch { return done({}); }
  const payload = JSON.stringify({
    conversationId: input.conversationId || '',
    invocationNum: input.invocationNum ?? null,
  });
  const req = http.request(
    {
      hostname: '127.0.0.1',
      port,
      path: '/_internal/nudge-check',
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      timeout: 3000,
    },
    (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const r = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (r && r.nudge) {
            return done({
              injectSteps: [{
                systemMessage: {
                  systemMessage:
                    `你已经连续执行了 ${r.rounds || '多'} 轮工具调用，但一直没向用户同步进展——用户从开工起就没再看到任何消息。`
                    + '请立即调用 notify_user（agy-ask MCP 提供）发一条进展卡片：title 用一句话概括目前的结论或所处阶段，'
                    + 'message 先两三句讲清已确认的结果和依据，再用要点列出细节和你接下来要做什么。'
                    + '发完后继续当前任务，不要因此中断或提前结束回合。',
                },
              }],
            });
          }
          return done({});
        } catch { return done({}); }
      });
    },
  );
  req.on('timeout', () => { req.destroy(); done({}); });
  req.on('error', () => done({}));
  req.write(payload);
  req.end();
});
process.stdin.on('error', () => done({}));
