import fs from 'node:fs';

export function createTokenLedger({
  TOKEN_USAGE_FILE,
  panelSessions,
  ensureSessionLoaded,
  parseCustomModel,
  settings,
  writeFileAtomicSync,
  log,
}) {
  const TOKEN_USAGE_VERSION = 1;
  let tokenUsageState = { version: TOKEN_USAGE_VERSION, records: [], migratedSessions: [] };
  let tokenUsageIds = new Set();
  let tokenUsageMigrated = new Set();

  function loadTokenUsageLedger() {
    try {
      const parsed = JSON.parse(fs.readFileSync(TOKEN_USAGE_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.records)) {
        tokenUsageState = {
          version: TOKEN_USAGE_VERSION,
          records: parsed.records.filter((r) => r && r.id && Number(r.ts) > 0),
          migratedSessions: Array.isArray(parsed.migratedSessions) ? parsed.migratedSessions.map(String) : [],
        };
      }
    } catch { /* first run or no ledger yet */ }
    tokenUsageIds = new Set(tokenUsageState.records.map((r) => r.id));
    tokenUsageMigrated = new Set(tokenUsageState.migratedSessions);
  }

  function persistTokenUsageLedger() {
    try {
      tokenUsageState.migratedSessions = [...tokenUsageMigrated];
      writeFileAtomicSync(TOKEN_USAGE_FILE, JSON.stringify(tokenUsageState));
    } catch (e) { log('[token-usage:save]', e.message); }
  }

  const EFFORT_SUFFIX_RE = /-(?:off|low|medium|high|xhigh|max)$/i;
  const DISPLAY_EFFORT_SUFFIX_RE = /(?:\s*\((?:off|low|medium|high|xhigh|max|关闭)\)|\s+-\s*(?:off|low|medium|high|xhigh|max))$/i;

  function stripEffortSuffix(id) {
    return String(id || '').trim().replace(EFFORT_SUFFIX_RE, '');
  }

  function stripDisplayEffortSuffix(name) {
    return String(name || '').trim().replace(DISPLAY_EFFORT_SUFFIX_RE, '').trim();
  }

  function usageModelMeta(modelId) {
    const rawId = String(modelId || '默认模型').trim() || '默认模型';
    if (rawId.startsWith('custom:')) {
      const strippedCustomId = EFFORT_SUFFIX_RE.test(rawId) ? stripEffortSuffix(rawId) : rawId;
      const custom = parseCustomModel(rawId) || (strippedCustomId !== rawId ? parseCustomModel(strippedCustomId) : null);
      const parsedRawModel = custom?.model || rawId.split(':').slice(2).join(':') || rawId;
      const baseModel = stripEffortSuffix(parsedRawModel) || parsedRawModel;
      const provider = custom?.provider || null;
      const providerId = provider?.id || rawId.split(':')[1] || '';
      const providerName = provider?.name || '自定义模型';
      const haystack = `${rawId} ${providerName} ${provider?.baseUrl || ''}`;
      const category = /kimi|moonshot|\bk[23](?:\.|\b)/i.test(haystack) ? 'kimi' : 'other';
      const modelMeta = custom?.modelMeta;
      const rawDisplay = (modelMeta && typeof modelMeta === 'object' && (modelMeta.displayName || modelMeta.name)) || baseModel;
      const displayName = stripDisplayEffortSuffix(rawDisplay) || baseModel;
      const provScope = (provider?.name || providerId || '自定义模型').trim().toLowerCase();
      const modelScope = (displayName || baseModel).trim().toLowerCase();
      const canonicalId = `custom:${category}:${provScope}:${modelScope}`;
      return {
        rawId: provider?.id ? `custom:${provider.id}:${baseModel}` : strippedCustomId,
        rawModel: baseModel,
        displayName,
        category,
        providerId,
        providerName,
        canonicalId,
        hasActiveProvider: Boolean(provider),
      };
    }
    const baseModel = stripEffortSuffix(rawId) || rawId;
    const displayName = stripDisplayEffortSuffix(baseModel) || baseModel;
    return {
      rawId: baseModel,
      rawModel: baseModel,
      displayName,
      category: 'antigravity',
      providerId: 'antigravity',
      providerName: 'Antigravity',
      canonicalId: `antigravity:${baseModel.toLowerCase()}`,
      hasActiveProvider: true,
    };
  }

  function emptyUsageBucket() {
    return {
      sessions: 0, turns: 0,
      inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 0, totalTokens: 0,
      todayTurns: 0, todayInputTokens: 0, todayCachedReadTokens: 0, todayCachedWriteTokens: 0,
      todayOutputTokens: 0, todayTokens: 0,
    };
  }

  function usageRecordTotal(rec) {
    return Number(rec?.inputTokens || 0)
      + Number(rec?.cachedReadTokens || 0)
      + Number(rec?.cachedWriteTokens || 0)
      + Number(rec?.outputTokens || 0);
  }

  function recordTokenUsage({ id, sessionId = '', source = 'main', sourceId = '', model, ts = Date.now(), usage }, persist = true) {
    const inputTokens = Math.max(0, Number(usage?.inputTokens || 0));
    const cachedReadTokens = Math.max(0, Number(usage?.cachedReadTokens || 0));
    const cachedWriteTokens = Math.max(0, Number(usage?.cachedWriteTokens || 0));
    const outputTokens = Math.max(0, Number(usage?.outputTokens || 0));
    if (!id || (!inputTokens && !cachedReadTokens && !cachedWriteTokens && !outputTokens) || tokenUsageIds.has(id)) return false;
    const at = Number(ts);
    const rec = {
      id: String(id), sessionId: String(sessionId || ''), source, sourceId: String(sourceId || ''),
      model: String(model || '默认模型'), ts: Number.isFinite(at) && at > 0 ? at : Date.now(),
      inputTokens, cachedReadTokens, cachedWriteTokens, outputTokens,
    };
    tokenUsageState.records.push(rec);
    tokenUsageIds.add(rec.id);
    if (persist) persistTokenUsageLedger();
    return true;
  }

  function restoreTokenUsageCacheFields(s) {
    const byId = new Map(tokenUsageState.records.map((r) => [r.id, r]));
    const restore = (id, usage) => {
      const rec = byId.get(id);
      if (!rec || !usage) return;
      // Older ledgers only kept ordinary input/output. Restore the two cache fields
      // from the original interface response without creating or estimating usage.
      if (usage.cachedReadTokens != null) rec.cachedReadTokens = Math.max(0, Number(usage.cachedReadTokens || 0));
      if (usage.cachedWriteTokens != null) rec.cachedWriteTokens = Math.max(0, Number(usage.cachedWriteTokens || 0));
    };
    for (const ev of s.events || []) {
      if (ev?.t === 'done' && ev.usage) restore(`main:${s.id}:${Number(ev.ts || 0)}`, ev.usage);
      const sub = ev?.t === 'subagent' ? ev.subagent : null;
      if (!sub) continue;
      for (const sev of sub.events || []) {
        if (sev?.t === 'done' && sev.usage) {
          restore(`subagent:${s.id}:${sub.id}:${Number(sev.ts || sub.endedAt || 0)}`, sev.usage);
        }
      }
      if (sub.usage) restore(`subagent:${s.id}:${sub.id}:${Number(sub.endedAt || 0)}`, sub.usage);
    }
    for (const sub of s.subagents?.values() || []) {
      if (sub.usage) restore(`subagent:${s.id}:${sub.id}:${Number(sub.endedAt || 0)}`, sub.usage);
    }
  }

  function reconcileLegacyTokenUsageResiduals(s) {
    const records = tokenUsageState.records;
    const mainRecords = records.filter((r) => r.sessionId === s.id && r.source === 'main');
    const mainInput = mainRecords.reduce((n, r) => n + Number(r.inputTokens || 0), 0);
    const mainOutput = mainRecords.reduce((n, r) => n + Number(r.outputTokens || 0), 0);
    // Only reconcile when the surviving turn details already cover the session total.
    // Otherwise the legacy residual may be the sole record of trimmed older turns.
    if (mainInput < Number(s.usageTotals?.inputTokens || 0)
      || mainOutput < Number(s.usageTotals?.outputTokens || 0)) return;
    const duplicatedIds = [];
    for (const legacy of records.filter((r) => r.sessionId === s.id && r.source === 'legacy')) {
      const candidates = mainRecords
        .filter((r) => r.model === legacy.model)
        .sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
      let input = 0;
      let output = 0;
      for (const rec of candidates) {
        input += Number(rec.inputTokens || 0);
        output += Number(rec.outputTokens || 0);
        if (input === Number(legacy.inputTokens || 0) && output === Number(legacy.outputTokens || 0)) {
          duplicatedIds.push(legacy.id);
          break;
        }
        if (input > Number(legacy.inputTokens || 0) || output > Number(legacy.outputTokens || 0)) break;
      }
    }
    if (!duplicatedIds.length) return;
    const duplicated = new Set(duplicatedIds);
    tokenUsageState.records = tokenUsageState.records.filter((r) => !duplicated.has(r.id));
    for (const id of duplicated) tokenUsageIds.delete(id);
    log('[token-usage:dedupe]', s.id, `${duplicated.size} duplicated legacy record(s) removed`);
  }

  function importHistoricalTokenUsage() {
    loadTokenUsageLedger();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayStartTs = todayStart.getTime();
    let imported = 0;
    for (const s of panelSessions.values()) {
      ensureSessionLoaded(s);
      restoreTokenUsageCacheFields(s);
      reconcileLegacyTokenUsageResiduals(s);
      if (tokenUsageMigrated.has(s.id)) continue;
      const known = new Map();
      const add = (opts) => {
        if (Number(opts.ts) < todayStartTs) return;
        const before = tokenUsageState.records.length;
        if (recordTokenUsage(opts, false)) imported += 1;
        if (tokenUsageState.records.length > before) {
          const r = tokenUsageState.records[tokenUsageState.records.length - 1];
          known.set(r.id, r);
        } else {
          // Existing ledger rows also count toward the session total. Excluding them
          // would create a legacy residual that duplicates the surviving details.
          const existing = tokenUsageState.records.find((r) => r.id === opts.id);
          if (existing) known.set(existing.id, existing);
        }
      };
      for (const ev of s.events || []) {
        if (ev?.t === 'done' && ev.usage) {
          add({ id: `main:${s.id}:${Number(ev.ts || 0)}`, sessionId: s.id, model: ev.model || s.model, ts: ev.ts, usage: ev.usage });
        }
        const sub = ev?.t === 'subagent' ? ev.subagent : null;
        if (!sub) continue;
        let hasDetailedUsage = false;
        for (const sev of sub.events || []) {
          if (sev?.t !== 'done' || !sev.usage) continue;
          hasDetailedUsage = true;
          add({
            id: `subagent:${s.id}:${sub.id}:${Number(sev.ts || sub.endedAt || 0)}`,
            sessionId: s.id, source: 'subagent', sourceId: sub.id, model: sub.model,
            ts: sev.ts || sub.endedAt, usage: sev.usage,
          });
        }
        if (!hasDetailedUsage && sub.usage) {
          add({
            id: `subagent:${s.id}:${sub.id}:${Number(sub.endedAt || 0)}`,
            sessionId: s.id, source: 'subagent', sourceId: sub.id, model: sub.model,
            ts: sub.endedAt, usage: sub.usage,
          });
        }
      }
      for (const sub of s.subagents?.values() || []) {
        if (sub.usage) {
          add({
            id: `subagent:${s.id}:${sub.id}:${Number(sub.endedAt || 0)}`,
            sessionId: s.id, source: 'subagent', sourceId: sub.id, model: sub.model,
            ts: sub.endedAt, usage: sub.usage,
          });
        }
      }
      // 老版事件只保留最近 3000 条；把已被裁剪的差额作为历史结余保留，不能丢量。
      let knownInput = 0;
      let knownOutput = 0;
      for (const r of known.values()) {
        knownInput += r.inputTokens;
        knownOutput += r.outputTokens;
      }
      const residual = {
        inputTokens: Math.max(0, Number(s.usageTotals?.inputTokens || 0) - knownInput),
        outputTokens: Math.max(0, Number(s.usageTotals?.outputTokens || 0) - knownOutput),
      };
      if (residual.inputTokens || residual.outputTokens) {
        add({
          id: `legacy:${s.id}`, sessionId: s.id, source: 'legacy', model: s.model,
          ts: s.createdAt || s.updatedAt, usage: residual,
        });
      }
      tokenUsageMigrated.add(s.id);
    }
    tokenUsageState.records.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
    persistTokenUsageLedger();
    log('[token-usage:migrated]', `${imported} record(s)`, `${tokenUsageState.records.length} total`);
  }

  function localUsageDateKey(ts) {
    const d = new Date(Number(ts));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function addRecordToUsageBucket(bucket, rec, todayKey) {
    bucket.turns += 1;
    bucket.inputTokens += Number(rec.inputTokens || 0);
    bucket.cachedReadTokens += Number(rec.cachedReadTokens || 0);
    bucket.cachedWriteTokens += Number(rec.cachedWriteTokens || 0);
    bucket.outputTokens += Number(rec.outputTokens || 0);
    bucket.totalTokens = usageRecordTotal(bucket);
    if (localUsageDateKey(rec.ts) === todayKey) {
      bucket.todayTurns += 1;
      bucket.todayInputTokens += Number(rec.inputTokens || 0);
      bucket.todayCachedReadTokens += Number(rec.cachedReadTokens || 0);
      bucket.todayCachedWriteTokens += Number(rec.cachedWriteTokens || 0);
      bucket.todayOutputTokens += Number(rec.outputTokens || 0);
      bucket.todayTokens = bucket.todayInputTokens + bucket.todayCachedReadTokens
        + bucket.todayCachedWriteTokens + bucket.todayOutputTokens;
    }
  }

  function finalizeUsageBucket(bucket, sessionIds = null) {
    bucket.sessions = sessionIds ? sessionIds.size : 0;
    bucket.totalTokens = usageRecordTotal(bucket);
    bucket.todayTokens = bucket.todayInputTokens + bucket.todayCachedReadTokens
      + bucket.todayCachedWriteTokens + bucket.todayOutputTokens;
    return bucket;
  }

  function accumulateModelRecord(modelMap, modelSessions, rec, meta, todayKey) {
    const key = meta.canonicalId || rec.model;
    let bucket = modelMap.get(key);
    if (!bucket) {
      bucket = {
        ...emptyUsageBucket(),
        ...meta,
        model: key,
        _providerIds: new Set(meta.providerId ? [meta.providerId] : []),
      };
      modelMap.set(key, bucket);
    } else {
      if (meta.providerId) bucket._providerIds.add(meta.providerId);
      if (meta.hasActiveProvider && !bucket.hasActiveProvider) {
        bucket.rawId = meta.rawId;
        bucket.rawModel = meta.rawModel;
        bucket.displayName = meta.displayName;
        bucket.providerId = meta.providerId;
        bucket.providerName = meta.providerName;
        bucket.hasActiveProvider = true;
      }
    }
    addRecordToUsageBucket(bucket, rec, todayKey);
    if (!modelSessions.has(key)) modelSessions.set(key, new Set());
    if (rec.sessionId) modelSessions.get(key).add(rec.sessionId);
  }

  function finalizeModelRow(bucket, sessionIds) {
    const { _providerIds, hasActiveProvider, canonicalId, ...rest } = bucket;
    const out = finalizeUsageBucket(rest, sessionIds);
    out.providerIds = _providerIds ? [..._providerIds] : (out.providerId ? [out.providerId] : []);
    return out;
  }

  function buildGatewayUsageStats(kimiAccounts = []) {
    const now = new Date();
    const todayKey = localUsageDateKey(now.getTime());
    const total = emptyUsageBucket();
    const totalSessions = new Set();
    const modelMap = new Map();
    const modelSessions = new Map();
    const dailyMap = new Map();

    for (const rec of tokenUsageState.records) {
      addRecordToUsageBucket(total, rec, todayKey);
      if (rec.sessionId) totalSessions.add(rec.sessionId);
      const meta = usageModelMeta(rec.model);
      accumulateModelRecord(modelMap, modelSessions, rec, meta, todayKey);
      const dayKey = localUsageDateKey(rec.ts);
      const day = dailyMap.get(dayKey) || {
        date: dayKey, turns: 0, inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0,
        outputTokens: 0, totalTokens: 0, antigravityTokens: 0, kimiTokens: 0, otherTokens: 0,
      };
      day.turns += 1;
      day.inputTokens += Number(rec.inputTokens || 0);
      day.cachedReadTokens += Number(rec.cachedReadTokens || 0);
      day.cachedWriteTokens += Number(rec.cachedWriteTokens || 0);
      day.outputTokens += Number(rec.outputTokens || 0);
      day.totalTokens = usageRecordTotal(day);
      day[`${meta.category}Tokens`] += usageRecordTotal(rec);
      dailyMap.set(dayKey, day);
    }
    finalizeUsageBucket(total, totalSessions);
    const byModel = [...modelMap.values()]
      .map((m) => finalizeModelRow(m, modelSessions.get(m.model)))
      .sort((a, b) => b.totalTokens - a.totalTokens || b.todayTokens - a.todayTokens);

    const daily = [];
    for (let i = 29; i >= 0; i -= 1) {
      const d = new Date(now);
      d.setHours(12, 0, 0, 0);
      d.setDate(d.getDate() - i);
      const key = localUsageDateKey(d.getTime());
      daily.push(dailyMap.get(key) || {
        date: key, turns: 0, inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0,
        outputTokens: 0, totalTokens: 0, antigravityTokens: 0, kimiTokens: 0, otherTokens: 0,
      });
    }

    const aggregateModels = (rows) => {
      const bucket = emptyUsageBucket();
      const sessionIds = new Set();
      for (const m of rows) {
        for (const key of [
          'turns', 'inputTokens', 'cachedReadTokens', 'cachedWriteTokens', 'outputTokens',
          'todayTurns', 'todayInputTokens', 'todayCachedReadTokens', 'todayCachedWriteTokens', 'todayOutputTokens',
        ]) {
          bucket[key] += Number(m[key] || 0);
        }
        const mSess = modelSessions.get(m.model);
        if (mSess) {
          for (const sid of mSess) sessionIds.add(sid);
        }
      }
      return { ...finalizeUsageBucket(bucket, sessionIds), byModel: rows };
    };
    const antigravity = aggregateModels(byModel.filter((m) => m.category === 'antigravity'));
    const kimi = aggregateModels(byModel.filter((m) => m.category === 'kimi'));
    const other = aggregateModels(byModel.filter((m) => m.category === 'other'));

    const enabledKimi = (Array.isArray(kimiAccounts) ? kimiAccounts : []).filter((a) => a.enabled !== false);
    const kimiByAccount = {};
    for (const acc of enabledKimi) {
      const matchingProviderIds = new Set((settings.customProviders || [])
        .filter((p) => p.apiKey && acc.apiKey && p.apiKey === acc.apiKey)
        .map((p) => p.id));
      let rows = byModel.filter((m) => m.category === 'kimi' && (
        matchingProviderIds.has(m.providerId)
        || (Array.isArray(m.providerIds) && m.providerIds.some((pid) => matchingProviderIds.has(pid)))
      ));
      // 只有一个额度面板且历史模型改过 Key 时，仍保留该渠道已有的真实本机记录。
      if (!rows.length && enabledKimi.length === 1) rows = byModel.filter((m) => m.category === 'kimi');
      kimiByAccount[acc.id] = aggregateModels(rows);
    }

    const byProvider = {};
    for (const prov of (settings.customProviders || [])) {
      if (!prov?.id) continue;
      const provNameLow = String(prov.name || '').trim().toLowerCase();
      const rows = byModel.filter((m) => (
        m.providerId === prov.id
        || (Array.isArray(m.providerIds) && m.providerIds.includes(prov.id))
        || (provNameLow && String(m.providerName || '').trim().toLowerCase() === provNameLow)
      ));
      byProvider[prov.id] = aggregateModels(rows);
    }

    return {
      ...total,
      todayDate: todayKey,
      byModel,
      daily,
      antigravity,
      kimi,
      other,
      kimiByAccount,
      byProvider,
    };
  }

  function buildTokenUsageRange(startKey, endKey) {
    const validKey = (key) => {
      const m = String(key || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return null;
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
      return localUsageDateKey(d.getTime()) === key ? d : null;
    };
    const startDate = validKey(startKey);
    const endDate = validKey(endKey);
    if (!startDate || !endDate || startKey > endKey) return null;
    const startTs = startDate.getTime();
    const endTs = endDate.getTime() + 86400000;
    if (endTs - startTs > 3660 * 86400000) return null;
    const total = emptyUsageBucket();
    const sessions = new Set();
    const dailyMap = new Map();
    const modelMap = new Map();
    const modelSessions = new Map();
    // 面板"今日消耗"卡片读的是 today* 字段：必须传真实今日日期，传空串会恒为 0
    const rangeTodayKey = localUsageDateKey(Date.now());
    for (const rec of tokenUsageState.records) {
      if (rec.ts < startTs || rec.ts >= endTs) continue;
      addRecordToUsageBucket(total, rec, rangeTodayKey);
      if (rec.sessionId) sessions.add(rec.sessionId);
      const meta = usageModelMeta(rec.model);
      accumulateModelRecord(modelMap, modelSessions, rec, meta, rangeTodayKey);
      const key = localUsageDateKey(rec.ts);
      const day = dailyMap.get(key) || {
        date: key, turns: 0, inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0,
        outputTokens: 0, totalTokens: 0, antigravityTokens: 0, kimiTokens: 0, otherTokens: 0,
      };
      day.turns += 1;
      day.inputTokens += Number(rec.inputTokens || 0);
      day.cachedReadTokens += Number(rec.cachedReadTokens || 0);
      day.cachedWriteTokens += Number(rec.cachedWriteTokens || 0);
      day.outputTokens += Number(rec.outputTokens || 0);
      day.totalTokens = usageRecordTotal(day);
      day[`${meta.category}Tokens`] += usageRecordTotal(rec);
      dailyMap.set(key, day);
    }
    finalizeUsageBucket(total, sessions);
    const daily = [];
    for (let ts = startTs; ts < endTs; ts += 86400000) {
      const key = localUsageDateKey(ts);
      daily.push(dailyMap.get(key) || {
        date: key, turns: 0, inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0,
        outputTokens: 0, totalTokens: 0, antigravityTokens: 0, kimiTokens: 0, otherTokens: 0,
      });
    }
    const byModel = [...modelMap.values()]
      .map((m) => finalizeModelRow(m, modelSessions.get(m.model)))
      .sort((a, b) => b.totalTokens - a.totalTokens);
    return { start: startKey, end: endKey, ...total, daily, byModel };
  }


  return {
    loadTokenUsageLedger,
    persistTokenUsageLedger,
    usageModelMeta,
    emptyUsageBucket,
    usageRecordTotal,
    recordTokenUsage,
    importHistoricalTokenUsage,
    buildGatewayUsageStats,
    buildTokenUsageRange,
  };
}
