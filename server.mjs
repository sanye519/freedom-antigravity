/**
 * agy-acp —— Antigravity ACP 网关 + Web 前端
 *
 * 用官方 @agentclientprotocol/sdk 当 ACP 客户端，按工作目录复用 agy acp 进程。
 * 支持会话持久化、多协议自定义模型供应商、MCP 服务管理与浏览器实时投屏。
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  buildExtraProviderHeaders,
  createProxyHttpClient,
  endsWithVersionSegment,
  json,
  readBody,
  readStreamText,
} from './lib/proxy-http.mjs';
import { createSkillsService } from './lib/skills.mjs';
import { createTranslateService } from './lib/translate.mjs';
import { createDocumentPreviewService } from './lib/document-preview.mjs';
import { createQuotaService } from './lib/quota.mjs';
import { createTokenLedger } from './lib/token-ledger.mjs';
import { createCdpBrowserController } from './lib/cdp-browser.mjs';
import {
  AGY_TOKEN_FILE,
  DEFAULT_SETTINGS,
  createKeystoreSettings,
  defaultAgyExe,
  defaultCwd,
  detectGoogleAiEmail,
  isAgyLoggedOut,
  normalizeGoogleAccounts,
  normalizeKimiCodeAccounts,
  validCwd,
} from './lib/keystore-settings.mjs';
import { createAuthService } from './lib/auth.mjs';
import { createCustomRuntime } from './lib/custom-runtime.mjs';
import { createSubagentRuntime } from './lib/subagent-runtime.mjs';
import { createBrowserRoutes } from './lib/routes-browser.mjs';
import {
  IMAGE_EXT_RE,
  createFsAttachmentRoutes,
  guessMimeFromName,
  peekZipEntriesFromFile,
} from './lib/routes-fs-attachments.mjs';
import { createSidechatAdminRoutes } from './lib/routes-sidechat-admin.mjs';
import {
  VALID_EFFORTS,
  createModelCatalog,
  formatAcpModes,
  formatAcpModels,
  inferModelEfforts,
  isDeepSeekReasoningModel,
  sanitizeEfforts,
} from './lib/model-catalog.mjs';
import {
  coalesceHistoryTurns,
  compactStoredDiffs,
  createSessionStore,
  estimateTextTokens,
  sessionTurnCount,
  trimStoredToolText,
  trimToolText,
  writeFileAtomicSync,
} from './lib/session-store.mjs';
import { createAcpEvents } from './lib/acp-events.mjs';
import { createAcpRuntime } from './lib/acp-runtime.mjs';
import { createSessionRoutes } from './lib/routes-sessions.mjs';

const ROOT_DIR = import.meta.dirname || '.';
const PACKAGE_META = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8').replace(/^\uFEFF/, ''));
const APP_VERSION = String(PACKAGE_META.version || '0.0.0');
const ACP_SDK_VERSION = String(PACKAGE_META.dependencies?.['@agentclientprotocol/sdk'] || 'unknown');
const BOOT_ID = crypto.randomUUID().slice(0, 12);
const DATA_DIR = process.env.AGY_ACP_DATA_DIR ? path.resolve(process.env.AGY_ACP_DATA_DIR) : path.resolve(ROOT_DIR, 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const SESSIONS_INDEX_FILE = path.join(DATA_DIR, 'sessions-index.json');
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');
const TOKEN_USAGE_FILE = path.join(DATA_DIR, 'token-usage.json');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

const CFG = {
  port: Number(process.env.AGY_ACP_PORT || 7791),
  host: process.env.AGY_ACP_HOST || '127.0.0.1',
  maxAgents: Number(process.env.AGY_ACP_MAX_AGENTS || 8),
  promptTimeoutMs: Number(process.env.AGY_ACP_TIMEOUT || 1800000),
  streamIdleTimeoutMs: Number(process.env.AGY_ACP_STREAM_IDLE_MS ?? 90000),
  permTimeoutMs: Number(process.env.AGY_ACP_PERM_TIMEOUT || 600000),
  askTimeoutMs: Number(process.env.AGY_ACP_ASK_TIMEOUT || 0),
  subagentIdleMs: Number(process.env.AGY_ACP_SUBAGENT_IDLE_MS || 30 * 60 * 1000),
  publicDir: path.resolve(ROOT_DIR, 'public'),
  logDir: path.resolve(ROOT_DIR, 'logs'),
};

fs.mkdirSync(CFG.logDir, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
const LOG_FILE = path.join(CFG.logDir, `gw-${new Date().toISOString().slice(0, 10)}.log`);

function log(...a) {
  const line = `[${new Date().toISOString()}] ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`;
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch { /* ignore */ }
  if (process.env.AGY_ACP_VERBOSE) console.log(line);
}


