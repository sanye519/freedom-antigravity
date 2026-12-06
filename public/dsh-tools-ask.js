'use strict';

/* ── diff (LCS) ── */
function lcsDiff(aText, bText) {
  const A = String(aText ?? '').split('\n');
  const B = String(bText ?? '').split('\n');
  const n = A.length, m = B.length;
  if (n * m > 250000) {
    return [
      ...A.map((t) => ({ type: 'del', text: t })),
      ...B.map((t) => ({ type: 'add', text: t })),
    ];
  }
  const dp = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ type: 'ctx', text: A[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: A[i] }); i++; }
    else { out.push({ type: 'add', text: B[j] }); j++; }
  }
  while (i < n) out.push({ type: 'del', text: A[i++] });
  while (j < m) out.push({ type: 'add', text: B[j++] });
  return out;
}

function renderDiff(diffs) {
  const wrap = el('div', 'diff');
  for (const d of diffs) {
    if (d.path) wrap.appendChild(el('div', 'dh', d.path));
    if (d.diff != null && d.oldText == null && d.newText == null) {
      for (const line of String(d.diff).split('\n')) {
        const cls = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'ctx';
        wrap.appendChild(el('div', 'dl ' + cls, line));
      }
      continue;
    }
    for (const r of lcsDiff(d.oldText || '', d.newText || '')) {
      const cls = r.type === 'add' ? 'add' : r.type === 'del' ? 'del' : 'ctx';
      const prefix = r.type === 'add' ? '+ ' : r.type === 'del' ? '- ' : '  ';
      wrap.appendChild(el('div', 'dl ' + cls, prefix + r.text));
    }
  }
  return wrap;
}

function formatOut(v) {
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v, null, 2); } catch { return String(v); }
}

