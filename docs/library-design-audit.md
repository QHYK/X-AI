# Library 模块设计前代码核验（Task 02A）

审查日期：2026-11-27（Asia/Shanghai）。本报告只提供事实、最小设计建议和待确认事项，不代表 Library 已实现。

## 1. 范围、依据与结论

### 1.1 核验边界

- **[代码事实]**：本地两仓实际文件；Xfield HEAD `3f7ace7`，X-AI-field HEAD `0a52dc4`。X-AI-field 审查开始时工作区干净；Xfield 已有两份未跟踪审查报告，本轮没有改动它们。
- **[既有生产证据]**：引用 Xfield [production-audit.md](../../Xfield/docs/production-audit.md)，特别是 §4 DDL/日期、§5 快照和 §6 图片；本轮没有重新连接服务器或数据库，不把 11 月 26 日采样表述为 27 日重新验证。
- **[设计建议]**：以下未来文件、函数、配置、CSS 变量及 API 是建议，不是已存在实现。
- **[待确认]**：目标 Supabase、比较规则及契约决策，均不猜测为已配置。

已阅读 X-AI-field [AGENTS.md](../AGENTS.md)、[文档索引](00-index.md)，并针对性读取 [Architecture §7–8](04-technical-spec/architecture.md#7-api-与数据发布边界)、[Admin & API](04-technical-spec/admin-api.md)、[Data Model 导航](05-data-model/README.md)、[Operations](09-operations.md) 的连接/Migration/认证相关段落。Xfield 未发现 AGENTS.md，沿用其已有两份审查作为背景。未安装依赖、运行导入/生成工具、Migration、构建或真实业务测试。

### 1.2 关键结论

1. 旧编辑器是**原生 contentEditable + Selection/Range**，没有富文本库；summary 是纯文本，why_recommend 是 HTML 字符串。Markdown、链接、语义标题、列表不是现有编辑功能。
2. Library 应保留独立内容实体及旧数字 ID，不复用 Discovery Candidate。Icon 目前不在 DB/API 中，是标题覆盖 + 类型映射的静态配置；新增 icon_path 是真正的数据契约扩展。
3. 可在 `src/db/index.ts` 中增加独立 Library lazy pool/getter，不改变既有 AI getter 和 CLI；Library Schema/config/out/journal 均隔离。**禁止缺少 Library URL 时回退到 AI DATABASE_URL。**
4. Admin Layout 不是认证入口，Sidebar 也不是；新 `/library/:path*` 必须加入 Proxy matcher，并在每个 Admin API 内调用 `adminApiError`。
5. 公共 Header CSS 可以原值迁入 admin-layout.module.css；Review 的日期控件、业务卡片保留原模块。第一版只提取已复用的变量/样式，不重构整个 Admin。
6. PostgreSQL 数组不会自动保留子表复合主键、元素 NOT NULL 或原 MySQL collation 的唯一性语义。这是设计验收条件，不能只声明 text[] 就算保留约束。

## 2. 旧 Manage 编辑器：实现与复用方案

### 2.1 文件及依赖

| 对象 | 已核验事实 / 证据 |
|---|---|
| 应用依赖 | [Xfield Manage package](../../Xfield/apps/manage/package.json)：React、Next、mysql2、lucide-react；没有 TipTap/Slate/Quill/ProseMirror、Markdown 编辑器或 sanitizer 库 |
| 表单与编辑器 | [content-manager.tsx:172](../../Xfield/apps/manage/app/components/content-manager.tsx#L172) 是整页；RichTextEditor 从 :492 开始，PaletteGroup :843，sanitizeEditorHtml :889，kebabCase :942；不是独立可导入组件 |
| 色板/图标 | 同文件 :132/:145 是文字/背景色板；:158 是自带 QuoteIcon SVG；Bold/Type/Palette/Highlighter 来自 lucide-react |
| 样式 | [Manage globals.css:282](../../Xfield/apps/manage/app/globals.css#L282) 起的 `.rich-editor*`，包含 toolbar、palette、surface、blockquote；依赖表单全局风格，不能整个 globals.css 搬进目标 Admin |
| 对应读者渲染 | [ContentCard:66](../../Xfield/apps/web/components/content-card.tsx#L66)、[详情:58](../../Xfield/apps/web/app/library/[id]/page.tsx#L58)、[RichTextBlock:233](../../Xfield/apps/web/app/library/[id]/page.tsx#L233)、[详情正文 CSS:900](../../Xfield/apps/web/app/globals.css#L900) |
| 目标仓依赖差异 | [X-AI package](../package.json) 已有 React/Next/jsdom/zod/pg/Drizzle，**没有 lucide-react**；不能复制 import 后宣称无需依赖调整就能编译 |

### 2.2 功能逐项核验

| 能力 | 实际实现 / 限制 |
|---|---|
| 加粗 | 选区包裹 strong；同一格式元素可解包；Ctrl/Cmd+B。没有依赖 execCommand |
| 字号 | span 的 inline font-size，按钮 16/18/22px；快捷键 +/− 在 10–48px 内增减；不是 h1/h2 标题 |
| 文字颜色 / 高亮 | span inline color/background-color；10 个文字色，背景为透明默认 + 9 个色；透明移除相应 style |
| 引用 | blockquote，inline border-left/margin/padding-left/color；自带 QuoteIcon |
| 选区 | useRef 保存 Range；工具按钮 onMouseDown preventDefault 保留选区，点击后恢复 Selection；只作用于编辑区域 |
| 输入与序列化 | onInput/onBlur 读取 innerHTML → sanitizeEditorHtml → onChange(string)；外部 value 通过 useEffect 写 innerHTML，编辑器持焦点时不覆盖 |
| 粘贴 | 拦截 paste，仅插入 text/plain；不会保留外部 HTML/Markdown 格式 |
| 撤销 | 自定义最多 3 条 HTML 历史，用于其格式化/插入操作；Ctrl/Cmd+Z 命中自定义历史才拦截。不是完整文档历史、Redo 或成熟编辑器模型 |
| Markdown | **没有解析/转换/预览**；输入 `**bold**`、`# heading` 只是文字 |
| 链接 | 没有插入链接 UI，a 不在白名单；现有值经编辑清洗会去掉 a 标签/属性，留下内容文字 |
| 标题 / 列表 | 没有 h1–h6、ul/ol/li 工具，标签也不在白名单；原生输入产生 p/div/br 换行，不等价于语义列表 |
| 其他格式 | sanitizer 保留 em/i/u 等历史标签，但没有对应按钮；不支持图片、表格、代码块工具或附件 |

关键位置：[RichTextEditor:492](../../Xfield/apps/manage/app/components/content-manager.tsx#L492)、[emitChange/history:684](../../Xfield/apps/manage/app/components/content-manager.tsx#L684)、[工具栏:759](../../Xfield/apps/manage/app/components/content-manager.tsx#L759)、[粘贴:833](../../Xfield/apps/manage/app/components/content-manager.tsx#L833)。

### 2.3 summary / why_recommend 的保存与显示

**[代码事实]** [表单:379](../../Xfield/apps/manage/app/components/content-manager.tsx#L379) 使用 textarea 编辑 summary；why_recommend 才使用 RichTextEditor。submit 在 [同文件:222](../../Xfield/apps/manage/app/components/content-manager.tsx#L222) 把 draft JSON.stringify 后 POST/PUT，字段没有格式版本或 Markdown 标志。

- summary：JSON string → MySQL TEXT；空白经 [normalizeInput:101](../../Xfield/apps/manage/lib/db.ts#L101) trim 成 null。读者卡片和详情按 React 文本节点显示，HTML 会被转义，**不按 Markdown/HTML 渲染**。DDL 又要求 summary NOT NULL，因此“旧表单可清空”不等于 DB 允许保存 null。
- why_recommend：HTML string → 同样的 TEXT；服务端只 trim，**没有 HTML sanitizer**。[content-store:136](../../Xfield/apps/manage/lib/content-store.ts#L136) 原样传入参数化 SQL。空白也可能转 null，与生产 NOT NULL 冲突。
- 读者详情使用 sanitizeRichHtml 后 dangerouslySetInnerHTML；`.detail-long-text` 有 white-space:pre-wrap，保留普通换行。迁移不能把 HTML 当 Markdown 再渲染，也不能把 `<br>` 一律转成转义文本。

示意（不是新增 API）：

```json
{
  "summary": "一句话总结\n第二行文字",
  "why_recommend": "<p>推荐理由 <strong>重点</strong><span style=\"color: #448361\">绿色文字</span></p>"
}
```

### 2.4 安全过滤：已有保护与缺口

两端的标签集合大体一致：b、blockquote、br、div、em、i、p、span、strong、u。保留样式属性只有 background-color、border-left、color、font-size、margin、padding-left。

| 边界 | 现状 |
|---|---|
| 旧编辑器输出 | template DOM 遍历；不允许的元素解包；移除所有非 style 属性；按属性名过滤 style，**未同样校验属性值** |
| 旧编辑器载入 | `editor.innerHTML = value` 在输入 sanitizer 之前执行；没有先净化外部 value。仅在 emitChange 时净化，不能当作初始值、拖入内容或任意 API 输入的安全保证 |
| Manage API | 无 HTML 清洗，旧调用方也没有认证；本轮不重做生产风险核验 |
| 读者详情 | 自定义字符串标签过滤；非标签文本 escapeHtml；style 名称白名单 + 值字符正则 `^[#(),.%\w\s-]+$`；其他属性不输出 |
| 编辑/渲染一致性 | 不是同一个函数，也不是同一强度。字符串 escape 还需检查 `&amp;` 等实体往返，不能将复制现有实现等同于已完成安全评审 |

证据：[Editor sanitizer:889](../../Xfield/apps/manage/app/components/content-manager.tsx#L889)、[读者 sanitizer:250](../../Xfield/apps/web/app/library/[id]/page.tsx#L250)、[style 值:299](../../Xfield/apps/web/app/library/[id]/page.tsx#L299)。这里只指出代码边界，未构造或执行攻击载荷，不声称已经证明可利用 XSS。

### 2.5 最小复用方案（建议）

1. 目标新增 `src/app/(admin)/components/rich-text-editor.tsx` 及 CSS Module，迁出 RichTextEditor、PaletteGroup、QuoteIcon、色板、选区/history helpers；不携带 ContentManager、Draft、数据库、score、请求和保存状态。接口仍以 `value: string`、`onChange(html: string)` 为核心，将硬编码“推荐理由”的 aria-label/placeholder 参数化即可。
2. `'use client'` 保持在编辑器组件；页面、Schema、Admin Layout 不改成 Client。CSS Module 只包含 `.rich-editor*`，blockquote/placeholder/按钮不要依赖旧全局选择器；正文 min/max-height、overflow、换行先保留。少量工具图标可用现有 QuoteIcon 模式的 inline SVG 或文字按钮，避免为几个图标给目标新增 lucide/UI 框架；不新建图标系统。
3. HTML 格式保持；不把 summary 改成富文本，不给 Review 的 Markdown textarea 偷换编辑器。目标 [IntroductionEditor:130](<../src/app/(admin)/review/in-depth/introduction-editor.tsx#L130>) 明确是 Markdown，格式不同，**不属于首轮复用消费者**。
4. 最小必要安全工作：载入前净化、输出净化、Admin API 写入边界校验，并统一允许标签/样式政策。可复用目标已有 jsdom 做服务端 DOM 解析；客户端继续 browser DOM，服务端依赖不得进入 client bundle。两个环境需共享小的格式政策/转换契约，不复制成两套独立“安全标准”。具体净化实现须以现有样本和安全用例验证，不能未经验证直接将读者端正则搬成通用 sanitizer；无需新增编辑器或第三方依赖。
5. 两仓独立，不跨仓 import 源文件、不创建共享 npm 包；新组件先服务新 Library，旧 Manage 保持运行到退役窗口。若日后决定把相同组件反向移回旧仓，另行小改，不在本轮或首个 Library 页面中扩大范围。

必要验收：普通文本/换行、strong/字号/引用/前景和背景色、selection/焦点、换记录、保存回读、3 步撤销、纯文本粘贴、实体与引号的稳定往返、移除事件/不可信标签/非法 style，且净化前后页面不执行内容。未经确认不批量清洗历史数据库内容；迁移时记录格式差异并人工核对。

## 3. Library 字段、Score、资源和 Icon

### 3.1 字段契约与实际消费

DDL 来源为既有 [生产报告 §4.2](../../Xfield/docs/production-audit.md#42-完整-ddl)；本轮核对 [旧 SQL 投影:26](../../Xfield/apps/api/src/server.js#L26)、[Web ContentItem:14](../../Xfield/apps/web/lib/api.ts#L14)、[Manage ContentInput:19](../../Xfield/apps/manage/lib/db.ts#L19) 和组件。**数据库约束、TypeScript 可空类型、UI 选项不是同一回事。**

| 字段 | 已有 DB 约束 / 格式 | 实际消费及建议保留 |
|---|---|---|
| id | INT PK AUTO_INCREMENT | number；Home 精选/详情 URL 依赖旧 ID；目标用 integer identity，导入旧值后对齐 sequence，不能自动转 UUID |
| title | varchar(500) NOT NULL | 标题、搜索、封面/Icon 匹配；保留完整字符串，不由迁移重命名 |
| type / platform | varchar(50)/varchar(100) NOT NULL | 分类/平台标签及筛选；**无 DB enum/CHECK**，不要把旧 UI 的不完整下拉框当作数据全集 |
| author | varchar(200)，nullable，默认空字符串 | 作者展示/链接搜索；NULL 与空串已有并存，不机械统一 |
| link | nullable TEXT | 原文按钮/配对；允许空，无唯一约束；不强制每条有 URL，不默认拿 homepage 补值 |
| homepage | nullable varchar(500)，默认空字符串 | 详情链接；旧 Public API 把空串转 null，Manage 保留空串；原值与输出兼容规则分别定义 |
| summary / why_recommend | TEXT NOT NULL | 前者纯文本，后者受限 HTML；没有 format 字段，不能共用 Markdown renderer |
| time_cost | nullable varchar(50)，默认空字符串 | 列表耗时/详情，空时详情显示“～ 可长可短 ～”；不是可直接排序的数值 duration |
| classic | tinyint(1) NOT NULL DEFAULT 0 | API 转 boolean；目标 boolean DEFAULT false；不等同 Home 精选配置 |
| score / score_labels | JSON NOT NULL，无五维/范围 CHECK | 目标 JSONB、保持对象键和标签；NOT NULL 不意味着每个嵌套 key 都有值 |
| added_at | DATE NOT NULL，无默认值 | date-only string；排序 added_at DESC,id DESC；详情日期行当前被注释；必须修正映射，不能重复 UTC 切日错误 |
| tags / languages / audiences | 三张子表聚合，非主表列 | Public API/组件已用 string[]；迁数组不应暴露新的 target_audience 字段名 |
| cover | 旧 SQL 没返回；Web 注入 | 类型里必有 `string \| null`；保留响应字段名 cover 最省前端改动 |
| icon / cover_path / icon_path | 当前 DB/API 均没有 | 后两者是新存储属性；icon 是建议新增的公开 URL 字段，不冒充已有实现 |

旧 UI type 只有书籍/文章/网站/视频，platform 只有 BiliBili/Book/TED/Website/Wechat（[表单:64](../../Xfield/apps/manage/app/components/content-manager.tsx#L64)）；历史生产还有播客/纪录片、YouTube/Blog/Podcast。新 Admin 必须保留/显示已有值，不能因下拉框无选项而误改数据。没有提出用 Discovery 的七类 category 替代这里的 type 或新增分类功能。

### 3.2 五维评分结构

公共键固定为 difficulty、originality、depth、production_cost、expertise_required，score 为数值对象，score_labels 为同键文字对象。Web 类型是 Partial<Record<Key,number/string>>；Manage 还允许嵌套 null；生产报告的 54 条均完整且在 1–5，但这只是样本状态，**不是已有数据库范围约束**。

```json
{
  "score": {
    "difficulty": 1,
    "originality": 3,
    "depth": 3,
    "production_cost": 2,
    "expertise_required": 2
  },
  "score_labels": {
    "difficulty": "入门",
    "originality": "较为原创",
    "depth": "中等",
    "production_cost": "低成本",
    "expertise_required": "初级"
  }
}
```

这是 [EMPTY_DRAFT:101](../../Xfield/apps/manage/app/components/content-manager.tsx#L101) 的实际默认结构。UI 的一次下拉选择会同时更新数值和标签（:440），不是后端统一通过数值计算 label。旧 difficulty 只有 1–4 选项，其他维度也有不同起点；不能不经确认改成全部 1–5 后重算历史标签。

[numberOrNull:145](../../Xfield/apps/manage/lib/db.ts#L145) 的 Number(null) 会变 0；这不是需要兼容的业务语义。新 validator 应显式区分缺字段/null/数字，保留历史对象，**评分清空是否允许、五键是否全部必填、是否新增 DB CHECK 作为更强约束，均需确认**。不要因 JSONB NOT NULL 就擅自将嵌套缺值填 0。

### 3.3 Icon 的真实来源与 fallback

**[代码事实]** [covers.ts:248](../../Xfield/apps/web/lib/covers.ts#L248) 有 UI 属性图标 NOTION_PROPERTY_ICONS；:270 有 **24 条** PAGE_ICON_TITLE_MAP；:308 和 :322 分别是按标题、按 type 查找；:342 合成为 iconForContent。

```text
当前作品 Icon：标题最长前缀映射 → 类型映射 → globe_blue.svg
当前作品封面：上游可选 cover ?? 标题封面映射 ?? null
列表无封面：用作品 Icon 作占位，同时标题旁仍显示作品 Icon
详情无封面：DETAIL_HEADER_COVER；页头另显示作品 Icon
```

- Icon 路径当前是 `/icons/notion/<file>.svg`，不是数据库属性或网络 favicon；type 默认对应视频/书籍/纪录片/网站/文章/播客六种，未知为 globe。
- 作者、评分、标签等属性行的小图标属于 UI 配置，不是每条内容的 icon_path；无须逐条入库。
- [ContentCard:15](../../Xfield/apps/web/components/content-card.tsx#L15) 与 [详情:49](../../Xfield/apps/web/app/library/[id]/page.tsx#L49) 都直接调用 iconForContent；**API 即使增加 icon，当前 UI 也不会自动使用**，必须有小范围消费者改动。
- 旧 Library 卡片有 cover 就 img，否则 Icon，**没有封面 onError 后退到 Icon 的逻辑**。它不复用 Daily Brief 的 Source Logo Fallback，不能把那个行为写成 Library 现状。
- 默认详情 `/home/detail-cover.webp` 的缺失见既有生产报告 §6.4，不在本轮修图。标题“冰冻地球”与配置“冰冻星球”的问题也影响 Icon；不自动纠正。

### 3.4 新资源字段的最小契约（建议）

存储 `cover_path`、`icon_path` 为 nullable text，只保存约定的资源路径，如 `/covers/example.webp`、`/icons/notion/book_blue.svg`；业务 API 根据服务端 `LIBRARY_ASSET_BASE_URL`（建议名，尚不存在）拼出绝对 HTTPS URL。约定 base 为 CDN origin，路径为根相对资源路径，避免混用 origin+子前缀；Unicode 文件名按 URL 规则处理，不丢目录层级。

- Public 输出保持 `cover: string|null`，增量增加 `icon: string|null`。Admin 可返回 path 与计算后的 URL 用于维护/预览；不要要求浏览器知道数据库凭证或自行拼 CDN 域名。
- 校验 path 不允许任意协议/协议相对 URL、越出静态根的路径；相对空值保持 null。未配置资源 base 是 Library 配置错误，不能拼出 `undefined/...` 或本机 loopback URL。
- 过渡阶段：Web cover 沿用现有上游优先分支；Icon 改为 `item.icon ?? iconForContent(...)`。保留旧标题映射用于过渡，迁移完成后再另行去除。`cover:null` 仍会触发旧本地 fallback；若要表达“明确无封面且禁止 fallback”，需另定语义，不能假设 null 已表达该意思。
- 将已核准的作品 Icon 映射成每条 icon_path，才能避免以后改标题导致图标变化；把需用的 Icon SVG 发布到相应资源目录后才能返回 CDN URL。不要把所有属性 UI 图标、Source Logo 都随业务迁走。
- CDN 证书/资源目录就绪、51 条已验证封面映射、生产 ID 与文件名旧 ID 的区别继续引用生产报告；本轮未实施上传或 ID 回填。

### 3.5 数组如何保留关系约束（建议 + 必须确认的差异）

| 旧约束 / 语义 | 数组方案中的对应要求 |
|---|---|
| (content_id,value) 复合主键 | **单条内容数组内**不得有重复；不能给整个 tags 列加 UNIQUE，那会错误限制不同内容使用相同数组 |
| value NOT NULL | 数组自身 NOT NULL 仍可能含 NULL 元素，必须额外数据库校验 |
| varchar 长度 | 可用 varchar(50)[] / varchar(10)[] / varchar(200)[]，或 text[] + 元素长度 CHECK；保持原长限制 |
| 没有关联行 = 空集合 | tags/languages/audiences NOT NULL DEFAULT '{}'；公开 JSON 始终 []，不是 null、逗号字符串或 PG 花括号文本 |
| 外键到 contents / NO ACTION | 元素与 owner 已在同一行，owner 不存在时无法留孤立关系；删除内容同时删数组。无需伪造指向独立词典的 FK，也不重建三张关系表 |
| MySQL utf8mb4_unicode_ci 唯一比较 | 不能用 JS Set 或默认 PG DISTINCT 冒充原来的大小写/重音/尾空格比较；需先确定并验证目标比较规则 |
| 原 DB 允许空字符串值 | 不应静默新增“禁止空字符串”的 DB 约束；旧 UI 会 trim/filter，是另一层行为；是否强化需确认 |
| 查询索引 | 保留内容 type/platform/classic/added_at 普通索引；旧 tag/language 关系索引不机械照搬。小列表先不预建三套 GIN，确认查询需要后再加 |

最小数据库保护：在 **Library 独立 Migration** 中定义一个小的 SQL 纯校验函数，由三列 CHECK 调用，验证扁平一维数组、元素非 NULL、元素长度及按选定等价规则不重复；允许空数组。应用端用同样规则校验并反馈错误，数据库仍是最后保障。不是在写入前 SELECT 检查，也不能仅靠 Drizzle TS 类型。

**待确认阻断点**：Supabase 目标版本/ICU 能力与原 unicode_ci 的对应程度，尤其大小写、重音与尾空格。可评估可用 ICU collation 后在函数比较中使用，但没有连接目标库，不能承诺它与 MySQL 全集完全等价；任何收紧/放宽都应明确批准并用样例回归。当前既有数据无重复只证明可迁样本，不证明未来约束已被保留。

Public 输出继续对 tags/languages 去重排序、audiences 保持既有集合/展示顺序；旧 [normalize:83](../../Xfield/apps/api/src/server.js#L83) 对前两者使用 JS Set + sort，audiences 没 sort。数据库唯一性与 API 排序政策应分开实现，不能把 JS 顺序等价于 SQL collation。

## 4. 独立数据库连接与 Migration 方案

### 4.1 已有基础设施

| 位置 | 代码事实 |
|---|---|
| [src/db/index.ts:11](../src/db/index.ts#L11) | 单个模块级 pool，调用 getDatabasePool 时读取 DATABASE_URL；缺值才 throw，不是 import 时连接；getDatabase() 包装 drizzle(pool,{schema}) |
| [pool-options.ts](../src/db/pool-options.ts) | web/worker/cli/submission 的 max 分别 5/10/10/1；连接超时 5s，idle 10s；这是单进程预算 |
| [schema.ts](../src/db/schema.ts) | AI 所有数据域在同一 schema 文件；含 Drizzle JSONB/array 类型；没有 Library 模型或资源字段 |
| [drizzle.config.ts:4](../drizzle.config.ts#L4) | dotenv .env 后 .env.local override:true；schema=src/db/schema.ts，out=drizzle，URL=DATABASE_URL；没有另设 migrations 元数据表配置 |
| [package.json](../package.json) | db:generate/check/migrate 直接调用 Drizzle Kit，现有无 Library 命令 |
| [drizzle/meta/_journal.json](../drizzle/meta/_journal.json) | 独立 SQL 文件顺序目前 0000–0031；快照 JSON 仅到 0008，之后有手写 Migration；journal 不证明远程已执行 |
| [pipeline-env.ts:12](../src/lib/pipeline-env.ts#L12) | CLI 环境优先级 shell > .env.local > .env；与当前 Drizzle config 的 override:true **并不完全相同** |
| [run-discovery-worker.ts:7](../scripts/run-discovery-worker.ts#L7) | Worker/若干 CLI 自行 new Pool，读 DATABASE_URL/DATABASE_SSL，不全部经过 src/db/index.ts |
| [部署脚本](../scripts/deploy/server.sh) | 既有 AI DB 用于 Discovery idle 检查；未发现自动执行 db:migrate。不会因为新增 Library schema 就自动完成上线 Migration |

Next Web 使用其框架环境加载，db/index.ts 本身不 load dotenv；不应在连接模块 import 时遍历/改写 process.env。现有 DATABASE_SSL=true 分支不校验证书，属于已知实现，不等于建议对新 Supabase 继续复制这一弱校验政策。

### 4.2 最小新增边界

建议未来文件：

```text
src/db/index.ts                     # 保留 AI 段，新增独立 Library lazy pool/getters
src/db/schema.ts                    # 原 AI schema，保持不变
src/db/library-schema.ts            # Library 独立模型，不 re-export 到 AI schema
drizzle.config.ts                  # 原 AI 配置，保持不变
drizzle/                           # 原 AI SQL / meta，保持不变
drizzle.library.config.ts           # 只读取 Library schema/URL
drizzle-library/                    # Library SQL、meta/_journal、snapshots，独立编号
src/lib/library-contents.ts         # 最小查询/保存与公开 DTO 映射
src/lib/library-contracts.ts        # Input/Score/数组等边界校验
```

`src/db/index.ts` 增加 `libraryPool`、`getLibraryDatabasePool()`、按需的 `getLibraryDatabase()` / 类型；原 getDatabasePool/getDatabase/Database 名称及行为不变。无需通用多租户 registry、数据库 selector 参数、跨库事务或新 Repository 层。

建议配置名称（未新增）：`LIBRARY_DATABASE_URL`、必要时 `LIBRARY_DATABASE_SSL`；与 AI DATABASE_URL/DATABASE_SSL 完全独立。通过现有环境文件维护，但不要全局启动校验要求 Library URL 必填。连接目标为**独立 Supabase project**，不是同一项目换 schema；本轮未检查或创建目标项目。

连接失败隔离要求：

1. 不在模块顶层 new Pool/connect/query，不在共享 Layout/Sidebar/AI healthcheck 主动初始化 Library；缺失 Library URL 只在 Library 请求时得到明确错误。
2. Library 建独立池、局部连接/查询超时和 idle error 处理；不关闭、重配或消耗 AI pool，不回退至 AI URL、fixtures 或空列表。HTTP 返回 Library 503，Library 页面保留可辨识错误/重试状态。
3. AI Worker/CLI 不 import Library 业务，不新增 Library DB 启动探测；Library API 也不读取 AI 表。现有登录文件会话不需要业务 DB，因此可继续复用。
4. 共用 Node/Next 进程仍有 CPU/内存共享，不承诺绝对故障隔离；这里保障的是 Library 配置缺失/连接失败不触发 AI 连接重建或业务调用失败。不要为了此目标引入新服务。
5. PoolOptions 可复用 web 配置，但两个数据库各自有预算，不能认为 max=5 是全进程两池总上限。目标 Supabase 额度/运行实例数需另核实。

### 4.3 两套 Migration 的隔离

| 项目 | 现有 AI | 建议 Library |
|---|---|---|
| Schema | src/db/schema.ts | src/db/library-schema.ts |
| config | drizzle.config.ts | drizzle.library.config.ts |
| SQL/meta/snapshot | drizzle/ | drizzle-library/ |
| 连接 | DATABASE_URL | LIBRARY_DATABASE_URL；绝不默认 AI URL |
| 命令 | db:generate/check/migrate | db:library:generate/check/migrate，显式 `--config=drizzle.library.config.ts` |
| 迁移历史 | 原项目数据库的 Drizzle history | 独立 Library 数据库内自己的 history；相同默认元数据表名不代表跨库共用 |

这些 Library 命令**尚不存在、未运行**。新配置只包含 Library 表；原 config 不改成 glob `src/db/*.ts`，否则可能把 Library 带进 AI Migration。不要把 Library SQL 加到现有 0032，也不要借本任务重生成主库旧 snapshots 或改写历史 SQL。

Library config 可沿用已验证的 shell 优先环境加载语义；无需顺便修改旧主配置。运行 Library Migration 时先核对目标 project/endpoint，不仅凭字符串不等就断言不同数据库；Supabase 运行期 pooler 与 Migration 直连/支持 DDL 的连接方式需确认。如确需分端点，届时引入独立 `LIBRARY_MIGRATION_DATABASE_URL`，同样不得 fallback 到 AI。第一版不为未确认需求强制新增更多 env。

运行 pg/Drizzle 的服务端角色与 Supabase Data API/anon 权限是两条边界：应用 Session 不自动保护 Supabase PostgREST。实施时确认 Library 表不被 anon/authenticated 角色绕过应用直接读写（限制 schema 暴露或设置相应 RLS/权限），不引入 Supabase Auth 用户系统、不将服务端密钥给浏览器。本轮未访问目标控制台，未承诺其默认权限已安全。

## 5. Admin 公共 CSS：最小提取方案

### 5.1 现状与复用边界

| 文件 | 已核验事实 |
|---|---|
| [Admin Layout:6](<../src/app/(admin)/layout.tsx#L6>) | 只负责 Sidebar/content 容器；没有 DB 调用和认证。`.content` 已设置 width:100%、min-width:0、max-width:1720px 和 margin-inline:auto |
| [admin-layout.module.css:1](<../src/app/(admin)/admin-layout.module.css#L1>) | layout 背景 #f4f6f5、文字 #17201c；232px Sidebar、800px 移动断点；**没有公共内容区 Header 样式** |
| [review.module.css:1](<../src/app/(admin)/review/review.module.css#L1>) | page padding30px；header margin16px auto、gap24px、align-items:flex-end；h1 clamp(2rem,4vw,3.4rem)/line-height1；说明/eyebrow、日期和控件混在同模块 |
| [ReviewHeader](<../src/app/(admin)/review/review-header.tsx>) | 共用 Review 标题/说明，硬编码 Human Review eyebrow；每日页面有 dateForm，In-depth showDateControl=false；不是语义通用的 Library Header |
| [Sidebar](<../src/app/(admin)/admin-sidebar.tsx>)、[导航配置](../src/app/admin-navigation.ts) | 导航配置唯一源在 admin-navigation.ts；Sidebar 已有移动导航、active、logout、skip link，保持复用 |
| [globals.css](../src/app/globals.css) | root Arial/Helvetica Neue/sans-serif，h1/p 有全站样式；p 默认 line-height1.65；root color-scheme:light，**没有现成 Admin tokens 或夜间主题** |
| [In-depth CSS](<../src/app/(admin)/review/in-depth/in-depth.module.css>) | 另有筛选/列表/编辑样式；首轮不搬所有业务规则 |

ReviewHeader 用于 Events、Consolidation、Long-form、In-depth、Ignored、Models 六个页面。其他后台如 Memory/Dashboard 也有独立 header，但本轮不把所有页面迁成一个新系统。

### 5.2 admin-tokens.css（建议分组，不是当前文件）

放 `src/app/(admin)/admin-tokens.css`，仅由 Admin Layout 导入；用容器 `[data-admin]` 作用域（将来给 Layout 外层加该标记），避免改变登录/公开首页或读者主题。初始值一律来自已存在规则；相近色先保留不同语义，不为了减 token 数合并色值。可用如下小集合开始：

```css
[data-admin] {
  /* Surfaces: 页面、卡片、轻量控件背景 */
  --admin-bg-page: #f4f6f5;
  --admin-bg-surface: #fff;
  --admin-bg-subtle: #f2f5f3;
  --admin-bg-active: #e6f0e9;

  /* Text: 正文、标题说明、控件、Sidebar 注释 */
  --admin-text-primary: #17201c;
  --admin-text-body: #34443c;
  --admin-text-muted: #607068;
  --admin-text-label: #5e6d65;
  --admin-text-control: #24322b;
  --admin-text-hint: #7b8981;
  --admin-text-on-accent: #fff;

  /* Borders, actions, states: 不合并原本不同的绿/边框 */
  --admin-border: #dce2df;
  --admin-border-subtle: #e7ebe9;
  --admin-border-control: #c5cfca;
  --admin-accent: #315a45;
  --admin-brand: #234a36;
  --admin-success: #356047;
  --admin-danger: #aa3f38;

  /* Typography: 保留 rem、clamp 和已有不等距字重 */
  --admin-title-size: clamp(2rem, 4vw, 3.4rem);
  --admin-description-size: 0.92rem;
  --admin-eyebrow-size: 0.72rem;
  --admin-label-size: 0.76rem;
  --admin-button-size: 0.78rem;
  --admin-weight-label: 700;
  --admin-weight-action: 750;
  --admin-weight-emphasis: 800;
  --admin-leading-title: 1;
  --admin-leading-body: 1.65;

  /* Spacing / geometry: 只提取实际共用项 */
  --admin-page-padding: 30px;
  --admin-header-gap: 24px;
  --admin-control-gap: 9px;
  --admin-space-section: 16px;
  --admin-control-height: 34px;
  --admin-radius-control: 8px;
  --admin-radius-bar: 10px;
  --admin-radius-card: 13px;
}
```

各值来源：[Review CSS:8](<../src/app/(admin)/review/review.module.css#L8>)、[:52](<../src/app/(admin)/review/review.module.css#L52>)、[:138](<../src/app/(admin)/review/review.module.css#L138>)、[:145](<../src/app/(admin)/review/review.module.css#L145>)，以及 layout CSS。表中的 body line-height 来自全站 p，不表示当前每个表单/控件都显式设置 1.65；迁移时不把该值全局强加。Header h1 现无显式 font-weight，也不擅自添加。

为未来夜间模式预留的是这些语义名称；后续可在 Admin 容器 data-theme 下覆盖颜色/相应 color-scheme。**本轮/首轮不激活夜间主题、不猜配色、不加主题切换交互**。已存文章 HTML 的 inline 文字/高亮颜色是内容格式，不应被重新 token 化或批量替换。

### 5.3 Header 提取步骤与视觉不变条件

1. 将 Review `.header`、`.header h1`、`.header p`、`.eyebrow` 的规则原值搬到 **admin-layout.module.css**，由 ReviewHeader 改引用 layoutStyles；Review 专用 dateForm 仍引用 reviewStyles，不移动日期处理逻辑。
2. Library 在相同容器内使用公共 Header 类，eyebrow 为 Library 自己的文字；不要硬套 ReviewHeader 的 Human Review 标题，或为不存在的日期筛选传 dummy dailyDate。无需先抽象通用 Header React 配置引擎。
3. 保留 `.eyebrow` 的 margin/font-size 优先级、header p 的 max-width720px、margin12px、clamp/line-height、flex 对齐与 gap。不要把全局 h1/p 的级联当不存在，也不要给公共 Header 外加一层会改变 selector 的 DOM。
4. Review 的 760px header/页边距断点按原值迁移公共 Header 那一部分，原 `.page` 和 `.saveBar` 的响应式仍留 Review；Sidebar 的 800px 断点不统一成 760。不能直接把组合规则 `.header,.saveBar` 一并搬走。CSS 自定义属性不作为原生 @media 阈值替换。
5. 第一版只把上述 Header、已用 tokens 和 Library 局部表单接起来。Review 业务卡片、ranking、snapshot、sticky saveBar、In-depth split grid 不重排；Memory/Prompt/Dashboard 暂保持原样。保留既有 `.content` 的 1720px 内容上限和居中规则，不夹带全站宽度重构。
6. 开发期对同一数据、同一视口的六个 Review 页面做迁移前后视觉/计算样式对照，含 dateForm 与无日期、375px、760/800px 临界及桌面；此次仅静态代码核验，没有声称完成实际视觉回归。

## 6. API、认证、兼容性与待决策

### 6.1 目标仓现有规范事实

| 项目 | 已核验行为 / 证据 |
|---|---|
| basePath | [next.config.ts](../next.config.ts) 为 /ai；源码路由/Next Link href/matcher 不再加 /ai |
| Admin 页认证 | [proxy.ts:20](../src/proxy.ts#L20) 是路径白名单；目前含 dashboard/review/prompts/memories/newsletter-parser/content-discovery，**没有 /library**；Layout 不检查 Session |
| Session | [admin-auth.ts](../src/lib/admin-auth.ts) 单管理员密码 hash + 文件会话，12 小时，Cookie HttpOnly/SameSite=Lax/Path=/ai；Secure 由配置控制，独立于业务 DB，无 RBAC/Supabase Auth |
| Admin API 双层保护 | Proxy 保护 /api/admin/*；每个 handler 先 adminApiError；未登录 401，非 GET/HEAD/OPTIONS 必须 sameOrigin，否则 403；不是只靠菜单隐藏 |
| 校验 | [Review In-depth API:25](../src/app/api/admin/review/in-depth/route.ts#L25) 用 Zod/独立 parse、UUID/status/cursor、JSON body；[memory-contracts.ts](../src/lib/memory-contracts.ts) 是与路由分离的 strict schemas |
| 返回 | 通常 {items}、{item} 或分页对象；不是全仓统一 success/data envelope；错误通常 {error:string}，400/401/403/404/409/500/503 依边界使用 |
| 错误边界 | Review API 记录服务端错误后回通用 500；[Memory API](../src/app/api/admin/memories/route.ts) DB 不可用为通用 503；没有静默回 fixtures |
| 公开 API | [In-depth API](../src/app/api/in-depth/route.ts) 匿名、验证 cursor、显式公开 DTO、no-store；[Brief API](../src/app/api/brief/route.ts) 验证日期、独立允许 Origin 的 CORS，不可笼统说所有公开接口已经同一 CORS 策略 |
| Browser URL | [Admin & API §2](04-technical-spec/admin-api.md#2-路由与-url) 要求沿用已有 ./、../，不能拼生产域名或在 matcher/href 加双 /ai |

### 6.2 最小 Library 路由建议

| 功能 | 源码位置 / 应用内路由 | 带 basePath 的外部 URL |
|---|---|---|
| 首个管理页 | src/app/(admin)/library/contents/page.tsx → /library/contents | **/ai/library/contents** |
| 管理集合 | src/app/api/admin/library/contents/route.ts；GET/POST | /ai/api/admin/library/contents |
| 管理单项 | src/app/api/admin/library/contents/[id]/route.ts；GET/PUT/DELETE，沿用旧全量编辑语义 | /ai/api/admin/library/contents/:id |
| 公开列表 | src/app/api/library/contents/route.ts；GET | /ai/api/library/contents |
| 公开详情 | src/app/api/library/contents/[id]/route.ts；GET | /ai/api/library/contents/:id |

不在 Route Group 里新建业务 API，不复用 /api/admin/review/in-depth，不改变已存在 Brief/In-depth API，也不新增后台自动采集/审核/发布状态。

- 在 admin-navigation.ts 追加 **LIBRARY** 分组、Contents 的 href `/library/contents`，preserveDate 不启用；Sidebar 的现有 active/mobile/logout 逻辑继续复用。
- **必须给 proxy.matcher 增加 `/library/:path*`**；管理 API 已处于 /api/admin/ 匹配域，但各 handler 仍独立 auth/origin 检查，先鉴权再碰 Library DB。Cookie 的 /ai Path 已覆盖，无须另建认证。
- 同源浏览器从 `/ai/library/contents` 请求管理集合的相对路径可为 **`../api/admin/library/contents`**（当前层级）；不要误用 `./api/...`。对带尾斜线及未来子页面分别测试；Next Link 使用应用路由 `/library/contents`，由 basePath 加前缀。不重写既有其他页面的相对 URL。
- API 路由使用 Node runtime、dynamic/no-store；UI/Route/service/contracts/独立连接按现有分层，handler 不复制 SQL 或 sanitizer 政策。

### 6.3 公开契约与旧前端兼容

最小选择：保留旧列表 `{source,total,items}`、详情 `{source,item}`，在 items 中维持原 snake_case 字段、数字 ID、数组、score 对象，增量返回 cover/icon。source 可显式 `library`（Web 仅特殊判断 unavailable），不继续谎称 mysql；错误返回非 2xx 的 `{error}`，不把数据库失败包装成 total0。

旧 Web [lib/api.ts:87](../../Xfield/apps/web/lib/api.ts#L87) 固定追加 `/contents` 和 `/contents/:id`，所以未来将其服务端 base 指向 AI helper 得到的 `/api/library` 对应绝对地址即可复用列表/详情形状；迁移时应复用现有 AI **server-only URL 语义**，不要新建第三套 URL 构造或让浏览器直接连 Supabase。具体环境变量切换属于后续 Xfield 适配任务；本轮不改 NEXT_PUBLIC_API_URL 或现有相对路径。

**必须明确的兼容性变化：**

| 项目 | 最小兼容策略 / 风险 |
|---|---|
| tags/languages/audiences | SQL 关系→数组对 JSON 保持无感；继续用 audiences，不输出 PG 数组字符串；保持 tags/languages 的输出排序 |
| ID / 排序 | 数字旧 ID、added_at DESC,id DESC 不变；不先 UUID 化/新增推荐算法 |
| 日期 | 输出 DB date-only 原值；这会修正已知一天偏差，是可见变更，需与前端/验收同步，不回写 DB 加一天 |
| 封面 | API cover 会覆盖前端标题查图；路径/中文名/CDN正常后再切，null 仍有本地 fallback |
| Icon | API 新增 icon 不够；两个读者组件需显式优先取 icon，保留类型 fallback；属性行图标不动 |
| score | JSONB→JSON number/string 保持；不改键名、不用数组、不把缺值写0、不重算 labels |
| 空值 | DDL nullable/default 和 DTO 的 homepage 归一化分开；公共 summary/why_recommend 尽量维持旧 string/null 类型兼容，写入遵循 NOT NULL |
| 文本格式 | summary 仍纯文本，why_recommend 仍受限 HTML；不自动改 Markdown 或富文本 JSON |
| 查询 | 公开 type/platform/featured/tag/q 保留；**featured=1 原意是 classic**，不是首页 ID 精选。q 原公开服务搜索 title/summary/author/why_recommend/tags，旧 Manage q 另含 platform，不能合并时丢字段 |
| 分页 | 目前读者全量取数据；第一版保持小列表，不借此新增前端未消费的默认截断。若 API 将来分页，需协调消费者，不能只返第一页却 total 仍全部 |
| 404 vs 故障 | 正常空列表200；不存在404；Library DB不可用503。旧 Web getContent 把失败折成null再404的行为需后续适配任务处理，后端不能为兼容而把故障伪装成404 |

Public 投影只含读者需要的数据；Admin 可以额外给 path/维护值。**不要把数据库行 SELECT *、连接信息或管理诊断直接返回公开接口**。此阶段不新增 publication/review 字段；Library 与 Discovery 的“Approved”不是可直接共用的生命周期，旧 Library 当前是内容库直接公开。

### 6.4 最小校验/错误策略建议

- Zod contracts 与服务端 DB helper 分离；正整数 numeric id、字段长度、日期为真实 YYYY-MM-DD、布尔为 boolean、数组元素与限制、score 键/值、HTML 与资源 path 均显式检查；不要照搬 Boolean('false') 或 Number(null)。完整 PUT 与未来 PATCH 的“缺字段”和“清空”含义分开。
- 旧 type/platform 是自由文本且数据库没有枚举；UI 可列已有选项，validator 不以不完整选项拒绝历史值。新业务校验比旧 DB 更严格的部分先确认，不偷偷给旧数据加约束。
- Admin POST 成功201 `{item}`，PUT成功200 `{item}`，DELETE沿用 `{ok:true}`；无记录404，校验400，认证401/Origin403，真冲突409，Library依赖不可用503，非预期错误500；只对存在的冲突定义409，不为不存在的 link UNIQUE 编造冲突。
- 记录错误在 Library 边界，响应通用信息、不回 SQL/URL/凭证；no-store；JSON content type/body 解析在写入路径明确处理。Public 不套 Admin Session，也不把 Brief 的跨域设置无差别放到 Admin。

## 7. 待决策、最小实施范围与验收

### 7.1 开发前需确认

1. 独立 Supabase project 的运行/Migration endpoint、版本、配额、SSL验证与 Data API/RLS/角色权限；本轮没有读取任何实际连接值或远程状态。
2. 数组唯一性的 collation/尾空格规则，是否允许强化空白/元素校验；这是“保留原约束”的实际难点，不是取消数组方案。
3. score 缺键/null/清空政策、数值范围和 label 是否继续可独立保存；首轮是否新增比旧 DB 更强的 JSONB CHECK。
4. 明确 source 名、公开路径、沿用旧列表 envelope；审批 DATE 修正后的可见变化。保留旧 ID 和首页精选顺序。
5. cover_path/icon_path 的资源根路径、CDN上线前置条件与三条未匹配封面；内容 Icon 的入库范围与24条标题覆盖映射如何核准。
6. 旧 HTML 的兼容/净化往返标准，是否要链接/标题/列表/Markdown新能力；**默认本轮设计不新增这些能力**，不批量改历史文本。

### 7.2 建议最小实施范围（下一任务，均未执行）

1. 建立独立 Library schema/config/Migration 及 lazy pool；先以测试覆盖缺 Library URL/连接失败不影响 AI import/getter/Worker。
2. 仅实现 Library 内容 CRUD、数组/HTML/资源校验、明确 DTO 与公开列表/详情，不迁 Pipeline，不加 discovery/review/搜索系统。
3. 新增既定 `/ai/library/contents` 页、LIBRARY 导航及 Proxy matcher；复用既有 Session/Origin；迁出独立富文本组件，summary 保持 textarea。
4. 只抽 admin-tokens.css 与公共 Header CSS，Library 局部样式参照 Review；保留 Review 页面结构、日期、卡片、断点及交互。
5. 在独立的 Xfield 适配任务中接新 base/cover/icon/日期/错误契约；数据导入、图片上传、生产停写/切读/退役必须另有实施与回滚计划。此代码核验报告不授权执行。

后续可能修改的最小文件域：db/index、Library schema/config/独立 drizzle-library、Library lib/contracts/API、单个 Admin 页面及组件/CSS、导航/proxy、package 的独立 Library 命令/配置说明与相关测试；现有 AI schema/Migration、Pipeline/Prompt 不应改变。正式实现时按事实职责更新 Data Model/Architecture/Admin API/Operations 对应小节，其他位置仅链接，避免把本审查变成新的业务 Source of Truth。

### 7.3 后续实现的必要回归（本轮未运行）

- 数据/契约：旧字段/ID/DATE/NULL/JSONB往返、数组最大长/NULL元素/同内容重复/允许不同内容相同值、既定 collation 案例、三关系删除语义、兼容旧列表/详情及错误状态。
- 编辑器：前述内容/选区/历史/粘贴与安全用例；服务端对绕过编辑器的输入也校验；不污染 Review Markdown。
- 双库隔离：AI-only 环境不需 Library URL；Library 503 不触发 AI 请求或关闭 AI pool；两套 generate/check 输出、journal、测试库目标不交叉，真实约束测试只用独立测试数据库。
- 认证/导航：扩展现有 `test:admin-auth` 与 `test:admin-navigation`（后者依赖配置清单和 active 匹配），验证 Library 页面/直接API均受保护、跨Origin写入被拒、匿名公开GET仍可用、无重复 /ai。
- UI：六个 Review Header 原有桌面/移动效果、Library375px表单、色板和长文本不横向溢出。
- 工程：实现后运行 typecheck/lint/build 与上述 focused tests；不要用可能连接 .env 数据库的现有集成测试代替 Mock 或独立测试库。

### 7.4 本次交付与限制

本轮仅新增 `docs/library-design-audit.md`，不修改既有 Spec、代码、配置或数据；没有改变任何已发布行为或 API Contract。验证限于文件/引用/类型/静态依赖与既有审查报告交叉核对；没有安装依赖、连接生产/测试 DB、跑 Migration、启动应用或进行实际视觉回归，也不声称目标 Supabase 约束、连接或 Schema 已验收。
