import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { json, readBody } from './proxy-http.mjs';

export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
export const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|ico|svg)$/i;
export const ARCHIVE_EXT_RE = /\.(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|cab|iso)$/i;
export const DOC_EXT_RE = /\.(docx?|xlsx?|pptx?|csv|tsv|rtf|odt|ods|odp|txt|md|markdown)$/i;
const CODE_EXT_RE = /\.(js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|cc|cpp|h|hpp|cs|php|swift|sh|bash|ps1|bat|cmd|sql|json|jsonl|ya?ml|toml|xml|html?|css|scss|less|vue|svelte|ini|conf|env|log)$/i;
export const AUDIO_EXT_RE = /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i;
export const VIDEO_EXT_RE = /\.(mp4|mov|mkv|webm|avi|wmv|m4v)$/i;

export function sanitizeAttachmentName(rawName, fallback = 'file') {
  const base = path.basename(String(rawName || '').trim() || fallback);
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 140);
  return cleaned || fallback;
}

export function guessMimeFromName(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  const map = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.avif': 'image/avif',
    '.zip': 'application/zip',
    '.rar': 'application/vnd.rar',
    '.7z': 'application/x-7z-compressed',
    '.tar': 'application/x-tar',
    '.gz': 'application/gzip',
    '.tgz': 'application/gzip',
    '.pdf': 'application/pdf',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.ts': 'text/typescript; charset=utf-8',
    '.py': 'text/x-python; charset=utf-8',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
  };
  return map[ext] || 'application/octet-stream';
}

export function classifyAttachmentKind(name, mimeType = '') {
  const m = String(mimeType || '').toLowerCase();
  const n = String(name || '');
  if (m.startsWith('image/') || IMAGE_EXT_RE.test(n)) return 'image';
  if (ARCHIVE_EXT_RE.test(n) || /zip|rar|7z|tar|gzip|compressed|archive/.test(m)) return 'archive';
  if (/\.pdf$/i.test(n) || m === 'application/pdf') return 'pdf';
  if (AUDIO_EXT_RE.test(n) || m.startsWith('audio/')) return 'audio';
  if (VIDEO_EXT_RE.test(n) || m.startsWith('video/')) return 'video';
  if (CODE_EXT_RE.test(n)) return 'code';
  if (DOC_EXT_RE.test(n) || m.startsWith('text/')) return 'doc';
  return 'file';
}

