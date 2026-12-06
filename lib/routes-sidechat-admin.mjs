import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { json, readBody } from './proxy-http.mjs';
import { normalizeGiteeBaseUrl, verifyGiteeToken } from './gitee.mjs';

export function createSidechatAdminRoutes({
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
  bustWarmSessions = () => {},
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
  invalidateSkillsCache = () => {},
  clearProviderCapCache = () => {},
  prewarmUpstream = () => Promise.resolve(false),
  pendingAgyCliLogins,
  fetchKimiCodeQuota,
  fetchGoogleQuota,
  fetchCustomProvidersQuota = async () => [],
  bustModelCaches,
  resolveEffectiveAcpModels,
  emptyUsageBucket,
  recordTokenUsage,
  buildGatewayUsageStats,
  buildTokenUsageRange,
  subagentPerms,
  localTranslate,
  stopAllScreencasts,
  clearAgyLocalCredentials = async () => {},
  syncAgyTokenStores = async () => false,
  detectGoogleAiEmail = () => '',
}) {
  const isLoggedOut = () => Boolean(settings.account?.loggedOut) && !String(settings.activeGoogleAccountId || '').trim();

  async function handleSidechatAdminRoute(req, res, url, p) {
    if (p === '/api/state' && req.method === 'GET') {
      let acpModels = [];
      let acpModes = formatAcpModes([]);
      let commands = [];
      let agyReady = false;
      let agyError = null;
      let activeAgent = null;
      if (isLoggedOut()) {
        agyError = '当前未登录反重力 CLI 账号';
      } else {
        try {
          activeAgent = await getAgent(settings.cwd);
          const caps = await ensureCaps(activeAgent);
          if (caps.modes?.length) acpModes = formatAcpModes(caps.modes);
          commands = activeAgent.caps.commands || [];
          agyReady = true;
        } catch (e) {
          agyError = e.message;
        }
      }
      acpModels = await resolveEffectiveAcpModels(activeAgent, { force: false }).catch(() => (isLoggedOut() ? [] : formatAcpModels(activeAgent?.caps?.models || [])));
      const models = [...acpModels, ...listCustomModels()];
      return json(res, 200, {
        cwd: settings.cwd,
        agyReady,
        agyError,
        agyExe: settings.agyExe,
        models,
        modes: acpModes,
        commands,
        settings: publicSettings(),
        gatewayTotals: [...panelSessions.values()].reduce((acc, s) => {
          acc.sessions += 1;
          acc.turns += sessionTurnCount(s);
          acc.inputTokens += s.usageTotals?.inputTokens || 0;
          acc.outputTokens += s.usageTotals?.outputTokens || 0;
          return acc;
        }, { sessions: 0, turns: 0, inputTokens: 0, outputTokens: 0 }),
      });
    }

    if (p === '/api/models/refresh' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const forceRestart = body.force !== false;
      if (forceRestart) {
        await restartAllAgents();
      } else {
        bustModelCaches();
      }
      let activeAgent = null;
      let acpModes = formatAcpModes([]);
      let commands = [];
      let agyReady = false;
      let agyError = null;
      if (isLoggedOut()) {
        agyError = '当前未登录反重力 CLI 账号';
      } else {
        try {
          activeAgent = await getAgent(settings.cwd);
          const caps = await ensureCaps(activeAgent);
          if (caps.modes?.length) acpModes = formatAcpModes(caps.modes);
          commands = activeAgent.caps.commands || [];
          agyReady = true;
        } catch (e) {
          agyError = e.message;
        }
      }
      const acpModels = await resolveEffectiveAcpModels(activeAgent, { force: true }).catch(() => (isLoggedOut() ? [] : formatAcpModels(activeAgent?.caps?.models || [])));
      return json(res, 200, {
        ok: true,
        agyReady,
        agyError,
        models: [...acpModels, ...listCustomModels()],
        modes: acpModes,
        commands,
        settings: publicSettings(),
      });
    }

    // ── 设置管理 ──
    if (p === '/api/settings' && req.method === 'GET') {
      return json(res, 200, { settings: publicSettings() });
    }

    if (p === '/api/settings' && req.method === 'POST') {
      const body = await readBody(req);
      let needAgentRestart = false;

      if (body.cwd !== undefined) {
        const nextCwd = path.resolve(String(body.cwd));
        if (!validCwd(nextCwd)) return json(res, 400, { error: '工作目录不存在: ' + nextCwd });
        if (nextCwd !== settings.cwd) { settings.cwd = nextCwd; needAgentRestart = true; }
      }
      if (body.agyExe !== undefined && String(body.agyExe) !== settings.agyExe) {
        settings.agyExe = String(body.agyExe).trim() || defaultAgyExe();
        needAgentRestart = true;
      }
      if (body.proxy !== undefined && String(body.proxy) !== settings.proxy) {
        settings.proxy = String(body.proxy).trim();
        needAgentRestart = true;
      }
      if (body.proxyScope !== undefined) {
        settings.proxyScope = body.proxyScope === 'all' ? 'all' : 'overseas-only';
      }
      if (body.defaultModel !== undefined) settings.defaultModel = body.defaultModel || null;
      if (body.defaultPermissionMode !== undefined) settings.defaultPermissionMode = String(body.defaultPermissionMode || 'default');
      if (body.defaultThinking !== undefined) settings.defaultThinking = body.defaultThinking || null;
      if (body.subagentModel !== undefined) settings.subagentModel = String(body.subagentModel || '').trim();
      if (body.subagentThinking !== undefined) {
        const st = String(body.subagentThinking || '').trim().toLowerCase();
        settings.subagentThinking = VALID_EFFORTS.has(st) ? st : '';
      }
      if (body.defaultPlanMode !== undefined) settings.defaultPlanMode = Boolean(body.defaultPlanMode);
      if (body.autoSessionTitle !== undefined) settings.autoSessionTitle = Boolean(body.autoSessionTitle);
      if (body.autoApproveTools !== undefined) settings.autoApproveTools = Boolean(body.autoApproveTools);
      if (body.collabRulesEnabled !== undefined) settings.collabRulesEnabled = Boolean(body.collabRulesEnabled);
      if (typeof body.crossSessionEnabled === 'boolean') settings.crossSessionEnabled = body.crossSessionEnabled;
      if (body.autoResumeOnRestart !== undefined) settings.autoResumeOnRestart = Boolean(body.autoResumeOnRestart);
      if (body.debugMode !== undefined) settings.debugMode = Boolean(body.debugMode);
      if (body.translateThinking !== undefined) settings.translateThinking = Boolean(body.translateThinking);
      if (body.translateEngine !== undefined) settings.translateEngine = body.translateEngine === 'argos' ? 'argos' : 'hunyuan';
      if (Array.isArray(body.kimiCodeAccounts)) {
        const prevList = normalizeKimiCodeAccounts(settings.kimiCodeAccounts);
        settings.kimiCodeAccounts = normalizeKimiCodeAccounts(body.kimiCodeAccounts).map((nk, idx) => {
          const old = prevList.find((o) => o.id === nk.id) || prevList[idx];
          const apiKey = nk.apiKey && !String(nk.apiKey).startsWith('••••') ? nk.apiKey : (old?.apiKey || '');
          return { ...nk, apiKey };
        });
      }
      if (body.browser && typeof body.browser === 'object') {
        const prevHeadless = settings.browser?.headless !== false;
        const prevPort = getBrowserCdpPort();
        settings.browser = { ...settings.browser, ...body.browser };
        if (prevHeadless !== (settings.browser?.headless !== false) || prevPort !== getBrowserCdpPort()) {
          stopAllScreencasts(true).catch(() => {});
          needAgentRestart = true;
        }
      }
      if (body.account && typeof body.account === 'object') {
        const nextAcc = {
          ...DEFAULT_SETTINGS.account,
          ...(settings.account || {}),
          ...(body.account.name !== undefined ? { name: String(body.account.name || '').trim() || '用户' } : {}),
          ...(body.account.email !== undefined ? { email: String(body.account.email || '').trim(), loggedOut: false } : {}),
          ...(body.account.plan !== undefined ? { plan: String(body.account.plan || '').trim() || 'Google AI Pro' } : {}),
          ...(body.account.planUrl !== undefined ? { planUrl: String(body.account.planUrl || '').trim() || 'https://one.google.com/about/google-ai-plans/' } : {}),
          ...(body.account.loggedOut !== undefined ? { loggedOut: Boolean(body.account.loggedOut) } : {}),
        };
        if (body.account.avatar !== undefined) {
          const av = String(body.account.avatar || '');
          if (av === '' || (av.startsWith('data:image/') && av.length <= 500000)) {
            nextAcc.avatar = av;
          }
        }
        settings.account = nextAcc;
      }
      if (Array.isArray(body.workspaces)) {
        const uniq = [];
        const seenW = new Set();
        for (const rawW of body.workspaces) {
          const pW = path.resolve(String(rawW || '').trim());
          if (!pW || seenW.has(pW.toLowerCase()) || !validCwd(pW)) continue;
          seenW.add(pW.toLowerCase());
          uniq.push(pW);
        }
        settings.workspaces = uniq;
      }
      if (body.workspaceNames && typeof body.workspaceNames === 'object' && !Array.isArray(body.workspaceNames)) {
        const cleanNames = {};
        for (const [k, v] of Object.entries(body.workspaceNames)) {
          const ck = String(k || '').trim().replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
          const cv = String(v || '').trim();
          if (ck && cv) cleanNames[ck] = cv.slice(0, 80);
        }
        settings.workspaceNames = cleanNames;
      }
      if (Array.isArray(body.hiddenWorkspaces)) {
        settings.hiddenWorkspaces = [...new Set(
          body.hiddenWorkspaces
            .map((x) => String(x || '').trim().replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase())
            .filter(Boolean)
        )];
      }
      if (Array.isArray(body.hiddenSkills)) settings.hiddenSkills = body.hiddenSkills.map(String);
      if (Array.isArray(body.disabledSkills)) settings.disabledSkills = body.disabledSkills.map(String);
      if (Array.isArray(body.starredModels)) settings.starredModels = body.starredModels.map(String);
      if (Array.isArray(body.mcpServers)) {
        const SENSITIVE_ENV_RE = /KEY|TOKEN|SECRET|PASS|AUTH|CRED/i;
        const oldList = Array.isArray(settings.mcpServers) ? settings.mcpServers : [];
        settings.mcpServers = body.mcpServers.map((nm) => {
          if (!nm || typeof nm !== 'object' || !Array.isArray(nm.env)) return nm;
          const oldM = oldList.find((o) => o && ((nm.id && o.id === nm.id) || (nm.name && o.name === nm.name)));
          const oldEnv = Array.isArray(oldM?.env) ? oldM.env : [];
          return {
            ...nm,
            env: nm.env.map((e) => {
              if (!e || typeof e !== 'object') return e;
              const val = String(e.value || '');
              if (SENSITIVE_ENV_RE.test(String(e.name || '')) && val.startsWith('••••')) {
                const prev = oldEnv.find((oe) => oe && oe.name === e.name);
                return { ...e, value: prev?.value || '' };
              }
              return e;
            }),
          };
        });
        needAgentRestart = true;
      }
      if (Array.isArray(body.customProviders)) {
        // Preserve existing apiKey if masked placeholder returned untouched
        settings.customProviders = body.customProviders.map((np) => {
          const old = settings.customProviders.find((o) => o.id === np.id);
          const key = np.apiKey && !String(np.apiKey).startsWith('••••') ? np.apiKey : (old?.apiKey || '');
          const cleanModels = Array.isArray(np.models)
            ? np.models.map((m) => {
              if (typeof m === 'string') return { id: m, model: m, maxContextSize: 256000, displayName: '' };
              const mid = String(m.model || m.id || '').trim();
              const ctxSize = Number(m.maxContextSize || 256000) || 256000;
              const dname = String(m.displayName || m.name || '').trim();
              const explicit = sanitizeEfforts(m.supportEfforts);
              const defEff = m.defaultEffort && VALID_EFFORTS.has(String(m.defaultEffort).toLowerCase())
                ? String(m.defaultEffort).toLowerCase()
                : '';
              return {
                id: mid,
                model: mid,
                maxContextSize: ctxSize,
                displayName: dname,
                ...(explicit !== null ? { supportEfforts: explicit } : {}),
                ...(defEff ? { defaultEffort: defEff } : {}),
              };
            }).filter((m) => m.model)
            : [];
          return {
            id: String(np.id || '').trim(),
            name: String(np.name || np.id || '').trim(),
            type: String(np.type || 'openai'),
            baseUrl: String(np.baseUrl || '').trim().replace(/\/+$/, ''),
            apiKey: key,
            models: cleanModels,
          };
        }).filter((p) => p.id && p.baseUrl);
      }
      if (body.gitee && typeof body.gitee === 'object') {
        const cur = settings.gitee || { token: '', baseUrl: 'https://gitee.com', username: '', name: '', avatarUrl: '', lastVerifiedAt: 0 };
        const rawTok = body.gitee.token !== undefined ? String(body.gitee.token || '').trim() : undefined;
        const nextTok = rawTok === undefined
          ? cur.token
          : (rawTok.startsWith('••••') ? cur.token : rawTok);
        const nextBase = body.gitee.baseUrl !== undefined
          ? normalizeGiteeBaseUrl(body.gitee.baseUrl)
          : normalizeGiteeBaseUrl(cur.baseUrl);
        if (!nextTok) {
          settings.gitee = { token: '', baseUrl: nextBase, username: '', name: '', avatarUrl: '', lastVerifiedAt: 0 };
        } else {
          const tokenChanged = nextTok !== cur.token || nextBase !== cur.baseUrl;
          settings.gitee = {
            token: nextTok,
            baseUrl: nextBase,
            username: tokenChanged ? '' : String(cur.username || ''),
            name: tokenChanged ? '' : String(cur.name || ''),
            avatarUrl: tokenChanged ? '' : String(cur.avatarUrl || ''),
            lastVerifiedAt: tokenChanged ? 0 : Number(cur.lastVerifiedAt || 0),
          };
        }
      }

      saveSettings();
      invalidateSkillsCache();
      clearProviderCapCache();
      bustWarmSessions();
      if (Array.isArray(body.customProviders)) {
        for (const prov of (settings.customProviders || []).slice(0, 3)) {
          if (prov?.baseUrl) prewarmUpstream(prov.baseUrl).catch(() => {});
        }
      }
      if (needAgentRestart) await restartAllAgents();

      return json(res, 200, { ok: true, settings: publicSettings(), restartedAgents: needAgentRestart });
    }

    if (p === '/api/gitee/verify' && req.method === 'POST') {
      const b = await readBody(req);
      let token = String(b.token || '').trim();
      if (token.startsWith('••••')) token = String(settings.gitee?.token || '').trim();
      const baseUrl = normalizeGiteeBaseUrl(b.baseUrl || settings.gitee?.baseUrl);
      const r = await verifyGiteeToken({ token, baseUrl });
      if (!r.ok) return json(res, r.status || 400, { ok: false, error: r.error || '验证失败' });
      settings.gitee = {
        token,
        baseUrl: r.baseUrl,
        username: r.user.login,
        name: r.user.name,
        avatarUrl: r.user.avatarUrl,
        lastVerifiedAt: Date.now(),
      };
      saveSettings();
      return json(res, 200, { ok: true, user: r.user, settings: publicSettings() });
    }

    // ── 自定义供应商测试与拉取模型 (Kimi Code 同款逻辑) ──
    if (p === '/api/providers/models' && req.method === 'POST') {
      const b = await readBody(req);
      let apiKey = String(b.apiKey || '');
      if (apiKey.startsWith('••••') && b.id) {
        apiKey = settings.customProviders.find((x) => x.id === b.id)?.apiKey || '';
      }
      const baseUrl = String(b.baseUrl || '').trim();
      const type = String(b.type || 'openai');
      if (baseUrl && !/^https?:\/\//i.test(baseUrl) && type !== 'vertexai') {
        return json(res, 400, { ok: false, kind: 'notFound', error: '请输入以 http:// 或 https:// 开头的 Base URL' });
      }
      const r = await fetchProviderModels({ baseUrl, type, apiKey, timeoutMs: 15000 });
      return json(res, r.ok ? 200 : (r.status || 502), r);
    }

    if (p === '/api/providers/test' && req.method === 'POST') {
      const b = await readBody(req);
      let apiKey = String(b.apiKey || '');
      if (apiKey.startsWith('••••') && b.id) {
        apiKey = settings.customProviders.find((x) => x.id === b.id)?.apiKey || '';
      }
      const baseUrl = String(b.baseUrl || '').trim();
      const type = String(b.type || 'openai');
      if (baseUrl && !/^https?:\/\//i.test(baseUrl) && type !== 'vertexai') {
        return json(res, 400, { ok: false, kind: 'notFound', error: '请输入以 http:// 或 https:// 开头的 Base URL' });
      }
      const r = await fetchProviderModels({ baseUrl, type, apiKey, timeoutMs: 10000 });
      return json(res, r.ok ? 200 : (r.status || 502), { ok: r.ok, status: r.status, kind: r.kind, count: r.models?.length || 0, error: r.error });
    }

    if (p === '/api/translate' && req.method === 'POST') {
      const b = await readBody(req);
      const text = String(b.text || '').trim().slice(0, 24000);
      const to = String(b.to || 'zh-CN').trim().slice(0, 24) || 'zh-CN';
      if (!text) return json(res, 200, { ok: true, translated: '' });
      if (!/^zh/i.test(to)) return json(res, 200, { ok: false, error: '只支持离线英中翻译' });
      // 两种引擎都只使用本机模型，不向第三方发送文本。
      const local = await localTranslate(text, settings.translateEngine, { ignoreThinkingToggle: true });
      if (!local) return json(res, 200, { ok: false, error: `本地翻译不可用（${settings.translateEngine === 'argos' ? 'Argos' : '混元 HY'}）` });
      return json(res, 200, { ok: true, ...local });
    }

    if (p === '/api/agents/restart' && req.method === 'POST') {
      await restartAllAgents();
      try {
        const a = await getAgent(settings.cwd);
        const caps = await ensureCaps(a);
        return json(res, 200, { ok: true, models: caps.models.length });
      } catch (e) {
        return json(res, 200, { ok: false, error: e.message });
      }
    }

    if (p === '/api/skills' && req.method === 'GET') {
      return json(res, 200, {
        skills: scanSkills(resolveAllowedWorkspaceCwd(url.searchParams.get('cwd')) || settings.cwd),
        hiddenCount: (settings.hiddenSkills || []).length,
      });
    }

    if (p === '/api/skills/toggle' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      if (!name) return json(res, 400, { error: '缺少技能名称' });
      const dis = new Set(settings.disabledSkills || []);
      if (b.enabled === false) dis.add(name);
      else dis.delete(name);
      settings.disabledSkills = [...dis];
      saveSettings();
      invalidateSkillsCache();
      return json(res, 200, { ok: true, disabledSkills: settings.disabledSkills });
    }

    if (p === '/api/skills/delete' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      if (!name) return json(res, 400, { error: '缺少技能名称' });
      const skillCwd = resolveAllowedWorkspaceCwd(b.cwd) || settings.cwd;
      const found = scanSkills(skillCwd).find((x) => x.name === name);
      if (!found?.dir) return json(res, 404, { error: '找不到这个技能' });
      const roots = skillRoots(skillCwd).map((r) => path.resolve(r.dir));
      const targetDir = path.resolve(found.dir);
      const isSafe = roots.some((rootDir) => targetDir.startsWith(rootDir + path.sep));
      if (!isSafe) return json(res, 400, { error: '技能目录不在允许管理的范围内' });
      if (fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: false });
      settings.hiddenSkills = (settings.hiddenSkills || []).filter((x) => x !== name);
      settings.disabledSkills = (settings.disabledSkills || []).filter((x) => x !== name);
      saveSettings();
      invalidateSkillsCache();
      return json(res, 200, { ok: true, deleted: true, skills: scanSkills(skillCwd), hiddenCount: (settings.hiddenSkills || []).length });
    }

    if (p === '/api/skills/restore' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      const skillCwd = resolveAllowedWorkspaceCwd(b.cwd) || settings.cwd;
      settings.hiddenSkills = [];
      saveSettings();
      invalidateSkillsCache();
      return json(res, 200, { ok: true, skills: scanSkills(skillCwd), hiddenCount: 0 });
    }

    if (p === '/api/logs/export' && req.method === 'GET') {
      const redactDiagText = (raw) => {
        let s = String(raw || '');
        const home = os.homedir();
        if (home) {
          const homeEscWin = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const homeEscPosix = home.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          s = s.replace(new RegExp(homeEscWin, 'gi'), '<HOME>');
          s = s.replace(new RegExp(homeEscPosix, 'gi'), '<HOME>');
        }
        s = s.replace(/Bearer\s+[^\s"']+/gi, 'Bearer <REDACTED>');
        s = s.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '<REDACTED>');
        s = s.replace(/\bAIza[0-9A-Za-z_-]{16,}/g, '<REDACTED>');
        s = s.replace(/\b1\/\/[0-9A-Za-z_-]{16,}/g, '<REDACTED>');
        s = s.replace(/\bya29\.[0-9A-Za-z_-]{16,}/g, '<REDACTED>');
        s = s.replace(/"(apiKey|accessToken|refreshToken|clientSecret|authorization|token)"\s*:\s*"[^"]*"/gi, '"$1": "<REDACTED>"');
        s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<EMAIL>');
        return s;
      };
      let gwLog = '';
      try { if (fs.existsSync(LOG_FILE)) gwLog = fs.readFileSync(LOG_FILE, 'utf8').slice(-200000); } catch { /* ignore */ }
      const safeSettings = {
        cwd: redactDiagText(settings.cwd),
        defaultModel: settings.defaultModel || null,
        defaultPermissionMode: settings.defaultPermissionMode,
        proxyConfigured: Boolean(settings.proxy),
        proxyScope: settings.proxyScope,
        autoApproveTools: Boolean(settings.autoApproveTools),
        crossSessionEnabled: settings.crossSessionEnabled !== false,
        debugMode: Boolean(settings.debugMode),
        translateThinking: Boolean(settings.translateThinking),
        translateEngine: settings.translateEngine === 'argos' ? 'argos' : 'hunyuan',
        browserHeadless: settings.browser?.headless !== false,
        customProvidersCount: (settings.customProviders || []).length,
        mcpServersCount: (settings.mcpServers || []).length,
        workspacesCount: (settings.workspaces || []).length,
        disabledSkillsCount: (settings.disabledSkills || []).length,
      };
      const safeEvents = debugEvents.map((ev) => ({
        ts: ev.ts,
        source: ev.source,
        type: ev.type,
        status: ev.detail?.status,
        ms: ev.detail?.ms,
        code: ev.detail?.code,
        len: ev.detail?.len,
        text: ev.detail?.text ? redactDiagText(String(ev.detail.text).slice(0, 200)) : undefined,
      }));
      const dump = [
        `=== agy-acp diagnostics @ ${new Date().toISOString()} ===`,
        `node=${process.version} platform=${process.platform} pid=${process.pid}`,
        `settings=${JSON.stringify(safeSettings, null, 2)}`,
        `\n=== debugEvents (${safeEvents.length}) ===`,
        redactDiagText(JSON.stringify(safeEvents, null, 2)),
        `\n=== gateway log ===`,
        redactDiagText(gwLog),
      ].join('\n');
      res.writeHead(200, {
        'content-type': 'text/plain; charset=utf-8',
        'content-disposition': `attachment; filename="agy-acp-logs-${new Date().toISOString().slice(0, 10)}.log"`,
        'content-length': Buffer.byteLength(dump),
      });
      return res.end(dump);
    }

    if (p === '/api/side-chat/close' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      const tabId = String(b.tabId || '').trim();
      closeSideChatAcpEntry(tabId);
      return json(res, 200, { ok: true });
    }

    if (p === '/api/side-chat' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      const promptText = String(b.prompt || '').trim();
      const atts = Array.isArray(b.attachments) ? b.attachments.slice(0, 6) : [];
      if (!promptText && !atts.length) return json(res, 400, { error: '请输入问题或上传文件' });

      pruneSideChatPools();
      const tabId = String(b.tabId || '').trim();
      const wantStream = Boolean(b.stream) || String(req.headers.accept || '').includes('text/event-stream');
      const sid = String(b.sid || '').trim();
      const s = sid ? panelSessions.get(sid) : null;
      const rawCwd = validCwd(b.cwd) ? b.cwd : (s?.cwd || settings.cwd);
      const cwd = validCwd(rawCwd) ? path.resolve(rawCwd) : path.resolve(os.homedir());
      const modelId = String(b.model || s?.model || settings.defaultModel || '').trim();
      const thought = String(b.thought || s?.thought || settings.defaultThinking || '').trim() || null;

      const sideHist = Array.isArray(b.history) ? b.history.slice(-20) : [];
      const histLines = sideHist
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.text || '').slice(0, 1200)}`)
        .filter(Boolean);

      const attTexts = [];
      const images = [];
      for (const a of atts) {
        if (!a) continue;
        if (a.type === 'image' && a.data) {
          images.push({ data: a.data, mimeType: a.mimeType || 'image/png', name: a.name || 'image.png' });
        } else if (a.text) {
          attTexts.push(`[附件 ${String(a.name || 'file').slice(0, 80)}]\n${String(a.text).slice(0, 16000)}`);
        }
      }

      const custom = parseCustomModel(modelId);
      if (!custom && isLoggedOut()) {
        return json(res, 400, {
          ok: false,
          needAgyLogin: true,
          error: '当前已退出反重力 CLI 账号，请先登录后再使用 Google 模型（或切换到其他自定义模型）',
        });
      }
      const ac = new AbortController();
      let clientAborted = false;
      let activeAcpCancel = null;
      let sseStarted = false;
      let keepAliveTimer = null;

      const sendSse = (obj) => {
        if (!wantStream || clientAborted || res.writableEnded) return;
        try {
          if (!sseStarted) {
            sseStarted = true;
            res.writeHead(200, {
              'content-type': 'text/event-stream; charset=utf-8',
              'cache-control': 'no-cache, no-transform',
              connection: 'keep-alive',
              'x-accel-buffering': 'no',
            });
          }
          res.write(`data: ${JSON.stringify(obj)}\n\n`);
        } catch {
          clientAborted = true;
        }
      };

      const onResClose = () => {
        if (res.writableEnded) return;
        clientAborted = true;
        try { ac.abort(); } catch { /* ignore */ }
        try { if (activeAcpCancel) activeAcpCancel(); } catch { /* ignore */ }
      };
      res.on('close', onResClose);

      if (wantStream) {
        sendSse({ t: 'phase', phase: 'connecting', detail: '连接模型中…' });
        keepAliveTimer = setInterval(() => {
          if (!clientAborted && !res.writableEnded) {
            try { res.write(': keepalive\n\n'); } catch { /* ignore */ }
          }
        }, 15000);
        keepAliveTimer.unref?.();
      }

      let replyText = '';
      let thoughtText = '';
      let usage = null;
      let reusedSession = false;
      const startPerf = performance.now();
      let firstModelPerf = 0;
      let lastModelPerf = 0;

      const recordOut = (ev) => {
        if (clientAborted) return;
        if ((ev.t === 'chunk' || ev.t === 'thought') && ev.text) {
          const now = performance.now();
          if (!firstModelPerf) firstModelPerf = now;
          lastModelPerf = now;
          if (ev.t === 'chunk') {
            replyText += ev.text;
            sendSse({ t: 'chunk', text: ev.text });
          } else {
            thoughtText += ev.text;
            sendSse({ t: 'thought', text: ev.text });
          }
        } else if (ev.t === 'tool' && ev.title) {
          sendSse({ t: 'phase', phase: 'tool', detail: '只读查看: ' + String(ev.title).slice(0, 60) });
        }
      };

      const makeAbortErr = () => {
        const e = new Error('Aborted');
        e.name = 'AbortError';
        return e;
      };

      const raceWithAbort = (promise) => new Promise((resolve, reject) => {
        if (ac.signal.aborted || clientAborted) {
          reject(makeAbortErr());
          return;
        }
        const onAbort = () => reject(makeAbortErr());
        ac.signal.addEventListener('abort', onAbort, { once: true });
        Promise.resolve(promise).then(
          (val) => { ac.signal.removeEventListener('abort', onAbort); resolve(val); },
          (err) => { ac.signal.removeEventListener('abort', onAbort); reject(err); },
        );
      });

      const runSideAcpCached = async (cached) => {
        cached.busy = true;
        cached.lastUsedAt = Date.now();
        const ag = cached.agent;
        const sideSid = cached.sideSid;
        subagentPerms.set(sideSid, { agentType: 'sidechat', maxReads: 2, readsUsed: 0 });
        if (!ag.updateSink.has(sideSid)) ag.updateSink.set(sideSid, new Set());
        ag.updateSink.get(sideSid).add(recordOut);
        activeAcpCancel = () => {
          try { ag.conn?.agent?.notify('session/cancel', { sessionId: sideSid }).catch(() => {}); } catch { /* ignore */ }
        };
        try {
          if (modelId && modelId !== cached.modelId) {
            await raceWithAbort(ag.conn.agent.request(
              'session/set_config_option',
              { sessionId: sideSid, configId: 'model', value: modelId },
              { timeout: 20000 },
            )).catch(() => {});
          }
          if (thought && thought !== 'off' && thought !== cached.thought) {
            await raceWithAbort(ag.conn.agent.request(
              'session/set_config_option',
              { sessionId: sideSid, configId: 'thought_level', value: thought },
              { timeout: 20000 },
            )).catch(() => {});
          }
          const deltaCtx = buildSideChatMainContext(s, cached.mainTurnCursor);
          const deltaParts = [];
          if (deltaCtx.text) deltaParts.push(`<main_session_delta>\n${deltaCtx.text}\n</main_session_delta>`);
          if (attTexts.length) deltaParts.push(attTexts.join('\n\n'));
          deltaParts.push(promptText || '请分析上述附件内容。');
          const promptBlocks = [{ type: 'text', text: deltaParts.join('\n\n') }];
          for (const im of images) {
            promptBlocks.push({ type: 'image', data: im.data, mimeType: im.mimeType });
          }
          const r = await raceWithAbort(ag.conn.agent.request('session/prompt', {
            sessionId: sideSid,
            prompt: promptBlocks,
          }, { timeout: 180000 }));
          usage = r?.usage || null;
          await new Promise((resolve) => setTimeout(resolve, 60));
          cached.mainTurnCursor = deltaCtx.totalTurns;
          if (modelId) cached.modelId = modelId;
          if (thought) cached.thought = thought;
          cached.lastUsedAt = Date.now();
          reusedSession = true;
        } finally {
          cached.busy = false;
          activeAcpCancel = null;
          subagentPerms.delete(sideSid);
          const set = ag.updateSink.get(sideSid);
          if (set) {
            set.delete(recordOut);
            if (!set.size) ag.updateSink.delete(sideSid);
          }
        }
      };

      const acpGuard = '[侧边聊天约束：你是挂在当前会话旁的轻量只读速答助手。优先直接基于 <main_session_context> 和已有对话历史简洁快速作答；绝对禁止修改/写入/删除文件、禁止执行任何命令或派发子代理；除非用户明确点名要查看上下文里没有的具体文件，否则不要调用任何读取或搜索工具。]';

      const runSideAcpFresh = async (ag) => {
        if (tabId) closeSideChatAcpEntry(tabId);
        const created = await raceWithAbort(requestSessionNew(ag, [], 2));
        const sideSid = created.sessionId;
        let keepAliveInPool = false;
        subagentPerms.set(sideSid, { agentType: 'sidechat', maxReads: 2, readsUsed: 0 });
        if (!ag.updateSink.has(sideSid)) ag.updateSink.set(sideSid, new Set());
        ag.updateSink.get(sideSid).add(recordOut);
        activeAcpCancel = () => {
          try { ag.conn?.agent?.notify('session/cancel', { sessionId: sideSid }).catch(() => {}); } catch { /* ignore */ }
        };
        try {
          if (modelId) {
            await raceWithAbort(ag.conn.agent.request(
              'session/set_config_option',
              { sessionId: sideSid, configId: 'model', value: modelId },
              { timeout: 20000 },
            )).catch(() => {});
          }
          if (thought && thought !== 'off') {
            await raceWithAbort(ag.conn.agent.request(
              'session/set_config_option',
              { sessionId: sideSid, configId: 'thought_level', value: thought },
              { timeout: 20000 },
            )).catch(() => {});
          }
          const fullCtx = buildSideChatMainContext(s, 0);
          const freshParts = [acpGuard];
          if (fullCtx.text) freshParts.push(`<main_session_context>\n${fullCtx.text}\n</main_session_context>`);
          if (histLines.length) freshParts.push(`<side_chat_history>\n${histLines.join('\n')}\n</side_chat_history>`);
          if (attTexts.length) freshParts.push(attTexts.join('\n\n'));
          freshParts.push(promptText || '请分析上述附件内容。');
          const promptBlocks = [{ type: 'text', text: freshParts.join('\n\n') }];
          for (const im of images) {
            promptBlocks.push({ type: 'image', data: im.data, mimeType: im.mimeType });
          }
          const r = await raceWithAbort(ag.conn.agent.request('session/prompt', {
            sessionId: sideSid,
            prompt: promptBlocks,
          }, { timeout: 180000 }));
          usage = r?.usage || null;
          await new Promise((resolve) => setTimeout(resolve, 60));
          if (tabId && !clientAborted && !ac.signal.aborted && ag.alive) {
            sideChatAcpSessions.set(tabId, {
              agent: ag,
              sideSid,
              cwd,
              modelId,
              thought,
              mainSid: sid,
              mainTurnCursor: fullCtx.totalTurns,
              lastUsedAt: Date.now(),
              busy: false,
            });
            keepAliveInPool = true;
          }
        } finally {
          activeAcpCancel = null;
          subagentPerms.delete(sideSid);
          const set = ag.updateSink.get(sideSid);
          if (set) {
            set.delete(recordOut);
            if (!set.size) ag.updateSink.delete(sideSid);
          }
          if (!keepAliveInPool) {
            ag.conn?.agent?.request('session/close', { sessionId: sideSid }, { timeout: 5000 }).catch(() => {});
          }
        }
      };

      let sideRuntime = null;
      try {
        if (custom) {
          let snap = tabId ? sideChatCustomSnapshots.get(tabId) : null;
          let initialCtxText = '';
          let deltaCtxText = '';
          let nextMainTurnCursor = 0;
          if (snap && snap.mainSid === sid && snap.cwd === cwd) {
            initialCtxText = snap.initialCtxText || '';
            const deltaCtx = buildSideChatMainContext(s, snap.mainTurnCursor);
            deltaCtxText = deltaCtx.text;
            nextMainTurnCursor = deltaCtx.totalTurns;
            snap.lastUsedAt = Date.now();
          } else {
            const initCtx = buildSideChatMainContext(s, 0);
            initialCtxText = initCtx.text;
            nextMainTurnCursor = initCtx.totalTurns;
            snap = { mainSid: sid, cwd, initialCtxText, mainTurnCursor: initCtx.totalTurns, lastUsedAt: Date.now() };
            if (tabId) sideChatCustomSnapshots.set(tabId, snap);
          }

          const runtimeEvents = [];
          if (initialCtxText) {
            runtimeEvents.push({ t: 'user', text: `<main_session_context>\n${initialCtxText}\n</main_session_context>` });
            runtimeEvents.push({ t: 'chunk', text: '已了解当前主会话上下文，请直接提问。' });
          }
          for (const m of sideHist) {
            const role = m?.role === 'user' ? 'user' : 'assistant';
            const mText = String(m?.text || '').trim().slice(0, 4000);
            if (!mText) continue;
            const prev = runtimeEvents[runtimeEvents.length - 1];
            if (role === 'user') {
              if (prev?.t === 'user') prev.text += '\n\n' + mText;
              else runtimeEvents.push({ t: 'user', text: mText });
            } else if (prev?.t === 'user') {
              runtimeEvents.push({ t: 'chunk', text: mText });
            } else if (prev?.t === 'chunk') {
              prev.text += '\n\n' + mText;
            }
          }
          if (runtimeEvents.length && runtimeEvents[runtimeEvents.length - 1].t === 'user') {
            runtimeEvents.push({ t: 'chunk', text: '（上一条对话已结束）' });
          }

          const curParts = [];
          if (deltaCtxText) curParts.push(`<main_session_delta>\n${deltaCtxText}\n</main_session_delta>`);
          if (attTexts.length) curParts.push(attTexts.join('\n\n'));
          curParts.push(promptText || '请分析上述附件内容。');
          const currentUserText = curParts.join('\n\n');

          const runtime = sideRuntime = {
            id: 'side_' + crypto.randomUUID().slice(0, 8),
            isSideChat: true,
            cwd,
            model: modelId,
            thought,
            mode: 'plan',
            busy: true,
            events: runtimeEvents,
            compactions: [],
            turnStartPerf: startPerf,
            llmStartPerf: startPerf,
            _onEmitTo: () => {},
            _onEmitSession: recordOut,
          };
          const r = await runCustomPrompt(runtime, custom, currentUserText, images, ac);
          usage = r?.usage || null;
          if (snap) {
            if (deltaCtxText) {
              snap.initialCtxText = snap.initialCtxText
                ? `${snap.initialCtxText}\n\n${deltaCtxText}`.slice(-24000)
                : deltaCtxText.slice(-24000);
            }
            snap.mainTurnCursor = nextMainTurnCursor;
            snap.lastUsedAt = Date.now();
          }
        } else {
          let handledByCache = false;
          const cached = tabId ? sideChatAcpSessions.get(tabId) : null;
          if (cached && cached.agent?.alive && cached.cwd === cwd && cached.mainSid === sid && !cached.busy) {
            try {
              await runSideAcpCached(cached);
              handledByCache = true;
            } catch (err) {
              log('[side-chat:cache-miss]', err?.message || err);
              closeSideChatAcpEntry(tabId);
              if (clientAborted || err?.name === 'AbortError') throw err;
            }
          }
          if (!handledByCache) {
            let lastErr = null;
            const attempts = [
              () => getAgent(cwd),
              () => getSideChatAgent(false, cwd),
              () => getSideChatAgent(true, cwd),
            ];
            let succeeded = false;
            for (let i = 0; i < attempts.length; i++) {
              if (clientAborted || ac.signal.aborted) break;
              replyText = '';
              thoughtText = '';
              firstModelPerf = 0;
              lastModelPerf = 0;
              try {
                const ag = await raceWithAbort(attempts[i]());
                await runSideAcpFresh(ag);
                succeeded = true;
                break;
              } catch (err) {
                lastErr = err;
                if (clientAborted || err?.name === 'AbortError') break;
                log('[side-chat] attempt', i + 1, 'failed:', err?.message || err);
              }
            }
            if (!succeeded) throw lastErr || makeAbortErr();
          }
        }
        const donePerf = performance.now();
        const metricHost = sideRuntime || { _metricSteps: [] };
        if (!custom && firstModelPerf) {
          addMetricStep(metricHost, {
            ttftMs: Math.max(0, firstModelPerf - startPerf),
            decodeMs: Math.max(0, (lastModelPerf || donePerf) - firstModelPerf),
            outputTokens: null,
          });
        }
        const meta = buildDshTurnMeta(metricHost, usage, { turnOutputTokens: reportedGenerationTokens(usage) });
        const sideDoneAt = Date.now();
        if (!clientAborted && !ac.signal.aborted) {
          recordTokenUsage({
            id: `side:${sideRuntime?.id || crypto.randomUUID()}:${sideDoneAt}`,
            sessionId: sid, source: 'side-chat', model: modelId, ts: sideDoneAt, usage,
          });
        }
        const payload = { ok: true, reply: replyText, thought: thoughtText, usage, meta, model: modelId, effort: thought, reusedSession };
        if (wantStream) {
          sendSse({ t: 'done', ...payload });
          if (!res.writableEnded) res.end();
          return true;
        }
        return json(res, 200, payload);
      } catch (e) {
        if (clientAborted || e?.name === 'AbortError') {
          if (tabId) closeSideChatAcpEntry(tabId);
          if (wantStream) {
            if (!res.writableEnded) res.end();
            return true;
          }
          return json(res, 499, { error: '已停止生成', aborted: true });
        }
        const errMsg = e?.message || '侧边聊天请求失败';
        if (wantStream) {
          sendSse({ t: 'error', error: errMsg });
          if (!res.writableEnded) res.end();
          return true;
        }
        return json(res, 500, { error: errMsg });
      } finally {
        res.off?.('close', onResClose);
        if (keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
      }
    }

    if (p === '/api/token-usage' && req.method === 'GET') {
      const range = buildTokenUsageRange(url.searchParams.get('start') || '', url.searchParams.get('end') || '');
      if (!range) return json(res, 400, { error: '请选择有效的起止日期，开始日期不能晚于结束日期' });
      return json(res, 200, { ok: true, ...range });
    }

    if (p === '/api/quota' && req.method === 'GET') {
      const forceRefresh = url.searchParams.get('refresh') === '1';
      const kimiAccounts = normalizeKimiCodeAccounts(settings.kimiCodeAccounts).filter((k) => k.enabled !== false);
      const gatewayUsage = buildGatewayUsageStats(kimiAccounts);
      const ag = agents.get(path.resolve(settings.cwd)) || [...agents.values()][0] || null;
      let acpModels = ag?.caps?.models?.length ? formatAcpModels(ag.caps.models) : [];
      const [kimiResults, googleQuota, providerResults] = await Promise.all([
        Promise.all(kimiAccounts.map((acc) => fetchKimiCodeQuota(acc))),
        fetchGoogleQuota(acpModels, { force: forceRefresh }),
        fetchCustomProvidersQuota(settings.customProviders, { force: forceRefresh }),
      ]);
      acpModels = await resolveEffectiveAcpModels(ag, { force: false }).catch(() => acpModels);
      const pub = publicSettings();
      return json(res, 200, {
        account: pub.account,
        agyInstalled: pub.agyInstalled,
        googleAccounts: pub.googleAccounts,
        activeGoogleAccountId: pub.activeGoogleAccountId,
        gateway: gatewayUsage,
        acpModels: acpModels.map((m) => ({ id: m.id, name: m.displayName || m.name })),
        googleQuota,
        kimiCode: kimiResults.map((item) => ({ ...item, tokenUsage: gatewayUsage.kimiByAccount[item.id] || emptyUsageBucket() })),
        providers: (Array.isArray(providerResults) ? providerResults : []).map((item) => ({
          ...item,
          tokenUsage: gatewayUsage.byProvider?.[item.id] || emptyUsageBucket(),
        })),
        fetchedAt: Date.now(),
      });
    }

    // ── Google / Antigravity 账户登录与退出 ──
    if (p === '/api/google-account/avatar' && req.method === 'GET') {
      const targetUrl = String(url.searchParams.get('url') || '').trim();
      if (!isAllowedGoogleAvatarUrl(targetUrl)) {
        return json(res, 400, { ok: false, error: '无效的 Google 头像地址' });
      }
      try {
        const entry = await fetchGoogleAvatarBinary(targetUrl);
        res.writeHead(200, {
          'content-type': entry.contentType,
          'content-length': entry.buf.length,
          'cache-control': 'private, max-age=3600',
        });
        return res.end(entry.buf);
      } catch (e) {
        return json(res, 502, { ok: false, error: e?.message || '拉取头像失败' });
      }
    }

    if (p === '/api/google-account/agy-login' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const mode = String(body.mode || 'cli-url').trim();
      if (!detectAgyExeAvailable()) {
        return json(res, 400, {
          ok: false,
          agyInstalled: false,
          installCmd: 'irm https://antigravity.google/cli/install.ps1 | iex',
          error: `本机未找到 agy CLI (${settings.agyExe})。`,
        });
      }

      if (mode === 'cli-url') {
        // Launch `agy acp --login` with SSH_CONNECTION hint so agy prints the authorization URL
        // for the current remote/local browser device instead of only opening on the host desktop.
        const exe = settings.agyExe || defaultAgyExe();
        const env = { ...process.env, SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' };
        if (settings.proxy) {
          env.HTTPS_PROXY = settings.proxy;
          env.HTTP_PROXY = settings.proxy;
          env.https_proxy = settings.proxy;
          env.http_proxy = settings.proxy;
        }
        try {
          const loginId = crypto.randomUUID().slice(0, 8);
          const proc = spawn(exe, ['acp', '--login'], {
            cwd: settings.cwd,
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe),
          });
          const result = await new Promise((resolve) => {
            let buf = '';
            let settled = false;
            const finish = (obj) => {
              if (settled) return;
              settled = true;
              resolve(obj);
            };
            const timer = setTimeout(() => {
              const m = buf.match(/https:\/\/accounts\.google\.com\/[^\s"'<>]+/i);
              if (m) {
                pendingAgyCliLogins.set(loginId, { proc, createdAt: Date.now() });
                finish({ ok: true, channel: 'agy-cli', loginId, authUrl: m[0], needsCode: true });
              } else {
                try { proc.kill(); } catch {}
                finish({ ok: false, error: '等待 agy 登录确认链接超时' });
              }
            }, 8000);
            const onChunk = (chunk) => {
              buf += chunk.toString('utf8');
              const m = buf.match(/https:\/\/accounts\.google\.com\/[^\s"'<>]+/i);
              if (m) {
                clearTimeout(timer);
                pendingAgyCliLogins.set(loginId, { proc, createdAt: Date.now() });
                finish({ ok: true, channel: 'agy-cli', loginId, authUrl: m[0], needsCode: true });
              }
            };
            proc.stdout.on('data', onChunk);
            proc.stderr.on('data', onChunk);
            proc.on('exit', (code) => {
              clearTimeout(timer);
              pendingAgyCliLogins.delete(loginId);
              const m = buf.match(/https:\/\/accounts\.google\.com\/[^\s"'<>]+/i);
              if (code === 0) finish({ ok: true, channel: 'agy-cli', completed: true });
              else finish({ ok: false, error: m ? `请先完成授权：${m[0]}` : (buf.trim().slice(-240) || `agy 登录退出码 ${code}`) });
            });
            proc.on('error', (err) => { clearTimeout(timer); finish({ ok: false, error: err.message }); });
          });
          if (result.completed) {
            settings.account = { ...DEFAULT_SETTINGS.account, ...(settings.account || {}), loggedOut: false };
            saveSettings();
            await syncAgyTokenStores().catch(() => {});
            const detectedEmail = detectGoogleAiEmail();
            if (detectedEmail) {
              settings.account.email = detectedEmail;
              saveSettings();
            }
            bustModelCaches();
            await restartAllAgents();
          }
          return json(res, result.ok ? 200 : 400, { ...result, settings: publicSettings() });
        } catch (e) {
          return json(res, 500, { ok: false, error: `启动 agy 登录失败: ${e.message}` });
        }
      }

      const methodId = String(body.methodId || 'oauth-personal').trim();
      try {
        const agent = await getAgent(settings.cwd);
        const authRes = await agent.conn.agent.request('authenticate', { methodId }, { timeout: 90000 });
        settings.account = { ...DEFAULT_SETTINGS.account, ...(settings.account || {}), loggedOut: false };
        saveSettings();
        await syncAgyTokenStores().catch(() => {});
        const detectedEmail = detectGoogleAiEmail();
        if (detectedEmail) {
          settings.account.email = detectedEmail;
          saveSettings();
        }
        bustModelCaches();
        await restartAllAgents();
        return json(res, 200, { ok: true, authRes, settings: publicSettings() });
      } catch (e) {
        return json(res, 500, { ok: false, agyInstalled: true, error: `agy 认证失败: ${e?.message || e}` });
      }
    }

    if (p === '/api/google-account/agy-login/code' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const loginId = String(body.loginId || '').trim();
      const code = String(body.code || '').trim();
      const pending = pendingAgyCliLogins.get(loginId);
      if (!pending || !pending.proc || pending.proc.killed) {
        return json(res, 404, { ok: false, error: '该 CLI 登录会话已失效，请重新发起登录' });
      }
      if (!code) return json(res, 400, { ok: false, error: '请输入浏览器页面显示的授权码' });
      const doneRes = await new Promise((resolve) => {
        let out = '';
        const timer = setTimeout(() => resolve({ ok: false, error: '验证授权码超时，请重试' }), 15000);
        pending.proc.stdout.on('data', (c) => { out += c.toString('utf8'); });
        pending.proc.stderr.on('data', (c) => { out += c.toString('utf8'); });
        pending.proc.once('exit', (exitCode) => {
          clearTimeout(timer);
          pendingAgyCliLogins.delete(loginId);
          if (exitCode === 0) resolve({ ok: true });
          else resolve({ ok: false, error: out.trim().slice(-240) || `授权失败 (${exitCode})` });
        });
        try {
          pending.proc.stdin.write(code + '\n');
          pending.proc.stdin.end();
        } catch (e) {
          clearTimeout(timer);
          resolve({ ok: false, error: e.message });
        }
      });
      if (doneRes.ok) {
        settings.account = { ...DEFAULT_SETTINGS.account, ...(settings.account || {}), loggedOut: false };
        saveSettings();
        await syncAgyTokenStores().catch(() => {});
        const detectedEmail = detectGoogleAiEmail();
        if (detectedEmail) {
          settings.account.email = detectedEmail;
          saveSettings();
        }
        bustModelCaches();
        await restartAllAgents();
      }
      return json(res, doneRes.ok ? 200 : 400, { ...doneRes, settings: publicSettings() });
    }

    if (p === '/api/google-account/logout' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      let agyLogoutNote = '';
      if (detectAgyExeAvailable() && agents.size > 0) {
        try {
          const ag = agents.get(path.resolve(settings.cwd)) || [...agents.values()][0];
          if (ag?.alive && ag.conn) {
            const sNew = await ag.conn.agent.request('session/new', { cwd: ag.cwd, mcpServers: [] }, { timeout: 8000 }).catch(() => null);
            if (sNew?.sessionId) {
              await ag.conn.agent.request('session/prompt', {
                sessionId: sNew.sessionId,
                prompt: [{ type: 'text', text: '/logout' }],
              }, { timeout: 6000 }).catch(() => {});
              agyLogoutNote = '已通知 agy 会话退出';
            }
          }
        } catch { /* ignore */ }
      }

      const curId = settings.activeGoogleAccountId;
      if (body.removeSaved && curId) {
        settings.googleAccounts = normalizeGoogleAccounts(settings.googleAccounts).filter((g) => g.id !== curId);
      }
      settings.activeGoogleAccountId = '';
      settings.account = {
        ...DEFAULT_SETTINGS.account,
        ...(settings.account || {}),
        email: '',
        loggedOut: true,
      };
      saveSettings();

      if (body.clearLocalCreds !== false) {
        await clearAgyLocalCredentials();
      }
      bustModelCaches();
      bustWarmSessions();
      await restartAllAgents();

      return json(res, 200, {
        ok: true,
        agyInstalled: detectAgyExeAvailable(),
        agyLogoutNote,
        settings: publicSettings(),
      });
    }

    return false;
  }

  return {
    handleSidechatAdminRoute,
  };
}
