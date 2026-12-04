// 语法检查：自动发现 scripts/*/ 下所有 .user.js，逐个 node --check。
// 新增脚本不需要改这里，也不需要改 package.json。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const scriptsRoot = path.join(root, 'scripts');

function findScripts() {
  const out = [];
  if (!fs.existsSync(scriptsRoot)) return out;
  for (const d of fs.readdirSync(scriptsRoot, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dir = path.join(scriptsRoot, d.name);
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.user.js')) out.push(path.join(dir, f));
    }
  }
  return out.sort();
}

const files = findScripts();
if (!files.length) {
  console.error('✗ scripts/ 下没有找到任何 .user.js');
  process.exit(1);
}

let failed = false;
for (const file of files) {
  const rel = path.relative(root, file);
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (r.status !== 0) {
    failed = true;
    console.error(`✗ ${rel}`);
    if (r.stderr) console.error(r.stderr.trim());
  } else {
    console.log(`✓ ${rel}`);
  }
}
process.exit(failed ? 1 : 0);
