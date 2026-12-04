# 知乎自定义阅读脚本

我自己在用的知乎用户脚本（Tampermonkey）合集，每个脚本在 Tampermonkey 里的显示名各自独立。

> 个人项目，随缘维护，不保证长期更新。
> 非官方工具。使用知乎**未公开文档**的接口，可能随知乎改版失效，请先读[风险与免责声明](#风险与免责声明)。

## 背景与动机

知乎问题页的无限滚动对「读长回答」很不友好：刷新一次就丢失阅读位置，想回到第 300 条要重新滚十几分钟。

这个仓库里的脚本用知乎自己的接口重新渲染一份列表，把「跳到第 N 条」「回到上次位置」「保留评论并分页可配」这类操作变成可控的。

## 脚本

| 脚本 | 说明 | 安装 | 文档 |
|---|---|---|---|
| **知乎简易沉浸式阅读** | 把问题页换成可跳转、可定位、可续读的阅读面板（沿用页面排序）；保留评论与回复、分页条数可配 | [安装][install-reader] | [README](scripts/zhihu-question-reader/README.md) · [SPEC](scripts/zhihu-question-reader/SPEC.md) · [CHANGELOG](scripts/zhihu-question-reader/CHANGELOG.md) |

[install-reader]: https://raw.githubusercontent.com/SolitaryOrz/zhihu-custom-scripts/main/scripts/zhihu-question-reader/zhihu-question-reader.user.js

## 安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/)（Chrome / Edge 已验证；Firefox、Safari 未全面测试）
2. 二选一：
   - **从 URL 安装**（仅在仓库公开时可用）：用表格里的「安装」链接，在 Tampermonkey 里选「从 URL 安装」
   - **手动粘贴**（仓库私有时唯一可行）：打开脚本目录，把 `.user.js` 全文复制进 Tampermonkey 的新脚本里
3. 打开对应网站（如 `https://www.zhihu.com/question/数字`），页面右下角出现入口按钮

每个脚本的 `@updateURL` / `@downloadURL` 指向自己的 raw 地址，互不影响，可按需单独安装或卸载。

## 仓库结构

每个脚本是一个**自包含目录**：代码、说明、设计文档、版本历史、测试都在同一个文件夹里，
浏览该目录时 GitHub 会自动展示它的 README。

```
.
├── scripts/
│   └── zhihu-question-reader/
│       ├── zhihu-question-reader.user.js   # 脚本本体（.user.js 才能 URL 安装）
│       ├── README.md                       # 该脚本的使用说明
│       ├── SPEC.md                         # 该脚本的设计与接口约束
│       ├── CHANGELOG.md                    # 该脚本的版本历史
│       └── tests/zhihu-question-reader.test.js   # 该脚本的回归测试
├── .githooks/pre-commit                    # 提交前：文档同步 + 契约校验 + 语法 + 测试
├── AGENTS.md                               # 给 AI 编码助手的仓库约定
├── tools/
│   ├── verify-scripts.mjs                  # 校验脚本目录契约 + @version 与 CHANGELOG 对齐
│   ├── check-docs.mjs                      # 改了脚本却没同步 SPEC / 没 bump 版本时拦截
│   ├── check-scripts.mjs                   # 自动发现并语法检查所有 .user.js
│   └── run-tests.mjs                       # 自动发现并执行所有脚本的测试
├── package.json                            # 仅脚本命令，无依赖
├── LICENSE
└── README.md                               # 本文件：索引与公共约定
```

新增脚本时按 `scripts/<name>/` 建目录，并保证：

- 脚本文件名为 `<name>.user.js`（`.user.js` 后缀决定能否一键安装）
- 同目录放 `README.md`（用户视角）、`SPEC.md`（维护视角）、`CHANGELOG.md`（版本历史）
- 测试放该目录的 `tests/*.test.js` 下，会被 `npm test` 自动发现

**以上全部不需要改 `package.json` 或 `tools/` 里的任何文件** —— 命令都是自动发现的：
`npm run check` 遍历 `scripts/*/*.user.js`，`npm test` 遍历 `scripts/*/tests/*.test.js`，
`npm run verify` 校验每个脚本目录的契约。

## 版本与发布

- **不发 GitHub Release、不打版本 tag**：项目不做正式发版流程，版本号只表示脚本自身演进。
- **仓库本身没有版本号**：`package.json` 的 `version` 固定 `0.0.0`，只表示“这不是要发布的 npm 包”。
- **版本真源是每个脚本头部的 `@version`**，各脚本独立演进，互不牵连。
- **CHANGELOG 跟着脚本走**：放在脚本自己的目录里，与 `@version` 对齐。
- **合并到 `main` 即视为一次发布**：安装与自动更新都走 `main` 分支的 raw 地址（`@updateURL` / `@downloadURL` 已指向它）。
  合并前请确认 `@version`、CHANGELOG 已更新，且本地测试通过。

## 开发与测试

无依赖，Node 18+ 即可：

```bash
npm run hooks     # 一次性：启用 .githooks/pre-commit
npm run docs      # 文档同步：改脚本必须改 SPEC + bump @version
npm run verify    # 目录契约：必需文件齐全 + @version 与 CHANGELOG 对齐
npm run check     # 语法检查：自动发现 scripts/*/*.user.js
npm test          # 回归测试：自动发现 scripts/*/tests/*.test.js
```

启用 hooks 后，每次 `git commit` 会自动跑上述检查：改了 `.user.js` 但没同步同目录的 `SPEC.md`、
或没提升 `@version`，提交会被拦下。确认是纯内部重构时可用 `SKIP_DOC_CHECK=1 git commit ...` 绕过，
但请在 commit message 里说明原因。

三条命令都是**遍历式**的：新增脚本目录会被自动纳入，不需要改 `package.json`，也不需要改任何工具脚本。
目前没有配置 CI，这三条命令需要手动在本地跑。

## 反馈

欢迎在 GitHub Issue 里提问题或改进建议。为了让问题能被定位，请尽量附上：

- 脚本版本：在知乎页面控制台执行 `zhihuQuestionReader.version`
- 出问题的页面地址（问题 id 即可）
- 控制台里以 `[zhihu-question-reader]` 开头的日志
- 能看出现象的截图

各脚本 README 的「反馈」小节里列了更具体的排查命令（接口疑似改版时先跑哪几个体检函数）。

## 风险与免责声明

- 本项目使用知乎**未公开文档**的接口，非官方、无授权、无任何支持承诺。
- 使用第三方脚本访问站点可能违反知乎的用户协议，极端情况下可能带来账号风险，**请自行评估**；如发现账号异常请立即停用。
- **本项目主要供个人使用**，按「现状」提供，不保证能够长期维护，也不保证及时跟进知乎的接口与页面变动。
- **本项目主要依靠 AI 辅助开发（AI coding）完成**，代码与文档可能存在未覆盖的边界情况；请自行审阅源码后再决定是否使用。
- **欢迎 issue、建议与改进方案**，我有空会看、也会考虑采纳；但不承诺响应时间、修复期限，或对每次知乎改版的持续兼容。
- 本项目仅供个人学习与技术研究，不提供任何爬取、导出、绕过登录或绕过风控的能力。
- 因使用这些脚本造成的任何后果（包括但不限于账号异常、数据丢失、页面异常），作者不承担责任。
- 如本项目内容无意中侵犯了知乎的合法权益，请通过 **solitaryorz@outlook.com** 与我联系，我会尽快处理。

## 隐私

脚本不收集、不上传任何数据。所有状态（阅读位置、分页条数等）只写在你自己的浏览器 `localStorage` 里，
接口请求都在你的浏览器中以当前登录态直接发往知乎。

## License

[MIT](LICENSE)
