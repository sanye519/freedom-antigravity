'use strict';

let browserEs = null;
let filesSubPath = '';

function stopMobileBrowserStream() {
  if (browserEs) {
    try { browserEs.close(); } catch { /* ignore */ }
    browserEs = null;
  }
}

function switchMobileView(view) {
  S.activeView = view;
  const viewIds = {
    chat: 'mViewChat',
    files: 'mViewFiles',
    browser: 'mViewBrowser',
    agents: 'mViewAgents',
    sidechat: 'mViewSidechat',
  };
  for (const [k, id] of Object.entries(viewIds)) {
    const node = $(id);
    if (node) node.hidden = k !== view;
  }
  for (const b of document.querySelectorAll('#mViewTabs .m-vtab')) {
    b.classList.toggle('on', b.dataset.view === view);
  }
  if (view !== 'browser') stopMobileBrowserStream();
  if (view === 'files') renderMobileFilesView();
  else if (view === 'browser') renderMobileBrowserView();
  else if (view === 'agents') renderMobileAgentsView();
  else if (view === 'sidechat') renderMobileSidechatView();
}

/* ── 1. Files View ── */
async function openMobileWorkspaceFile(cwd, rel) {
  const name = rel.split('/').pop() || rel;
  const url = `/api/fs/read?file=${encodeURIComponent(rel)}&cwd=${encodeURIComponent(cwd)}`;
  $('mPreviewTitle').textContent = name;
  const dl = $('mPreviewDownload');
  if (dl) dl.hidden = true;
  const body = $('mPreviewBody');
  body.innerHTML = '<div class="m-card">正在读取…</div>';
  $('mPreviewModal').hidden = false;
  try {
    const r = await api(url);
    body.innerHTML = '';
    if (r.isImage && r.dataUrl) {
      const img = el('img', 'm-preview-img');
      img.src = r.dataUrl;
      img.alt = name;
      body.appendChild(img);
      return;
    }
    if (r.isMarkdown && typeof md === 'function') {
      const box = el('div', 'm-a-body');
      box.innerHTML = md(r.content || '');
      body.appendChild(box);
      return;
    }
    body.appendChild(el('pre', 'm-preview-code', r.content || ''));
  } catch (ex) {
    body.innerHTML = '';
    body.appendChild(el('div', 'm-card', ex.message || '读取失败'));
  }
}

async function renderMobileFilesView() {
  const box = $('mViewFiles');
  if (!box) return;
  const cwd = activeWorkspaceCwd();
  box.innerHTML = '<div class="m-sub-pad"><div class="m-card">正在读取文件列表…</div></div>';
  if (!cwd) {
    box.innerHTML = '<div class="m-sub-pad"><div class="m-card">当前会话暂无绑定工作区</div></div>';
    return;
  }
  try {
    const r = await api(`/api/fs/list?cwd=${encodeURIComponent(cwd)}&sub=${encodeURIComponent(filesSubPath)}`);
    const wrap = el('div', 'm-sub-pad');
    const header = el('div', 'm-card');
    header.style.cssText = 'flex-direction:row;align-items:center;justify-content:space-between;';
    const pathText = folderBaseName(cwd) + (filesSubPath ? ' / ' + filesSubPath : '');
    header.appendChild(el('span', null, pathText));
    if (filesSubPath) {
      const upBtn = el('button', 'm-chip-btn', '返回上级');
      upBtn.type = 'button';
      upBtn.addEventListener('click', () => {
        const parts = filesSubPath.split('/').filter(Boolean);
        parts.pop();
        filesSubPath = parts.join('/');
        renderMobileFilesView();
      });
      header.appendChild(upBtn);
    }
    wrap.appendChild(header);

    const entries = Array.isArray(r.entries) ? r.entries : [];
    if (!entries.length) wrap.appendChild(el('div', 'm-card', '空目录'));
    for (const ent of entries) {
      const btn = el('button', 'm-row-btn');
      btn.type = 'button';
      btn.appendChild(el('span', null, (ent.dir ? '📁 ' : '📄 ') + ent.name));
      btn.appendChild(el('span', 'm-tool-badge', ent.dir ? '›' : '预览'));
      btn.addEventListener('click', () => {
        if (ent.dir) {
          filesSubPath = ent.rel;
          renderMobileFilesView();
        } else {
          openMobileWorkspaceFile(cwd, ent.rel);
        }
      });
      wrap.appendChild(btn);
    }
    box.innerHTML = '';
    box.appendChild(wrap);
  } catch (ex) {
    box.innerHTML = '';
    const pad = el('div', 'm-sub-pad');
    pad.appendChild(el('div', 'm-card', ex.message || '读取失败'));
    box.appendChild(pad);
  }
}

