'use strict';

/* ── markdown-lite ── */
function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function safeHref(url) {
  const u = String(url || '').trim();
  return /^(https?:\/\/|mailto:)/i.test(u) ? u : '';
}

function parseFileHref(url) {
  const u = String(url || '').trim();
  if (/^file:\/\//i.test(u)) {
    let p = u.replace(/^file:\/+/i, '');
    try { p = decodeURIComponent(p); } catch { /* ignore */ }
    p = p.replace(/#.*$/, '');
    if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1);
    return p;
  }
  if (/^[A-Za-z]:[\\/]/.test(u)) {
    return u.replace(/#.*$/, '');
  }
  return '';
}

function inlineMd(s) {
  const tokens = [];
  const raw = String(s).replace(/`([^`]+)`/g, (_, code) => {
    const id = '\x00CODE' + tokens.length + '\x00';
    tokens.push('<code>' + esc(code) + '</code>');
    return id;
  });
  let out = esc(raw)
    .replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (m, label, url) => {
      const cleanUrl = String(url || '').trim().replace(/&amp;/g, '&');
      const href = safeHref(cleanUrl);
      if (href) return '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
      const filePath = parseFileHref(cleanUrl);
      if (filePath) return '<a class="md-file-link" href="#" data-file-path="' + esc(filePath) + '" title="' + esc(filePath) + '">' + label + '</a>';
      return m;
    })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\x00CODE(\d+)\x00/g, (_, i) => tokens[Number(i)]);
  return out;
}

const DIRECT_OS_OPEN_EXT_RE = /\.(csv|tsv|xlsx|xls|xlsm|ods|docx|doc|rtf|pptx|ppt|pdf|png|jpe?g|gif|webp|bmp|svg|ico|tiff?|avif|mp4|mov|mkv|avi|webm|mp3|wav|flac|zip|7z|rar|tar|gz)$/i;
const IMAGE_LOCAL_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i;
const INAPP_PREVIEW_EXT_RE = /\.(xlsx|xlsm|csv|tsv|docx|pdf|zip|txt|md|markdown|json|log|py|js|mjs|ts|tsx|jsx|css|html|xml|yaml|yml|ini|conf|sh|ps1)$/i;

function openMarkdownFileLink(filePath) {
  const clean = String(filePath || '').trim();
  if (!clean) return;
  const cwd = activeWorkspaceCwd();
  const normFile = clean.replace(/\\/g, '/');
  const normCwd = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const inWorkspace = Boolean(normCwd && normFile.toLowerCase().startsWith(normCwd.toLowerCase() + '/'));
  const preferOsOpen = !inWorkspace || DIRECT_OS_OPEN_EXT_RE.test(clean);
  const baseName = clean.split(/[\\/]/).pop() || clean;

  if (preferOsOpen) {
    api('/api/fs/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: clean }),
    })
      .then((r) => {
        toast('已打开：' + (r?.name || baseName));
      })
      .catch((err) => {
        const msg = String(err?.message || '');
        if (/不存在|已移动/.test(msg)) {
          toast(msg);
          return;
        }
        if (IMAGE_LOCAL_EXT_RE.test(clean)) {
          openMediaLightbox([{
            src: '/api/fs/local-file?path=' + encodeURIComponent(clean),
            name: baseName,
          }], 0);
          return;
        }
        if (INAPP_PREVIEW_EXT_RE.test(clean)) {
          openDocPreviewModal({
            name: baseName,
            url: '/api/fs/local-file?path=' + encodeURIComponent(clean),
            previewUrl: '/api/fs/local-preview?path=' + encodeURIComponent(clean),
          });
          return;
        }
        if (inWorkspace) {
          openWorkspaceRelInPanel(cwd, normFile.slice(normCwd.length + 1));
          return;
        }
        if (typeof copyTextSafe === 'function') {
          copyTextSafe(clean).then((ok) => toast(ok ? ((msg ? `${msg}，` : '无法直接打开，') + '已复制路径：' + clean) : clean));
        } else {
          navigator.clipboard?.writeText(clean).then(
            () => toast((msg ? `${msg}，` : '无法直接打开，') + '已复制路径：' + clean),
            () => toast(clean),
          );
        }
      });
    return;
  }

  openWorkspaceRelInPanel(cwd, normFile.slice(normCwd.length + 1));
}

if (typeof window.openWorkspaceRelInPanel !== 'function') {
  window.openWorkspaceRelInPanel = function openWorkspaceRelInPanel(cwd, rel) {
    if (typeof openRightPanel !== 'function') return;
    openRightPanel('files');
    const tab = getActiveRightTabObj();
    if (tab && tab.kind === 'files') {
      tab.selectedFile = rel;
      tab.fileCwd = cwd;
      tab.fileLoading = true;
      tab.fileError = null;
      tab.fileData = null;
      renderRightPanel();
      api('/api/fs/read?file=' + encodeURIComponent(rel) + '&cwd=' + encodeURIComponent(cwd))
        .then((r) => {
          tab.fileData = r;
          tab.fileLoading = false;
          renderRightPanel();
        })
        .catch((err) => {
          tab.fileError = err.message || '读取失败';
          tab.fileLoading = false;
          renderRightPanel();
        });
    }
  };
}

document.addEventListener('click', (e) => {
  const link = e.target && e.target.closest ? e.target.closest('a.md-file-link') : null;
  if (!link) return;
  e.preventDefault();
  openMarkdownFileLink(link.dataset.filePath || '');
});

function parseTable(lines) {
  if (lines.length < 2) return null;
  const isSep = /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(lines[1]);
  if (!isSep || !lines[0].includes('|')) return null;
  const cells = (line) => line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
  const head = cells(lines[0]).map((c) => '<th>' + inlineMd(c) + '</th>').join('');
  const bodyLines = lines.slice(2).filter((l) => l.trim());
  const body = bodyLines.map((l) => '<tr>' + cells(l).map((c) => '<td>' + inlineMd(c) + '</td>').join('') + '</tr>').join('');
  return '<table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>';
}

function parseListAt(lines, startIdx) {
  const listRe = /^(\s*)([-*]|\d+\.)\s+(.*)$/;
  const firstMatch = listRe.exec(lines[startIdx] || '');
  if (!firstMatch) return { html: '', nextIdx: startIdx };
  const baseIndent = firstMatch[1].replace(/\t/g, '  ').length;
  const isOl = /^\d+\./.test(firstMatch[2]);
  const tag = isOl ? 'ol' : 'ul';
  const startNum = isOl ? parseInt(firstMatch[2], 10) : 1;
  const openTag = isOl && Number.isFinite(startNum) && startNum !== 1 ? `<ol start="${startNum}">` : `<${tag}>`;

  let html = openTag;
  let i = startIdx;
  while (i < lines.length) {
    const m = listRe.exec(lines[i]);
    if (!m) break;
    const indent = m[1].replace(/\t/g, '  ').length;
    const itemIsOl = /^\d+\./.test(m[2]);
    if (indent < baseIndent) break;
    if (indent === baseIndent && itemIsOl !== isOl) break;
    if (indent > baseIndent) {
      const sub = parseListAt(lines, i);
      html += sub.html;
      i = sub.nextIdx;
      continue;
    }
    let liHtml = inlineMd(m[3]);
    i++;
    while (i < lines.length) {
      const nextM = listRe.exec(lines[i]);
      if (!nextM) break;
      const nextIndent = nextM[1].replace(/\t/g, '  ').length;
      if (nextIndent <= baseIndent) break;
      const sub = parseListAt(lines, i);
      liHtml += sub.html;
      i = sub.nextIdx;
    }
    html += '<li>' + liHtml + '</li>';
  }
  html += `</${tag}>`;
  return { html, nextIdx: i };
}

function renderTextBlock(block) {
  const lines = block.split('\n');
  const tableHtml = parseTable(lines);
  if (tableHtml) return tableHtml;

  let html = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { html += '<hr>'; i++; continue; }
    if (/^#{1,3}\s/.test(line)) {
      const lv = Math.min(line.match(/^#+/)[0].length, 3);
      html += '<h' + lv + '>' + inlineMd(line.replace(/^#+\s*/, '')) + '</h' + lv + '>';
      i++;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const q = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        q.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      html += '<blockquote>' + inlineMd(q.join('\n')).replace(/\n/g, '<br>') + '</blockquote>';
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const parsed = parseListAt(lines, i);
      html += parsed.html;
      i = parsed.nextIdx;
      continue;
    }
    const para = [];
    while (
      i < lines.length && lines[i].trim()
      && !/^#{1,3}\s/.test(lines[i])
      && !/^\s*([-*]|\d+\.)\s+/.test(lines[i])
      && !/^\s*>\s?/.test(lines[i])
      && !/^\s*([-*_])\1{2,}\s*$/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    if (para.length) html += '<p>' + inlineMd(para.join('\n')).replace(/\n/g, '<br>') + '</p>';
  }
  return html;
}

function md(text) {
  const parts = String(text).split('```');
  let html = '';
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      const body = parts[i].replace(/^[a-zA-Z0-9_+-]*\n/, '');
      html += '<pre><code>' + esc(body) + '</code></pre>';
      continue;
    }
    for (const block of parts[i].split(/\n{2,}/)) {
      if (!block.trim()) continue;
      html += renderTextBlock(block);
    }
  }
  return html;
}

