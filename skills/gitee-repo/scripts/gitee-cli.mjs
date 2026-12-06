#!/usr/bin/env node
import http from 'node:http';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eqIdx = a.indexOf('=');
      if (eqIdx > 2) {
        flags[a.slice(2, eqIdx)] = a.slice(eqIdx + 1);
      } else {
        const k = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[k] = next;
          i++;
        } else {
          flags[k] = true;
        }
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

function postInternal(port, payload) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/_internal/gitee',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(data),
        },
        timeout: 125000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          try { resolve(JSON.parse(raw)); } catch { resolve({ ok: false, raw }); }
        });
      },
    );
    req.on('error', (err) => {
      const code = err?.code || '';
      if (code === 'ECONNREFUSED' || code === 'EPERM' || code === 'EACCES') {
        reject(new Error(`无法连接本机 Gitee 代理 (127.0.0.1:${port}, ${code})：若当前命令在沙箱中运行，请改用 BypassSandbox: true 后重试`));
        return;
      }
      reject(err);
    });
    req.on('timeout', () => { req.destroy(new Error('请求本地 Gitee 代理超时')); });
    req.write(data);
    req.end();
  });
}

function buildPayload(positionals, flags) {
  const cmd = String(positionals[0] || 'status').trim();
  const base = {
    session: process.env.AGY_SESSION_ID || '',
    cwd: String(flags.cwd || process.cwd()),
  };
  switch (cmd) {
    case 'status':
    case 'me':
      return { ...base, action: cmd };
    case 'repos':
      return { ...base, action: 'repos', q: flags.q || '', owner: flags.owner || '', page: flags.page || 1, per_page: flags.limit || 20 };
    case 'repo':
    case 'branches':
      return { ...base, action: cmd, repo: positionals[1] || flags.repo || '' };
    case 'tree':
      return { ...base, action: 'tree', repo: positionals[1] || flags.repo || '', path: positionals[2] || flags.path || '', ref: flags.ref || '' };
    case 'file':
      return { ...base, action: 'file', repo: positionals[1] || flags.repo || '', path: positionals[2] || flags.path || '', ref: flags.ref || '' };
    case 'issues':
      return { ...base, action: 'issues', repo: positionals[1] || flags.repo || '', state: flags.state || 'open', page: flags.page || 1 };
    case 'create-issue':
      return { ...base, action: 'create_issue', repo: positionals[1] || flags.repo || '', title: flags.title || '', body: flags.body || '', labels: flags.labels || '' };
    case 'comment-issue':
      return { ...base, action: 'comment_issue', repo: positionals[1] || flags.repo || '', number: positionals[2] || flags.number || '', body: flags.body || '' };
    case 'prs':
      return { ...base, action: 'prs', repo: positionals[1] || flags.repo || '', state: flags.state || 'open', page: flags.page || 1 };
    case 'pr':
      return { ...base, action: 'pr_detail', repo: positionals[1] || flags.repo || '', number: positionals[2] || flags.number || '' };
    case 'create-pr':
      return { ...base, action: 'create_pr', repo: positionals[1] || flags.repo || '', title: flags.title || '', head: flags.head || '', base: flags.base || '', body: flags.body || '' };
    case 'comment-pr':
      return { ...base, action: 'comment_pr', repo: positionals[1] || flags.repo || '', number: positionals[2] || flags.number || '', body: flags.body || '' };
    case 'clone':
      return {
        ...base,
        action: 'clone',
        repo: positionals[1] || flags.repo || '',
        targetDir: flags.dir || positionals[2] || '',
        branch: flags.branch || '',
        addWorkspace: Boolean(flags['add-workspace']),
      };
    case 'api': {
      let bodyObj = null;
      if (flags.json) bodyObj = JSON.parse(String(flags.json));
      return {
        ...base,
        action: 'api',
        method: String(positionals[1] || 'GET').toUpperCase(),
        path: String(positionals[2] || '/user'),
        body: bodyObj,
      };
    }
    default:
      throw new Error(`未知命令: ${cmd}`);
  }
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const port = Number(flags.port || process.env.AGY_ACP_PORT || 7791) || 7791;
  const payload = buildPayload(positionals, flags);
  const res = await postInternal(port, payload);
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  if (!res?.ok) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(String(err?.message || err) + '\n');
  process.exitCode = 1;
});
