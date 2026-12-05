# SPEC · 知乎简易沉浸式阅读

> 这份文档记录**为什么这么写**，以及踩过的接口坑。改代码前建议先读一遍，尤其是「接口约束」一节。

## 1. 目标

把知乎问题页的无限滚动列表，换成一个自主渲染的阅读面板，实现：

| 能力 | 验收标准 |
|---|---|
| 任意跳转 | 输入/调用 `jumpTo(n)` 能停在第 n 条附近，误差不超过 1 条 |
| 加载可控 | 一次请求条数可配（答案/根评论/子回复三个独立 limit） |
| 可取消 | 跳转过程有遮罩，取消后停在已加载位置，不白屏、不报错 |
| 可回看 | 跳转后不裁剪已渲染内容，向上滚动能看到前面的条目 |
| 位置恢复 | 刷新/重开面板能回到上次读到的位置，排序变化时靠回答 id 校正 |
| 评论信息还原 | 根评论显示「置顶 / 作者」标识与「时间 · 赞 · 热评 · IP 属地」；子回复显示「作者」与「回复 对象」，直接回复根评论不标对象 |
| 只读 | 不实现点赞/发评论/关注等写操作 |

## 2. 非目标

- 不做登录、签名、风控绕过（只使用浏览器已有的登录态）
- 不做内容导出/爬虫/批量下载
- 不替换知乎原生页面的其他功能（关注、收藏、写回答）
- 不保证跨版本兼容：接口变了就改

## 3. 接口与硬约束（重点）

### 3.1 回答列表：`/api/v4/questions/{qid}/feeds`

```
GET /feeds?cursor=<opaque>&include=<...>&limit=<N>&offset=<page?>&order=default&platform=desktop&session_id=<...>
```

约束（都是实测踩出来的）：

1. **`cursor` 是不透明游标**，只能从上一页的 `paging.next` 里取，不能自造、不能按 offset 推算。
2. **`paging.next` 里的 `include=` 是空的**。如果原样跟随 next，第二批开始就永远没有正文。
   → 做法：只从 next 里取 `cursor` / `session_id`，URL 自己拼，参数用我们的。
3. **`data[]` 是 feed 卡片，不是回答本身**：

   ```json
   { "type": "question_feed_card", "target_type": "answer",
     "target": { "id": "...", "content": "...", "author": {...} } }
   ```

   → 必须解包 `target`，并用 `target_type !== 'answer'` 过滤广告卡。
4. **没有 `include` 时 `target` 里没有 `content`，只有 `excerpt`**。
   → include 三级降级；仍拿不到就渲染摘要 + 「展开全文」按需请求单条回答。
5. **`paging` 里不一定有 `totals`**；`offset` 语义不稳定（见过 offset=1 表示第 2 页）。
   → 分页只依赖 `cursor`、`paging.next` 与 `paging.is_end`；`totals` 仅用于展示，不参与翻页判断。

### 3.2 根评论：`/api/v4/comment_v5/answers/{aid}/root_comment`

```
GET ?order_by=score&limit=20&offset=<token>
```

1. 首屏 `offset=` **传空串**。
2. 之后 `offset` 是**不透明 token**（形如 `5_11382015520_0`），只能从 `paging.next` 里取；
   自己用「已载条数」当 offset 会导致重复或报错。
3. 结束判断优先级：`paging.is_end === true`（或顶层 `is_end`）> 没有 `paging.next` > 已载条数 ≥ `totals` > 条数不足一页。
4. 响应里内嵌前若干条 `child_comments`，用于首屏预览。
5. **评论对象的展示字段**（`data[]`、内嵌 `child_comments[]` 与子回复接口同构；全部按可选字段处理，缺失就省略对应标识）：

   | 字段 | 含义 | 用在哪 |
   |---|---|---|
   | `is_author` | 评论者是否为当前回答的作者 | 「作者」标识（根评论、子回复都显示） |
   | `hot`（兼容 `is_hot`） | 是否被标为热门评论 | 「热评」标识（根评论、子回复都显示） |
   | `top` / `is_author_top` | 是否置顶 / 是否作者置顶 | 根评论头部「置顶」（子回复不显示） |
   | `created_time` | 创建时间，Unix 秒 | 正文下方的 `YYYY-MM-DD`（本地时区） |
   | `comment_tag[]` 中 `type=ip_info` | IP 属地 | 根评论正文下方末位；子回复不显示 |
   | `reply_to_author.name` | 被回复者昵称 | 子回复头部「回复 B」 |
   | `reply_comment_id` / `reply_root_comment_id` | 直接回复的评论 id / 所属根评论 id | 判定楼中楼：两值相等 = 回复根评论，不显示对象；不等 = 回复楼中楼 |

   渲染布局（与原站对齐）：

   ```
   根评论：[置顶] 用户A [作者]
           正文
           时间 · N 赞 · [热评] · IP属地

   子回复：用户A [作者] 回复 用户B
           正文
           时间 · N 赞 · [热评]
   ```

   边界规则：

   - 布尔字段按 JSON 布尔处理（仅 `true` 生效），避免 `"false"` 之类的字符串被误判为真；字段缺失即不渲染对应标识。
   - `reply_to_author.name` 存在但两个 `reply_*_id` 都缺失时，按「回复楼中楼」处理
     （comment_v5 对直接回复根评论一般不返回 `reply_to_author`）；两 id 相等则一律不显示。
   - 旧接口 `/api/v4/answers/{aid}/comments` 兜底时字段更少，同样按缺失处理，不影响作者名/赞数/正文渲染。