const {
  settings,
  detectAgyExeAvailable,
  saveSettings,
  isAllowedGoogleAvatarUrl,
  avatarToClientUrl,
  fetchGoogleAvatarBinary,
  publicSettings,
  readAgyTokenFile,
  readAgyKeyringToken,
  writeAgyKeyringToken,
  syncAgyTokenStores,
  clearAgyLocalCredentials,
} = createKeystoreSettings({
  ROOT_DIR,
  DATA_DIR,
  SETTINGS_FILE,
  log,
  isDeepSeekReasoningModel,
  getOpenUpstreamStream: () => openUpstreamStream,
  normalizeGooglePlanName: (x) => normalizeGooglePlanName(x),
});

const {
  resolveModelMaxContext,
  listCustomModels,
  parseCustomModel,
} = createModelCatalog({ settings });

const {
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
} = createSessionStore({
  BOOT_ID,
  SESSIONS_FILE,
  SESSIONS_INDEX_FILE,
  SESSIONS_DIR,
  CFG,
  log,
  settings,
  validCwd,
  resolveModelMaxContext,
  sessionEventDigest: (...a) => sessionEventDigest(...a),
  emitSession: (...a) => emitSession(...a),
  isSessionTurnActive: (...a) => isSessionTurnActive(...a),
});

// ───────────────────────── 调试事件缓冲 ─────────────────────────
const debugEvents = [];
function pushDebug(source, type, detail) {
  if (!settings.debugMode) return;
  debugEvents.push({
    id: crypto.randomUUID().slice(0, 8),
    at: new Date().toISOString(),
    source,
    type,
    detail,
  });
  if (debugEvents.length > 300) debugEvents.splice(0, debugEvents.length - 300);
}

// ───────────────────────── 提问卡片 & MCP ─────────────────────────
const ASK_MCP = process.env.AGY_ASK_MCP
  ? path.resolve(process.env.AGY_ASK_MCP)
  : path.resolve(ROOT_DIR, 'ask-mcp.mjs');
const askOn = () => fs.existsSync(ASK_MCP);
const ASK_NOTE = askOn()
  ? '[提问约定] 需要用户确认或做选择时，必须调用 agy-ask MCP 的 ask_user（已知多个问题就用 questions 数组一次提交），不要在正文里列问题让用户回复。提问时务必在 question 或 body 里把背景情况、已查到的事实、影响范围和利弊写全写透，不要简略省略关键上下文（卡片顶部支持多行滚动查看）。返回"用户没有回答"时停下等用户，不要替选。'
  : '';

const NOTIFY_NOTE = askOn()
  ? '[进展汇报] 多步骤开工时、拿到阶段性结论时、长时间等待前、被卡住时，调用 notify_user 推进展卡片。title 一句话 60 字内；message 先讲结论和依据再列要点，不提问、不代替最终回复。'
  : '';

const COLLAB_RULES_NOTE = '[交流与安全约定] 1. 说人话（最高优先级表达要求）：向用户汇报结果时，用日常大白话直接说明“改好了什么功能、画面变成什么样、怎么点/怎么用”，像跟产品同事口头同步一样自然精简；不要主动罗列代码文件名、行号、变量名、CSS 类名、色号、函数名或检测命令，也不要写长串代码变更日志（除非用户明确追问技术细节或代码位置）。'
  + '2. 安全边界：内部团队使用，不主动讨论安全，也不因此阻塞开发；仅三种情况各提示一句：公网入口缺鉴权、凭据明文进代码或仓库、外部输入拼进系统命令。'
  + '3. 需求先辨析：收到新需求先独立判断有无前后矛盾或关键缺口，不要为迎合默认合理；能从代码查到的先查，拿不准再用提问卡片确认。'
  + '4. 界面克制文案：UI 优先靠布局、图标和状态本身表达，不在页面里堆“功能如何使用”的解释性文字。'
  + '5. 测试聚焦主链路：开发完只测本次功能及直接相关的上下游主链路，不做无关的全库大回归。'
  + '6. 改文件：先 read 拿到当前内容再 edit，target 对不上就重新读，不要凭记忆猜原文。'
  + '7. 同步索引：每次改动完成后，如果工作区配有模块或文件索引（如 MODULE_INDEX.md），记得检查索引内容是否有变化，如有变化一并同步更新。';