function parseToolRawInput(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function extractSkillName(ev) {
  const rawTitle = String(ev?.title || '').trim();
  const rawIn = parseToolRawInput(ev?.rawInput);
  const rawPath = String(
    ev?.path || rawIn?.Path || rawIn?.path || rawIn?.file_path || rawIn?.TargetFile || rawIn?.AbsolutePath || ''
  ).trim();
  const m = /[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i.exec(rawPath);
  if (m && m[1]) return m[1];
  // 只在 kind 明确为 skill、或标题以 Skill 开头时才判定。
  // 不能全文匹配 "skill"：命令字符串里的路径/打印文本/注释带这个词会被误判成技能调用。
  const kindLc = String(ev?.kind || '').toLowerCase();
  if (kindLc === 'skill' || /^(?:use_)?skill\b/i.test(rawTitle)) {
    return String(rawIn?.skill || rawIn?.name || rawTitle.replace(/^(?:use_)?skill[:\s]*/i, '') || '').trim();
  }
  return '';
}

function classifyToolCategory(ev) {
  if (!ev) return 'other';
  if (extractSkillName(ev)) return 'skill';
  if (typeof isBrowserToolEvent === 'function' && isBrowserToolEvent(ev)) return 'browser';
  const kind = String(ev.kind || '').toLowerCase();
  const rawTitle = String(ev.title || '').trim();
  const rawIn = parseToolRawInput(ev.rawInput);
  if (kind === 'ls' || /^(?:list_dir|ls)\b/i.test(rawTitle) || /^列出(?:目录)?/.test(rawTitle) || (rawIn && (rawIn.DirectoryPath || rawIn.dir) && !rawIn.Query && !rawIn.Pattern)) {
    return 'ls';
  }
  if (kind === 'glob' || /^(?:find_by_name|glob)\b/i.test(rawTitle) || /^查找(?=\s|$|[:：])/.test(rawTitle) || (rawIn && rawIn.Pattern && rawIn.SearchDirectory)) {
    return 'glob';
  }
  if (kind === 'search' || kind === 'grep' || /^(?:grep_search|grep|search|web_search|search_web|ripgrep)\b/i.test(rawTitle) || /^(?:搜索|网络搜索)(?=\s|$|[:：])/.test(rawTitle)) {
    return 'search';
  }
  if (kind === 'fetch' || /^(?:fetch_url|read_url_content|web_fetch|fetch)\b/i.test(rawTitle) || /^(?:抓取|浏览)(?=\s|$|[:：])/.test(rawTitle)) {
    return 'fetch';
  }
  if (kind === 'execute' || kind === 'bash' || /^(?:run_command|run|exec|bash|cmd|shell|command_status)\b/i.test(rawTitle) || /^运行(?:命令)?[:：\s]*/.test(rawTitle)) {
    return 'execute';
  }
  if (kind === 'write' || kind === 'create' || /^(?:write_to_file|write_file|write|create)\b/i.test(rawTitle) || /^(?:写入|新建)(?=\s|$|[:：])/.test(rawTitle)) {
    return 'write';
  }
  if (kind === 'edit' || /^(?:edit_file|replace_file_content|multi_replace_file_content|edit|modify|replace|update)\b/i.test(rawTitle) || /^编辑(?=\s|$|[:：])/.test(rawTitle)) {
    return 'edit';
  }
  if (kind === 'delete') return 'delete';
  if (kind === 'read' || /^(?:view_file|read_file|read_session|mcp_agy-ask.*read_session|read|view|open|file)\b/i.test(rawTitle) || /^读取(?=\s|$|[:：])/.test(rawTitle)) {
    return 'read';
  }
  if (kind === 'think') return 'think';
  return 'other';
}

function toolKindIcon(cat) {
  if (window.kimiIcon) {
    if (cat === 'skill') return window.kimiIcon('bolt');
    if (cat === 'execute' || cat === 'bash') return window.kimiIcon('terminal');
    if (cat === 'glob') return window.kimiIcon('tree-toggle');
    if (cat === 'ls') return window.kimiIcon('folder');
    if (cat === 'search' || cat === 'grep') return window.kimiIcon('search');
    if (cat === 'read') return window.kimiIcon('file');
    if (cat === 'edit') return window.kimiIcon('pencil');
    if (cat === 'write' || cat === 'create') return window.kimiIcon('file-edit');
    if (cat === 'browser') return window.kimiIcon('browser');
    if (cat === 'fetch') return window.kimiIcon('globe');
    if (cat === 'think') return window.kimiIcon('thinking');
  }
  return null;
}

function splitKimiPath(rawPath) {
  const norm = String(rawPath || '').replace(/^\/([A-Za-z]:[\\/])/, '$1').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!norm) return { dir: '', file: '', full: '' };
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return { dir: '', file: norm, full: norm };
  const file = norm.slice(idx + 1);
  const dirParts = norm.slice(0, idx).split('/').filter(Boolean);
  const tailDir = dirParts.length > 2 ? '…/' + dirParts.slice(-2).join('/') : dirParts.join('/');
  return { dir: tailDir, file, full: String(rawPath) };
}

function countDiffStats(diffs) {
  if (!Array.isArray(diffs) || !diffs.length) return null;
  let added = 0, removed = 0;
  for (const d of diffs) {
    if (d && (d.added != null || d.removed != null)) {
      added += Number(d.added || 0);
      removed += Number(d.removed || 0);
      continue;
    }
    if (d.diff != null && d.oldText == null && d.newText == null) {
      for (const ln of String(d.diff).split('\n')) {
        if (ln.startsWith('+') && !ln.startsWith('+++')) added++;
        else if (ln.startsWith('-') && !ln.startsWith('---')) removed++;
      }
      continue;
    }
    const oldLines = String(d.oldText ?? '').split('\n');
    const newLines = String(d.newText ?? '').split('\n');
    let p = 0;
    const minLen = Math.min(oldLines.length, newLines.length);
    while (p < minLen && oldLines[p] === newLines[p]) p++;
    let oEnd = oldLines.length - 1;
    let nEnd = newLines.length - 1;
    while (oEnd >= p && nEnd >= p && oldLines[oEnd] === newLines[nEnd]) {
      oEnd--;
      nEnd--;
    }
    const oldSpan = Math.max(0, oEnd - p + 1);
    const newSpan = Math.max(0, nEnd - p + 1);
    if (oldSpan * newSpan <= 14400) {
      for (const r of lcsDiff(oldLines.slice(p, oEnd + 1).join('\n'), newLines.slice(p, nEnd + 1).join('\n'))) {
        if (r.type === 'add') added++;
        else if (r.type === 'del') removed++;
      }
    } else {
      removed += oldSpan;
      added += newSpan;
    }
  }
  return (added || removed) ? { added, removed } : null;
}

function extractToolCountChip(ev, cat) {
  const st = String(ev?.status || '').toLowerCase();
  if (st !== 'completed' && st !== 'ok') return '';
  const out = typeof ev?.rawOutput === 'string' ? ev.rawOutput.trim() : '';
  if (!out) return '';
  if (cat === 'read') {
    const lines = out.split(/\r?\n/).filter(Boolean).length;
    if (lines > 0) return `${lines} 行`;
  } else if (cat === 'glob') {
    const m = /(\d+)\s*(?:files?|个文件|results?)/i.exec(out);
    if (m) return `${m[1]} 个文件`;
    const lines = out.split(/\r?\n/).filter((l) => l.trim() && !/^Found\s+\d+/i.test(l) && !/^No files/i.test(l)).length;
    if (lines > 0) return `${lines} 个文件`;
  } else if (cat === 'search') {
    const m = /(\d+)\s*(?:matches?|results?|个结果|条结果)/i.exec(out);
    if (m) return `${m[1]} 结果`;
    const lines = out.split(/\r?\n/).filter((l) => l.trim() && !/^No results/i.test(l)).length;
    if (lines > 0) return `${lines} 结果`;
  } else if (cat === 'ls') {
    const lines = out.split(/\r?\n/).filter((l) => l.trim()).length;
    if (lines > 0) return `${lines} 项`;
  }
  return '';
}

function formatToolLead(ev) {
  const cat = classifyToolCategory(ev);
  const rawTitle = String(ev.title || '').trim();
  const rawIn = parseToolRawInput(ev.rawInput);
  const isReadSession = /(?:^|[_-])read_session$/i.test(rawTitle) || /^读取历史会话/.test(rawTitle);
  if (isReadSession) {
    const sid = rawIn?.session_id || rawIn?.sessionId || '';
    const label = /^读取历史会话[:：]\s*(.+)/.exec(rawTitle)?.[1]
      || (sid ? `历史会话 ${String(sid).slice(0, 8)}` : '历史会话');
    return {
      verb: '读取',
      parts: { dir: '', file: '', full: '' },
      dimText: label,
      countChip: '',
      diffStat: null,
    };
  }

  if (cat === 'skill') {
    const skillName = extractSkillName(ev) || 'Skill';
    const args = String(rawIn?.args || rawIn?.reason || rawIn?.description || '').trim();
    return {
      verb: 'Skill',
      parts: { dir: '', file: skillName, full: ev.path || skillName },
      dimText: args ? (args.length > 72 ? args.slice(0, 72) + '…' : args) : '',
      countChip: '',
      diffStat: null,
    };
  }

  if (cat === 'browser') {
    const desc = typeof describeBrowserToolOp === 'function' ? describeBrowserToolOp(ev) : null;
    return {
      verb: '浏览器',
      parts: { dir: '', file: desc?.label || '浏览器操作', full: '' },
      dimText: desc?.detail || '',
      countChip: '',
      diffStat: null,
    };
  }

  const verbMap = {
    read: '读取',
    edit: '编辑',
    write: '写入',
    create: '写入',
    delete: '删除',
    execute: '运行',
    bash: '运行',
    glob: '查找',
    ls: '列目录',
    search: /^(?:web_search|search_web|网络搜索)/i.test(rawTitle) ? '网络搜索' : '搜索',
    fetch: '抓取',
    think: '思考',
  };
  let verb = verbMap[cat] || '调用';

  let rawPath = ev.path || rawIn?.TargetFile || rawIn?.AbsolutePath || rawIn?.Path || rawIn?.file_path || rawIn?.path || rawIn?.DirectoryPath || rawIn?.SearchDirectory || rawIn?.SearchPath || '';
  let remainder = rawTitle
    .replace(/^(read_file|view_file|read|view|open|edit_file|replace_file_content|multi_replace_file_content|edit|write_to_file|write_file|write|create|file|run_command|run|execute|bash|find_by_name|glob|list_dir|ls|grep_search|grep|search_web|web_search|search|fetch_url|read_url_content|web_fetch|fetch|列出目录|列出|运行命令[:：]?|运行|读取|写入|新建|编辑|查找|搜索|抓取)(?:\s+|$)/i, '')
    .replace(/^file(?:\s+|$)/i, '')
    .trim();

  if (cat === 'execute') {
    const cmdText = String(rawIn?.CommandLine || rawIn?.command || rawIn?.cmd || remainder || '').trim();
    return {
      verb,
      parts: { dir: '', file: '', full: '' },
      dimText: cmdText,
      countChip: '',
      diffStat: null,
    };
  }

  if (cat === 'glob') {
    const pat = String(rawIn?.Pattern || rawIn?.pattern || rawIn?.glob || remainder || '').trim();
    const scope = String(rawIn?.SearchDirectory || rawIn?.path || rawIn?.cwd || rawPath || '').trim();
    return {
      verb,
      parts: { dir: '', file: pat, full: scope || pat },
      dimText: scope && scope !== pat ? scope : '',
      countChip: extractToolCountChip(ev, cat),
      diffStat: null,
    };
  }

  if (cat === 'search') {
    const query = String(rawIn?.Query || rawIn?.query || rawIn?.pattern || rawIn?.regex || remainder || '').trim();
    const scope = String(rawIn?.SearchPath || rawIn?.path || rawIn?.domain || rawPath || '').trim();
    return {
      verb,
      parts: { dir: '', file: query, full: scope || query },
      dimText: scope && scope !== query ? scope : '',
      countChip: extractToolCountChip(ev, cat),
      diffStat: null,
    };
  }

  if (cat === 'fetch') {
    const urlStr = String(rawIn?.url || rawIn?.Url || remainder || '').trim();
    return {
      verb,
      parts: { dir: '', file: '', full: urlStr },
      dimText: urlStr,
      countChip: '',
      diffStat: null,
    };
  }

  if (!rawPath && /^[\\/]?[A-Za-z]:[\\/]|^\//.test(remainder)) {
    rawPath = remainder;
  }
  const parts = splitKimiPath(rawPath);
  if (rawPath) {
    const normTitlePath = remainder.replace(/^\/([A-Za-z]:[\\/])/, '$1').replace(/\\/g, '/').replace(/\.\.\.$/, '');
    const normTarget = rawPath.replace(/^\/([A-Za-z]:[\\/])/, '$1').replace(/\\/g, '/');
    if (
      !remainder
      || remainder === parts.file
      || normTarget === normTitlePath
      || normTarget.startsWith(normTitlePath)
      || normTitlePath.startsWith(normTarget)
      || normTarget.endsWith('/' + normTitlePath)
      || /[\\/]/.test(remainder)
    ) {
      remainder = '';
    }
  }

  const diffStat = countDiffStats(ev.diffs);
  const countChip = diffStat ? '' : extractToolCountChip(ev, cat);
  return { verb, parts, dimText: remainder, countChip, diffStat };
}

function paintToolLead(leadEl, ev) {
  leadEl.innerHTML = '';
  const { verb, parts, dimText, countChip, diffStat } = formatToolLead(ev);
  leadEl.appendChild(el('span', 'tl-name', verb));
  if (parts.file) {
    if (parts.dir) leadEl.appendChild(el('span', 'tl-faint', parts.dir + '/'));
    const fEl = el('span', 'tl-file', parts.file);
    fEl.title = parts.full || parts.file;
    leadEl.appendChild(fEl);
  }
  if (dimText) {
    const dEl = el('span', 'tl-dim', dimText);
    dEl.title = dimText;
    leadEl.appendChild(dEl);
  }
  if (countChip) {
    leadEl.appendChild(el('span', 'tl-faint', countChip));
  }
  if (diffStat) {
    if (diffStat.added > 0) leadEl.appendChild(el('span', 'tl-add', `+${diffStat.added}`));
    if (diffStat.removed > 0) leadEl.appendChild(el('span', 'tl-del', `−${diffStat.removed}`));
  }
}

function populateToolBody(line, body) {
  if (!line || !body) return;
  const ev = line._ev || {};
  body.innerHTML = '';
  if (ev.diffs?.length) body.appendChild(renderDiff(ev.diffs));
  if (Array.isArray(ev.images) && ev.images.length) {
    const imgsWrap = el('div', 'tl-imgs');
    const gallery = ev.images
      .filter((im) => im && im.data)
      .map((im, idx) => ({
        src: `data:${im.mimeType || 'image/png'};base64,${im.data}`,
        name: `截图-${idx + 1}`,
      }));
    gallery.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tl-img-btn';
      btn.title = '点击查看大图';
      const img = document.createElement('img');
      img.src = item.src;
      img.alt = item.name;
      img.loading = 'lazy';
      btn.appendChild(img);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof openMediaLightbox === 'function') openMediaLightbox(gallery, idx);
      });
      imgsWrap.appendChild(btn);
    });
    if (imgsWrap.childNodes.length) body.appendChild(imgsWrap);
  }
  if (ev.rawInput) body.appendChild(el('pre', 'inp', formatOut(ev.rawInput)));
  if (ev.rawOutput) body.appendChild(el('pre', 'out', formatOut(ev.rawOutput)));
  line._bodyDirty = false;
}

