// 回归测试：自动发现 scripts/*/tests/*.test.js，串行执行并汇总退出码。
// 新增脚本只要把测试放进自己的 tests/ 目录即可，不需要改 package.json。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const scriptsRoot = path.join(root, 'scripts');

function findTests() {
  const out = [];
  if (!fs.existsSync(scriptsRoot)) return out;
  for (const d of fs.readdirSync(scriptsRoot, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const testsDir = path.join(scriptsRoot, d.name, 'tests');
    if (!fs.existsSync(testsDir)) continue;
    for (const f of fs.readdirSync(testsDir)) {
      if (f.endsWith('.test.js') || f.endsWith('.test.mjs')) out.push(path.join(testsDir, f));
    }
  }
  return out.sort();
}

const files = findTests();
if (!files.length) {
  console.error('✗ scripts/*/tests/ 下没有找到测试文件');
  process.exit(1);
}

let failed = 0;
for (const file of files) {
  const rel = path.relative(root, file);
  console.log(`\n▶ ${rel}`);
  const r = spawnSync(process.execPath, [file], { stdio: 'inherit' });
  if (r.status !== 0) {
    failed += 1;
    console.error(`✗ ${rel} 退出码 ${r.status}`);
  }
}

if (failed) {
  console.error(`\n✗ ${failed}/${files.length} 个测试文件失败`);
  process.exit(1);
}
console.log(`\n✓ ${files.length} 个测试文件全部通过`);