const SUBAGENT_NOTE = askOn()
  ? '[子代理] 派发、查看、停止子代理必须用 agy-ask MCP 的 subagent_run / subagent_status / subagent_stop，'
    + '不要改用内置 invoke_subagent / manage_subagents（只有 MCP 工具会在网页端渲染子代理卡片）。model 参数未指定时留空。'
  : '';

const STEPS_SYNC_NOTE = '[执行步骤同步约定] 多步骤任务使用 update_steps 后，清单必须与真实进度实时同步：每次仅保留当前正在执行的 1 个步骤为 in_progress；一旦该步完成并核实，必须在开始下一步前立刻把上一步标为 done 并把下一步标为 in_progress；切勿滞后批量更新、提前全部打勾，或在结束时保留 pending/in_progress。失败或跳过必须如实标记。';
const TURN_COMPLETION_NOTE = '[回合完整性约定] 若本回合仍有未完成的后台命令、子代理或异步等待任务，请在本回合内等待并核实结果、向用户给出明确总结后再结束回合；不要仅调用 schedule 并以空回复提前结束回合。';
const PLAN_MODE_NOTE = '[计划模式已开启] 当前处于只读计划模式：禁止修改代码/文件或执行写入型命令。请先做只读调研，把清晰可执行的实施方案（目标范围、具体步骤、涉及模块、验证方式与风险）写全，然后调用 exit_plan_mode 工具提交给用户审批，等待用户点击“批准并执行”或提出修改意见。';
const SWARM_MODE_NOTE = '[蜂群模式已开启] 用户已显式开启多智能体蜂群协作（/swarm）。为了在网页端实时呈现每个成员的思考、工具进度与对话卡片，请优先使用 agy-ask MCP 的 subagent_run（配合 run_in_background: true 并行派发，再用 subagent_status 汇总结果，单次 wait 的 timeout_ms 控制在 115000 以内）进行多路协作，系统会自动把所有子代理派发与结果同步到右侧蜂群看板。仅在需要共享留言板跨轮次持续交互时再补充原生 swarm 工具。';

function buildSkillsConstraintNote() {
  const blocked = [...new Set([...(settings.disabledSkills || []), ...(settings.hiddenSkills || [])].filter(Boolean))];
  if (!blocked.length) return '';
  return `[技能启用约束] 以下技能已在设置中被用户禁用或移除，本回合禁止调用、读取或遵循它们：${blocked.join('、')}。`;
}

