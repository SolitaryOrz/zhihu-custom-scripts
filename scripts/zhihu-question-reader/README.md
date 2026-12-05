# 知乎简易沉浸式阅读

把知乎问题页的无限滚动，换成**可跳转、可定位、可续读**的沉浸式阅读面板。

问题页刷一次要滚十几分钟才能回到原来的位置——这个脚本用知乎官方的 `/feeds` 游标接口自己渲染一份列表，于是「跳到第 321 条」「刷新后回到原位」都变成一次请求的事。

> 非官方工具，使用知乎未公开文档的接口，可能随知乎改版失效。
> 本项目主要供个人使用、依赖 AI 辅助开发，不保证长期维护；完整免责声明与隐私说明见[仓库根 README](../../README.md#风险与免责声明)。

## 特性

- **真分页加载**：走 `feeds?cursor=…`，每批条数可配（答案默认 100，评论/回复默认 20）
- **任意跳转**：加载过程中有遮罩和进度，可随时取消；已加载的内容不裁剪，往上滚就能回看
- **记住阅读位置**：位置按「条目下标 + 回答 id」双写，排序变动也能落回同一条
- **行内评论**：`comment_v5` 的根评论 + 子回复两层，可翻页；保留作者 / 热评 / 置顶标识、时间、赞数、IP 属地和楼中楼回复对象
- **摘要兜底**：接口没给正文时渲染摘要，卡片上「展开全文」按需拉单条
- **深浅色跟随**：面板配色读取知乎的 `data-theme`
- **背景滚动锁定**：打开面板时冻结页面，关闭时原样还原

## 功能清单

- [x] 沉浸式阅读简化界面 UI
- [x] 保留评论和回复
- [x] 跳转到上次位置
- [x] 定制分页配置
- [x] 评论区作者、热评、置顶标识
- [x] 楼中楼标明回复对象（直接回复根评论时不标）
- [x] 评论时间、赞数、IP 属地（对齐原站信息层级）
- [ ] 可定制 UI（页宽、手动切换明暗主题等）

## 安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/)（Chrome / Edge 已验证；Firefox、Safari 未全面测试）
2. 添加脚本，二选一：
   - **从 URL 安装**（仅在仓库公开时可用）：Tampermonkey 面板 → 实用工具 → 从 URL 安装，填入
     `https://raw.githubusercontent.com/SolitaryOrz/zhihu-custom-scripts/main/scripts/zhihu-question-reader/zhihu-question-reader.user.js`
   - **手动粘贴**：面板 → 添加新脚本 → 把本目录下的 `zhihu-question-reader.user.js` 全文粘贴进去 → 保存
3. 打开任意知乎问题页（`https://www.zhihu.com/question/数字`），右下角出现 **「阅读模式」** 按钮

## 使用

| 操作 | 说明 |
|---|---|
| 点右下角「阅读模式」 | 打开面板；有存档时显示「继续第 N 条」 |
| 顶部 `答案 / 评论 / 回复` | 三个 limit，下一次请求生效，本地记忆 |
| 面板内滚动 | 到底自动加载下一批 |
| 卡片上的「评论 N」 | 展开评论，可继续「加载更多评论」 |
| 「查看全部 N 条回复」 | 拉取该评论的全部回复（分页） |
| 「展开全文」 | 摘要模式下按需拉取该回答正文 |
| `Esc` | 关闭面板 |
| 地址栏 `#reader=321` | 打开面板并跳到第 321 条（优先于存档位置） |

控制台 API：

```js
zhihuQuestionReader.version            // 当前版本
zhihuQuestionReader.state              // { total, base, loaded, isEnd, savedIndex, ... }
zhihuQuestionReader.jumpTo(321)        // 跳到第 321 条
zhihuQuestionReader.cancelJump()       // 取消正在进行的跳转
zhihuQuestionReader.probeInclude()     // 体检：哪个 include 能拿到正文
zhihuQuestionReader.probeComments(<回答id>)       // 体检：根评论字段
zhihuQuestionReader.probeChildComments(<评论id>)  // 体检：子回复字段

// zqr 只是 zhihuQuestionReader 的简写（仅指这个全局对象，不是通用前缀）
zqr.version
```

## 数据来源

| 用途 | 端点 |
|---|---|
| 回答列表 | `/api/v4/questions/{qid}/feeds?cursor=…&limit=…` |
| 根评论 | `/api/v4/comment_v5/answers/{aid}/root_comment?offset=…` |
| 子回复 | `/api/v4/comment_v5/comment/{cid}/child_comment?offset=…` |
| 展开全文 | `/api/v4/answers/{aid}?include=content` |

所有请求都在你自己的浏览器里以当前登录态发出（`credentials: include`），脚本不经过任何第三方服务器。

## 已知限制

- **深跳是要花时间的**：游标只能顺序走，跳到第 5000 条约需 50 次请求；跳转过程有遮罩，可取消
- **不提供写操作**：点赞、发评论、关注都没有，需要互动时点「在知乎打开 →」
- **视频退化为链接**；公式、图片正常
- **接口随时可能变**：字段名或鉴权策略变化时需要跟着改
- **评论区标识依赖接口字段**：作者 / 热评 / 置顶、时间、赞数、IP 属地与回复对象都取自 `comment_v5`；字段缺失（或退回旧接口）时对应标识直接省略，不影响正文与分页
- 首次打开（无存档）总是从第 1 条开始
- **浏览器**：在 Chrome / Edge 的 Tampermonkey 上验证过；Firefox、Safari 理论可用但未全面测试

## 反馈

在仓库 Issue 里反馈时，请附上以下信息：

1. **版本**：控制台执行 `zhihuQuestionReader.version`
2. **页面**：问题 id（`https://www.zhihu.com/question/<id>` 里的数字）
3. **日志**：控制台里以 `[zhihu-question-reader]` 开头的行（含报错栈）
4. **截图**：能看到现象的那一屏

如果症状是「大面积空白 / 正文拿不到 / 评论加载失败」，多半是知乎接口改了，先跑这三个体检命令，把输出一起贴上，能省掉很多来回：

```js
zhihuQuestionReader.probeInclude()
zhihuQuestionReader.probeComments(<任意回答 id>)
zhihuQuestionReader.probeChildComments(<任意评论 id>)
```

## 相关文档

- [SPEC.md](SPEC.md) — 设计说明、接口约束、状态机与取舍（改代码前看这个）
- [CHANGELOG.md](CHANGELOG.md) — 本脚本的版本历史
- [仓库根 README](../../README.md) — 安装总览、风险声明、版本与发布约定、开发环境

## License

[MIT](../../LICENSE)
