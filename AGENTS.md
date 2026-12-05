# AGENTS.md · 给 AI 编码助手的仓库约定

本文件是仓库级指令，优先级高于全局配置。修改代码前先读完本节。

## 开工前必读

1. 根目录 `README.md`：仓库结构、版本约定、测试命令
2. 对应脚本目录的 `SPEC.md`：接口约束、状态机、已知取舍（**改行为前必须读**）
3. 对应脚本目录的 `README.md`：用户可见的功能与已知限制

脚本在 `scripts/<name>/<name>.user.js`，只改被要求改的那一个，不要顺手重构无关脚本。

## 什么时候必须更新文档

改了以下内容，**必须同步 `SPEC.md` 并提升 `@version` + 写 `CHANGELOG.md`**：

- 接口调用方式（端点、参数、游标/offset 语义、降级顺序）
- 数据结构与解包规则（feed 卡片 → target、字段名映射）
- 状态机与交互（跳转、取消、位置存储、滚动锁定）
- 已知取舍与失效预案
- 验收标准（SPEC §1 的表格）

以下改动**不需要**动 SPEC，但一般需要提升 `@version` 并写 CHANGELOG：

- 纯内部重构（行为不变）
- 文案、样式微调
- 测试补充

命名与代码风格约定见目标脚本 `SPEC.md` 的「命名与代码风格」一节，不要另起一套。

## 提交前必须跑

```bash
npm run verify   # 目录契约 + @version 与 CHANGELOG 对齐
npm run check    # 语法检查
npm test         # 回归测试
```

改了 `.user.js` 却没改同目录 `SPEC.md` 或没 bump `@version` 时，pre-commit 钩子会拦下提交。

## 分支约定

- `main` 是发布分支：只接受来自 `dev` 的 fast-forward 合并（合并 + push 即发布，用户自动更新走 main 的 raw 地址）；
- 一切改动（代码、测试、文档）先在 `dev` 提交，禁止 checkout `main` 直接修改或提交；
- 紧急修复同样走 `dev`，再 FF 到 `main`，不开例外。

## 硬性禁止

- 不把 Cookie、抓包请求头（`z_c0`、`_xsrf`、`x-zse-96` 等）写进仓库任何文件
- 不自动执行 `git push`；`git commit` 前需询问仓库所有者
- 不删除或重写历史提交
- 不引入运行时依赖（本项目零依赖、单文件 userscript）
