import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

export function createDocumentPreviewService({ IMAGE_EXT_RE, guessMimeFromName, peekZipEntriesFromFile }) {
  function decodeXmlEntities(str) {
    return String(str || '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return ''; }
      })
      .replace(/&#(\d+);/g, (_, dec) => {
        try { return String.fromCodePoint(parseInt(dec, 10)); } catch { return ''; }
      })
      .replace(/&amp;/g, '&');
  }

  function readZipEntryBuffers(filePath, wantPredicate) {
    const buf = fs.readFileSync(filePath);
    const len = buf.length;
    if (len < 22) return new Map();
    let eocdPos = -1;
    const minPos = Math.max(0, len - 65557);
    for (let i = len - 22; i >= minPos; i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) { eocdPos = i; break; }
    }
    if (eocdPos < 0) return new Map();
    const cdSize = buf.readUInt32LE(eocdPos + 12);
    const cdOffset = buf.readUInt32LE(eocdPos + 16);
    const out = new Map();
    let off = cdOffset;
    const cdEnd = Math.min(len, cdOffset + cdSize);
    let guard = 0;
    while (off + 46 <= cdEnd && guard++ < 4000) {
      if (buf.readUInt32LE(off) !== 0x02014b50) break;
      const method = buf.readUInt16LE(off + 10);
      const compSize = buf.readUInt32LE(off + 20);
      const nameLen = buf.readUInt16LE(off + 28);
      const extraLen = buf.readUInt16LE(off + 30);
      const commentLen = buf.readUInt16LE(off + 32);
      const localOff = buf.readUInt32LE(off + 42);
      const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
      off += 46 + nameLen + extraLen + commentLen;
      if (!wantPredicate(name)) continue;
      if (localOff + 30 > len || buf.readUInt32LE(localOff) !== 0x04034b50) continue;
      const lhNameLen = buf.readUInt16LE(localOff + 26);
      const lhExtraLen = buf.readUInt16LE(localOff + 28);
      const dataStart = localOff + 30 + lhNameLen + lhExtraLen;
      const dataEnd = Math.min(len, dataStart + compSize);
      if (dataEnd < dataStart) continue;
      const slice = buf.subarray(dataStart, dataEnd);
      try {
        if (method === 0) out.set(name, Buffer.from(slice));
        else if (method === 8) out.set(name, zlib.inflateRawSync(slice));
      } catch { /* ignore corrupt entry */ }
    }
    return out;
  }

  function parseDocxPreview(filePath) {
    const entries = readZipEntryBuffers(filePath, (n) => n === 'word/document.xml');
    const xmlBuf = entries.get('word/document.xml');
    if (!xmlBuf) return { ok: false, error: '无法解析 DOCX 内容' };
    const xml = xmlBuf.toString('utf8');
    const bodyMatch = xml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i);
    const bodyXml = bodyMatch ? bodyMatch[1] : xml;

    const extractPara = (pXml) => {
      const styleM = pXml.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/i);
      const style = styleM ? styleM[1] : '';
      const isBold = /<w:b(?:\s|\/|>)/.test(pXml) && !/<w:b\s+w:val="0"/.test(pXml);
      const isList = /<w:numPr\b/.test(pXml);
      const cleaned = pXml
        .replace(/<w:tab\b[^>]*\/>/g, '\t')
        .replace(/<w:br\b[^>]*\/>/g, '\n');
      const texts = [];
      const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
      let m;
      while ((m = tRe.exec(cleaned)) !== null) texts.push(decodeXmlEntities(m[1]));
      const text = texts.join('').trimEnd();
      let heading = 0;
      const hm = /^(?:Heading|标题)(\d)/i.exec(style);
      if (hm) heading = Math.min(3, Math.max(1, Number(hm[1])));
      else if (/^Title$/i.test(style)) heading = 1;
      return { text, heading, isBold, isList };
    };

    // Walk top-level <w:p> and <w:tbl> in order
    const blocks = [];
    const tokenRe = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g;
    let m;
    while ((m = tokenRe.exec(bodyXml)) !== null && blocks.length < 800) {
      const seg = m[0];
      if (seg.startsWith('<w:tbl')) {
        const rows = [];
        const trRe = /<w:tr\b[\s\S]*?<\/w:tr>/g;
        let trM;
        while ((trM = trRe.exec(seg)) !== null && rows.length < 200) {
          const cells = [];
          const tcRe = /<w:tc\b[\s\S]*?<\/w:tc>/g;
          let tcM;
          while ((tcM = tcRe.exec(trM[0])) !== null && cells.length < 40) {
            const cellParas = [];
            const cpRe = /<w:p\b[\s\S]*?<\/w:p>/g;
            let cpM;
            while ((cpM = cpRe.exec(tcM[0])) !== null) {
              const p = extractPara(cpM[0]);
              if (p.text) cellParas.push(p.text);
            }
            cells.push(cellParas.join('\n'));
          }
          if (cells.length) rows.push(cells);
        }
        if (rows.length) blocks.push({ type: 'table', rows });
      } else {
        const p = extractPara(seg);
        if (p.text) blocks.push({ type: 'p', ...p });
      }
    }
    return { ok: true, kind: 'docx', blocks };
  }

  function colLettersToIndex(letters) {
    let idx = 0;
    for (let i = 0; i < letters.length; i++) {
      idx = idx * 26 + (letters.charCodeAt(i) - 64);
    }
    return Math.max(0, idx - 1);
  }

  function parseXlsxPreview(filePath) {
    const entries = readZipEntryBuffers(
      filePath,
      (n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/i.test(n),
    );
    const getEntry = (key) => {
      const low = key.toLowerCase();
      for (const [k, v] of entries) {
        if (k.toLowerCase() === low) return v.toString('utf8');
      }
      return '';
    };

    // 1. Parse sharedStrings.xml (strip <rPh> phonetic runs from Excel/WPS CJK workbooks)
    const sharedStrings = [];
    const ssXml = getEntry('xl/sharedStrings.xml');
    if (ssXml) {
      const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
      let siM;
      while ((siM = siRe.exec(ssXml)) !== null) {
        const cleanSi = siM[1].replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gi, '');
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tM;
        let s = '';
        while ((tM = tRe.exec(cleanSi)) !== null) s += decodeXmlEntities(tM[1]);
        sharedStrings.push(s);
      }
    }

    // 2. Parse workbook rels -> rId -> target path
    const relMap = new Map();
    const relsXml = getEntry('xl/_rels/workbook.xml.rels');
    if (relsXml) {
      const relRe = /<Relationship\b[^>]*\/>/g;
      let rm;
      while ((rm = relRe.exec(relsXml)) !== null) {
        const idM = /Id="([^"]+)"/.exec(rm[0]);
        const tgtM = /Target="([^"]+)"/.exec(rm[0]);
        if (idM && tgtM) {
          let tgt = tgtM[1].replace(/\\/g, '/').replace(/^\/+/, '');
          tgt = tgt.replace(/^\.\.\//, '');
          if (!tgt.toLowerCase().startsWith('xl/')) tgt = 'xl/' + tgt;
          relMap.set(idM[1], tgt);
        }
      }
    }

    // 3. Parse workbook sheet list
    const sheetDefs = [];
    const wbXml = getEntry('xl/workbook.xml');
    if (wbXml) {
      const shRe = /<sheet\b[^>]*\/>/g;
      let sm;
      while ((sm = shRe.exec(wbXml)) !== null) {
        const nameM = /name="([^"]+)"/.exec(sm[0]);
        const ridM = /r:id="([^"]+)"/.exec(sm[0]);
        const name = nameM ? decodeXmlEntities(nameM[1]) : `Sheet ${sheetDefs.length + 1}`;
        const target = (ridM && relMap.get(ridM[1])) || `xl/worksheets/sheet${sheetDefs.length + 1}.xml`;
        sheetDefs.push({ name, target });
      }
    }
    if (!sheetDefs.length) {
      for (const [k] of entries) {
        if (/^xl\/worksheets\/[^/]+\.xml$/i.test(k)) {
          sheetDefs.push({ name: path.basename(k, '.xml'), target: k });
        }
      }
    }

    const MAX_ROWS = 200;
    const MAX_COLS = 50;
    const sheets = [];
    for (const def of sheetDefs.slice(0, 12)) {
      const shXml = getEntry(def.target);
      if (!shXml) continue;
      const rows = [];
      const rowRefs = [];
      let maxCol = 0;
      let totalRows = 0;
      const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
      let rowM;
      while ((rowM = rowRe.exec(shXml)) !== null) {
        totalRows++;
        if (rows.length >= MAX_ROWS) continue;
        const sourceRow = Number(/\br="(\d+)"/i.exec(rowM[1] || '')?.[1] || totalRows);
        rowRefs.push(sourceRow);
        const rowCells = [];
        let autoCol = 0;
        const cRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
        let cM;
        while ((cM = cRe.exec(rowM[2])) !== null) {
          const attrs = cM[1] || '';
          const inner = cM[2] || '';
          const refM = /\br="([A-Z]+)\d+"/i.exec(attrs);
          const typeM = /\bt="([^"]+)"/i.exec(attrs);
          const colIdx = refM ? colLettersToIndex(refM[1].toUpperCase()) : autoCol;
          autoCol = colIdx + 1;
          if (colIdx >= MAX_COLS) continue;
          const cType = typeM ? typeM[1] : '';
          let val = '';
          if (cType === 'inlineStr') {
            const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
            let tm;
            while ((tm = tRe.exec(inner)) !== null) val += decodeXmlEntities(tm[1]);
          } else {
            const vM = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
            const rawV = vM ? decodeXmlEntities(vM[1]) : '';
            if (cType === 's') {
              const si = Number(rawV);
              val = Number.isInteger(si) && sharedStrings[si] != null ? sharedStrings[si] : rawV;
            } else if (cType === 'b') {
              val = rawV === '1' ? 'TRUE' : 'FALSE';
            } else {
              val = rawV;
            }
          }
          while (rowCells.length <= colIdx) rowCells.push('');
          rowCells[colIdx] = val;
          if (colIdx + 1 > maxCol) maxCol = colIdx + 1;
        }
        rows.push(rowCells);
      }
      const cols = Math.max(1, maxCol);
      for (const r of rows) {
        while (r.length < cols) r.push('');
      }
      sheets.push({
        name: def.name,
        cols,
        rows,
        rowRefs,
        totalRows,
        truncated: totalRows > MAX_ROWS,
      });
    }
    return { ok: true, kind: 'xlsx', sheets };
  }

  function parseDelimitedTablePreview(filePath, sep = ',') {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const MAX_ROWS = 200;
    const MAX_COLS = 50;
    const rows = [];
    const rowRefs = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    let totalRows = 0;
    let rawLine = 0;
    const pushRow = () => {
      totalRows++;
      if (rows.length < MAX_ROWS) {
        rows.push(row.slice(0, MAX_COLS));
        rowRefs.push(rawLine);
      }
      row = [];
    };
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (inQuotes) {
        if (ch === '"') {
          if (raw[i + 1] === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === sep) {
        row.push(cell);
        cell = '';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && raw[i + 1] === '\n') i++;
        row.push(cell);
        cell = '';
        rawLine++;
        if (row.some((x) => x !== '')) pushRow();
        else row = [];
      } else {
        cell += ch;
      }
    }
    if (cell !== '' || row.length) {
      row.push(cell);
      rawLine++;
      pushRow();
    }
    const cols = Math.max(1, ...rows.map((r) => r.length));
    for (const r of rows) while (r.length < cols) r.push('');
    return {
      ok: true,
      kind: 'xlsx',
      sheets: [{ name: path.basename(filePath), cols, rows, rowRefs, totalRows, truncated: totalRows > MAX_ROWS }],
    };
  }

  const attachmentWriteQueues = new Map();

  function updateAttachmentContent(attId, targetPath, baseName, body) {
    const previous = attachmentWriteQueues.get(attId) || Promise.resolve();
    const task = previous.catch(() => {}).then(() => writeAttachmentContent(targetPath, baseName, body));
    attachmentWriteQueues.set(attId, task);
    return task.finally(() => {
      if (attachmentWriteQueues.get(attId) === task) attachmentWriteQueues.delete(attId);
    });
  }

  async function writeAttachmentContent(targetPath, baseName, body) {
    const kind = String(body?.kind || '');
    const ext = path.extname(baseName).toLowerCase();
    const tmpPath = targetPath + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    try {
      if (kind === 'text') {
        if (ext === '.csv' || ext === '.tsv' || ext === '.xlsx' || ext === '.xlsm' || ext === '.docx') {
          throw new Error('文件类型与保存内容不匹配');
        }
        const text = String(body?.text ?? '');
        if (text.length > 4 * 1024 * 1024) throw new Error('在线编辑最多支持 4MB 文本');
        await fs.promises.writeFile(tmpPath, text, 'utf8');
      } else if (kind === 'xlsx') {
        const row = Math.max(1, Math.round(Number(body?.row || 0)));
        const col = Math.max(1, Math.round(Number(body?.col || 0)));
        const sheetIndex = Math.max(0, Math.round(Number(body?.sheetIndex || 0)));
        const sheetName = typeof body?.sheetName === 'string' ? body.sheetName : '';
        if (!row || !col || row > 1000000 || col > 1000) throw new Error('单元格位置无效');
        if (ext === '.csv' || ext === '.tsv') {
          const sep = ext === '.tsv' ? '\t' : ',';
          const raw = await fs.promises.readFile(targetPath, 'utf8');
          const rows = parseDelimitedRowsForEdit(raw.replace(/^\uFEFF/, ''), sep);
          while (rows.length < row) rows.push([]);
          const targetRow = rows[row - 1];
          while (targetRow.length < col) targetRow.push('');
          targetRow[col - 1] = String(body?.value ?? '');
          const output = rows.map((cells) => cells.map((cell) => {
            const value = String(cell ?? '');
            return (value.includes(sep) || /["\r\n]/.test(value)) ? '"' + value.replace(/"/g, '""') + '"' : value;
          }).join(sep)).join('\r\n');
          await fs.promises.writeFile(tmpPath, output, 'utf8');
        } else if (ext === '.xlsx' || ext === '.xlsm') {
          const workbook = new ExcelJS.Workbook();
          await workbook.xlsx.readFile(targetPath);
          const sheet = (sheetName ? workbook.getWorksheet(sheetName) : null) || workbook.worksheets[sheetIndex];
          if (!sheet) throw new Error('工作表不存在');
          const rawCell = sheet.getCell(row, col);
          const cell = rawCell.isMerged && rawCell.master ? rawCell.master : rawCell;
          const strVal = String(body?.value ?? '');
          if (strVal === '') {
            cell.value = null;
          } else {
            const trimmed = strVal.trim();
            const safeNumeric = /^-?(?:0|[1-9]\d{0,14})(?:\.\d+)?$/.test(trimmed) && trimmed.length <= 15;
            if (safeNumeric && Number.isFinite(Number(trimmed))) {
              cell.value = Number(trimmed);
            } else {
              cell.value = strVal;
            }
          }
          await workbook.xlsx.writeFile(tmpPath);
        } else {
          throw new Error('此文件不是可编辑表格');
        }
      } else if (kind === 'docx') {
        if (ext !== '.docx') throw new Error('此文件不是 DOCX 文档');
        const zip = await JSZip.loadAsync(await fs.promises.readFile(targetPath));
        const entry = zip.file('word/document.xml');
        if (!entry) throw new Error('DOCX 主文档内容缺失');
        const sourceXml = await entry.async('string');
        const updatedXml = updateDocxXmlBlock(sourceXml, body);
        zip.file('word/document.xml', updatedXml);
        const output = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
        await fs.promises.writeFile(tmpPath, output);
      } else {
        throw new Error('不支持的在线编辑类型');
      }
      await replaceFileAtomicWithRetry(tmpPath, targetPath);
    } finally {
      try { await fs.promises.rm(tmpPath, { force: true }); } catch { /* ignore */ }
    }
  }

  async function replaceFileAtomicWithRetry(tmpPath, targetPath) {
    let lastErr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await fs.promises.rename(tmpPath, targetPath);
        return;
      } catch (err) {
        lastErr = err;
        const code = err?.code || '';
        if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') throw err;
        await new Promise((r) => setTimeout(r, 80 * (attempt + 1)));
      }
    }
    const locked = new Error('文件正被 Excel / WPS 或其他程序占用，请关闭后再保存');
    locked.statusCode = 423;
    throw locked;
  }

  function parseDelimitedRowsForEdit(raw, sep) {
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    const pushRow = () => {
      rows.push(row);
      row = [];
    };
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (inQuotes) {
        if (ch === '"') {
          if (raw[i + 1] === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else cell += ch;
      } else if (ch === '"') inQuotes = true;
      else if (ch === sep) { row.push(cell); cell = ''; }
      else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && raw[i + 1] === '\n') i++;
        row.push(cell);
        cell = '';
        pushRow();
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); pushRow(); }
    return rows;
  }

  function escapeWordXmlText(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function replaceWordXmlText(fragment, value) {
    const text = String(value ?? '');
    const parts = text.split(/\r?\n/);
    const replacement = parts.map((part) => '<w:t xml:space="preserve">' + escapeWordXmlText(part) + '</w:t>').join('<w:br/>');
    let found = false;
    const updated = fragment.replace(/<w:t\b[^>]*>[\s\S]*?<\/w:t>/gi, () => {
      if (found) return '';
      found = true;
      return replacement;
    });
    if (found) return updated;
    if (/<\/w:tc>/i.test(updated)) {
      return updated.replace(/<\/w:tc>/i, () => '<w:p><w:r>' + replacement + '</w:r></w:p></w:tc>');
    }
    return updated;
  }

  function wordXmlPlainText(fragment) {
    let out = '';
    const re = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi;
    let match;
    while ((match = re.exec(fragment)) !== null) out += decodeXmlEntities(match[1]);
    return out.trimEnd();
  }

  function updateDocxXmlBlock(xml, body) {
    const blockIndex = Math.max(0, Math.round(Number(body?.blockIndex || 0)));
    const bodyMatch = xml.match(/<w:body\b[^>]*>[\s\S]*?<\/w:body>/i);
    if (!bodyMatch) throw new Error('DOCX 正文结构无效');
    const bodyXml = bodyMatch[0];
    const tokenRe = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g;
    let match;
    let currentBlock = -1;
    let changed = false;
    while ((match = tokenRe.exec(bodyXml)) !== null) {
      const segment = match[0];
      if (segment.startsWith('<w:tbl')) {
        const trRe = /<w:tr\b[\s\S]*?<\/w:tr>/g;
        let trMatch;
        let visibleRow = -1;
        let tableReplacement = segment;
        let rowOffset = 0;
        while ((trMatch = trRe.exec(segment)) !== null) {
          const rowXml = trMatch[0];
          const cells = rowXml.match(/<w:tc\b[\s\S]*?<\/w:tc>/g) || [];
          if (!cells.length) continue;
          visibleRow++;
          if (currentBlock + 1 === blockIndex && visibleRow === Math.max(0, Math.round(Number(body?.rowIndex || 0)))) {
            const wantedCol = Math.max(0, Math.round(Number(body?.colIndex || 0)));
            if (!cells[wantedCol]) throw new Error('文档表格单元格不存在');
            const newCell = replaceWordXmlText(cells[wantedCol], body?.value);
            const cellStart = rowXml.indexOf(cells[wantedCol]);
            const newRow = rowXml.slice(0, cellStart) + newCell + rowXml.slice(cellStart + cells[wantedCol].length);
            tableReplacement = tableReplacement.slice(0, trMatch.index + rowOffset) + newRow + tableReplacement.slice(trMatch.index + rowOffset + rowXml.length);
            rowOffset += newRow.length - rowXml.length;
            changed = true;
            break;
          }
        }
        if (visibleRow >= 0) currentBlock++;
        if (changed) {
          const startInXml = bodyXml.indexOf(segment, match.index);
          const newBody = bodyXml.slice(0, startInXml) + tableReplacement + bodyXml.slice(startInXml + segment.length);
          return xml.replace(bodyXml, () => newBody);
        }
      } else {
        if (!wordXmlPlainText(segment)) continue;
        currentBlock++;
        if (currentBlock === blockIndex) {
          const newParagraph = replaceWordXmlText(segment, body?.value);
          const newBody = bodyXml.slice(0, match.index) + newParagraph + bodyXml.slice(match.index + segment.length);
          return xml.replace(bodyXml, () => newBody);
        }
      }
    }
    throw new Error('文档段落不存在，可能已被其他程序修改');
  }

  function buildAttachmentPreviewData(targetPath, baseName, urlPath) {
    const st = fs.statSync(targetPath);
    const ext = path.extname(baseName).toLowerCase();
    const baseMeta = { name: baseName, size: st.size, url: urlPath, ext };
    if ((ext === '.docx' || ext === '.xlsx' || ext === '.xlsm' || ext === '.csv' || ext === '.tsv') && st.size > 32 * 1024 * 1024) {
      return {
        ok: true,
        kind: 'binary',
        mimeType: guessMimeFromName(baseName),
        previewSkippedReason: '文件超过 32MB，为保持流畅暂不在线展开预览，模型仍可直接读取或由您下载查看',
        ...baseMeta,
      };
    }
    if (ext === '.docx') {
      return { ...baseMeta, ...parseDocxPreview(targetPath) };
    }
    if (ext === '.xlsx' || ext === '.xlsm') {
      return { ...baseMeta, ...parseXlsxPreview(targetPath) };
    }
    if (ext === '.csv' || ext === '.tsv') {
      return { ...baseMeta, ...parseDelimitedTablePreview(targetPath, ext === '.tsv' ? '\t' : ',') };
    }
    if (ext === '.pdf') {
      return { ok: true, kind: 'pdf', ...baseMeta };
    }
    if (ext === '.zip') {
      const zipInfo = peekZipEntriesFromFile(targetPath, st.size, 80);
      return {
        ok: true,
        kind: 'archive',
        entries: zipInfo?.entries || [],
        total: zipInfo?.total || 0,
        ...baseMeta,
      };
    }
    if (IMAGE_EXT_RE.test(baseName)) {
      return { ok: true, kind: 'image', ...baseMeta };
    }
    if (st.size <= 1024 * 1024) {
      const buf = fs.readFileSync(targetPath);
      const probeLen = Math.min(buf.length, 8192);
      let isBin = false;
      for (let i = 0; i < probeLen; i++) {
        if (buf[i] === 0) { isBin = true; break; }
      }
      if (!isBin) {
        const txt = buf.toString('utf8');
        const truncated = txt.length > 150000;
        return {
          ok: true,
          kind: 'text',
          text: truncated ? txt.slice(0, 150000) : txt,
          truncated,
          isMarkdown: ext === '.md' || ext === '.markdown',
          ...baseMeta,
        };
      }
    }
    return { ok: true, kind: 'binary', mimeType: guessMimeFromName(baseName), ...baseMeta };
  }

  return {
    buildAttachmentPreviewData,
    updateAttachmentContent,
  };
}