### 3.3 子回复：`/api/v4/comment_v5/comment/{cid}/child_comment`

```
GET ?order_by=ts&limit=20&offset=<token>
```

分页语义与根评论一致。点「查看全部 N 条回复」时**整段清空重拉**（offset 传空），
避免和首屏内嵌的前两条重复。

字段与渲染映射同 §3.2 第 5 条。子回复的 `reply_to_author` 只在「回复楼中楼」时出现；
回复根评论时 `reply_comment_id == reply_root_comment_id`，不显示回复对象（与原站一致）。

### 3.4 展开全文：`/api/v4/answers/{aid}?include=content`

仅在摘要模式且用户点击时请求，结果按回答 id 缓存。

## 4. 状态模型

```js
state = {
  total,        // 服务端给的总数（可能没有，仅用于展示）
  base,         // 已渲染的第一条在全量列表中的下标（当前不裁剪，恒为 0）
  items: [{ item, index }],
  cursor,       // 下一批的游标；空串 = 从第一页开始
  sessionId,
  loading,      // 单飞锁，防并发请求
  isEnd,
  variant,      // 当前有效的 include 变体下标
  savedIndex,   // 当前阅读位置（0-based）
}
```

持久化：

| key | 内容 |
|---|---|
| `zhihu-question-reader:<qid>` | `{ index, id, order, ts }` — 阅读位置，`id` 用于排序变动时校正 |
| `zhihu-question-reader:limits` | `{ answer, root, child }` — 三个 limit |

## 5. 交互流程

### 5.1 打开面板

1. `lockScroll()`：记录并设置 `html/body` 的 `overflow: hidden`，补滚动条宽度，防止页面横移
2. 决定起始位置：`#reader=N` 或 `openPanel(N-1)` 属于**显式指定**，优先于存档，且跳过 id 校正
   （避免存档里的 id 把用户意图覆盖掉）；否则用存档位置 + id 校正
3. `jumpTo(savedIndex + 1, savedId)`
4. 关闭时 `unlockScroll()` 并把 `overflow`、`padding-right`、`scrollY` 原样还原

### 5.2 跳转

```
jumpTo(index, targetId)
  ├─ 已加载范围内 → 直接滚过去（0 请求）
  ├─ 显示遮罩（进度 + 取消按钮）
  ├─ 循环：loadNext() 直到覆盖目标 / 命中 targetId / isEnd / 取消
  └─ 收尾：夹取到 lastIdx、滚动到目标卡片、更新 savedIndex
```

**不裁剪已渲染内容**：既然游标只能顺序前进，走的过程中渲染出来的卡片就是中间成果，
删掉会让「往回看」需要另造一套补载机制。取舍是内存换简单（见 §7）。

### 5.3 滚动到目标

不依赖 `scrollIntoView` 单独工作，三层：

1. `scrollIntoView({block:'start'})`
2. `getBoundingClientRect` 算卡片相对容器的位移，改 `scroller.scrollTop`
3. `card.offsetTop - scroller.offsetTop` 兜底硬设

之后 `pinCard` 在 2.5s 内每帧跟随（连续 ~160ms 稳定或用户滚动即停），
抵消图片/字体陆续加载造成的位移。图片若带 `data-rawwidth/height`，写入宽高属性预留占位。

### 5.4 位置记录

滚动时 600ms 节流，取**视窗顶部那一条**的下标：

```
line = scroller.scrollTop + 80
```

注意：卡片的 `offsetTop` 相对 `offsetParent`（固定定位的面板），要减掉 `ui.body.offsetTop`。

## 6. 错误处理