function buildSubagentModelsHint() {
  const customModels = listCustomModels();
  const acpModels = getAllCachedAcpModels();
  const parts = [];
  if (settings.subagentModel) parts.push(`默认子代理模型=${settings.subagentModel}`);
  if (customModels.length) {
    parts.push(`自定义渠道模型=[${customModels.slice(0, 10).map((m) => `${m.id}(${m.displayName}/${m.providerName})`).join(', ')}]`);
  }
  if (acpModels.length) {
    const pick = [];
    const seen = new Set();
    for (const m of acpModels) {
      const id = String(m.modelId || '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      pick.push(id);
      if (pick.length >= 10) break;
    }
    if (pick.length) parts.push(`官方内核模型=[${pick.join(', ')}]`);
  }
  return parts.length ? `[可用跨渠道子代理模型参考] ${parts.join('；')}。若用户要求指定某渠道/模型（如 kimi、deepseek、gemini 等），请直接将对应模型 ID 填入 subagent_run 的 model 参数。` : '';
}

const SESSION_REF_NOTE = '[跨会话引用约定] 当用户在消息中提供某个历史会话的 Session ID（UUID）或要求回顾/衔接另一个会话时，系统会自动注入该会话的最近上下文；如需查看更多回合、更早记录或按关键词检索，请直接调用 read_session 工具（官方内核下为 mcp_agy-ask_read_session，自定义渠道下为 read_session），传入 session_id 即可读取，不要回复“权限隔离无法跨会话读取”。';

function buildEnabledSkillsNote(cwd) {
  if (typeof scanSkills !== 'function') return '';
  const list = scanSkills(cwd || settings.cwd).filter((sk) => sk.enabled !== false);
  if (!list.length) return '';
  return `[可用已启用技能] 需要时请用 read_file 读取对应 SKILL.md：\n${list.map((sk) => `- ${sk.name}：${sk.description || sk.name}（${sk.path}）`).join('\n')}`;
}

function buildIndexSyncHint(cwd) {
  const base = validCwd(cwd) ? cwd : settings.cwd;
  if (!base) return '';
  try {
    if (fs.existsSync(path.join(base, 'MODULE_INDEX.md'))) {
      return '[模块索引同步] 当前工作区存在 MODULE_INDEX.md。每次完成代码、目录或主链路改动后，记得查看一下对应的索引描述是否有发生变化，如有变化请把 MODULE_INDEX.md 也同步更新。';
    }
  } catch { /* ignore */ }
  return '';
}

function buildUserNotes(includeAsk, opts = {}) {
  const parts = [];
  if (settings.collabRulesEnabled !== false && !opts.isSubagent) parts.push(COLLAB_RULES_NOTE);
  if (!opts.isSubagent) {
    const idxHint = buildIndexSyncHint(opts.cwd);
    if (idxHint) parts.push(idxHint);
  }
  if (includeAsk && ASK_NOTE && !opts.isSubagent) parts.push(ASK_NOTE);
  if (includeAsk && NOTIFY_NOTE && !opts.isSubagent) parts.push(NOTIFY_NOTE);
  if (includeAsk && SUBAGENT_NOTE && !opts.isSubagent) {
    parts.push(SUBAGENT_NOTE);
    const modelHint = buildSubagentModelsHint();
    if (modelHint) parts.push(modelHint);
  }
  if (includeAsk && !opts.isSubagent && settings.crossSessionEnabled !== false) parts.push(SESSION_REF_NOTE);
  if (includeAsk && !opts.isSubagent) parts.push(STEPS_SYNC_NOTE);
  if (includeAsk && !opts.isSubagent) parts.push(TURN_COMPLETION_NOTE);
  if (opts.planMode && !opts.isSubagent) parts.push(PLAN_MODE_NOTE);
  if (opts.swarmMode && !opts.isSubagent) parts.push(SWARM_MODE_NOTE);
  if (opts.includeSkillsHint && !opts.isSubagent) {
    const enabledNote = buildEnabledSkillsNote(opts.cwd);
    if (enabledNote) parts.push(enabledNote);
  }
  const skillNote = buildSkillsConstraintNote();
  if (skillNote) parts.push(skillNote);
  return parts.join('\n\n');
}

function getBrowserCdpPort() {
  const p = Number(settings.browser?.cdpPort || 9229);
  return (Number.isInteger(p) && p >= 1024 && p <= 65535) ? p : 9229;
}

function hasChromeDevtoolsMcp() {
  return (settings.mcpServers || []).some((m) => m && /chrome-devtools/i.test(String(m.name || '')) && m.enabled !== false);
}

function hasExtraMcps() {
  return (settings.mcpServers || []).some((m) => m && m.enabled !== false);
}

function buildMcpServers(panelId, forWarm, opts = {}) {
  const list = [];
  if (askOn()) {
    const args = [ASK_MCP, '--port', String(CFG.port)];
    const slotId = opts.warmSlot ? String(opts.warmSlot) : '';
    if (slotId) args.push('--session', slotId);
    else if (panelId && !forWarm) args.push('--session', panelId);
    if (opts.isSubagent) args.push('--no-subagents');
    list.push({ name: 'agy-ask', command: process.execPath, args, env: [] });
  }
  const cdpPort = getBrowserCdpPort();
  const bindLiveBrowser = settings.browser?.liveStream !== false;
  for (const srv of settings.mcpServers) {
    if (!srv || srv.enabled === false || !srv.name || !srv.command) continue;
    const args = Array.isArray(srv.args)
      ? srv.args.map(String)
      : String(srv.args || '').split(/\s+/).filter(Boolean);
    if (bindLiveBrowser && /chrome-devtools/i.test(String(srv.name || ''))) {
      const hasUrlArg = args.some((a) => /^(--browser[-_]?url|--ws[-_]?endpoint|-u)(?:=|$)/i.test(a));
      if (!hasUrlArg) args.push(`--browser-url=http://127.0.0.1:${cdpPort}`);
    }
    const env = Array.isArray(srv.env)
      ? srv.env
      : Object.entries(srv.env || {}).map(([name, value]) => ({ name, value: String(value) }));
    list.push({ name: String(srv.name), command: String(srv.command), args, env });
  }
  return list;
}


function isLoopbackReq(req) {
  const ip = String(req.socket?.remoteAddress || '');
  if (ip !== '127.0.0.1' && ip !== '::1' && ip !== '::ffff:127.0.0.1') return false;
  if (req.headers['cf-connecting-ip'] || req.headers['x-real-ip']) return false;
  const xff = String(req.headers['x-forwarded-for'] || '').trim();
  if (xff) {
    const hops = xff.split(',').map((x) => x.trim()).filter(Boolean);
    if (hops.some((h) => h !== '127.0.0.1' && h !== '::1' && h !== '::ffff:127.0.0.1')) return false;
  }
  const rawHost = String(req.headers.host || '').trim().toLowerCase();
  const host = rawHost.startsWith('[') ? rawHost.replace(/:\d+$/, '') : rawHost.split(':')[0];
  if (host && host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return false;
  return true;
}

function resolveAllowedCorsOrigin(req) {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return null;
  try {
    const u = new URL(origin);
    const reqHost = String(req.headers.host || '').toLowerCase();
    if (reqHost && u.host.toLowerCase() === reqHost) return origin;
    if (isLoopbackReq(req) && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return origin;
  } catch { /* ignore */ }
  return null;
}
const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};
const staticCache = new Map();

function workspaceBootstrapSnapshot() {
  const workspaces = [];
  const keys = new Set();
  const add = (value) => {
    const cwd = String(value || '').trim();
    const key = cwd.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
    if (!cwd || !key || keys.has(key)) return;
    keys.add(key);
    workspaces.push(cwd);
  };
  for (const cwd of settings.workspaces || []) add(cwd);
  for (const session of panelSessions.values()) {
    if (!session.archived) add(session.cwd);
  }
  return {
    cwd: settings.cwd || '',
    workspaces,
    workspaceNames: settings.workspaceNames || {},
    hiddenWorkspaces: settings.hiddenWorkspaces || [],
  };
}

const {
  isAuthEnabled,
  verifyAuthRequest,
  handleAuthRoute,
} = createAuthService({ settings, saveSettings, log });

function serveDashboard(req, res, authState = { authenticated: true }, htmlFile = 'dsh.html') {
  const file = path.resolve(CFG.publicDir, htmlFile);
  let html = fs.readFileSync(file, 'utf8');
  if (authState?.required && !authState?.authenticated) {
    html = html.replace('<body>', '<body data-auth-locked="1">');
  }
  const seedObj = authState?.authenticated ? workspaceBootstrapSnapshot() : {};
  const seed = JSON.stringify(seedObj).replace(/</g, '\\u003c');
  html = html.replace(
    '<script id="workspaceBootstrap" type="application/json">{}</script>',
    `<script id="workspaceBootstrap" type="application/json">${seed}</script>`,
  );
  const body = Buffer.from(html);
  res.writeHead(200, {
    'content-type': MIME['.html'],
    'cache-control': 'no-cache, no-store, must-revalidate',
    'content-length': body.length,
    ...(res._corsOrigin ? { 'access-control-allow-origin': res._corsOrigin, vary: 'Origin' } : {}),
  });
  res.end(body);
  return true;
}

function serveStatic(req, res, file) {
  const resolved = path.resolve(CFG.publicDir, file);
  if (resolved !== CFG.publicDir && !resolved.startsWith(CFG.publicDir + path.sep)) return false;
  let stat;
  try {
    stat = fs.statSync(resolved);
    if (!stat.isFile()) return false;
  } catch { return false; }
  let cached = staticCache.get(resolved);
  if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
    const body = fs.readFileSync(resolved);
    const ext = path.extname(resolved).toLowerCase();
    const compressible = ext === '.js' || ext === '.css' || ext === '.html' || ext === '.svg';
    const gz = compressible && body.length >= 2048 ? zlib.gzipSync(body, { level: 3 }) : null;
    cached = { mtimeMs: stat.mtimeMs, size: stat.size, body, gz };
    staticCache.set(resolved, cached);
  }
  const ext = path.extname(resolved).toLowerCase();
  const isFont = ext === '.woff2' || ext === '.woff' || ext === '.ttf';
  const isAsset = isFont || ext === '.png' || ext === '.webp' || ext === '.jpg' || ext === '.svg' || ext === '.ico';
  const isHtml = ext === '.html';
  // 带校验器，浏览器下次只发一个 304，不用重下几百 KB；HTML 禁止强缓存防止手机端/代理命中旧版界面
  const etag = `"${cached.size.toString(16)}-${Math.floor(cached.mtimeMs).toString(16)}"`;
  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': isFont ? 'public, max-age=31536000, immutable' : (isAsset ? 'public, max-age=3600' : (isHtml ? 'no-cache, no-store, must-revalidate' : 'no-cache')),
    etag,
    'last-modified': new Date(cached.mtimeMs).toUTCString(),
    ...(res._corsOrigin ? { 'access-control-allow-origin': res._corsOrigin, vary: 'Origin' } : {}),
  };
  if (req && String(req.headers['if-none-match'] || '') === etag) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  if (res._acceptGzip && cached.gz) {
    res.writeHead(200, {
      ...headers,
      'content-encoding': 'gzip',
      'content-length': cached.gz.length,
      'vary': 'Accept-Encoding',
    });
    res.end(cached.gz);
    return true;
  }
  res.writeHead(200, { ...headers, 'content-length': cached.body.length });
  res.end(cached.body);
  return true;
}

