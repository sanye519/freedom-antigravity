export const MODE_DISPLAY_MAP = {
  default: '绝对安全',
  'accept-edits': '半自动',
  acceptedits: '半自动',
  auto: '全自动',
  'full-auto': '全自动',
  bypasspermissions: '全自动',
  plan: '计划模式',
};

export function formatAcpModes(modes) {
  const list = Array.isArray(modes) && modes.length
    ? modes
    : [
        { id: 'default', name: '绝对安全' },
        { id: 'accept-edits', name: '半自动' },
        { id: 'auto', name: '全自动' },
        { id: 'plan', name: '计划模式' },
      ];
  return list.map((m) => {
    const id = String(m.id || '').trim();
    const mapped = MODE_DISPLAY_MAP[id.toLowerCase()];
    return { ...m, id, name: mapped || m.name || id };
  });
}

export function resolveModelMaxContext(modelId, explicitLimit, customProviders = []) {
  const id = String(modelId || '');
  const isCustom = id.startsWith('custom:');
  const exp = Number(explicitLimit);
  if (isCustom) {
    const [, providerId, ...rest] = id.split(':');
    const rawModel = rest.join(':');
    const provider = customProviders.find((p) => p.id === providerId);
    const hit = (provider?.models || []).find((m) => (typeof m === 'string' ? m : (m.model || m.id)) === rawModel);
    const sz = Number(typeof hit === 'object' ? hit.maxContextSize : 0);
    if (Number.isFinite(sz) && sz > 0) return sz;
  }
  const low = id.toLowerCase();
  const isGoogleOfficial = !isCustom && /gemini|orchestrator|hydrogen|neon|argon|carbon/.test(low);
  if (Number.isFinite(exp) && exp > 0) {
    return isGoogleOfficial ? Math.min(exp, 512000) : exp;
  }
  if (isGoogleOfficial) return 512000;
  if (/k3\.?1|kimi-k3|gpt-4\.1|deepseek-v4/.test(low)) return 1048576;
  if (/gemini/.test(low)) return 1000000;
  if (/kimi|moonshot/.test(low)) return low.includes('128k') ? 128000 : 256000;
  if (/minimax/.test(low)) return 256000;
  if (/deepseek|glm-|gpt-4o|gpt-oss/.test(low)) return 128000;
  if (/claude/.test(low)) return 200000;
  return 200000;
}

export function formatAcpModels(models) {
  return (models || []).map((m) => ({
    id: m.modelId,
    name: m.name,
    displayName: m.name,
    provider: 'antigravity',
    providerName: 'Antigravity',
    quotaInfo: m.quotaInfo || m.quota || null,
    maxContextSize: resolveModelMaxContext(
      m.modelId,
      m.maxContextSize || m.contextWindow || m.contextLimit || m.inputTokenLimit,
    ),
  }));
}

export const VALID_EFFORTS = new Set(['off', 'low', 'medium', 'high', 'xhigh', 'max']);

export function sanitizeEfforts(arr) {
  if (!Array.isArray(arr)) return null;
  const order = { off: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };
  const clean = [...new Set(arr.map((x) => String(x || '').trim().toLowerCase()).filter((x) => VALID_EFFORTS.has(x)))];
  clean.sort((a, b) => (order[a] ?? 9) - (order[b] ?? 9));
  return clean;
}