| 情况 | 行为 |
|---|---|
| 网络/HTTP 失败 | 面板底部显示「加载失败：…（滚一下重试）」，不弹窗 |
| include 变体无正文 | 自动降级到下一变体，全失败则走摘要 |
| 根评论 403 | 退回旧接口 `/api/v4/answers/{id}/comments` |
| 子回复 403 | 无旧接口可退，卡片内显示「加载失败，点重试」 |
| 跳转越界 | 夹到最后一条并提示「只加载到第 N 条」 |
| 取消跳转 | 等当前批次回来即停，不再发请求，停在已加载位置 |
| 位置 id 对不上 | 打印「位置按回答 id 校正：第 X 条 -> 第 Y 条」，以 id 为准 |

## 7. 已知取舍

| 取舍 | 代价 | 为什么接受 |
|---|---|---|
| 不裁剪 DOM | 深跳后内存占用随条数增长 | 裁剪会让「往回看」需要补载机制，复杂度和 bug 面更大 |
| 无游标缓存 | 刷新后第一次深跳要顺序走 | 缓存要处理 cursor 过期回退，先不做 |
| 只读 | 交互要跳知乎 | 写操作涉及 XSRF、审核回执，维护成本高 |
| 单文件脚本 | 1200+ 行 | userscript 单文件最易安装 |

## 8. 测试策略

`tests/zhihu-question-reader.test.js` 用自制的**假 DOM + 假 fetch** 跑 105 条用例（脚本本体在同目录的 `zhihu-question-reader.user.js`），覆盖：

- 游标链推进、跳转、越界夹取、取消
- include 变体降级、信封解包、非回答卡过滤
- 评论分页（不透明 token）、子回复替换预览、评论标识（作者 / 热评 / 置顶 / 时间 / IP 属地）与楼中楼回复对象
- 兜底字段（`is_author_top` / `is_hot`）、缺 reply id 的楼中楼、旧接口降级时标识省略
- 位置存储与 id 校正、滚动锁定、limit 配置

**假 DOM 刻意保留了真实浏览器的坑**：

- `querySelectorAll` 返回 **NodeList**（没有 `find/some/map`）→ 曾经因此漏掉一个真站必崩的 bug
- `isConnected` 按真实语义判断
- 滚动模型用 `scrollTop` 与 `getBoundingClientRect` 模拟

## 9. 失效预案

接口一旦变化，按这个顺序查：

1. `zhihuQuestionReader.probeInclude()` — 换哪个 include 能拿到正文
2. `zhihuQuestionReader.probeComments(<id>)` / `probeChildComments(<id>)` — 字段名与 `is_end` 位置
3. 控制台 `[zhihu-question-reader]` 前缀的日志：`jumpTo` / `scroll to` / `load failed`

## 10. 文档维护约定

**必须同步更新本 SPEC 的改动**（同时提升 `@version` 并写 `CHANGELOG.md`）：

- 接口调用方式：端点、参数、游标 / offset 语义、降级顺序
- 数据结构与解包规则（feed 卡片 → `target`、字段名映射）
- 状态机与交互（跳转、取消、位置存储、滚动锁定）
- 已知取舍、失效预案、验收标准

**不需要改本 SPEC 的改动**：纯内部重构（行为不变）、样式微调、测试补充。

### 命名与代码风格

**命名**（三层，互不派生）

| 对象 | 约定 | 说明 |
|---|---|---|
| DOM id / class | `zqr-` 前缀，如 `zqr-panel`、`zqr-item` | 短前缀，降低与知乎自身样式撞车的概率 |
| `data-*` 属性 | `data-zqr-*`，如 `data-zqr-index` | 与 DOM 前缀保持一致 |
| localStorage | `zhihu-question-reader:<qid>`、`zhihu-question-reader:limits` | 用全称，方便在 DevTools 里辨认 |
| 全局对象 | `window.zhihuQuestionReader` | 唯一的公开 API 入口 |
| 控制台别名 | `window.zqr` | **仅是上述对象的简写**，不是命名前缀，不要派生 `zqrStorage` 之类的标识符 |

**代码风格**

- 单文件 userscript，`(function () { 'use strict'; ... })()` 包裹，零运行时依赖
- 注释用繁体中文；日志用英文 key，统一前缀 `[zhihu-question-reader]`
- 新增状态集中放在 `state` 对象里，不挂隐式全局；例外：跨函数的控制闸门（同步标志与 DOM 引用，
  如 `jumping` / `maskEl` / `jumpCancelled` / `panelGen`）保持模块级 `let`，不视为数据状态
- 新增 DOM 节点必须带 `zqr-` 前缀的 id 或 class
- 不用 `any`（如未来引入 TypeScript），接口字段按「字段名做防御」的既有写法做兼容映射

**约束机制**（不依赖人的自觉）：