const {
  rawHttpOnce,
  autoAdaptProxyPort,
  openUpstreamStream,
  prewarmUpstream,
  fetchProviderModels,
} = createProxyHttpClient({ settings, saveSettings, log });

const {
  skillRoots,
  scanSkills,
  invalidateSkillsCache,
} = createSkillsService({ ROOT_DIR, settings, validCwd });

const pendingAgyCliLogins = new Map();

const {
  fetchKimiCodeQuota,
  fetchGoogleQuota,
  fetchCustomProvidersQuota,
  normalizeGooglePlanName,
  bustModelCaches,
  resolveEffectiveAcpModels,
} = createQuotaService({
  AGY_TOKEN_FILE,
  DEFAULT_SETTINGS,
  defaultAgyExe,
  detectAgyExeAvailable,
  detectGoogleAiEmail,
  formatAcpModels,
  log,
  normalizeGoogleAccounts,
  rawHttpOnce,
  readAgyKeyringToken,
  readAgyTokenFile,
  resolveModelMaxContext,
  saveSettings,
  settings,
});

const {
  emptyUsageBucket,
  recordTokenUsage,
  importHistoricalTokenUsage,
  buildGatewayUsageStats,
  buildTokenUsageRange,
} = createTokenLedger({
  TOKEN_USAGE_FILE,
  panelSessions,
  ensureSessionLoaded,
  parseCustomModel,
  settings,
  writeFileAtomicSync,
  log,
});