function renderTool(ev) {
  const ttl = String(ev.title || '');
  const kind = String(ev.kind || 'other').toLowerCase();
  const isMetaTool = (kind === 'other' || !ev.kind)
    && (/(?:ask_user|notify_user|exit_plan_mode|提交计划审批|subagent_(?:run|status|stop)|update_steps|invoke_subagent|run_workflow|\bswarm\b)/i.test(ttl) || (/agy-ask/i.test(ttl) && !/read_session/i.test(ttl)));
  if (isMetaTool) return;
  breakAi();
  const line = el('div', 'tool-line');
  line.dataset.id = ev.id;
  line._ev = { ...ev };
  line._bodyDirty = true;
  const head = el('div', 'tl-head');
  const ti = el('span', 'ti');
  const cat = classifyToolCategory(ev);
  const svg = toolKindIcon(cat);
  if (svg) ti.appendChild(svg);
  else ti.textContent = KIND_ICON[cat] || KIND_ICON[ev.kind] || KIND_ICON.other;
  head.appendChild(ti);

  const lead = el('span', 'tl-lead');
  paintToolLead(lead, line._ev);
  head.appendChild(lead);

  const statusKey = ev.status || 'running';
  const st = el('span', 'ts', statusKey === 'completed' || statusKey === 'ok' ? '' : (STATUS_LABEL[statusKey] || statusKey));
  st.dataset.s = statusKey;
  head.appendChild(st);
  if (window.kimiIcon) {
    const ch = el('span', 'tl-chev');
    ch.appendChild(window.kimiIcon('chevron-right'));
    head.appendChild(ch);
  }

  const body = el('div', 'tl-body');
  head.addEventListener('click', () => {
    const opening = !line.classList.contains('open');
    if (opening && line._bodyDirty) populateToolBody(line, body);
    line.classList.toggle('open', opening);
  });
  line.appendChild(head);
  line.appendChild(body);
  if (UI.activityRunFolding !== false) addToActivityRun(line, ev);
  else appendToThreadHost(line);
  S.tools.set(ev.id, line);
  scrollBottom();
}

function updateTool(ev) {
  const line = S.tools.get(ev.id);
  if (!line) return;
  line._ev = {
    ...(line._ev || {}),
    ...ev,
    diffs: ev.diffs?.length ? ev.diffs : line._ev?.diffs,
    images: ev.images?.length ? ev.images : line._ev?.images,
  };
  const lead = line.querySelector('.tl-lead');
  if (lead) paintToolLead(lead, line._ev);
  const ti = line.querySelector('.ti');
  const nextCat = classifyToolCategory(line._ev);
  if (ti) {
    const svg = toolKindIcon(nextCat);
    if (svg) {
      ti.innerHTML = '';
      ti.appendChild(svg);
    }
  }
  const st = line.querySelector('.ts');
  const statusKey = ev.status || '';
  if (st) {
    st.textContent = (statusKey === 'completed' || statusKey === 'ok') ? '' : (STATUS_LABEL[statusKey] || statusKey);
    st.dataset.s = statusKey;
  }
  const body = line.querySelector('.tl-body');
  if (line.classList.contains('open')) {
    populateToolBody(line, body);
  } else {
    line._bodyDirty = true;
  }
  if (line._run && line._runItem) {
    line._runItem.kind = nextCat;
    line._runItem.failed = statusKey === 'failed' || statusKey === 'error';
    paintActRunSummary(line._run);
  }
  scrollBottom();
}

function renderPlan(entries) {
  if (!entries.length) return;
  const inRun = typeof isActRunActive === 'function' && isActRunActive();
  const host = inRun ? S.actRun.body : threadHost();
  const tailEl = (!inRun && liveStatusEl && host.lastElementChild === liveStatusEl)
    ? liveStatusEl.previousElementSibling
    : host.lastElementChild;
  let box = tailEl;
  if (!box || !box.classList.contains('planbox')) {
    box = el('div', 'planbox');
    box.appendChild(el('div', 'ph', '执行计划'));
    box.appendChild(el('ol'));
    if (inRun) host.appendChild(box);
    else appendToThreadHost(box);
  }
  const ol = box.querySelector('ol');
  ol.innerHTML = '';
  for (const e of entries) {
    const li = el('li', null, e.content || e.title || '');
    li.dataset.s = e.status || '';
    ol.appendChild(li);
  }
  breakAi();
  scrollBottom();
}

function renderPerm(ev) {
  breakAi();
  const card = el('div', 'perm');
  if (ev.permId) card.dataset.permId = ev.permId;
  card.appendChild(el('div', 'pt', '需要授权：' + (ev.title || '')));
  if (ev.toolCall?.path) card.appendChild(el('div', 'ps', ev.toolCall.path));
  if (ev.toolCall?.diffs?.length) card.appendChild(renderDiff(ev.toolCall.diffs));
  const row = el('div', 'pa');
  const answered = ev.chosenOptionId !== undefined;
  for (const o of ev.options || []) {
    const picked = answered && ev.chosenOptionId === o.optionId;
    const b = el('button', null, (o.name || o.optionId) + (picked ? '（已选择）' : ''));
    b.dataset.kind = o.kind || '';
    if (answered) b.disabled = true;
    b.addEventListener('click', async () => {
      row.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      try {
        await api('/api/session/' + S.sid + '/answer', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ permId: ev.permId, optionId: o.optionId }),
        });
        b.textContent = (o.name || o.optionId) + '（已选择）';
      } catch (err) {
        row.querySelectorAll('button').forEach((x) => { x.disabled = false; });
        setStatus(err.message, true);
      }
    });
    row.appendChild(b);
  }
  card.appendChild(row);
  appendToThreadHost(card);
  scrollBottom();
}