/* ── 2. Browser Live View ── */
function renderMobileBrowserView() {
  const box = $('mViewBrowser');
  if (!box) return;
  box.innerHTML = '';
  const pad = el('div', 'm-sub-pad');
  const stage = el('div', 'm-browser-stage');
  const dot = el('span', 'm-browser-dot');
  const img = el('img', 'm-browser-img');
  img.alt = '模型实时浏览器画面';
  img.hidden = true;
  const empty = el('div', null, '正在连接托管浏览器画面…');
  empty.style.cssText = 'color:rgba(255,255,255,.55);font-size:13px;padding:18px;text-align:center;';
  stage.append(dot, img, empty);

  let lastMeta = null;
  const sessionKey = S.sid || 'default';

  img.addEventListener('click', (e) => {
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const natW = Number(lastMeta?.deviceWidth || img.naturalWidth || 1280);
    const natH = Number(lastMeta?.deviceHeight || img.naturalHeight || 800);
    const x = Math.round(((e.clientX - rect.left) / rect.width) * natW);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * natH);
    api('/api/browser/live/input', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: sessionKey, kind: 'mouse', type: 'click', x, y }),
    }).catch((ex) => toast(ex.message || '点击未连接'));
  });

  const controls = el('div', 'm-browser-input-row');
  const txtInp = el('input', 'm-search-input');
  txtInp.placeholder = '向浏览器发送输入文字…';
  const sendTxtBtn = el('button', 'm-btn-primary m-btn-sm', '输入');
  sendTxtBtn.type = 'button';
  sendTxtBtn.addEventListener('click', () => {
    const t = txtInp.value;
    if (!t) return;
    api('/api/browser/live/input', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: sessionKey, kind: 'text', text: t }),
    }).then(() => { txtInp.value = ''; }).catch((ex) => toast(ex.message || '输入失败'));
  });
  const enterBtn = el('button', 'm-chip-btn', '回车');
  enterBtn.type = 'button';
  enterBtn.addEventListener('click', () => {
    api('/api/browser/live/input', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: sessionKey, kind: 'key', key: 'Enter', code: 'Enter', keyCode: 13 }),
    }).catch(() => {});
  });
  controls.append(txtInp, sendTxtBtn, enterBtn);

  const scrollRow = el('div', null);
  scrollRow.style.cssText = 'display:flex;gap:8px;justify-content:space-between;';
  const upBtn = el('button', 'm-chip-btn', '↑ 向上滚');
  upBtn.type = 'button';
  upBtn.style.flex = '1';
  upBtn.addEventListener('click', () => api('/api/browser/live/input', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: sessionKey, kind: 'wheel', x: 300, y: 300, deltaY: -360 }) }).catch(() => {}));
  const downBtn = el('button', 'm-chip-btn', '↓ 向下滚');
  downBtn.type = 'button';
  downBtn.style.flex = '1';
  downBtn.addEventListener('click', () => api('/api/browser/live/input', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: sessionKey, kind: 'wheel', x: 300, y: 300, deltaY: 360 }) }).catch(() => {}));
  scrollRow.append(upBtn, downBtn);

  pad.append(stage, controls, scrollRow);
  box.appendChild(pad);

  stopMobileBrowserStream();
  const rect = stage.getBoundingClientRect();
  const vw = Math.max(320, Math.round(rect.width || window.innerWidth));
  const vh = Math.max(420, Math.round(rect.height || 520));
  const es = new EventSource(`/api/browser/live/stream?autoStart=1&session=${encodeURIComponent(sessionKey)}&vw=${vw}&vh=${vh}`);
  browserEs = es;
  es.onmessage = (e) => {
    if (browserEs !== es) return;
    let ev;
    try { ev = JSON.parse(e.data); } catch { return; }
    if (ev.t === 'status') {
      dot.className = 'm-browser-dot ' + (ev.streaming ? 'on' : 'ended');
      if (!ev.streaming && img.hidden) empty.textContent = '等待模型打开或连接浏览器画面…';
    } else if (ev.t === 'frame' && ev.data) {
      dot.className = 'm-browser-dot on';
      if (ev.metadata) lastMeta = ev.metadata;
      img.src = `data:${ev.mimeType || 'image/jpeg'};base64,${ev.data}`;
      img.hidden = false;
      empty.hidden = true;
    } else if (ev.t === 'error') {
      dot.className = 'm-browser-dot ended';
      empty.hidden = false;
      empty.textContent = ev.message || '未检测到调试浏览器';
    }
  };
}

