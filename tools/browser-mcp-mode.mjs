#!/usr/bin/env node
/**
 * chrome-devtools MCP 工具集切换器
 *
 * 用法：
 *   node tools/browser-mcp-mode.mjs            # 查看当前模式
 *   node tools/browser-mcp-mode.mjs slim       # 3 工具 / ~320 tok   （日常，省 96%）
 *   node tools/browser-mcp-mode.mjs verify     # 27 工具 / ~7000 tok （真机验收，默认）
 *   node tools/browser-mcp-mode.mjs full       # 33 工具 / ~8700 tok （含性能追踪）
 *
 * 切换后网关会自动重启 agy agent，新建会话生效。
 */

const PORT = process.env.AGY_ACP_PORT || 7791;
const BASE = `http://127.0.0.1:${PORT}`;
const PKG = ['-y', 'chrome-devtools-mcp@latest'];

const MODES = {
  slim: {
    label: 'slim（3 工具 / ~320 tok）',
    desc: 'navigate + evaluate + screenshot。够做打开页面、点击、抓数据、截图。',
    args: [...PKG, '--slim'],
  },
  verify: {
    label: 'verify（27 工具 / ~7000 tok）',
    desc: '保留导航/输入/console/接口，去掉性能追踪、内存快照、设备模拟。真机验收用这档。',
    args: [...PKG, '--no-category-performance', '--no-category-memory', '--no-category-emulation'],
  },
  full: {
    label: 'full（33 工具 / ~8700 tok）',
    desc: '全量，含 Lighthouse、性能 trace、堆快照、设备模拟。',
    args: [...PKG],
  },
};

function detect(args) {
  if (!Array.isArray(args)) return 'unknown';
  if (args.includes('--slim')) return 'slim';
  if (args.includes('--no-category-performance') && args.includes('--no-category-memory')
      && args.includes('--no-category-emulation')) return 'verify';
  if (args.some((a) => a.startsWith('--no-category-'))) return 'custom';
  return 'full';
}

async function main() {
  const want = (process.argv[2] || '').toLowerCase();
  const res = await fetch(`${BASE}/api/settings`);
  const cur = (await res.json()).settings || {};
  const mcps = Array.isArray(cur.mcpServers) ? cur.mcpServers : [];
  const idx = mcps.findIndex((m) => /chrome-devtools/i.test(String(m?.name || '')));

  if (idx < 0) {
    console.error('未找到 chrome-devtools MCP 配置');
    process.exit(1);
  }

  const active = detect(mcps[idx].args);

  if (!want) {
    console.log(`当前模式: ${active}  →  ${MODES[active]?.label || mcps[idx].args.join(' ')}`);
    console.log('');
    for (const [k, v] of Object.entries(MODES)) {
      console.log(`  ${k.padEnd(7)} ${v.label}`);
      console.log(`          ${v.desc}`);
    }
    return;
  }

  if (!MODES[want]) {
    console.error(`未知模式: ${want}（可用: ${Object.keys(MODES).join(' / ')}）`);
    process.exit(1);
  }
  if (active === want) {
    console.log(`已经是 ${want} 模式，无需切换`);
    return;
  }

  const next = mcps.map((m, i) => (i === idx ? { ...m, args: MODES[want].args } : m));
  const post = await fetch(`${BASE}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mcpServers: next }),
  });
  if (!post.ok) {
    console.error('切换失败:', post.status, await post.text().catch(() => ''));
    process.exit(1);
  }
  console.log(`已从 ${active} 切到 ${want} —— ${MODES[want].label}`);
  console.log('agent 正在重启，新建会话后生效。');
}

main().catch((e) => {
  console.error('出错:', e.message);
  process.exit(1);
});