/* ── Kimi Code 1:1 Docked Question Card (#askDock) — Permanent Until Answered ── */
const askQueue = [];
const planQueue = [];
const askUiDrafts = new Map();
const askBatchAnswers = new Map();
const askBatchProgress = new Map();
let activeAskCtrl = null;
let askRenderPending = false;

function askGroupKey(ev) {
  return ev?.batchId ? `batch:${ev.batchId}` : `ask:${ev?.askId || ''}`;
}

function askGroupFor(ev) {
  const key = askGroupKey(ev);
  return askQueue.filter((q) => askGroupKey(q) === key && q.chosenAnswer == null);
}

function scheduleAskDockRender() {
  if (askRenderPending) return;
  askRenderPending = true;
  setTimeout(() => {
    askRenderPending = false;
    renderActiveAskDock();
  }, 32);
}

function currentAwaitingKindFromUi() {
  if (askQueue.some((q) => q && q.chosenAnswer == null)) return 'answer';
  if (planQueue.some((p) => p && p.status === 'pending')) return 'approve';
  if (document.querySelector('#thread .perm .pa button:not(:disabled), #thread .perm .perm-acts button:not(:disabled)')) return 'approve';
  return null;
}

function clearAskDock() {
  askQueue.length = 0;
  planQueue.length = 0;
  askUiDrafts.clear();
  askBatchAnswers.clear();
  askBatchProgress.clear();
  activeAskCtrl = null;
  const dock = $('askDock');
  if (dock) {
    dock.innerHTML = '';
    dock.hidden = true;
  }
}

function reconcileAskDock(events) {
  const pending = new Map((events || [])
    .filter((ev) => ev?.t === 'ask' && ev.chosenAnswer == null)
    .map((ev) => [ev.askId, ev]));
  let changed = false;
  for (let i = askQueue.length - 1; i >= 0; i -= 1) {
    const current = pending.get(askQueue[i].askId);
    if (!current) {
      askQueue.splice(i, 1);
      changed = true;
    } else {
      Object.assign(askQueue[i], current);
    }
  }
  for (const ev of pending.values()) {
    if (!askQueue.some((q) => q.askId === ev.askId)) {
      askQueue.push(ev);
      changed = true;
    }
  }
  const pendingPlans = new Map((events || [])
    .filter((ev) => ev?.t === 'plan_approval' && ev.status === 'pending')
    .map((ev) => [ev.approvalId, ev]));
  for (let i = planQueue.length - 1; i >= 0; i -= 1) {
    const current = pendingPlans.get(planQueue[i].approvalId);
    if (!current) {
      planQueue.splice(i, 1);
      changed = true;
    } else {
      Object.assign(planQueue[i], current);
    }
  }
  for (const ev of pendingPlans.values()) {
    if (!planQueue.some((p) => p.approvalId === ev.approvalId)) {
      planQueue.push(ev);
      changed = true;
    }
  }
  if (changed) scheduleAskDockRender();
}

function renderSettledPlanApproval(ev) {
  breakAi();
  const row = el('div', 'ask-settled');
  const st = String(ev?.status || '');
  if (st === 'cancelled') row.classList.add('dismissed');
  const left = el('div', 'as-left');
  if (window.kimiIcon) left.appendChild(window.kimiIcon('list'));
  left.appendChild(el('span', 'as-q', ev?.title || '实施计划审批'));
  row.appendChild(left);
  const label = st === 'approved'
    ? '已批准并开始执行'
    : (st === 'revised'
      ? `已提修改意见${ev?.feedback ? `：${String(ev.feedback).slice(0, 60)}` : ''}`
      : '暂不执行');
  row.appendChild(el('span', 'as-ans', label));
  appendToThreadHost(row);
  scrollBottom();
}

function renderPlanApprovalEvent(ev, isReplay) {
  if (!ev) return;
  if (ev.status && ev.status !== 'pending') {
    renderSettledPlanApproval(ev);
    return;
  }
  const exists = planQueue.find((x) => x.approvalId === ev.approvalId);
  if (exists) Object.assign(exists, ev);
  else {
    planQueue.push(ev);
    scheduleAskDockRender();
  }
  if (!isReplay && S.busy) keepLiveStatusAtBottom();
}

function handlePlanApprovalUpdate(ev) {
  if (!ev?.approvalId) return;
  const idx = planQueue.findIndex((x) => x.approvalId === ev.approvalId);
  if (ev.status && ev.status !== 'pending') {
    const item = idx >= 0 ? planQueue.splice(idx, 1)[0] : { approvalId: ev.approvalId, title: ev.title };
    Object.assign(item, ev);
    renderSettledPlanApproval(item);
    scheduleAskDockRender();
  } else if (idx >= 0) {
    Object.assign(planQueue[idx], ev);
    scheduleAskDockRender();
  }
}

