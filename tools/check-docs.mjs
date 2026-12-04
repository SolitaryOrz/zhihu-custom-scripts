// 约束「改脚本必须同步文档」：
//   1. scripts/<name>/<name>.user.js 有改动，但同目录 SPEC.md 没改动 → 失败
//   2. 脚本 @version 相比 HEAD 没变化 → 失败（新文件除外）
// 这是启发式检查，判断不了「语义是否一致」，只负责让跳过变得显眼。
// 需要临时绕过：SKIP_DOC_CHECK=1 git commit ...
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

function git(args, opts = {}) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', ...opts });
}

let hasHead = true;
try {
  git(['rev-parse', '--verify', 'HEAD'], { stdio: 'ignore' });
} catch {
  hasHead = false;
}

const staged = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
  .split('\n').map((s) => s.trim()).filter(Boolean);

const scriptRe = /^scripts\/([^/]+)\/[^/]+\.user\.js$/;
const problems = [];
const checked = [];

for (const file of staged) {
  const m = file.match(scriptRe);
  if (!m) continue;
  const dir = `scripts/${m[1]}`;
  checked.push(file);

  const specStaged = staged.includes(`${dir}/SPEC.md`);
  if (!specStaged) {
    problems.push(`${file}: 改了脚本但没同步 ${dir}/SPEC.md`);
  }

  if (!hasHead) continue;
  let headText = '';
  try {
    headText = git(['show', `HEAD:${file}`]);
  } catch {
    continue; // 新增文件，首次提交，豁免
  }
  const stagedText = git(['show', `:${file}`]);
  const ver = (t) => (t.match(/^\/\/\s*@version\s+(\S+)/m) || [])[1] || '';
  if (ver(headText) && ver(headText) === ver(stagedText)) {
    problems.push(`${file}: @version 未提升（仍是 ${ver(stagedText)}）`);
  }
}

if (process.env.SKIP_DOC_CHECK === '1') {
  console.log('⚠ SKIP_DOC_CHECK=1，跳过文档同步检查');
  process.exit(0);
}

if (!checked.length) {
  console.log('✓ 没有脚本改动，跳过文档同步检查');
  process.exit(0);
}
if (problems.length) {
  console.error('✗ 文档同步检查未通过：');
  for (const p of problems) console.error(`  - ${p}`);
  console.error('\n改行为请同步 SPEC.md 并提升 @version / 更新 CHANGELOG；');
  console.error('纯内部重构可加 SKIP_DOC_CHECK=1 提交（请在 commit message 里说明原因）。');
  process.exit(1);
}
console.log(`✓ 脚本与 SPEC 同步：${checked.join(', ')}`);