/* ── 3. Agents & Swarm View ── */
function renderMobileAgentsView() {
  const box = $('mViewAgents');
  if (!box) return;
  box.innerHTML = '';
  const pad = el('div', 'm-sub-pad');

  if (S.swarm && (S.swarm.active || (S.swarm.posts && S.swarm.posts.length))) {
    const swCard = el('div', 'm-card');
    swCard.appendChild(el('strong', null, S.swarm.title || '蜂群共享留言板'));
    const posts = Array.isArray(S.swarm.posts) ? S.swarm.posts.slice(-15) : [];
    for (const p of posts) {
      const item = el('div', 'm-tool-row-item');
      item.style.cssText = 'flex-direction:column;align-items:flex-start;gap:2px;';
      item.appendChild(el('strong', null, `${p.from || '成员'}${p.to ? ' → ' + p.to : ''}`));
      item.appendChild(el('span', null, p.text || ''));
      swCard.appendChild(item);
    }
    const postRow = el('div', 'm-browser-input-row');
    const inp = el('input', 'm-search-input');
    inp.placeholder = '向蜂群成员插话指挥…';
    const sendBtn = el('button', 'm-btn-primary m-btn-sm', '发送');
    sendBtn.type = 'button';
    sendBtn.addEventListener('click', async () => {
      const txt = inp.value.trim();
      if (!txt || !S.sid) return;
      await api(`/api/session/${S.sid}/swarm_post`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: txt }),
      }).then(() => { inp.value = ''; toast('已发送给蜂群'); }).catch((ex) => toast(ex.message));
    });
    postRow.append(inp, sendBtn);
    swCard.appendChild(postRow);
    pad.appendChild(swCard);
  }

  const subs = [...S.subagents.values()];
  if (!subs.length) {
    pad.appendChild(el('div', 'm-card', '当前会话暂无子代理记录'));
  } else {
    for (const sub of subs) {
      const btn = el('button', 'm-row-btn');
      btn.type = 'button';
      const left = el('div', null);
      left.appendChild(el('div', null, sub.description || sub.role || '子代理'));
      const subTxt = el('div', null, `${sub.model || '默认模型'} · ${sub.status || ''}`);
      subTxt.style.cssText = 'font-size:11.5px;color:var(--muted);';
      left.appendChild(subTxt);
      btn.append(left, el('span', 'm-tool-badge' + (sub.status === 'running' ? ' run' : ''), sub.status === 'running' ? '运行中' : '查看'));
      btn.addEventListener('click', async () => {
        openSheet(sub.description || '子代理详情', async (sb, close) => {
          sb.appendChild(el('div', 'm-card', '正在加载子代理记录…'));
          try {
            const d = await api(`/api/session/${S.sid}/subagent/${sub.id}`);
            sb.innerHTML = '';
            if (d.subagent?.status === 'running') {
              const stopB = el('button', 'm-chip-btn', '停止该子代理');
              stopB.type = 'button';
              stopB.addEventListener('click', async () => {
                await api(`/api/session/${S.sid}/subagent/${sub.id}/stop`, { method: 'POST' });
                toast('已停止');
                close();
              });
              sb.appendChild(stopB);
            }
            let chunkBuf = '';
            const flushChunks = () => {
              if (!chunkBuf.trim()) { chunkBuf = ''; return; }
              const card = el('div', 'm-card');
              card.innerHTML = typeof md === 'function' ? md(chunkBuf) : chunkBuf;
              sb.appendChild(card);
              chunkBuf = '';
            };
            for (const sev of (d.events || []).slice(-120)) {
              if (sev.t === 'chunk' && sev.text) chunkBuf += sev.text;
              else if (sev.t === 'tool') {
                flushChunks();
                sb.appendChild(el('div', 'm-tool-row-item', `${sev.title || '工具'} (${sev.status || ''})`));
              }
            }
            flushChunks();
          } catch (ex) {
            sb.innerHTML = '';
            sb.appendChild(el('div', 'm-card', ex.message || '加载失败'));
          }
        });
      });
      pad.appendChild(btn);
    }
  }
  box.appendChild(pad);
}