1. 仓库根 `AGENTS.md` 写明上述规则，AI 编码助手开工前应读取；
2. `.githooks/pre-commit` 在提交时跑 `tools/check-docs.mjs`：改了脚本但没改同目录 `SPEC.md`、
   或 `@version` 未提升，直接拒绝提交；
3. `npm run verify` 再校验目录契约与版本一致性。

**局限**：这些只是启发式检查，能发现「有没有同步」，判断不了「同步得对不对」；
语义正确性最终仍靠代码审查和 `npm test`。

## 11. 版本与发布

版本真源是每个脚本头部的 `@version`；仓库本身不设版本号（`package.json` 固定 `0.0.0`）。
本项目**不使用 GitHub Release 与版本 tag**：合并到 `main` 即视为发布，安装与自动更新都走 `main` 分支 raw 地址。
完整约定见[仓库根 README](../../README.md#版本与发布)。

## 12. 已知问题

### 12.1 关闭面板后再次打开会空白

- **现象**：打开阅读模式 → `Esc` 关闭 → 再次点击「阅读模式」，面板内没有任何内容（黑屏/空白）。
- **复现**：任意问题页重复「打开 → 关闭 → 打开」即可。
- **临时绕过**（0.1.0）：刷新页面后重新打开。
- **原因**：
  `closePanel()` 销毁了面板 DOM 并把 `ui.body` 置空，但**没有重置内存里的 `state.items` / `state.cursor` / `state.isEnd`**。
  重新打开时 `jumpTo()` 看到 `state.items` 仍有旧数据（或按 id 命中旧条目），直接走「已加载范围内 → 滚动即可」分支；
  而新建的 `ui.body` 里没有任何卡片，`scrollToIndex()` 找不到节点，于是面板保持空白。
- **修复（0.1.1）**：
  1. `closePanel()` 在写入位置之后重置执行期状态（`items` / `base` / `cursor` / `isEnd` / `loading`），
     并清掉 `maskEl`、复位 `jumping` / `jumpCancelled`；
  2. 增加面板代际 `panelGen`：`ensurePanel()` 与 `closePanel()` 各自自增，
     `loadNext()` / `jumpTo()` 在关键节点比对代际，旧面板的异步任务直接放弃；
     `scrollToIndex()` 不比对代际，靠 `ui.body` 存在性挡住销毁后的写入，
     其延时校正回调由旧节点 `isConnected` 兜底，同样不会写到新面板；
  3. `loadNext()` 的 `finally` 只在代际未变时复位 `loading`：关闭时若有在途加载，
     `closePanel()` 已先释放 `loading`，旧请求收尾不得盖掉新面板正持有的锁，
     否则「关闭 → 立即重开」的首屏会被残留 `loading` 拦下而再次空白；
  4. 回归测试：`关闭面板后重新打开不应空白`（打开 → 关闭 → 重开，断言有内容）、
     `关闭时有在途加载：重开应自动重新拉取`（挂起首屏请求 → 关闭 → 重开，断言自动加载）。
- **补齐（0.1.2）**：继续按同一 `panelGen` 口径堵住剩余越代写入——
  1. `jumpTo()` 的收尾写入（`savedIndex` / 滚动位置 / 状态文案）与 `finally` 的收尾
     （隐藏遮罩、复位 `jumping` 锁）只在代际未变时执行，换代后旧任务直接放弃；
  2. `fetchBatch()` 的 include 变体游走在循环顶比对代际：换代后旧任务不得续走变体、
     不得改写 `state.variant`、不得再发请求（否则空 include 会让后续批次只剩摘要，直到刷新才恢复）；
  3. `loadNext()` 的失败收尾（`catch`）在代际已变时静默放弃，不得把「加载失败」写进新面板；
  4. 回归测试：`关闭时有在途跳转：旧收尾不得盖掉新面板遮罩与状态文案`（挂住新旧首屏请求 → 放行旧任务，
     断言新面板遮罩仍在、状态文案未被旧收尾覆写，且第二次 `jumpTo()` 被拒、不污染锁/遮罩/文案）、
     `关闭时在途跳转、重开载满后放行：旧收尾不得改写 savedIndex / 滚动位置`
     （新面板载满 100 条后放行旧任务，断言 `savedIndex` 与 `scrollTop` 保持 0）、
     `关闭时在途跳转：旧任务的变体游走与失败收尾不越代`（旧任务放行后其续走请求一律失败，
     断言不再发新请求、`state.variant` 保持新面板的降级结果、状态文案不被写「加载失败」）。
- **状态**：已修复（0.1.1 主修复；0.1.2 补齐在途跳转收尾、变体游走与失败路径的代际守卫）。
