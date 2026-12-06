import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function createSkillsService({ ROOT_DIR, settings, validCwd }) {
  const SKILLS_CACHE_TTL_MS = 15000;
  const skillsCache = new Map();

  function invalidateSkillsCache() {
    skillsCache.clear();
  }

  function skillRoots(cwd) {
    const base = validCwd(cwd) ? path.resolve(cwd) : settings.cwd;
    const roots = [];
    const seenDirs = new Set();
    const add = (dir, opts = {}) => {
      const resolved = path.resolve(dir);
      const key = resolved.toLowerCase();
      if (seenDirs.has(key)) return;
      seenDirs.add(key);
      roots.push({ dir: resolved, ...opts });
    };

    // Match Antigravity's workspace discovery first so project skills override built-ins.
    for (const folder of ['.agents', '.agent', '_agents', '_agent']) {
      add(path.join(base, folder, 'skills'), { builtin: false, source: 'workspace' });
    }
    // Keep the original local layout readable for existing users.
    add(path.join(base, '.skills'), { builtin: false, source: 'workspace' });
    add(path.join(os.homedir(), '.workbuddy', 'skills'), { builtin: false, source: 'user' });
    add(path.join(os.homedir(), '.gemini', 'config', 'skills'), { builtin: false, source: 'user' });

    const pluginBase = path.join(os.homedir(), '.gemini', 'config', 'plugins');
    try {
      if (validCwd(pluginBase)) {
        for (const pEnt of fs.readdirSync(pluginBase, { withFileTypes: true })) {
          if (!pEnt.isDirectory()) continue;
          const pluginDir = path.join(pluginBase, pEnt.name);
          let ver = '';
          for (const manifest of ['plugin.json', 'kimi.plugin.json', 'bundle.json']) {
            try {
              const parsed = JSON.parse(fs.readFileSync(path.join(pluginDir, manifest), 'utf8'));
              ver = parsed.version || parsed.metadata?.version || '';
              if (ver) break;
            } catch { /* try the next supported manifest */ }
          }
          add(path.join(pluginDir, 'skills'), { builtin: true, pluginName: pEnt.name, version: ver });
        }
      }
    } catch { /* ignore unavailable plugin directories */ }

    add(path.join(ROOT_DIR, 'skills'), { builtin: true });
    add(path.join(os.homedir(), '.gemini', 'antigravity-cli', 'builtin', 'skills'), { builtin: true });
    return roots;
  }

  function parseSkillMetadata(raw) {
    const text = String(raw || '').replace(/^\uFEFF/, '');
    const fm = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    const lines = (fm ? fm[1] : text.slice(0, 4000)).split(/\r?\n/);
    const result = { name: '', description: '' };
    const unquote = (v) => String(v || '').trim().replace(/^["']|["']$/g, '');
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(name|description):\s*(.*)$/);
      if (!m) continue;
      const key = m[1];
      let value = m[2].trim();
      if (/^[>|][+-]?$/.test(value)) {
        const fold = value[0] === '>';
        const parts = [];
        while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || !lines[i + 1].trim())) {
          i++;
          if (lines[i].trim()) parts.push(lines[i].trim());
        }
        value = parts.join(fold ? ' ' : '\n');
      }
      result[key] = unquote(value);
    }
    return result;
  }

  function scanSkills(cwd) {
    const base = validCwd(cwd) ? path.resolve(cwd) : settings.cwd;
    const hiddenList = settings.hiddenSkills || [];
    const disabledList = settings.disabledSkills || [];
    const cacheKey = `${String(base).toLowerCase()}|${hiddenList.join(',')}|${disabledList.join(',')}`;
    const hit = skillsCache.get(cacheKey);
    if (hit && (Date.now() - hit.at) < SKILLS_CACHE_TTL_MS) {
      return hit.items;
    }
    const hidden = new Set(hiddenList);
    const disabled = new Set(disabledList);
    const items = [];
    const seen = new Set();
    for (const { dir: root, builtin, pluginName, version, source } of skillRoots(cwd)) {
      if (!validCwd(root)) continue;
      let entries = [];
      try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const skillDir = path.join(root, ent.name);
        const mdPath = path.join(skillDir, 'SKILL.md');
        if (!fs.existsSync(mdPath)) continue;
        let name = ent.name;
        let desc = '';
        try {
          const meta = parseSkillMetadata(fs.readFileSync(mdPath, 'utf8').slice(0, 12000));
          if (meta.name) name = meta.name;
          if (meta.description) desc = meta.description;
        } catch { /* use the directory name when metadata is unreadable */ }
        if (seen.has(name)) continue;
        seen.add(name);
        if (hidden.has(name)) continue;
        items.push({
          name,
          description: desc,
          path: mdPath,
          dir: skillDir,
          source: pluginName || source || (builtin ? 'builtin' : 'user'),
          version: version || undefined,
          builtin,
          enabled: !disabled.has(name),
        });
      }
    }
    skillsCache.set(cacheKey, { at: Date.now(), items });
    if (skillsCache.size > 16) {
      const oldest = skillsCache.keys().next().value;
      if (oldest) skillsCache.delete(oldest);
    }
    return items;
  }

  return {
    skillRoots,
    parseSkillMetadata,
    scanSkills,
    invalidateSkillsCache,
  };
}
