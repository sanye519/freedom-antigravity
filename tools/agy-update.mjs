#!/usr/bin/env node
/**
 * agy 更新包装器：更新前后自动处理内置 skills
 *
 * 用法：  node tools/agy-update.mjs
 *
 * 做的事：
 *   1. 临时解除 builtin/skills 的写入锁定
 *   2. 执行 agy update
 *   3. 删掉更新装回来的 16 个内置 skill
 *   4. 重新上锁，防止下次启动/校验时被补齐
 *
 * 背景：agy 用 builtin/.manifest + .checksum 校验资源完整性，
 *       每次 update 会把 skills/ 重新解压回来。只读 ACL 能挡住写入，
 *       但也会挡住正常的更新流程，所以更新时需临时放行。
 */
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const SKILLS = path.join(HOME, '.gemini', 'antigravity-cli', 'builtin', 'skills');
const AGY = path.join(HOME, 'AppData', 'Local', 'agy', 'bin', 'agy.exe');
const USER = `${process.env.USERDOMAIN || os.hostname()}\\${process.env.USERNAME}`;

function run(cmd, opts = {}) {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: opts.stdio || 'pipe', ...opts });
  } catch (e) {
    return e.stdout ? String(e.stdout) : '';
  }
}

function unlock() {
  if (!fs.existsSync(SKILLS)) return;
  run(`icacls "${SKILLS}" /remove:d "${USER}"`);
  console.log('[1/4] 已解除写入锁定');
}

function doUpdate() {
  console.log('[2/4] 执行 agy update ...');
  const r = spawnSync(AGY, ['update'], { stdio: 'inherit', timeout: 600000 });
  if (r.status !== 0) {
    console.warn(`[2/4] agy update 返回码 ${r.status}（继续清理）`);
  } else {
    console.log('[2/4] 更新完成');
  }
}

function stripSkills() {
  if (!fs.existsSync(SKILLS)) {
    console.log('[3/4] skills 目录不存在，跳过');
    return 0;
  }
  const keep = new Set();
  let n = 0;
  for (const ent of fs.readdirSync(SKILLS, { withFileTypes: true })) {
    if (!ent.isDirectory() || keep.has(ent.name)) continue;
    fs.rmSync(path.join(SKILLS, ent.name), { recursive: true, force: true });
    n += 1;
  }
  console.log(`[3/4] 已删除 ${n} 个内置 skill 目录`);
  return n;
}

function lock() {
  if (!fs.existsSync(SKILLS)) fs.mkdirSync(SKILLS, { recursive: true });
  run(`icacls "${SKILLS}" /deny "${USER}:(OI)(CI)(WD,AD)"`);
  console.log('[4/4] 已重新上锁');
}

console.log('=== agy update wrapper ===');
unlock();
doUpdate();
stripSkills();
lock();
console.log('完成。');
