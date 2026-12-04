// 仓库契约校验：每个 scripts/<name>/ 必须是一个自包含、版本一致的脚本目录。
//   - 存在 <name>.user.js / README.md / SPEC.md / CHANGELOG.md / tests/*.test.js
//   - 脚本头部有 @name / @version / @match
//   - @version 在同目录 CHANGELOG.md 中有对应条目
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const scriptsRoot = path.join(root, 'scripts');

const REQUIRED = ['README.md', 'SPEC.md', 'CHANGELOG.md'];
const problems = [];
const checked = [];

if (!fs.existsSync(scriptsRoot)) {
  console.error('✗ 找不到 scripts/ 目录');
  process.exit(1);
}

const dirs = fs.readdirSync(scriptsRoot, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

if (!dirs.length) {
  console.error('✗ scripts/ 下没有任何脚本目录');
  process.exit(1);
}

for (const dir of dirs) {
  const base = path.join(scriptsRoot, dir);
  const scriptPath = path.join(base, `${dir}.user.js`);

  if (!fs.existsSync(scriptPath)) {
    problems.push(`${dir}/: 缺少 ${dir}.user.js`);
    continue;
  }
  for (const f of REQUIRED) {
    if (!fs.existsSync(path.join(base, f))) problems.push(`${dir}/: 缺少 ${f}`);
  }
  const testsDir = path.join(base, 'tests');
  const hasTests = fs.existsSync(testsDir) &&
    fs.readdirSync(testsDir).some((f) => f.endsWith('.test.js') || f.endsWith('.test.mjs'));
  if (!hasTests) problems.push(`${dir}/: 缺少 tests/*.test.js`);

  const text = fs.readFileSync(scriptPath, 'utf8');
  const meta = (k) => (text.match(new RegExp(`^//\\s*@${k}\\s+(.+)$`, 'm')) || [])[1]?.trim() || '';
  const name = meta('name');
  const version = meta('version');
  const match = meta('match');

  if (!name) problems.push(`${dir}/: 脚本缺少 @name`);
  if (!version) problems.push(`${dir}/: 脚本缺少 @version`);
  if (!match) problems.push(`${dir}/: 脚本缺少 @match`);

  if (name && version) {
    const changelogPath = path.join(base, 'CHANGELOG.md');
    const changelog = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : '';
    const versions = [...changelog.matchAll(/^##\s+(\d+\.\d+\.\d+)/gm)].map((m) => m[1]);
    if (!versions.includes(version)) {
      problems.push(`${dir}/: @version=${version} 在 CHANGELOG.md 中找不到`);
    } else {
      checked.push(`${name}@${version}`);
    }
  }
}

if (problems.length) {
  for (const p of problems) console.error(`✗ ${p}`);
  process.exit(1);
}
console.log(`✓ ${dirs.length} 个脚本目录通过校验：${checked.join(', ')}`);