function renderPlanApprovalDockCard(dock, ev) {
  let submitting = false;
  let revising = false;
  let minimized = false;

  const card = el('div', 'qcard is-plan');
  card.dataset.approvalId = ev.approvalId;

  const qh = el('div', 'qh');
  const ico = el('span', 'qh-ico');
  if (window.kimiIcon) ico.appendChild(window.kimiIcon('list'));
  else ico.textContent = '☰';
  qh.appendChild(ico);
  qh.appendChild(el('span', 'qh-chip', '计划审批'));
  qh.appendChild(el('span', 'qtitle', ev.title || '实施方案已生成，请确认是否开始执行'));
  const minBtn = el('button', 'qmin', '—');
  minBtn.type = 'button';
  minBtn.title = '收起 / 展开';
  const closeBtn = el('button', 'qclose', '×');
  closeBtn.type = 'button';
  closeBtn.title = '暂不执行';
  qh.appendChild(minBtn);
  qh.appendChild(closeBtn);
  card.appendChild(qh);

  const qbody = el('div', 'qbody');
  if (ev.plan && String(ev.plan).trim()) {
    const preview = el('div', 'plan-approval-md md');
    preview.innerHTML = md(String(ev.plan));
    qbody.appendChild(preview);
  }

  const revWrap = el('div', 'plan-rev-wrap');
  revWrap.hidden = true;
  const revInp = el('input', 'plan-rev-input');
  revInp.type = 'text';
  revInp.placeholder = '输入需要调整的地方，模型会继续在计划模式下修改方案…';
  const revSend = el('button', 'qbtn-submit plan-rev-send', '发送修改');
  revSend.type = 'button';
  revWrap.appendChild(revInp);
  revWrap.appendChild(revSend);
  qbody.appendChild(revWrap);

  const qfoot = el('div', 'qfoot');
  const footTag = el('span', 'qfoot-tag', '批准后将自动退出计划模式并开始执行');
  qfoot.appendChild(footTag);
  const qbtns = el('div', 'qbtns');
  const cancelBtn = el('button', 'qbtn-dismiss', '暂不执行');
  cancelBtn.type = 'button';
  const reviseBtn = el('button', 'qbtn-dismiss', '修改方案');
  reviseBtn.type = 'button';
  const approveBtn = el('button', 'qbtn-submit', '批准并开始执行');
  approveBtn.type = 'button';
  qbtns.appendChild(cancelBtn);
  qbtns.appendChild(reviseBtn);
  qbtns.appendChild(approveBtn);
  qfoot.appendChild(qbtns);
  qbody.appendChild(qfoot);
  card.appendChild(qbody);

  const syncUi = () => {
    card.classList.toggle('minimized', minimized);
    minBtn.textContent = minimized ? '+' : '—';
    revWrap.hidden = !revising;
    approveBtn.disabled = submitting;
    reviseBtn.disabled = submitting;
    cancelBtn.disabled = submitting;
    revInp.disabled = submitting;
    revSend.disabled = submitting || !revInp.value.trim();
  };

  async function sendDecision(decision, feedback = '') {
    if (submitting) return;
    submitting = true;
    syncUi();
    try {
      const targetSid = S.sid;
      const preMode = S._prePlanModeId && S._prePlanModeId !== 'plan' ? S._prePlanModeId : '';
      const res = await api('/api/session/' + targetSid + '/plan_decision', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          approvalId: ev.approvalId,
          decision,
          feedback,
          targetMode: preMode || undefined,
        }),
      });
      if (targetSid && S.sid !== targetSid) return;
      const idx = planQueue.findIndex((x) => x.approvalId === ev.approvalId);
      if (idx >= 0) planQueue.splice(idx, 1);
      const stMap = { approve: 'approved', revise: 'revised', cancel: 'cancelled' };
      renderSettledPlanApproval({ ...ev, status: stMap[decision] || 'cancelled', feedback });
      if (res?.sessionMode) {
        S.modeId = res.sessionMode;
        if (res.sessionMode !== 'plan' && S.workMode === 'plan') S.workMode = null;
        if (typeof paintMode === 'function') paintMode();
        if (typeof renderWorkModeRow === 'function') renderWorkModeRow();
      }
      if (!askQueue.length && !planQueue.length && S.sid) {
        syncSidebarSessionStatus(S.sid, { awaitingKind: null });
      }
      renderActiveAskDock();
      if ((res?.mode === 'followup' || res?.mode === 'steered') && targetSid && S.sid === targetSid) {
        if (!S.sseConnected || !S.es || S.es.readyState !== EventSource.OPEN) {
          connectStream(targetSid, { isReconnect: true }).catch(() => {});
        }
        setTimeout(() => {
          if (S.sid === targetSid) syncActiveSessionSnapshot(targetSid).catch(() => {});
        }, 700);
      }
    } catch (err) {
      submitting = false;
      syncUi();
      toast(err.message);
    }
  }

  minBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    minimized = !minimized;
    syncUi();
  });
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    sendDecision('cancel');
  });
  cancelBtn.addEventListener('click', () => sendDecision('cancel'));
  approveBtn.addEventListener('click', () => sendDecision('approve'));
  reviseBtn.addEventListener('click', () => {
    revising = !revising;
    syncUi();
    if (revising) revInp.focus();
  });
  revInp.addEventListener('input', syncUi);
  revInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && revInp.value.trim()) {
      e.preventDefault();
      sendDecision('revise', revInp.value.trim());
    }
  });
  revSend.addEventListener('click', () => {
    if (revInp.value.trim()) sendDecision('revise', revInp.value.trim());
  });

  dock.appendChild(card);
  dock.hidden = false;
  syncUi();
  scrollBottom();
}

function renderSettledAsk(ev) {
  breakAi();
  const row = el('div', 'ask-settled');
  const ans = String(ev.chosenAnswer || '').trim();
  if (!ans) row.classList.add('dismissed');
  const left = el('div', 'as-left');
  if (window.kimiIcon) left.appendChild(window.kimiIcon('shield-question'));
  left.appendChild(el('span', 'as-q', ev.question || ev.header || '确认'));
  row.appendChild(left);
  row.appendChild(el('span', 'as-ans', ans ? `已选择：${ans}` : '已放弃'));
  appendToThreadHost(row);
  scrollBottom();
}