export function peekZipEntriesFromFile(filePath, fileSize, maxEntries = 24) {
  try {
    if (!fileSize || fileSize < 22) return null;
    const fd = fs.openSync(filePath, 'r');
    try {
      const tailLen = Math.min(fileSize, 65557);
      const tailBuf = Buffer.allocUnsafe(tailLen);
      fs.readSync(fd, tailBuf, 0, tailLen, fileSize - tailLen);
      let eocdPos = -1;
      for (let i = tailLen - 22; i >= 0; i--) {
        if (tailBuf.readUInt32LE(i) === 0x06054b50) {
          eocdPos = i;
          break;
        }
      }
      if (eocdPos < 0) return null;
      const totalEntries = tailBuf.readUInt16LE(eocdPos + 10);
      const cdSize = tailBuf.readUInt32LE(eocdPos + 12);
      const cdOffset = tailBuf.readUInt32LE(eocdPos + 16);
      if (cdOffset === 0xffffffff || cdSize === 0xffffffff || cdSize <= 0 || cdSize > 16 * 1024 * 1024) {
        return { total: totalEntries, entries: [] };
      }
      const readCdLen = Math.min(cdSize, Math.max(0, fileSize - cdOffset));
      if (readCdLen < 46) return { total: totalEntries, entries: [] };
      const cdBuf = Buffer.allocUnsafe(readCdLen);
      fs.readSync(fd, cdBuf, 0, readCdLen, cdOffset);
      const entries = [];
      let off = 0;
      let count = 0;
      while (off + 46 <= cdBuf.length && count < 2000) {
        if (cdBuf.readUInt32LE(off) !== 0x02014b50) break;
        const flags = cdBuf.readUInt16LE(off + 8);
        const nameLen = cdBuf.readUInt16LE(off + 28);
        const extraLen = cdBuf.readUInt16LE(off + 30);
        const commentLen = cdBuf.readUInt16LE(off + 32);
        const nextOff = off + 46 + nameLen + extraLen + commentLen;
        if (nextOff > cdBuf.length) break;
        const nameSlice = cdBuf.subarray(off + 46, off + 46 + nameLen);
        const entryName = nameSlice.toString('utf8');
        if (entryName && entries.length < maxEntries) entries.push(entryName);
        count++;
        off = nextOff;
      }
      return { total: Math.max(totalEntries, count), entries };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function inspectSavedAttachment({ id, name, mimeType, savedPath, sourcePath = '', includeImageData = false }) {
  const st = fs.statSync(savedPath);
  const size = Number(st.size || 0);
  const cleanMime = String(mimeType || '').split(';')[0].trim().toLowerCase() || guessMimeFromName(name).split(';')[0];
  const kind = classifyAttachmentKind(name, cleanMime);
  const safeUrlName = encodeURIComponent(path.basename(savedPath));
  const url = `/api/attachments/${id}/${safeUrlName}`;
  const isImage = kind === 'image' && !/\.svg$/i.test(name);

  let content = '';
  let archiveEntries = null;
  let archiveTotal = 0;
  let imageData = '';

  if (isImage && includeImageData && size > 0 && size <= 20 * 1024 * 1024) {
    try {
      imageData = fs.readFileSync(savedPath).toString('base64');
    } catch { /* ignore */ }
  }

  if (/\.zip$/i.test(name) || cleanMime === 'application/zip' || cleanMime === 'application/x-zip-compressed') {
    const zipInfo = peekZipEntriesFromFile(savedPath, size, 24);
    if (zipInfo) {
      archiveEntries = zipInfo.entries;
      archiveTotal = zipInfo.total;
    }
  }

  const mayBeText = !isImage && kind !== 'archive' && kind !== 'pdf' && kind !== 'audio' && kind !== 'video'
    && !/\.(docx?|xlsx?|pptx?|exe|dll|bin|so|dylib|class|pyc|wasm|db|sqlite)$/i.test(name)
    && size > 0 && size <= 512 * 1024;
  if (mayBeText) {
    try {
      const buf = fs.readFileSync(savedPath);
      const probeLen = Math.min(buf.length, 8192);
      let hasNull = false;
      for (let i = 0; i < probeLen; i++) {
        if (buf[i] === 0) { hasNull = true; break; }
      }
      if (!hasNull) {
        content = buf.toString('utf8').slice(0, 200000);
      }
    } catch { /* ignore */ }
  }

  return {
    id,
    name,
    size,
    mimeType: cleanMime || 'application/octet-stream',
    kind,
    isImage,
    savedPath,
    ...(sourcePath ? { sourcePath } : {}),
    url,
    ...(content ? { content } : {}),
    ...(archiveEntries && archiveEntries.length ? { archiveEntries, archiveTotal } : {}),
    ...(imageData ? { data: imageData } : {}),
  };
}

export function readWindowsClipboardFiles() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      '$OutputEncoding = [System.Text.Encoding]::UTF8',
      '$list = [System.Windows.Forms.Clipboard]::GetFileDropList()',
      'if ($list -and $list.Count -gt 0) { $list | ForEach-Object { $_ } }',
    ].join('; ');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-Sta', '-Command', ps],
      { encoding: 'utf8', windowsHide: true, timeout: 8000, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) return resolve([]);
        const paths = String(stdout)
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(0, 20);
        resolve(paths);
      },
    );
  });
}