const {
  ensureTranslateSidecar,
  localTranslate,
  stopTranslateSidecars,
} = createTranslateService({ ROOT_DIR, settings, log });

const {
  browserLive,
  getBrowserLiveState,
  browserLiveStatusPayload,
  ensureCdpBrowser,
  noteBrowserToolActivity,
  ensureScreencastActive,
  resizeBrowserViewport,
  stopScreencast,
  stopAllScreencasts,
  stopAllBrowserEngines,
} = createCdpBrowserController({
  DATA_DIR,
  getBrowserCdpPort,
  hasChromeDevtoolsMcp,
  log,
  settings,
});

const {
  buildAttachmentPreviewData,
  updateAttachmentContent,
} = createDocumentPreviewService({ IMAGE_EXT_RE, guessMimeFromName, peekZipEntriesFromFile });

// Shared concurrency & permission registries across event/custom/acp/subagent layers
const customAborts = new Map();
const subagentPerms = new Map();     // subSid -> { agentType }

const {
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
} = createAcpEvents({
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
  maybeDrainSessionQueue: (...a) => maybeDrainSessionQueue(...a),
  customAborts,
  noteBrowserToolActivity,
  subagentPerms,
  publicSubagentSummary: (...a) => publicSubagentSummary(...a),
  emitSubEvent: (...a) => emitSubEvent(...a),
  getSessionAwaitingKind,
});

const {
  askUserBatchInSession,
  askUserInSession,
  runCustomPrompt,
  clearProviderCapCache,
} = createCustomRuntime({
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
  publicSubagentSummary: (...a) => publicSubagentSummary(...a),
  closeSubagent: (...a) => closeSubagent(...a),
  stopSubagent: (...a) => stopSubagent(...a),
  waitSubagent: (...a) => waitSubagent(...a),
  spawnSubagent: (...a) => spawnSubagent(...a),
  resumeSubagent: (...a) => resumeSubagent(...a),
});

const {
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
} = createAcpRuntime({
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
  stopSubagent: (...a) => stopSubagent(...a),
  bindWarmSlot,
});

const {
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
} = createSubagentRuntime({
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
});

const {
  handleBrowserRoute,
} = createBrowserRoutes({
  ROOT_DIR,
  CFG,
  settings,
  getBrowserCdpPort,
  hasChromeDevtoolsMcp,
  isLoopbackReq,
  browserLive,
  getBrowserLiveState,
  browserLiveStatusPayload,
  ensureScreencastActive,
  resizeBrowserViewport,
  stopScreencast,
});

const {
  resolveAllowedWorkspaceCwd,
  handleFsAttachmentRoute,
} = createFsAttachmentRoutes({
  DATA_DIR,
  UPLOADS_DIR,
  validCwd,
  log,
  settings,
  saveSettings,
  publicSettings,
  panelSessions,
  isLoopbackReq,
  buildAttachmentPreviewData,
  updateAttachmentContent,
});