function renderActiveAskDock() {
  const dock = $('askDock');
  if (!dock) return;
  if (activeAskCtrl?.capture) activeAskCtrl.capture();
  dock.innerHTML = '';
  activeAskCtrl = null;
  if (!askQueue.length && !planQueue.length) {
    dock.hidden = true;
    return;
  }
  if (!askQueue.length && planQueue.length) {
    renderPlanApprovalDockCard(dock, planQueue[0]);
    return;
  }

  const first = askQueue[0];
  const group = askGroupFor(first);
  const groupKey = askGroupKey(first);
  if (!group.length) return;
  const groupAnswers = askBatchAnswers.get(groupKey) || new Map();
  askBatchAnswers.set(groupKey, groupAnswers);
  const progress = Math.max(0, Math.min(Number(askBatchProgress.get(groupKey) || 0), group.length - 1));
  askBatchProgress.set(groupKey, progress);
  const ev = group[progress];
  const opts = Array.isArray(ev.options) ? ev.options : [];
  const otherKey = opts.length + 1;
  const savedDraft = askUiDrafts.get(ev.askId) || {};
  const picked = new Set(savedDraft.picked || []);
  let focusedIdx = Number.isInteger(savedDraft.focusedIdx) ? savedDraft.focusedIdx : (opts.length ? 0 : -1);
  let otherPicked = Boolean(savedDraft.otherPicked);
  let minimized = Boolean(savedDraft.minimized);
  let submitting = false;

  const CHECK_SVG = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>';

  const card = el('div', 'qcard is-multi');
  card.dataset.askId = ev.askId;
  if (ev.batchId) card.dataset.batchId = ev.batchId;
  card.dataset.multi = '1';

  const qh = el('div', 'qh');
  const ico = el('span', 'qh-ico');
  ico.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><circle cx="9" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1" fill="currentColor" stroke="none"/></svg>';
  qh.appendChild(ico);
  qh.appendChild(el('span', 'qh-chip', group.length > 1 ? `${progress + 1}/${group.length}` : '1'));
  qh.appendChild(el('span', 'qtitle', ev.question || ev.header || '需要确认'));

  const minBtn = el('button', 'qmin', '—');
  minBtn.type = 'button';
  minBtn.title = '收起 / 展开';
  const closeBtn = el('button', 'qclose', '×');
  closeBtn.type = 'button';
  closeBtn.title = '放弃 (Esc)';
  qh.appendChild(minBtn);
  qh.appendChild(closeBtn);
  card.appendChild(qh);

  if (ev.body) {
    card.appendChild(el('div', 'qbody-note', ev.body));
  }

  const qbody = el('div', 'qbody');
  const qopts = el('div', 'qopts');
  const optBtns = [];

  const otherRow = el('div', 'qopt other-row');
  const otherCheck = el('span', 'qopt-check');
  otherCheck.innerHTML = CHECK_SVG;
  otherRow.appendChild(otherCheck);
  const otherLbl = el('span', 'other-label', '其他');
  otherRow.appendChild(otherLbl);
  const otherInp = el('input', 'other-input');
  otherInp.type = 'text';
  otherInp.value = String(savedDraft.otherText || '');
  otherInp.placeholder = '说说你的想法…';
  otherRow.appendChild(otherInp);
  otherRow.appendChild(el('span', 'qopt-key', String(otherKey)));

  const qfoot = el('div', 'qfoot');
  const footTag = el('span', 'qfoot-tag', '');
  qfoot.appendChild(footTag);
  const qbtns = el('div', 'qbtns');
  const backBtn = group.length > 1 && progress > 0 ? el('button', 'qbtn-dismiss', '上一题') : null;
  if (backBtn) {
    backBtn.type = 'button';
    qbtns.appendChild(backBtn);
  }
  const dismissBtn = el('button', 'qbtn-dismiss');
  dismissBtn.type = 'button';
  dismissBtn.appendChild(document.createTextNode('放弃 '));
  dismissBtn.appendChild(el('kbd', null, 'Esc'));
  const submitBtn = el('button', 'qbtn-submit');
  submitBtn.type = 'button';
  submitBtn.textContent = '确认 ↵';
  qbtns.appendChild(dismissBtn);
  qbtns.appendChild(submitBtn);
  qfoot.appendChild(qbtns);

  function selectedCount() {
    const hasCustom = otherPicked && Boolean(otherInp.value.trim());
    return picked.size + (hasCustom ? 1 : 0);
  }

  function syncCardUi() {
    optBtns.forEach((btn, idx) => {
      btn.classList.toggle('selected', picked.has(idx));
      btn.classList.toggle('active', idx === focusedIdx && !otherPicked);
      btn.classList.toggle('disabled', submitting);
    });
    otherRow.classList.toggle('selected', otherPicked);
    otherRow.classList.toggle('active', otherPicked);
    const cnt = selectedCount();
    footTag.textContent = cnt > 0
      ? (group.length > 1 ? `已选 ${cnt} 项 · 答案暂存，最后一起提交` : `已选 ${cnt} 项 · Enter 确认`)
      : (ev.header || '点击选项或按数字键选择');
    const isNext = group.length > 1 && progress < group.length - 1;
    submitBtn.textContent = isNext ? '下一题 ↵' : (cnt > 1 ? `确认 (${cnt}) ↵` : (group.length > 1 ? '全部提交 ↵' : '确认 ↵'));
    submitBtn.disabled = submitting || cnt === 0;
    dismissBtn.disabled = submitting;
    if (backBtn) backBtn.disabled = submitting;
    otherInp.disabled = submitting;
    askUiDrafts.set(ev.askId, {
      picked: [...picked],
      focusedIdx,
      otherPicked,
      otherText: otherInp.value,
      minimized,
    });
  }

  async function submitAnswer(ansText) {
    if (submitting) return;
    groupAnswers.set(ev.askId, String(ansText || ''));
    if (progress < group.length - 1) {
      askBatchProgress.set(groupKey, progress + 1);
      renderActiveAskDock();
      return;
    }
    const missingIndex = group.findIndex((q) => !groupAnswers.has(q.askId));
    if (missingIndex >= 0) {
      askBatchProgress.set(groupKey, missingIndex);
      renderActiveAskDock();
      return;
    }

    submitting = true;
    syncCardUi();
    try {
      const targetSid = S.sid;
      const payload = group.length > 1
        ? {
          batchId: ev.batchId || '',
          answers: group.map((q) => ({
            askId: q.askId,
            answer: groupAnswers.get(q.askId) || '',
            question: q.question || '',
            header: q.header || '',
          })),
        }
        : {
          askId: ev.askId,
          answer: ansText,
          question: ev.question || '',
          header: ev.header || '',
        };
      const res = await api('/api/session/' + targetSid + '/ask_answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (targetSid && S.sid !== targetSid) return;
      const answered = group.map((q) => ({ ...q, chosenAnswer: groupAnswers.get(q.askId) || '' }));
      const answeredIds = new Set(answered.map((q) => q.askId));
      for (let i = askQueue.length - 1; i >= 0; i -= 1) {
        if (answeredIds.has(askQueue[i].askId)) askQueue.splice(i, 1);
      }
      activeAskCtrl = null;
      for (const q of answered) {
        renderSettledAsk(q);
        askUiDrafts.delete(q.askId);
      }
      askBatchAnswers.delete(groupKey);
      askBatchProgress.delete(groupKey);
      if (!askQueue.length && S.sid) {
        syncSidebarSessionStatus(S.sid, { awaitingKind: null });
      }
      renderActiveAskDock();
      if (res?.mode === 'followup' && targetSid && S.sid === targetSid) {
        if (!S.sseConnected || !S.es || S.es.readyState !== EventSource.OPEN) {
          connectStream(targetSid, { isReconnect: true }).catch(() => {});
        }
        setTimeout(() => {
          if (S.sid === targetSid) syncActiveSessionSnapshot(targetSid).catch(() => {});
        }, 700);
      } else if (res?.mode === 'queued' || res?.mode === 'steered') {
        toast(res.mode === 'steered'
          ? '答案已提交，正在继续当前任务'
          : (group.length > 1 ? `${group.length} 个答案已合并提交，任务会继续执行` : '已提交选择，当前任务完成后会自动继续执行'));
      }
    } catch (err) {
      submitting = false;
      syncCardUi();
      toast(err.message);
    }
  }

  opts.forEach((o, idx) => {
    const btn = el('button', 'qopt');
    btn.type = 'button';
    const chk = el('span', 'qopt-check');
    chk.innerHTML = CHECK_SVG;
    btn.appendChild(chk);
    const main = el('span', 'qopt-main');
    main.appendChild(el('span', 'qopt-label', o.label || ('选项 ' + (idx + 1))));
    if (o.description) main.appendChild(el('span', 'qopt-desc', o.description));
    btn.appendChild(main);
    btn.appendChild(el('span', 'qopt-key', String(idx + 1)));

    btn.addEventListener('click', () => {
      if (submitting) return;
      focusedIdx = idx;
      if (picked.has(idx)) picked.delete(idx);
      else picked.add(idx);
      syncCardUi();
    });

    optBtns.push(btn);
    qopts.appendChild(btn);
  });

  otherRow.addEventListener('click', (e) => {
    if (submitting) return;
    if (e.target === otherInp) return;
    if (e.target === otherCheck || otherCheck.contains(e.target) || e.target === otherLbl) {
      otherPicked = !otherPicked;
      focusedIdx = opts.length;
      syncCardUi();
      if (otherPicked) otherInp.focus();
      return;
    }
    otherPicked = true;
    focusedIdx = opts.length;
    syncCardUi();
    otherInp.focus();
  });
  otherInp.addEventListener('focus', () => {
    if (submitting) return;
    otherPicked = true;
    focusedIdx = opts.length;
    syncCardUi();
  });
  otherInp.addEventListener('input', () => {
    if (submitting) return;
    otherPicked = Boolean(otherInp.value.trim());
    syncCardUi();
  });
  otherInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && !submitting) {
      e.preventDefault();
      submitBtn.click();
    } else if (e.key === 'Escape' && !e.isComposing && !submitting) {
      e.preventDefault();
      e.stopPropagation();
      submitAnswer('');
    }
  });
  qopts.appendChild(otherRow);

  minBtn.addEventListener('click', () => {
    minimized = !minimized;
    card.classList.toggle('minimized', minimized);
    minBtn.textContent = minimized ? '□' : '—';
    syncCardUi();
  });
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      if (submitting || progress <= 0) return;
      askBatchProgress.set(groupKey, progress - 1);
      renderActiveAskDock();
    });
  }
  closeBtn.addEventListener('click', () => submitAnswer(''));
  dismissBtn.addEventListener('click', () => submitAnswer(''));
  submitBtn.addEventListener('click', () => {
    const labels = [...picked].sort((a, b) => a - b).map((i) => opts[i]?.label || ('选项' + (i + 1)));
    const customText = otherInp.value.trim();
    if (otherPicked && customText) labels.push(customText);
    if (!labels.length) return;
    submitAnswer(labels.join('、'));
  });

  qbody.appendChild(qopts);
  qbody.appendChild(qfoot);
  card.appendChild(qbody);
  card.classList.toggle('minimized', minimized);
  minBtn.textContent = minimized ? '□' : '—';
  dock.appendChild(card);
  dock.hidden = false;
  syncCardUi();
  scrollBottom();

  activeAskCtrl = {
    capture() {
      askUiDrafts.set(ev.askId, {
        picked: [...picked],
        focusedIdx,
        otherPicked,
        otherText: otherInp.value,
        minimized,
      });
    },
    handleKey(e) {
      if (submitting || dock.hidden || minimized) return false;
      if (e.key === 'Escape') {
        e.preventDefault();
        submitAnswer('');
        return true;
      }
      if (e.target === otherInp) return false;
      const t = e.target;
      const typingElsewhere = t && t !== card && !card.contains(t) && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (typingElsewhere) return false;

      if (e.key === ' ' && focusedIdx >= 0 && focusedIdx < opts.length) {
        e.preventDefault();
        if (picked.has(focusedIdx)) picked.delete(focusedIdx);
        else picked.add(focusedIdx);
        syncCardUi();
        return true;
      }
      if (/^[1-9]$/.test(e.key)) {
        const num = Number(e.key);
        if (num >= 1 && num <= opts.length) {
          e.preventDefault();
          const idx = num - 1;
          focusedIdx = idx;
          if (picked.has(idx)) picked.delete(idx);
          else picked.add(idx);
          syncCardUi();
          return true;
        }
        if (num === otherKey) {
          e.preventDefault();
          otherPicked = true;
          focusedIdx = opts.length;
          syncCardUi();
          otherInp.focus();
          return true;
        }
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const total = opts.length + 1;
        const step = e.key === 'ArrowDown' ? 1 : -1;
        focusedIdx = (focusedIdx + step + total) % total;
        if (focusedIdx >= opts.length) {
          otherPicked = true;
          otherInp.focus();
        }
        syncCardUi();
        return true;
      }
      if (e.key === 'Enter' && !e.isComposing && !submitBtn.disabled) {
        e.preventDefault();
        submitBtn.click();
        return true;
      }
      return false;
    },
  };
}