export function formatAttachmentBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b}B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)}KB`;
  return `${(b / (1024 * 1024)).toFixed(1)}MB`;
}

export function isInsideRootPath(targetPath, rootPath) {
  const t = path.resolve(targetPath);
  const r = path.resolve(rootPath);
  if (process.platform === 'win32') {
    const tl = t.toLowerCase();
    const rl = r.toLowerCase();
    return tl === rl || tl.startsWith(rl + path.sep);
  }
  return t === r || t.startsWith(r + path.sep);
}

export function createFsAttachmentRoutes({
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
}) {
  function resolveAllowedWorkspaceCwd(rawCwd) {
    const fallback = path.resolve(validCwd(settings.cwd) ? settings.cwd : os.homedir());
    if (!rawCwd) return fallback;
    const candidate = path.resolve(String(rawCwd));
    if (!validCwd(candidate)) return null;
    const roots = new Set([fallback]);
    for (const w of (settings.workspaces || [])) {
      if (w && validCwd(w)) roots.add(path.resolve(w));
    }
    for (const s of panelSessions.values()) {
      if (s?.cwd && validCwd(s.cwd)) roots.add(path.resolve(s.cwd));
    }
    const candLow = candidate.toLowerCase();
    for (const r of roots) {
      const rLow = r.toLowerCase();
      if (candLow === rLow || candLow.startsWith(rLow + path.sep.toLowerCase())) {
        return candidate;
      }
    }
    return null;
  }

  function normalizeLocalFilePath(rawInput) {
    let rawPath = String(rawInput || '').trim();
    if (!rawPath) return '';
    if (/^file:\/\//i.test(rawPath)) {
      rawPath = rawPath.replace(/^file:\/+/i, '');
      try { rawPath = decodeURIComponent(rawPath); } catch { /* ignore */ }
    }
    rawPath = rawPath.replace(/#.*$/, '');
    if (/^\/[A-Za-z]:[\\/]/.test(rawPath)) rawPath = rawPath.slice(1);
    return path.resolve(rawPath);
  }

  function isSensitiveLocalPath(realTarget) {
    if (isInsideRootPath(realTarget, DATA_DIR) && /settings\.json$|\.keystore\.dpapi$/i.test(realTarget)) {
      return true;
    }
    return /([\\/]\.ssh[\\/]|[\\/]\.gnupg[\\/]|antigravity-oauth-token$|oauth_creds\.json$|id_rsa|id_ed25519|\.env$)/i.test(realTarget);
  }

  function writeTextFileAtomic(realTarget, content) {
    const str = String(content);
    const bytes = Buffer.byteLength(str, 'utf8');
    if (bytes > 4 * 1024 * 1024) {
      const err = new Error('文本内容超过 4MB 编辑上限');
      err.statusCode = 413;
      throw err;
    }
    const dir = path.dirname(realTarget);
    const tmpPath = path.join(dir, `.agy-edit-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmpPath, str, 'utf8');
      fs.renameSync(tmpPath, realTarget);
    } catch (e) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      throw e;
    }
    const st = fs.statSync(realTarget);
    return { size: st.size, mtimeMs: st.mtimeMs };
  }

  async function handleFsAttachmentRoute(req, res, url, p) {
    // ── 真实文件附件上传（支持图片、压缩包、文档、代码等任意文件，最大 200MB） ──
    if (p === '/api/attachments/upload' && req.method === 'POST') {
      const rawNameHeader = String(req.headers['x-file-name'] || '').trim();
      let decodedName = 'file';
      try { decodedName = decodeURIComponent(rawNameHeader || 'file'); } catch { decodedName = rawNameHeader || 'file'; }
      const safeName = sanitizeAttachmentName(decodedName, 'file');
      const reqMime = String(req.headers['x-file-mime'] || req.headers['content-type'] || '').split(';')[0].trim();
      const attId = 'att-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
      const attDir = path.join(UPLOADS_DIR, attId);
      fs.mkdirSync(attDir, { recursive: true });
      const savedPath = path.join(attDir, safeName);
      try {
        await new Promise((resolve, reject) => {
          const ws = fs.createWriteStream(savedPath);
          let total = 0;
          let failed = false;
          const fail = (err) => {
            if (failed) return;
            failed = true;
            try { ws.destroy(); } catch { /* ignore */ }
            try { fs.rmSync(attDir, { recursive: true, force: true }); } catch { /* ignore */ }
            reject(err);
          };
          req.on('data', (chunk) => {
            total += chunk.length;
            if (total > MAX_UPLOAD_BYTES) {
              req.destroy();
              fail(new Error('单个文件超过 200MB 上限'));
              return;
            }
            if (!ws.write(chunk)) {
              req.pause();
              ws.once('drain', () => req.resume());
            }
          });
          req.on('end', () => {
            if (!failed) ws.end();
          });
          req.on('error', fail);
          ws.on('error', fail);
          ws.on('finish', () => { if (!failed) resolve(); });
        });
        const attachment = inspectSavedAttachment({
          id: attId,
          name: safeName,
          mimeType: reqMime || guessMimeFromName(safeName),
          savedPath,
          includeImageData: false,
        });
        return json(res, 200, { ok: true, attachment });
      } catch (e) {
        return json(res, 400, { error: e?.message || '上传失败' });
      }
    }

    const attContentMatch = p.match(/^\/api\/attachments\/([a-zA-Z0-9_-]{4,64})\/(.+)\/content$/);
    if (attContentMatch && req.method === 'PUT') {
      const [, attId, rawFilePart] = attContentMatch;
      let filePart = rawFilePart;
      try { filePart = decodeURIComponent(rawFilePart); } catch { /* ignore */ }
      const baseName = path.basename(filePart);
      const targetPath = path.resolve(UPLOADS_DIR, attId, baseName);
      const uploadsRoot = path.resolve(UPLOADS_DIR) + path.sep;
      if (!targetPath.startsWith(uploadsRoot) || !fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
        return json(res, 404, { error: '附件不存在' });
      }
      try {
        const body = await readBody(req);
        await updateAttachmentContent(attId, targetPath, baseName, body);
        const attachment = inspectSavedAttachment({
          id: attId,
          name: baseName,
          mimeType: guessMimeFromName(baseName),
          savedPath: targetPath,
          includeImageData: false,
        });
        return json(res, 200, { ok: true, savedAt: Date.now(), attachment });
      } catch (e) {
        return json(res, 400, { ok: false, error: e?.message || '保存附件失败' });
      }
    }

    const attPrevMatch = p.match(/^\/api\/attachments\/([a-zA-Z0-9_-]{4,64})\/(.+)\/preview$/);
    if (attPrevMatch && req.method === 'GET') {
      const [, attId, rawFilePart] = attPrevMatch;
      let filePart = rawFilePart;
      try { filePart = decodeURIComponent(rawFilePart); } catch { /* ignore */ }
      const baseName = path.basename(filePart);
      const targetPath = path.resolve(UPLOADS_DIR, attId, baseName);
      const uploadsRoot = path.resolve(UPLOADS_DIR) + path.sep;
      if (!targetPath.startsWith(uploadsRoot) || !fs.existsSync(targetPath)) {
        return json(res, 404, { error: '附件不存在' });
      }
      try {
        const urlPath = `/api/attachments/${attId}/${encodeURIComponent(baseName)}`;
        const data = buildAttachmentPreviewData(targetPath, baseName, urlPath);
        return json(res, 200, data);
      } catch (e) {
        return json(res, 500, { error: e?.message || '解析预览失败' });
      }
    }

    const attGetMatch = p.match(/^\/api\/attachments\/([a-zA-Z0-9_-]{4,64})\/(.+)$/);
    if (attGetMatch && req.method === 'GET') {
      const [, attId, rawFilePart] = attGetMatch;
      let filePart = rawFilePart;
      try { filePart = decodeURIComponent(rawFilePart); } catch { /* ignore */ }
      const baseName = path.basename(filePart);
      const targetPath = path.resolve(UPLOADS_DIR, attId, baseName);
      const uploadsRoot = path.resolve(UPLOADS_DIR) + path.sep;
      if (!targetPath.startsWith(uploadsRoot) || !fs.existsSync(targetPath)) {
        return json(res, 404, { error: '附件不存在' });
      }
      try {
        const st = fs.statSync(targetPath);
        if (!st.isFile()) return json(res, 404, { error: '附件不存在' });
        const mime = guessMimeFromName(baseName);
        const inline = mime.startsWith('image/') || mime === 'application/pdf' || mime.startsWith('text/');
        res.writeHead(200, {
          'content-type': mime,
          'content-length': st.size,
          'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(baseName)}`,
          'cache-control': 'private, max-age=31536000',
        });
        fs.createReadStream(targetPath).pipe(res);
      } catch {
        json(res, 500, { error: '读取附件失败' });
      }
      return true;
    }

    // ── 读取本机 Windows 剪贴板复制的文件 / 图片 / 压缩包 / 文件夹（支持资源管理器 Ctrl+C 后直接 Ctrl+V） ──
    if (p === '/api/clipboard/files' && req.method === 'POST') {
      if (!isLoopbackReq(req)) {
        return json(res, 403, { error: '仅本机访问允许读取系统剪贴板文件' });
      }
      try {
        const reqBody = await readBody(req).catch(() => ({}));
        let rawPaths = await readWindowsClipboardFiles();
        if (!rawPaths.length && Array.isArray(reqBody?.paths)) {
          rawPaths = reqBody.paths
            .map((x) => String(x || '').trim())
            .filter(Boolean)
            .slice(0, 20);
        }
        const items = [];
        const warnings = [];
        for (const srcPath of rawPaths) {
          if (!srcPath || !fs.existsSync(srcPath)) continue;
          let st;
          try { st = fs.statSync(srcPath); } catch { continue; }
          if (st.isDirectory()) {
            const dirName = path.basename(srcPath) || srcPath;
            let listing = '';
            try {
              const ents = fs.readdirSync(srcPath, { withFileTypes: true }).slice(0, 40);
              listing = ents.map((d) => `${d.isDirectory() ? '[目录] ' : ''}${d.name}`).join('\n');
            } catch { /* ignore */ }
            items.push({
              id: 'dir-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'),
              name: dirName,
              size: 0,
              mimeType: 'inode/directory',
              kind: 'folder',
              isImage: false,
              savedPath: srcPath,
              sourcePath: srcPath,
              content: listing ? `[文件夹目录预览]\n${listing}` : '',
            });
            continue;
          }
          if (!st.isFile()) continue;
          const fileName = path.basename(srcPath) || 'file';
          if (st.size > MAX_UPLOAD_BYTES) {
            warnings.push(`文件「${fileName}」超过 200MB 上限`);
            continue;
          }
          let realSrc = srcPath;
          try { realSrc = fs.realpathSync(srcPath); } catch { /* ignore */ }
          if ((isInsideRootPath(realSrc, DATA_DIR) && /settings\.json$|\.keystore\.dpapi$/i.test(realSrc))
            || /([\\/]\.ssh[\\/]|[\\/]\.gnupg[\\/]|antigravity-oauth-token$|oauth_creds\.json$|id_rsa|id_ed25519|\.env$)/i.test(realSrc)) {
            continue;
          }
          const safeName = sanitizeAttachmentName(fileName, 'file');
          const attId = 'att-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
          const attDir = path.join(UPLOADS_DIR, attId);
          try {
            fs.mkdirSync(attDir, { recursive: true });
            const savedPath = path.join(attDir, safeName);
            await fs.promises.copyFile(realSrc, savedPath);
            const att = inspectSavedAttachment({
              id: attId,
              name: safeName,
              mimeType: guessMimeFromName(safeName),
              savedPath,
              sourcePath: realSrc,
              includeImageData: st.size <= 20 * 1024 * 1024,
            });
            items.push(att);
          } catch (copyErr) {
            try { fs.rmSync(attDir, { recursive: true, force: true }); } catch { /* ignore */ }
            const locked = copyErr?.code === 'EBUSY' || copyErr?.code === 'EACCES' || copyErr?.code === 'EPERM';
            warnings.push(locked
              ? `文件「${fileName}」正被其他程序占用，请关闭或保存后再粘贴`
              : `文件「${fileName}」复制失败：${copyErr?.message || '读取出错'}`);
          }
        }
        return json(res, 200, { ok: true, files: items, ...(warnings.length ? { warnings } : {}) });
      } catch (e) {
        return json(res, 500, { error: e?.message || '读取剪贴板文件失败' });
      }
    }

    // ── 本地文件夹浏览 / 系统原生目录选择 / 新建项目目录（对齐 Kimi Code 项目管理） ──
    if (p === '/api/fs/dirs' && req.method === 'GET') {
      const reqPath = url.searchParams.get('path');
      const fallback = settings.cwd && validCwd(settings.cwd) ? settings.cwd : os.homedir();
      const target = reqPath ? path.resolve(reqPath) : fallback;
      if (!validCwd(target)) return json(res, 400, { error: '目录不存在: ' + target });
      let dirs = [];
      try {
        const entries = fs.readdirSync(target, { withFileTypes: true });
        dirs = entries
          .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
          .map((d) => ({ name: d.name, path: path.join(target, d.name) }))
          .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
          .slice(0, 120);
      } catch (e) {
        return json(res, 403, { error: '无法读取目录: ' + e.message });
      }
      const parent = path.dirname(target);
      return json(res, 200, { path: target, parent: parent !== target ? parent : null, dirs });
    }

    if (p === '/api/workspaces/pick' && req.method === 'POST') {
      if (!isLoopbackReq(req)) return json(res, 403, { error: '仅本机桌面访问允许弹出系统文件夹选择框' });
      if (process.platform !== 'win32') return json(res, 400, { error: '仅支持 Windows 原生文件夹选择器' });
      const b = await readBody(req).catch(() => ({}));
      const initDir = b.initial && validCwd(String(b.initial)) ? String(b.initial) : (settings.cwd || os.homedir());
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
        "$d.Description = '选择要打开的项目文件夹'",
        '$d.ShowNewFolderButton = $true',
        'if ($env:AGY_PICK_INIT_DIR) { $d.SelectedPath = $env:AGY_PICK_INIT_DIR }',
        "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }",
      ].join('; ');
      const picked = await new Promise((resolve) => {
        const ps = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
          windowsHide: false,
          env: { ...process.env, AGY_PICK_INIT_DIR: initDir },
        });
        let out = '';
        let done = false;
        const finishPick = (val) => {
          if (done) return;
          done = true;
          resolve(val);
        };
        const timer = setTimeout(() => { try { ps.kill(); } catch {} finishPick(''); }, 60000);
        ps.stdout.on('data', (c) => { out += c.toString('utf8'); });
        ps.on('close', () => { clearTimeout(timer); finishPick(out.trim()); });
        ps.on('error', () => { clearTimeout(timer); finishPick(''); });
      });
      if (!picked || !validCwd(picked)) return json(res, 200, { cancelled: true, path: '' });
      const resolved = path.resolve(picked);
      const normKey = resolved.replace(/[\\/]+$/, '').toLowerCase();
      if (!(settings.workspaces || []).some((w) => path.resolve(w).toLowerCase() === resolved.toLowerCase())) {
        settings.workspaces = [...(settings.workspaces || []), resolved];
      }
      settings.hiddenWorkspaces = (settings.hiddenWorkspaces || []).filter((h) => String(h).toLowerCase() !== normKey);
      saveSettings();
      return json(res, 200, { cancelled: false, path: resolved, settings: publicSettings() });
    }

    if (p === '/api/workspaces/create' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      const parentRaw = String(b.parentDir || '').trim() || (settings.cwd ? path.dirname(settings.cwd) : os.homedir());
      const nameRaw = String(b.name || '').trim();
      if (!nameRaw || /[<>:"/\\|?*\x00-\x1f]/.test(nameRaw) || nameRaw === '.' || nameRaw === '..') {
        return json(res, 400, { error: '请输入合法的项目文件夹名称' });
      }
      const parentDir = path.resolve(parentRaw);
      if (!validCwd(parentDir)) return json(res, 400, { error: '父目录不存在: ' + parentDir });
      const nextDir = path.join(parentDir, nameRaw);
      try {
        fs.mkdirSync(nextDir, { recursive: true });
      } catch (e) {
        return json(res, 500, { error: '创建文件夹失败: ' + e.message });
      }
      const normKey = path.resolve(nextDir).replace(/[\\/]+$/, '').toLowerCase();
      if (!(settings.workspaces || []).some((w) => path.resolve(w).toLowerCase() === nextDir.toLowerCase())) {
        settings.workspaces = [...(settings.workspaces || []), nextDir];
      }
      settings.hiddenWorkspaces = (settings.hiddenWorkspaces || []).filter((h) => String(h).toLowerCase() !== normKey);
      saveSettings();
      return json(res, 200, { path: nextDir, settings: publicSettings() });
    }

    // ── 工作区文件树与读取 (严格受限在已注册工作区 cwd 内) ──
    if (p === '/api/fs/list' && req.method === 'GET') {
      const base = resolveAllowedWorkspaceCwd(url.searchParams.get('cwd'));
      if (!base) return json(res, 403, { error: '禁止访问未注册工作区以外的目录' });
      const sub = String(url.searchParams.get('sub') || '').replace(/^[\\/]+/, '');
      const target = path.resolve(base, sub);
      if (!isInsideRootPath(target, base)) return json(res, 403, { error: '禁止越界访问' });
      const entries = fs.readdirSync(target, { withFileTypes: true })
        .filter((e) => !['node_modules', '.git'].includes(e.name))
        .slice(0, 200)
        .map((e) => ({
          name: e.name,
          dir: e.isDirectory(),
          rel: path.relative(base, path.join(target, e.name)).replace(/\\/g, '/'),
        }))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      return json(res, 200, { cwd: base, sub: path.relative(base, target).replace(/\\/g, '/'), entries });
    }

    if (p === '/api/fs/read' && req.method === 'GET') {
      const base = resolveAllowedWorkspaceCwd(url.searchParams.get('cwd'));
      if (!base) return json(res, 403, { error: '禁止访问未注册工作区以外的目录' });
      const file = String(url.searchParams.get('file') || '');
      const target = path.resolve(base, file);
      if (!isInsideRootPath(target, base)) return json(res, 403, { error: '禁止越界访问' });
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return json(res, 404, { error: '文件不存在' });
      let realTarget = target;
      try { realTarget = fs.realpathSync(target); } catch { /* ignore */ }
      if (!isInsideRootPath(realTarget, base)) return json(res, 403, { error: '禁止越界访问符号链接' });
      if (isInsideRootPath(realTarget, DATA_DIR) && /settings\.json$|\.keystore\.dpapi$/i.test(realTarget)) {
        return json(res, 403, { error: '禁止读取敏感凭据文件' });
      }
      const stat = fs.statSync(realTarget);
      const ext = path.extname(realTarget).toLowerCase();
      if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico'].includes(ext) && stat.size <= 4 * 1024 * 1024) {
        const mime = ext === '.svg' ? 'image/svg+xml'
          : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
          : ext === '.webp' ? 'image/webp'
          : ext === '.gif' ? 'image/gif'
          : ext === '.ico' ? 'image/x-icon'
          : 'image/png';
        const dataUrl = `data:${mime};base64,${fs.readFileSync(realTarget).toString('base64')}`;
        return json(res, 200, { file, size: stat.size, isImage: true, dataUrl, content: '' });
      }
      const truncated = stat.size > 256 * 1024;
      const content = truncated
        ? fs.readFileSync(realTarget, 'utf8').slice(0, 120000) + '\n\n... [文件较大，已截断]'
        : fs.readFileSync(realTarget, 'utf8');
      const isMarkdown = /\.(md|markdown)$/i.test(realTarget);
      return json(res, 200, { file, size: stat.size, isImage: false, isMarkdown, truncated, content });
    }

    if (p === '/api/fs/write' && req.method === 'PUT') {
      const b = await readBody(req).catch(() => ({}));
      const base = resolveAllowedWorkspaceCwd(b.cwd || url.searchParams.get('cwd'));
      if (!base) return json(res, 403, { error: '禁止写入未注册工作区以外的目录' });
      const file = String(b.file || '').trim();
      if (!file) return json(res, 400, { error: '缺少文件路径' });
      if (typeof b.content !== 'string') return json(res, 400, { error: '缺少文件内容' });
      const target = path.resolve(base, file);
      if (!isInsideRootPath(target, base)) return json(res, 403, { error: '禁止越界写入' });
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return json(res, 404, { error: '目标文件不存在' });
      let realTarget = target;
      try { realTarget = fs.realpathSync(target); } catch { /* ignore */ }
      if (!isInsideRootPath(realTarget, base)) return json(res, 403, { error: '禁止越界写入符号链接' });
      if (isSensitiveLocalPath(realTarget)) return json(res, 403, { error: '禁止修改敏感凭据文件' });
      try {
        const saved = writeTextFileAtomic(realTarget, b.content);
        return json(res, 200, { ok: true, file, size: saved.size, mtimeMs: saved.mtimeMs });
      } catch (e) {
        return json(res, e?.statusCode || 500, { error: e?.message || '保存失败' });
      }
    }

    if (p === '/api/fs/tree' && req.method === 'GET') {
      const base = resolveAllowedWorkspaceCwd(url.searchParams.get('cwd'));
      if (!base) return json(res, 403, { error: '禁止访问未注册工作区以外的目录' });
      const query = String(url.searchParams.get('q') || '').trim().toLowerCase();
      const maxEntries = 800;
      const nodes = [];
      const walk = (dir, depth) => {
        if (depth > 5 || nodes.length >= maxEntries) return;
        let dirents = [];
        try { dirents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        dirents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
        for (const ent of dirents) {
          if (nodes.length >= maxEntries) break;
          if (['node_modules', '.git', '.next', 'dist'].includes(ent.name)) continue;
          const full = path.join(dir, ent.name);
          const rel = path.relative(base, full).replace(/\\/g, '/');
          const isDir = ent.isDirectory();
          if (!query || rel.toLowerCase().includes(query) || ent.name.toLowerCase().includes(query)) {
            nodes.push({ name: ent.name, rel, dir: isDir, depth });
          }
          if (isDir) walk(full, depth + 1);
        }
      };
      walk(base, 0);
      return json(res, 200, { cwd: base, nodes });
    }

    if (p === '/api/fs/local-preview' && req.method === 'GET') {
      let rawPath = String(url.searchParams.get('path') || '').trim();
      if (!rawPath) return json(res, 400, { error: '缺少文件路径' });
      if (/^file:\/\//i.test(rawPath)) {
        rawPath = rawPath.replace(/^file:\/+/i, '');
        try { rawPath = decodeURIComponent(rawPath); } catch { /* ignore */ }
      }
      rawPath = rawPath.replace(/#.*$/, '');
      if (/^\/[A-Za-z]:[\\/]/.test(rawPath)) rawPath = rawPath.slice(1);
      const target = path.resolve(rawPath);
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return json(res, 404, { error: '文件不存在或已移动' });
      }
      let realTarget = target;
      try { realTarget = fs.realpathSync(target); } catch { /* ignore */ }
      if (isInsideRootPath(realTarget, DATA_DIR) && /settings\.json$|\.keystore\.dpapi$/i.test(realTarget)) {
        return json(res, 403, { error: '禁止读取敏感凭据文件' });
      }
      if (/([\\/]\.ssh[\\/]|[\\/]\.gnupg[\\/]|antigravity-oauth-token$|oauth_creds\.json$|id_rsa|id_ed25519|\.env$)/i.test(realTarget)) {
        return json(res, 403, { error: '禁止读取敏感凭据文件' });
      }
      try {
        const baseName = path.basename(realTarget);
        const rawUrl = `/api/fs/local-file?path=${encodeURIComponent(realTarget)}`;
        const data = buildAttachmentPreviewData(realTarget, baseName, rawUrl);
        return json(res, 200, data);
      } catch (e) {
        return json(res, 500, { error: e?.message || '解析预览失败' });
      }
    }

    if (p === '/api/fs/local-content' && req.method === 'PUT') {
      if (!isLoopbackReq(req)) {
        return json(res, 403, { error: '仅本机访问允许修改本地文件' });
      }
      const b = await readBody(req).catch(() => ({}));
      const target = normalizeLocalFilePath(b.path || url.searchParams.get('path'));
      if (!target) return json(res, 400, { error: '缺少文件路径' });
      const structuredEdit = b.kind && b.kind !== 'text';
      if (!structuredEdit && typeof b.content !== 'string') return json(res, 400, { error: '缺少文件内容' });
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return json(res, 404, { error: '文件不存在或已移动' });
      }
      let realTarget = target;
      try { realTarget = fs.realpathSync(target); } catch { /* ignore */ }
      if (isSensitiveLocalPath(realTarget)) {
        return json(res, 403, { error: '禁止修改敏感凭据文件' });
      }
      try {
        const baseName = path.basename(realTarget);
        let saved;
        if (structuredEdit) {
          // 表格单元格 / Word 段落：按结构改写，绝不能把文本内容直接覆盖到二进制文档上
          await updateAttachmentContent('local:' + realTarget, realTarget, baseName, b);
          saved = fs.statSync(realTarget);
        } else {
          if (/\.(xlsx|xlsm|docx)$/i.test(baseName)) {
            return json(res, 400, { error: '文件类型与保存内容不匹配' });
          }
          saved = writeTextFileAtomic(realTarget, b.content);
        }
        const rawUrl = `/api/fs/local-file?path=${encodeURIComponent(realTarget)}`;
        const data = buildAttachmentPreviewData(realTarget, baseName, rawUrl);
        return json(res, 200, { ok: true, size: saved.size, mtimeMs: saved.mtimeMs, data });
      } catch (e) {
        return json(res, e?.statusCode || 500, { error: e?.message || '保存失败' });
      }
    }

    if (p === '/api/fs/local-file' && req.method === 'GET') {
      let rawPath = String(url.searchParams.get('path') || '').trim();
      if (!rawPath) return json(res, 400, { error: '缺少文件路径' });
      if (/^file:\/\//i.test(rawPath)) {
        rawPath = rawPath.replace(/^file:\/+/i, '');
        try { rawPath = decodeURIComponent(rawPath); } catch { /* ignore */ }
      }
      rawPath = rawPath.replace(/#.*$/, '');
      if (/^\/[A-Za-z]:[\\/]/.test(rawPath)) rawPath = rawPath.slice(1);
      const target = path.resolve(rawPath);
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return json(res, 404, { error: '文件不存在或已移动' });
      }
      let realTarget = target;
      try { realTarget = fs.realpathSync(target); } catch { /* ignore */ }
      if (isInsideRootPath(realTarget, DATA_DIR) && /settings\.json$|\.keystore\.dpapi$/i.test(realTarget)) {
        return json(res, 403, { error: '禁止读取敏感凭据文件' });
      }
      if (/([\\/]\.ssh[\\/]|[\\/]\.gnupg[\\/]|antigravity-oauth-token$|oauth_creds\.json$|id_rsa|id_ed25519|\.env$)/i.test(realTarget)) {
        return json(res, 403, { error: '禁止读取敏感凭据文件' });
      }
      try {
        const st = fs.statSync(realTarget);
        const baseName = path.basename(realTarget);
        const mime = guessMimeFromName(baseName);
        const inline = mime.startsWith('image/') || mime === 'application/pdf' || mime.startsWith('text/');
        res.writeHead(200, {
          'content-type': mime,
          'content-length': st.size,
          'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(baseName)}`,
        });
        fs.createReadStream(realTarget).pipe(res);
      } catch {
        json(res, 500, { error: '读取文件失败' });
      }
      return true;
    }

    if (p === '/api/fs/open' && req.method === 'POST') {
      if (!isLoopbackReq(req)) {
        return json(res, 403, { error: '仅本机访问允许直接打开本地文件' });
      }
      const b = await readBody(req).catch(() => ({}));
      let rawPath = String(b.path || '').trim();
      if (!rawPath) return json(res, 400, { error: '缺少文件路径' });
      if (/^file:\/\//i.test(rawPath)) {
        rawPath = rawPath.replace(/^file:\/+/i, '');
        try { rawPath = decodeURIComponent(rawPath); } catch { /* ignore */ }
      }
      rawPath = rawPath.replace(/#.*$/, '');
      if (/^\/[A-Za-z]:[\\/]/.test(rawPath)) rawPath = rawPath.slice(1);
      const target = path.resolve(rawPath);
      if (!fs.existsSync(target)) {
        return json(res, 404, { error: '本机文件不存在或已移动' });
      }
      try {
        const isWin = process.platform === 'win32';
        const isExecExt = /\.(exe|msi|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|scr|com|pif|hta)$/i.test(target);
        if (isWin) {
          if (isExecExt && fs.statSync(target).isFile()) {
            const child = spawn('explorer.exe', ['/select,' + target], { detached: true, stdio: 'ignore', windowsHide: true });
            child.unref();
          } else {
            const child = spawn(
              'powershell.exe',
              ['-NoProfile', '-Command', 'Start-Process -LiteralPath $env:AGY_OPEN_PATH'],
              {
                env: { ...process.env, AGY_OPEN_PATH: target },
                detached: true,
                stdio: 'ignore',
                windowsHide: true,
              },
            );
            child.unref();
          }
        } else if (process.platform === 'darwin') {
          const child = spawn('open', [target], { detached: true, stdio: 'ignore' });
          child.unref();
        } else {
          const child = spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
          child.unref();
        }
        return json(res, 200, { ok: true, path: target, name: path.basename(target) });
      } catch (e) {
        return json(res, 500, { error: e?.message || '打开失败' });
      }
    }

    return false;
  }

  return {
    resolveAllowedWorkspaceCwd,
    handleFsAttachmentRoute,
  };
}