/* ── 4. Side Chat View ── */
function renderMobileSidechatView() {
  const box = $('mViewSidechat');
  if (!box) return;
  box.innerHTML = '';
  const sc = S.sideChatTab;
  const wrap = el('div', 'm-view');
  const feed = el('div', 'm-chat-scroll');
  if (!sc.messages.length) {
    feed.appendChild(el('div', 'm-card', '基于当前会话上下文的只读旁路快问，不会写入主对话历史。'));
  }
  for (const m of sc.messages) {
    if (m.role === 'user') {
      const u = el('div', 'm-u-turn');
      u.appendChild(el('div', 'm-u-bubble', m.text));
      feed.appendChild(u);
    } else {
      const a = el('div', 'm-a-wrap');
      const b = el('div', 'm-a-body');
      b.innerHTML = typeof md === 'function' ? md(m.text || '') : (m.text || '');
      a.appendChild(b);
      feed.appendChild(a);
    }
  }

  const bar = el('div', 'm-composer');
  const row = el('div', 'm-browser-input-row');
  const inp = el('input', 'm-search-input');
  inp.placeholder = '输入旁路快问…';
  const send = el('button', 'm-btn-primary m-btn-sm', sc.busy ? '生成中' : '发送');
  send.type = 'button';
  send.disabled = sc.busy;
  const triggerSend = async () => {
    const q = inp.value.trim();
    if (!q || sc.busy) return;
    sc.busy = true;
    sc.messages.push({ role: 'user', text: q });
    const asstMsg = { role: 'assistant', text: '思考中…' };
    sc.messages.push(asstMsg);
    renderMobileSidechatView();
    try {
      const r = await api('/api/side-chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tabId: 'mobile-sc',
          sid: S.sid,
          cwd: activeWorkspaceCwd(),
          model: S.modelId,
          thought: S.effort,
          prompt: q,
          history: sc.messages.slice(0, -2),
        }),
      });
      asstMsg.text = r.reply || '（空回复）';
    } catch (ex) {
      asstMsg.text = '出错：' + (ex.message || '请求失败');
    } finally {
      sc.busy = false;
      renderMobileSidechatView();
    }
  };
  send.addEventListener('click', triggerSend);
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      triggerSend();
    }
  });
  row.append(inp, send);
  bar.appendChild(row);
  wrap.append(feed, bar);
  box.appendChild(wrap);
  feed.scrollTop = feed.scrollHeight;
}