export function inferModelEfforts(modelId, protocol = '', providerName = '') {
  const hay = `${modelId || ''} ${providerName || ''}`.toLowerCase();
  if (/deepseek-reasoner|deepseek-r1|\br1\b|deepseek-v4|deepseek-v3\.2|deepseek-thinking/i.test(hay)) {
    // DeepSeek 真实档位：low/medium/high/max（没有 xhigh，max 才是最高强度）
    return { supportEfforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high' };
  }
  if (/deepseek-chat|deepseek-v3|\bdeepseek\b/i.test(hay)) {
    return { supportEfforts: ['off', 'low', 'medium', 'high'], defaultEffort: 'off' };
  }
  if (/kimi-k3|k3\.?1|\bk31\b|kimi-k2-thinking/i.test(hay)) {
    return { supportEfforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high' };
  }
  if (/kimi-k2\.5|kimi-for-coding|\bkimi\b|moonshot/i.test(hay)) {
    return { supportEfforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high' };
  }
  if (/claude-(3-7|sonnet-4|opus-4|haiku-4)|\bclaude\b/i.test(hay) || protocol === 'anthropic') {
    return { supportEfforts: ['off', 'low', 'medium', 'high'], defaultEffort: 'medium' };
  }
  if (/\b(o1|o3|o4|gpt-5)\b/i.test(hay)) {
    return { supportEfforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' };
  }
  if (/gemini-(2\.5|3|4)|thinking|reason/i.test(hay) || protocol === 'google-genai') {
    return { supportEfforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' };
  }
  if (/glm-4\.5|glm-4\.6|glm-5|minimax-m1|qwen3/i.test(hay)) {
    return { supportEfforts: ['off', 'low', 'medium', 'high'], defaultEffort: 'medium' };
  }
  return { supportEfforts: [], defaultEffort: '' };
}

export function isDeepSeekReasoningModel(modelId = '') {
  return /deepseek-reasoner|deepseek-r1|\br1\b|deepseek-v4|deepseek-v3\.2|deepseek-thinking/i.test(String(modelId));
}

// DeepSeek 只认 low/medium/high/max；历史配置里的 xhigh 要折回 max，否则会被静默降级成 high
export function normalizeCustomEffortSet(supportEfforts, defaultEffort, modelId = '') {
  let list = Array.isArray(supportEfforts) ? [...supportEfforts] : [];
  let def = String(defaultEffort || '').toLowerCase();
  if (isDeepSeekReasoningModel(modelId)) {
    list = [...new Set(list.map((x) => (x === 'xhigh' ? 'max' : x)))];
    if (def === 'xhigh') def = 'max';
  }
  return { supportEfforts: list, defaultEffort: def };
}

export function createModelCatalog({ settings }) {
  const resolveConfiguredModelMaxContext = (modelId, explicitLimit) => resolveModelMaxContext(modelId, explicitLimit, settings.customProviders);

  function listCustomModels() {
    const out = [];
    for (const p of settings.customProviders) {
      if (!p?.id || !p.baseUrl) continue;
      const provLabel = p.name || p.id;
      for (const m of p.models || []) {
        const mid = typeof m === 'string' ? m : (m.model || m.id);
        const mname = typeof m === 'string' ? m : (m.displayName || m.name || mid);
        if (!mid) continue;
        const ctxSz = resolveConfiguredModelMaxContext(`custom:${p.id}:${mid}`, typeof m === 'object' ? m.maxContextSize : 0);
        const inferred = inferModelEfforts(mid, p.type, p.name);
        const explicitEfforts = typeof m === 'object' ? sanitizeEfforts(m.supportEfforts) : null;
        const supportEfforts = explicitEfforts !== null ? explicitEfforts : inferred.supportEfforts;
        const rawDef = typeof m === 'object' && m.defaultEffort ? String(m.defaultEffort).toLowerCase() : '';
        const normalized = normalizeCustomEffortSet(supportEfforts, rawDef || inferred.defaultEffort, mid);
        const finalEfforts = normalized.supportEfforts.length ? normalized.supportEfforts : inferred.supportEfforts;
        const defaultEffort = finalEfforts.includes(normalized.defaultEffort)
          ? normalized.defaultEffort
          : (finalEfforts.includes(inferred.defaultEffort) ? inferred.defaultEffort : (finalEfforts[0] || ''));
        out.push({
          id: `custom:${p.id}:${mid}`,
          name: `${mname} (${provLabel})`,
          displayName: mname,
          provider: p.id,
          providerName: provLabel,
          protocol: p.type || 'openai',
          maxContextSize: ctxSz,
          supportEfforts: finalEfforts,
          defaultEffort,
          custom: true,
        });
      }
    }
    return out;
  }

  function parseCustomModel(modelId) {
    if (!modelId || !String(modelId).startsWith('custom:')) return null;
    const [, providerId, ...rest] = String(modelId).split(':');
    const rawModel = rest.join(':');
    if (!rawModel) return null;
    const modelKeyOf = (m) => String(typeof m === 'string' ? m : (m?.model || m?.id || '')).trim();
    let provider = settings.customProviders.find((p) => p.id === providerId) || null;
    let modelMeta = provider
      ? ((provider.models || []).find((m) => modelKeyOf(m) === rawModel) || null)
      : null;
    // 配置被重存/渠道 id 变动后，旧会话里的 custom:<旧id>:<模型> 仍然要认出来，
    // 否则它会被当成普通模型丢给内核，任务中途被踢回默认的 hydrogen。
    if (!provider || !modelMeta) {
      const owner = (settings.customProviders || []).find((p) =>
        (p.models || []).some((m) => modelKeyOf(m) === rawModel));
      if (owner) {
        provider = provider || owner;
        modelMeta = modelMeta || (owner.models || []).find((m) => modelKeyOf(m) === rawModel) || null;
      }
    }
    if (!provider) return null;
    return { provider, model: rawModel, modelMeta };
  }

  return {
    resolveModelMaxContext: resolveConfiguredModelMaxContext,
    listCustomModels,
    parseCustomModel,
  };
}