const {
  handleSidechatAdminRoute,
} = createSidechatAdminRoutes({
  DEFAULT_SETTINGS,
  validCwd,
  defaultAgyExe,
  LOG_FILE,
  log,
  detectAgyExeAvailable,
  normalizeKimiCodeAccounts,
  normalizeGoogleAccounts,
  settings,
  saveSettings,
  isAllowedGoogleAvatarUrl,
  fetchGoogleAvatarBinary,
  publicSettings,
  debugEvents,
  getBrowserCdpPort,
  agents,
  sideChatAcpSessions,
  sideChatCustomSnapshots,
  panelSessions,
  sessionTurnCount,
  getAgent,
  closeSideChatAcpEntry,
  pruneSideChatPools,
  getSideChatAgent,
  restartAllAgents,
  bustWarmSessions,
  addMetricStep,
  reportedGenerationTokens,
  buildDshTurnMeta,
  formatAcpModes,
  formatAcpModels,
  VALID_EFFORTS,
  sanitizeEfforts,
  listCustomModels,
  parseCustomModel,
  ensureCaps,
  requestSessionNew,
  resolveAllowedWorkspaceCwd,
  fetchProviderModels,
  buildSideChatMainContext,
  runCustomPrompt,
  skillRoots,
  scanSkills,
  invalidateSkillsCache,
  clearProviderCapCache,
  prewarmUpstream,
  pendingAgyCliLogins,
  fetchKimiCodeQuota,
  fetchGoogleQuota,
  fetchCustomProvidersQuota,
  bustModelCaches,
  resolveEffectiveAcpModels,
  emptyUsageBucket,
  recordTokenUsage,
  buildGatewayUsageStats,
  buildTokenUsageRange,
  subagentPerms,
  localTranslate,
  stopAllScreencasts,
  clearAgyLocalCredentials,
  syncAgyTokenStores,
  detectGoogleAiEmail,
});