/* ── 5. Context + Quota + Ledger Sheet ── */
function openMobileContextQuotaSheet() {
  let activeTab = 'ctx';
  openSheet('上下文 · 额度 · 账本', (sb, close) => {
    const seg = el('div', 'm-seg-bar');
    const content = el('div', null);
    content.style.cssText = 'display:flex;flex-direction:column;gap:10px;';

    const drawTab = async () => {
      for (const b of seg.children) b.classList.toggle('on', b.dataset.t === activeTab);
      content.innerHTML = '<div class="m-card">加载中…</div>';
      if (activeTab === 'ctx') {
        if (!S.sid) {
          content.innerHTML = '<div class="m-card">当前尚未开始对话</div>';
          return;
        }
        try {
          const d = await api(`/api/session/${S.sid}/context?model=${encodeURIComponent(S.modelId || '')}`);
          content.innerHTML = '';
          const maxCtx = resolveModelMaxContext(S.modelId, d.maxContext);
          const used = Number(S.ctxUsage?.used || d.reportedUsed || d.totalTokens || 0);
          const pct = maxCtx > 0 ? Math.min(100, Math.round((used / maxCtx) * 100)) : 0;

          const headCard = el('div', 'm-card');
          const top = el('div', null);
          top.style.cssText = 'display:flex;justify-content:space-between;align-items:center;';
          top.appendChild(el('strong', null, `${fmtCount(used)} / ${fmtCount(maxCtx)} (${pct}%)`));
          const compBtn = el('button', 'm-chip-btn', '压缩');
          compBtn.type = 'button';
          compBtn.disabled = !d.canCompact || S.turnBusy;
          compBtn.addEventListener('click', async () => {
            compBtn.disabled = true;
            compBtn.textContent = '压缩中…';
            try {
              const r = await api(`/api/session/${S.sid}/compact`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keepTail: 4 }) });
              toast(r.compacted ? '已压缩早期上下文' : (r.message || '无需压缩'));
              if (r.compacted && r.record?.afterUsed != null) {
                S.ctxUsage = { used: Number(r.record.afterUsed), size: maxCtx };
                renderCtxRing();
              }
              drawTab();
            } catch (ex) { toast(ex.message || '压缩失败'); }
          });
          top.appendChild(compBtn);
          headCard.appendChild(top);
          for (const it of (d.items || [])) {
            const row = el('div', 'm-tool-row-item');
            row.appendChild(el('span', null, it.label || it.key));
            row.appendChild(el('span', 'm-tool-badge', `${fmtCount(it.tokens)} (${it.pct || 0}%)`));
            headCard.appendChild(row);
          }
          content.appendChild(headCard);
        } catch (ex) { content.innerHTML = `<div class="m-card">${ex.message}</div>`; }
      } else if (activeTab === 'quota') {
        try {
          const d = await api('/api/quota');
          S.quotaData = d;
          content.innerHTML = '';
          const gGroups = d.googleQuota?.groups || [];
          const agyCard = el('div', 'm-card');
          agyCard.appendChild(el('strong', null, 'Antigravity'));
          if (!gGroups.length) agyCard.appendChild(el('span', 'm-tool-badge', d.googleQuota?.connected ? '暂无限额明细' : (d.googleQuota?.loggedOut ? '已退出反重力 CLI 账号' : '未连接账号')));
          for (const g of gGroups) {
            const buckets = Array.isArray(g.buckets) ? g.buckets : [];
            const b5 = buckets.find((b) => b.window === '5h') || buckets[0];
            const bw = buckets.find((b) => b.window === 'weekly');
            const r5 = b5?.remainingPct;
            const rw = bw?.remainingPct;
            const row = el('div', 'm-tool-row-item');
            row.appendChild(el('span', null, g.label || '模型组'));
            const txt = rw != null
              ? `5h ${r5 != null ? r5 + '%' : '--'} · 周 ${rw}%`
              : `剩余 ${r5 != null ? r5 + '%' : '--'}`;
            row.appendChild(el('span', 'm-tool-badge', txt));
            agyCard.appendChild(row);
          }
          content.appendChild(agyCard);

          const provs = Array.isArray(d.providers) ? d.providers : [];
          const customKimiBases = new Set(
            provs
              .filter((p) => p && (p.vendor === 'kimi' || /kimi\.com|kimi\.ai/i.test(String(p.baseUrl || ''))))
              .map((p) => String(p.baseUrl || '').trim().replace(/\/+$/, '').toLowerCase()),
          );
          const kimiAccounts = (Array.isArray(d.kimiCode) ? d.kimiCode : []).filter((acc) => {
            if (!acc || !(acc.configured || acc.connected)) return false;
            if (customKimiBases.size > 0) {
              const kBase = String(acc.baseUrl || (acc.region === 'global' ? 'https://api.kimi.ai/coding/v1' : (acc.region === 'cn' ? 'https://api.kimi.com/coding/v1' : ''))).trim().replace(/\/+$/, '').toLowerCase();
              if (kBase && customKimiBases.has(kBase)) return false;
            }
            return true;
          });
          if (kimiAccounts.length) {
            const kmCard = el('div', 'm-card');
            kmCard.appendChild(el('strong', null, 'Kimi Code'));
            for (const acc of kimiAccounts) {
              const u = acc.usages || {};
              const items = [
                ['5h', u.limit5h],
                ['每周', u.limit7d],
                ['本月', u.monthTotal],
              ].filter(([, x]) => x && Number.isFinite(Number(x.usedRatio)));
              if (!items.length) {
                const row = el('div', 'm-tool-row-item');
                row.appendChild(el('span', null, acc.label || 'Kimi Code'));
                row.appendChild(el('span', 'm-tool-badge', acc.error || (acc.connected ? '暂无明细' : '未连接')));
                kmCard.appendChild(row);
              } else {
                for (const [wLbl, x] of items) {
                  const remPct = Math.max(0, Math.round((1 - Number(x.usedRatio || 0)) * 1000) / 10);
                  const row = el('div', 'm-tool-row-item');
                  row.appendChild(el('span', null, `${acc.label || 'Kimi'} · ${wLbl}`));
                  row.appendChild(el('span', 'm-tool-badge', `剩余 ${remPct}%`));
                  kmCard.appendChild(row);
                }
              }
            }
            content.appendChild(kmCard);
          }

          for (const p of provs) {
            const pCard = el('div', 'm-card');
            pCard.appendChild(el('strong', null, p.name || p.id));
            const q = p.quota || {};
            if ((q.quotaKind === 'kimi' || q.quotaKind === 'minimax') && q.connected) {
              const u = q.usages || {};
              const items = [['5h 限额', u.limit5h], ['每周限额', u.limit7d]].filter(([, x]) => x && Number.isFinite(Number(x.usedRatio)));
              for (const [wLbl, x] of items) {
                const remPct = Math.max(0, Math.round((1 - Number(x.usedRatio || 0)) * 1000) / 10);
                const row = el('div', 'm-tool-row-item');
                row.appendChild(el('span', null, wLbl));
                row.appendChild(el('span', 'm-tool-badge', `剩余 ${remPct}%`));
                pCard.appendChild(row);
              }
            } else if (q.quotaKind === 'balance' && q.connected && Array.isArray(q.balances)) {
              for (const b of q.balances) {
                const row = el('div', 'm-tool-row-item');
                row.appendChild(el('span', null, `${b.currency} 余额`));
                row.appendChild(el('span', 'm-tool-badge', `${b.total}`));
                pCard.appendChild(row);
              }
            } else if (q.quotaKind === 'credits' && q.connected) {
              const row = el('div', 'm-tool-row-item');
              row.appendChild(el('span', null, '可用额度'));
              row.appendChild(el('span', 'm-tool-badge', `$${Number(q.remainingCredits || 0).toFixed(2)} / $${Number(q.totalCredits || 0).toFixed(2)}`));
              pCard.appendChild(row);
            } else if (q.note || q.error) {
              const row = el('div', 'm-tool-row-item');
              row.appendChild(el('span', null, q.note || q.error));
              pCard.appendChild(row);
            }
            const pTok = Number(p.tokenUsage?.totalTokens || 0);
            const pToday = Number(p.tokenUsage?.todayTokens || 0);
            const uRow = el('div', 'm-tool-row-item');
            uRow.appendChild(el('span', null, '本机 Token 用量'));
            uRow.appendChild(el('span', 'm-tool-badge', `今日 ${fmtCount(pToday)} · 累计 ${fmtCount(pTok)}`));
            pCard.appendChild(uRow);
            content.appendChild(pCard);
          }
        } catch (ex) { content.innerHTML = `<div class="m-card">${ex.message}</div>`; }
      } else {
        try {
          const d = S.quotaData || await api('/api/quota');
          S.quotaData = d;
          const gw = d.gateway || {};
          content.innerHTML = '';
          const sum = el('div', 'm-card');
          sum.appendChild(el('strong', null, `今日 ${fmtCount(gw.todayTokens || 0)} · 历史 ${fmtCount(gw.totalTokens || 0)}`));
          for (const m of (gw.byModel || [])) {
            const row = el('div', 'm-tool-row-item');
            row.appendChild(el('span', null, `${m.displayName || m.rawModel || m.model} (${m.providerName || ''})`));
            row.appendChild(el('span', 'm-tool-badge', `今 ${fmtCount(m.todayTokens || 0)} / 累 ${fmtCount(m.totalTokens || 0)}`));
            sum.appendChild(row);
          }
          content.appendChild(sum);
        } catch (ex) { content.innerHTML = `<div class="m-card">${ex.message}</div>`; }
      }
    };

    for (const [id, lbl] of [['ctx', '上下文'], ['quota', '平台额度'], ['ledger', 'Token 账本']]) {
      const b = el('button', null, lbl);
      b.type = 'button';
      b.dataset.t = id;
      b.addEventListener('click', () => { activeTab = id; drawTab(); });
      seg.appendChild(b);
    }
    sb.append(seg, content);
    drawTab();
  });
}