function renderAsk(ev, isReplay) {
  if (ev.chosenAnswer != null) {
    renderSettledAsk(ev);
    return;
  }
  const exists = askQueue.find((x) => x.askId === ev.askId);
  if (exists) Object.assign(exists, ev);
  else {
    askQueue.push(ev);
    scheduleAskDockRender();
  }
  // Replaying or receiving a duplicate event must not rebuild the card: doing so
  // caused the flash and erased the option currently being selected.
  if (!isReplay && S.busy) keepLiveStatusAtBottom();
}

function fmtDurationMs(ms) {
  const v = Math.max(0, Number(ms) || 0);
  if (v < 1000) return `${Math.round(v)}ms`;
  return `${(v / 1000).toFixed(1)}s`;
}

function buildMetaMetricBadge(meta, ev, opts = {}) {
  if (!meta || meta.ttftMs == null) return null;
  const labelPrefix = 'TTFT';
  const realTps = meta.tps ? Number(meta.tps) : null;
  const tpsText = realTps ? ` · ${realTps.toFixed(1)} tok/s` : '';
  const summaryText = `${labelPrefix} ${fmtDurationMs(meta.ttftMs)}${tpsText}`;
  const wrap = el('span', 'msg-meta-wrap' + (opts.stepMode ? ' is-step' : ''));
  const btn = el('button', 'msg-meta' + (opts.stepMode ? ' step-meta-btn' : ''), summaryText);
  btn.type = 'button';
  btn.title = '点击查看精确阶段耗时';

  const pop = el('div', 'msg-meta-pop');
  pop.hidden = true;
  const addRow = (k, v) => {
    const r = el('div', 'msg-meta-row');
    r.appendChild(el('span', null, k));
    r.appendChild(el('span', null, v));
    pop.appendChild(r);
  };
  addRow('首 token（请求→首个输出）', fmtDurationMs(meta.ttftMs));
  if (meta.prepMs >= 50) addRow('会前准备（不计入首 token）', fmtDurationMs(meta.prepMs));
  if (meta.ttfbMs != null) addRow('网络首包 (TTFB)', fmtDurationMs(meta.ttfbMs));
  if (meta.thoughtMs) addRow('思考阶段', fmtDurationMs(meta.thoughtMs));
  if (meta.streamMs != null) addRow('解码耗时（首 token→完成）', fmtDurationMs(meta.streamMs));
  if (realTps) {
    const tokPart = meta.outTokens ? `${meta.outTokens} tok · ` : '';
    addRow('生成速度（真实用量）', tokPart + `${realTps.toFixed(1)} tok/s`);
  } else {
    addRow('生成速度', '模型未上报用量，不估算');
  }
  const u = opts.stepMode ? null : (ev?.usage || S.doneUsage);
  if (u && (u.inputTokens || u.cachedReadTokens || u.cachedWriteTokens || u.outputTokens)) {
    const plainIn = Number(u.inputTokens || 0);
    const cachedRead = Number(u.cachedReadTokens ?? u.cacheReadTokens ?? u.cachedInputTokens ?? 0);
    const cachedWrite = Number(u.cachedWriteTokens || 0);
    const hasSplitCache = u.cachedReadTokens != null || u.cachedWriteTokens != null;
    const totalIn = hasSplitCache ? (plainIn + cachedRead + cachedWrite) : plainIn;
    const cachePct = (totalIn > 0 && cachedRead > 0) ? ` (cache ${Math.min(100, Math.round((cachedRead / totalIn) * 100))}%)` : '';
    if (totalIn > 0) addRow('输入 Tokens', `${totalIn.toLocaleString()}${cachePct}`);
    if (u.outputTokens) addRow('输出 Tokens', Number(u.outputTokens).toLocaleString());
  }
  if (ev?.stopReason) addRow('结束状态', String(ev.stopReason));

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = pop.hidden;
    document.querySelectorAll('.msg-meta-pop').forEach((p) => { p.hidden = true; });
    if (willOpen) {
      const br = btn.getBoundingClientRect();
      pop.classList.toggle('flip-up', window.innerHeight - br.top < 110);
    }
    pop.hidden = !willOpen;
  });
  wrap.appendChild(btn);
  wrap.appendChild(pop);
  return wrap;
}

function clearLiveTurnMetric() {
  S.liveTurnMetric = null;
}

function beginLiveTurnMetric() {
  S.liveTurnMetric = {
    startedAt: S.tPromptSent || S.tSend || performance.now(),
    ttftMs: null,
    stepTtftSumMs: 0,
    stepTtftCount: 0,
  };
  renderStatsLine();
}

function recordLiveStreamSample() {
  if (!S.busy) return;
  if (!S.liveTurnMetric) beginLiveTurnMetric();
  const m = S.liveTurnMetric;
  if (m.ttftMs == null) {
    const now = performance.now();
    const startClock = S.tPromptSent || S.tSend || m.startedAt || now;
    m.ttftMs = Math.max(0, Math.round(now - startClock));
    renderStatsLine();
  }
}

function recordLiveStepMeta(meta) {
  if (!S.busy || !meta) return;
  if (!S.liveTurnMetric) beginLiveTurnMetric();
  const m = S.liveTurnMetric;
  if (meta.ttftMs != null) {
    m.stepTtftSumMs += Number(meta.ttftMs);
    m.stepTtftCount += 1;
    if (m.ttftMs == null) m.ttftMs = Number(meta.ttftMs);
  }
  renderStatsLine();
}