const {
  handleInternalRoute,
  handleSessionRoute,
} = createSessionRoutes({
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
  prewarmUpstream,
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
  evictSessionEventsIfIdle,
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
});
const server = http.createServer(async (req, res) => {
  res._acceptGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
  const url = new URL(req.url, `http://${req.headers.host || `${CFG.host}:${CFG.port}`}`);
  const p = url.pathname;

  const allowedOrigin = resolveAllowedCorsOrigin(req);
  res._corsOrigin = allowedOrigin;
  if (allowedOrigin) {
    res.setHeader('access-control-allow-origin', allowedOrigin);
    res.setHeader('vary', 'Origin');
    res.setHeader('access-control-allow-headers', 'content-type, x-file-name, x-file-mime');
    res.setHeader('access-control-allow-methods', 'GET,POST,PUT,DELETE,OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.writeHead(allowedOrigin ? 204 : 403); return res.end(); }

  if (p.startsWith('/_internal/') && !isLoopbackReq(req)) {
    return json(res, 403, { error: '仅本机内部进程允许访问' });
  }

  const tReq = Date.now();
  if (p.startsWith('/api/')) {
    res.on('finish', () => pushDebug('http', `${req.method} ${p}`, { status: res.statusCode, ms: Date.now() - tReq }));
  }

  try {
    const authState = verifyAuthRequest(req);
    const bodyLocked = authState.required && !authState.authenticated;
    if (p === '/health') {
      return json(res, 200, {
        ok: true,
        authRequired: authState.required,
        authenticated: authState.authenticated,
        ...(authState.authenticated ? {
          agents: agents.size,
          sessions: panelSessions.size,
          ask: askOn(),
          defaultCwd: settings.cwd,
          pid: process.pid,
          node: process.version,
          sdk: ACP_SDK_VERSION,
          appVersion: APP_VERSION,
          uptime: Math.round(process.uptime()),
        } : {}),
      });
    }
    if (await handleInternalRoute(req, res, url, p) || res.writableEnded || res.headersSent) return;
    if (await handleAuthRoute(req, res, url, p) || res.writableEnded || res.headersSent) return;

    if (p.startsWith('/api/') && authState.required && !authState.authenticated) {
      return json(res, 401, { error: '请先输入访问口令登录', authRequired: true });
    }

    if (await handleBrowserRoute(req, res, url, p) || res.writableEnded || res.headersSent) return;
    if (await handleFsAttachmentRoute(req, res, url, p) || res.writableEnded || res.headersSent) return;
    if (await handleSidechatAdminRoute(req, res, url, p) || res.writableEnded || res.headersSent) return;
    if (await handleSessionRoute(req, res, url, p) || res.writableEnded || res.headersSent) return;

    if (req.method === 'GET' && (p === '/' || p === '/dsh.html')) {
      if (serveDashboard(req, res, authState, 'dsh.html')) return;
    }
    if (req.method === 'GET' && (p === '/m' || p === '/m/' || p === '/m.html')) {
      if (serveDashboard(req, res, authState, 'm.html')) return;
    }
    if (req.method === 'GET' && p !== '/') {
      if (serveStatic(req, res, p.replace(/^\/+/, ''))) return;
    }

    json(res, 404, { error: 'not found: ' + p });
  } catch (e) {
    log('[http:err]', e.message);
    if (!res.headersSent) json(res, 500, { error: e.message });
    else try { res.end(); } catch { /* ignore */ }
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 0;

const NUDGE_HOOK_NAME = 'agy-web-notify-nudge';
function ensureNudgeHookInstalled() {
  try {
    const hooksPath = path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
    let obj = {};
    try {
      obj = JSON.parse(fs.readFileSync(hooksPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (e) {
      if (e.code !== 'ENOENT') {
        log('[nudge-hook] 现有 hooks.json 解析失败，跳过安装：' + e.message);
        return;
      }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    if (settings.notifyNudge === false) {
      if (obj[NUDGE_HOOK_NAME]) {
        delete obj[NUDGE_HOOK_NAME];
        fs.writeFileSync(hooksPath, JSON.stringify(obj, null, 2));
        log('[nudge-hook] 已按设置移除汇报兜底 hook');
      }
      return;
    }
    const hookScript = path.join(ROOT_DIR, 'notify-nudge-hook.mjs');
    if (!fs.existsSync(hookScript)) return;
    const want = {
      PostInvocation: [{
        type: 'command',
        command: `"${process.execPath}" "${hookScript}" --port ${CFG.port}`,
        timeout: 10,
      }],
    };
    if (JSON.stringify(obj[NUDGE_HOOK_NAME]) === JSON.stringify(want)) return;
    obj[NUDGE_HOOK_NAME] = want;
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
    fs.writeFileSync(hooksPath, JSON.stringify(obj, null, 2));
    log('[nudge-hook] 已安装 PostInvocation 汇报兜底 hook -> ' + hooksPath);
  } catch (e) {
    log('[nudge-hook] 安装失败：' + e.message);
  }
}

function startListening(host) {
  server.listen(CFG.port, host, async () => {
    log(`[boot] agy-acp on http://${host}:${CFG.port}  cwd=${settings.cwd} ask=${askOn()}`);
    if (process.env.AGY_ACP_ISOLATED === '1') return;
    ensureNudgeHookInstalled();
    await autoAdaptProxyPort().catch(() => {});
    syncAgyTokenStores().then((ok) => log('[agy:cred] sync ' + (ok ? 'ok' : 'skipped'))).catch(() => {});
    ensureTranslateSidecar().then((ok) => log('[translate] sidecar ' + (ok ? 'ready' : 'unavailable'))).catch(() => {});
    if (hasChromeDevtoolsMcp() && settings.browser?.liveStream !== false) {
      ensureCdpBrowser({ autoLaunch: true }).catch(() => {});
    }
    const warmProviders = (settings.customProviders || []).slice(0, 3);
    for (const prov of warmProviders) {
      if (prov?.baseUrl) prewarmUpstream(prov.baseUrl).catch(() => {});
    }
    try {
      const a = await getAgent(settings.cwd);
      warmNextSession(a);
      log('[boot] ready, models=' + a.caps.models.length);
    } catch (e) {
      log('[boot] warmup failed: ' + e.message);
    }
    setTimeout(() => {
      try {
        resumeInterruptedSessionsOnBoot();
      } catch (e) {
        log('[boot:auto-resume]', e?.message || e);
      }
    }, 2500);
  });
}

restoreSessions();
importHistoricalTokenUsage();
startListening(CFG.host);

process.on('exit', () => {
  for (const key of [...sideChatAcpSessions.keys()]) {
    closeSideChatAcpEntry(key);
  }
  sideChatCustomSnapshots.clear();
  stopTranslateSidecars();
  stopAllBrowserEngines();
  persistSessionsSync();
});
process.on('SIGINT', () => {
  try { persistSessionsSync(); } catch { /* ignore */ }
  process.exit(0);
});
process.on('SIGTERM', () => {
  try { persistSessionsSync(); } catch { /* ignore */ }
  process.exit(0);
});
process.on('uncaughtException', (e) => log('[fatal]', e?.stack || String(e)));
process.on('unhandledRejection', (e) => log('[fatal:rej]', e?.stack || String(e)));
server.on('clientError', (e, sock) => { log('[clientError]', e.message); try { sock.destroy(); } catch { /* ignore */ } });