/* ── 6. Mobile Settings Sheet ── */
function openMobileSettingsSheet() {
  openSheet('手机端设置', (sb, close) => {
    const card = el('div', 'm-card');
    const addToggleRow = (title, initialValue, onFlip) => {
      let cur = Boolean(initialValue);
      const btn = el('button', 'm-row-btn');
      btn.type = 'button';
      btn.appendChild(el('span', null, title));
      const badge = el('span', 'm-tool-badge', cur ? '开启' : '关闭');
      btn.appendChild(badge);
      btn.addEventListener('click', async () => {
        const next = !cur;
        const res = await onFlip(next);
        if (res !== false) {
          cur = next;
          badge.textContent = cur ? '开启' : '关闭';
        }
      });
      card.appendChild(btn);
    };

    const addSegBlock = (title, options, currentVal, onSelect) => {
      const wrap = el('div', 'm-setting-block');
      wrap.appendChild(el('div', 'm-setting-label', title));
      const seg = el('div', 'm-seg-bar');
      for (const [val, lbl] of options) {
        const b = el('button', val === currentVal ? 'on' : '', lbl);
        b.type = 'button';
        b.dataset.v = val;
        b.addEventListener('click', async () => {
          for (const x of seg.children) x.classList.toggle('on', x.dataset.v === val);
          await onSelect(val);
        });
        seg.appendChild(b);
      }
      wrap.appendChild(seg);
      card.appendChild(wrap);
    };

    addToggleRow('深色外观', currentEffectiveTheme() === 'dark', () => {
      toggleMobileTheme();
    });
    addToggleRow('思考自动翻译开关', UI.translateThinking !== false, async (next) => {
      UI.translateThinking = next;
      saveUI();
      if (!S.serverSettings) S.serverSettings = {};
      S.serverSettings.translateThinking = next;
      try {
        const r = await api('/api/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ translateThinking: next }),
        });
        if (r?.settings) S.serverSettings = r.settings;
      } catch (ex) {
        toast(ex.message || '保存失败');
      }
    });
    addToggleRow('默认折叠连续工作过程', UI.autoFoldProcess !== false, (next) => {
      UI.autoFoldProcess = next;
      saveUI();
    });
    addToggleRow('跨会话上下文读取', S.serverSettings?.crossSessionEnabled !== false, async (next) => {
      if (!S.serverSettings) S.serverSettings = {};
      S.serverSettings.crossSessionEnabled = next;
      try {
        const r = await api('/api/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ crossSessionEnabled: next }),
        });
        if (r?.settings) S.serverSettings = r.settings;
      } catch (ex) {
        toast(ex.message || '保存失败');
      }
    });

    const curEngine = (S.serverSettings?.translateEngine || UI.translateEngine) === 'argos' ? 'argos' : 'hunyuan';
    addSegBlock('离线翻译模型', [['hunyuan', '混元 HY'], ['argos', 'Argos']], curEngine, async (next) => {
      UI.translateEngine = next;
      saveUI();
      if (!S.serverSettings) S.serverSettings = {};
      S.serverSettings.translateEngine = next;
      try {
        const r = await api('/api/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ translateEngine: next }),
        });
        if (r?.settings) S.serverSettings = r.settings;
      } catch (ex) {
        toast(ex.message || '保存失败');
      }
    });

    addSegBlock('字体大小', [['small', '小'], ['medium', '标准'], ['large', '大'], ['xlarge', '特大']], UI.fontScale || 'medium', (next) => {
      UI.fontScale = next;
      saveUI();
      applyMobileFontScale();
    });

    sb.appendChild(card);

    const accCard = el('div', 'm-card');
    accCard.appendChild(el('strong', null, '账户与安全'));
    const lockBtn = el('button', 'm-row-btn');
    lockBtn.type = 'button';
    lockBtn.appendChild(el('span', null, '锁定工作台（退出口令登录）'));
    lockBtn.addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      close();
      showMobileAuthGate();
    });
    accCard.appendChild(lockBtn);

    const deskBtn = el('button', 'm-row-btn');
    deskBtn.type = 'button';
    deskBtn.appendChild(el('span', null, '切换到桌面完整版网页'));
    deskBtn.addEventListener('click', () => { window.location.href = '/'; });
    accCard.appendChild(deskBtn);
    sb.appendChild(accCard);
  });
}