// dsh(DeepSeek Harness)统计条：首 token 平均 + 已完成轮次真实用量 tok/s（不做进行中速率估算）。
function renderStatsLine() {
  const box = $('statsLine');
  if (!box) return;
  const turns = Array.isArray(S.metricTurns) ? S.metricTurns : [];
  let ttftSteps = 0;
  let ttftSumMs = 0;
  let decodeMs = 0;
  let decodeTokens = 0;
  for (const m of turns) {
    if (!m) continue;
    if (Number.isFinite(m.ttftSteps) && m.ttftSteps > 0) {
      ttftSteps += m.ttftSteps;
      ttftSumMs += Number(m.ttftSumMs || 0);
    } else if (m.ttftMs != null) {
      ttftSteps += 1;
      ttftSumMs += Number(m.ttftMs || 0);
    }
    const tokens = Number.isFinite(m.decodeTokens) ? m.decodeTokens : Number(m.outTokens || 0);
    const span = Number.isFinite(m.decodeMs) ? m.decodeMs : Number(m.streamMs || 0);
    if (tokens > 0 && span > 0) { decodeTokens += tokens; decodeMs += span; }
  }
  let totalTurns = turns.length;
  const live = S.busy ? S.liveTurnMetric : null;
  if (live) {
    totalTurns += 1;
    if (live.stepTtftCount > 0) {
      ttftSteps += live.stepTtftCount;
      ttftSumMs += live.stepTtftSumMs;
    } else if (live.ttftMs != null) {
      ttftSteps += 1;
      ttftSumMs += live.ttftMs;
    }
  }
  const showTurns = typeof getComposerBarFieldEnabled === 'function' ? getComposerBarFieldEnabled('turns') : true;
  const showTtft = typeof getComposerBarFieldEnabled === 'function' ? getComposerBarFieldEnabled('ttft') : true;
  const showTps = typeof getComposerBarFieldEnabled === 'function' ? getComposerBarFieldEnabled('tps') : true;
  const segs = [];
  if (showTurns && totalTurns > 0) segs.push(`${totalTurns} 轮`);
  if (showTtft && ttftSteps > 0) segs.push(`TTFT ${fmtDurationMs(ttftSumMs / ttftSteps)}`);
  if (showTps && decodeTokens > 0 && decodeMs > 0) {
    const raw = decodeTokens / (decodeMs / 1000);
    const val = raw >= 10 ? String(Math.round(raw)) : raw.toFixed(1);
    segs.push(`${val} tok/s`);
  }
  box.textContent = segs.join(' · ');
  box.hidden = segs.length === 0;
  box.title = decodeTokens > 0
    ? `当前会话共 ${totalTurns} 轮的累计平均统计：首 token 按请求发出到首个真实输出均值计算；速度 = 已完成轮次真实输出 Tokens ÷ 总解码时长`
    : '首 token 按请求发出到首个真实输出均值计算，本轮结束后按真实用量计算生成速度';
  if (typeof syncStatusPillsBarVisibility === 'function') syncStatusPillsBarVisibility();
}

function renderStepMeta(ev) {
  const meta = ev?.meta;
  if (!meta || meta.ttftMs == null) return;
  const row = el('div', 'step-meta-line');
  const badge = buildMetaMetricBadge(meta, ev, { stepMode: true });
  if (!badge) return;
  row.appendChild(badge);
  if (typeof appendToActRunOrThread === 'function') appendToActRunOrThread(row);
  else if (S.actRun && S.actRun.box.isConnected) S.actRun.body.appendChild(row);
  else appendToThreadHost(row);
  scrollBottom();
}

function attachMeta(ev) {
  const target = (S.ai && S.ai.wrap) || S.lastAiEl;
  if (!target) return;
  let ft = target.querySelector('.a-msg-ft');
  if (ft) return;
  ft = el('div', 'a-msg-ft');
  const rawText = (S.ai && S.ai.raw) || target.querySelector('.msg-ai')?.textContent || '';
  ft.appendChild(makeCopyBtn(() => rawText));
  const tsVal = (ev && ev.ts) || (S.ai && S.ai.ts) || Date.now();
  const tsStr = fmtMsgTime(tsVal);
  if (tsStr) ft.appendChild(el('span', 'msg-time', tsStr));

  let meta = (ev && ev.meta && ev.meta.ttftMs != null) ? ev.meta : null;
  if (!meta && (S.tPromptSent || S.tSend) && S.firstAt) {
    const startClock = S.tPromptSent || S.tSend;
    const endAt = S.doneAt || performance.now();
    const ttftMs = Math.max(0, Math.round(S.firstAt - startClock));
    const streamSpan = Math.max(0, endAt - S.firstAt);
    meta = {
      ttftMs,
      tps: null,
      streamMs: Math.round(streamSpan),
    };
  }
  const badge = buildMetaMetricBadge(meta, ev, { stepMode: false });
  if (badge) ft.appendChild(badge);
  target.appendChild(ft);
}

function finish(isReplay, ev) {
  setBusy(false);
  renderCtxRingVisual();
  S.doneAt = performance.now();
  finishThoughtPhase(isReplay);
  renderAi(true);
  if (!isReplay && ev?.usage) {
    const cur = S.activeUsageTotals || { inputTokens: 0, outputTokens: 0 };
    S.activeUsageTotals = {
      inputTokens: (cur.inputTokens || 0) + Number(ev.usage.inputTokens || 0),
      outputTokens: (cur.outputTokens || 0) + Number(ev.usage.outputTokens || 0),
    };
  }
  attachMeta(ev);
  applyFoldingAtDone(ev?.ts, ev);
  renderTurnSummaryCard(threadHost());
  if (!isReplay && typeof touchHistoryInteraction === 'function') {
    const domTurns = $('thread')?.querySelectorAll('.u-turn').length || 0;
    if (domTurns > 2) touchHistoryInteraction(true);
  }
  S.browserActiveInTurn = false;
  if (typeof settleBrowserOps === 'function') {
    settleBrowserOps({ mainOnly: true, status: ev?.stopReason === 'cancelled' ? 'cancelled' : 'completed' });
  }
  if (typeof handleBrowserTaskEnded === 'function') handleBrowserTaskEnded();
  else {
    updateBrowserLiveDomInPlace();
    renderRpTabBar();
    scheduleBrowserPanelAutoClose(1200);
  }
  S.ai = null;
  S.thought = null;
  S.tSend = 0;
  S.tPromptSent = 0;
  S.firstAt = 0;
  S.lastLiveEventAt = 0;
  clearLiveTurnMetric();
  renderStatsLine();
  if (!isReplay && S.sid) {
    const runCnt = [...S.subagents.values()].filter((x) => x.status === 'running').length;
    syncSidebarSessionStatus(S.sid, {
      busy: runCnt > 0,
      turnBusy: false,
      runningSubagents: runCnt,
      awaitingKind: currentAwaitingKindFromUi(),
    });
  }
  setStatus(ev?.stopReason === 'cancelled' ? '已停止' : (ev?.stopReason === 'repetition' ? '已停止重复输出' : (hasRunningBgSubagents() ? '后台子代理运行中…' : '已连接')));
  if (isReplay) {
    // Replaying a finished turn must not add a live working indicator to history.
  } else if (hasRunningBgSubagents()) setLiveStatusPhase('bg_subagent');
  else finishLiveStatusIdle();
  scrollBottom();
  if (!isReplay) {
    if (ev?.stopReason !== 'cancelled') sendSystemNotify('反重力 · 回复完成', S.currentTitle || '会话');
    refreshQuota().catch(() => {});
  }
}