/* ── Boot ── */
async function bootMobileApp() {
  try {
    const authSt = await fetch('/api/auth/status').then((r) => r.json()).catch(() => ({}));
    if ((authSt.authRequired || authSt.required) && !authSt.authenticated) {
      showMobileAuthGate();
      return;
    }
    hideMobileAuthGate();
    const st = await api('/api/state');
    S.serverSettings = st.settings || {};
    S.cwd = st.settings?.cwd || '';
    const wsList = Array.isArray(st.workspaces) ? st.workspaces : (Array.isArray(st.settings?.workspaces) ? st.settings.workspaces : []);
    if (wsList.length) S.workspaces = wsList;
    const wsNames = st.workspaceNames || st.settings?.workspaceNames;
    if (wsNames) S.workspaceNames = wsNames;
    if (typeof st.settings?.translateThinking === 'boolean') UI.translateThinking = st.settings.translateThinking;
    if (st.settings?.translateEngine === 'argos' || st.settings?.translateEngine === 'hunyuan') {
      UI.translateEngine = st.settings.translateEngine;
      saveUI();
    }
    rebuildModelGroups(st.models || []);
    paintComposerSelectors();

    await refreshMobileSessions();
    let savedSid = null;
    try { savedSid = localStorage.getItem(LAST_SID_KEY); } catch { /* ignore */ }
    const pick = S.sessions.find((s) => s.id === savedSid && !s.archived)
      || S.sessions.find((s) => !s.archived);
    if (pick) await openMobileSession(pick.id);
    else {
      toggleEmptyHero();
      renderCtxRing();
      syncTopStatusUI();
    }

    if (S.listSse) { try { S.listSse.close(); } catch { /* ignore */ } }
    const lse = new EventSource('/api/sessions/stream');
    S.listSse = lse;
    lse.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      const list = Array.isArray(msg.data) ? msg.data : (Array.isArray(msg.sessions) ? msg.sessions : null);
      if (msg.t === 'sessions' && list) {
        S.sessions = list;
        if (!$('mDrawer')?.hidden) renderDrawer();
        syncTopStatusUI();
      }
    };
  } catch (ex) {
    toast(ex.message || '初始化失败');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  applyMobileTheme();
  applyMobileFontScale();
  wireMobileChromeIcons();
  initMobileAuthGate();
  initMobileViewportAndPwa();
  initComposerInputPickups();
  initMobileSearch();

  $('mDrawerBtn')?.addEventListener('click', openDrawer);
  $('mTitleBtn')?.addEventListener('click', openDrawer);
  $('mDrawerCloseBtn')?.addEventListener('click', closeDrawer);
  $('mDrawerBackdrop')?.addEventListener('click', closeDrawer);
  $('mDrawerSearch')?.addEventListener('input', renderDrawer);
  $('mNewSessionBtn')?.addEventListener('click', async () => { closeDrawer(); await createAndOpenSession(); });
  $('mDesktopSwitchBtn')?.addEventListener('click', () => { window.location.href = '/'; });

  $('mSheetBackdrop')?.addEventListener('click', closeSheet);
  $('mSheetClose')?.addEventListener('click', closeSheet);
  $('mPreviewClose')?.addEventListener('click', closePreviewModal);

  $('mQuotaBtn')?.addEventListener('click', openMobileContextQuotaSheet);
  $('mSettingsBtn')?.addEventListener('click', openMobileSettingsSheet);
  $('mGeminiBtn')?.addEventListener('click', () => {
    const w = window.open('https://gemini.google.com/app', '_blank', 'noopener,noreferrer');
    if (!w) toast('请允许打开新标签页');
  });

  for (const b of document.querySelectorAll('#mViewTabs .m-vtab')) {
    b.addEventListener('click', () => switchMobileView(b.dataset.view));
  }

  $('mAttachBtn')?.addEventListener('click', () => $('mFileInput')?.click());
  $('mFileInput')?.addEventListener('change', (e) => {
    handleFileUpload(e.target.files);
    e.target.value = '';
  });
  $('mModeBtn')?.addEventListener('click', openModePickerSheet);
  $('mWorkModeBtn')?.addEventListener('click', openWorkModePickerSheet);
  $('mModelBtn')?.addEventListener('click', openModelPickerSheet);
  $('mSendBtn')?.addEventListener('click', sendOrQueueMessage);
  $('mLoadEarlierBtn')?.addEventListener('click', () => {
    if (!S.sid) return;
    S.tailTurns = (Number(S.tailTurns) || 4) + 6;
    openMobileSession(S.sid, { tailTurns: S.tailTurns });
  });
  $('mLoadAllBtn')?.addEventListener('click', () => {
    if (!S.sid) return;
    S.tailTurns = 'all';
    openMobileSession(S.sid, { tailTurns: 'all' });
  });

  // Quick swipe from left edge to open session drawer
  let sx = 0; let sy = 0;
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    sx = e.touches[0].clientX;
    sy = e.touches[0].clientY;
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!e.changedTouches?.[0]) return;
    const dx = e.changedTouches[0].clientX - sx;
    const dy = e.changedTouches[0].clientY - sy;
    if (sx < 32 && dx > 60 && Math.abs(dx) > Math.abs(dy) * 1.4 && $('mDrawer')?.hidden) openDrawer();
    else if (!$('mDrawer')?.hidden && dx < -60 && Math.abs(dx) > Math.abs(dy) * 1.4) closeDrawer();
  }, { passive: true });

  if (document.body.dataset.authLocked === '1') showMobileAuthGate();
  else bootMobileApp();
});
