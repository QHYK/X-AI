# Library Spec

状态：**Library 数据、API、Admin 与 Xfield 读者端已投产**。历史数据和静态资源已迁移，Xfield 已使用独立 Next.js 仓库；旧 Node API、Manage 和 MySQL 已退役，历史迁移工具已清理。用户已完成人工浏览器验收，CDN HTTPS 已配置并验证。生产图片上传、非 root 运行身份及资源目录权限验收仍待完成。更新日期：2026-11-30（Asia/Shanghai）。本文是 Library 业务、模型、API、公共编辑器/渲染和 CSS 的唯一规范；涉及全 Admin 的认证以 [Admin & API §3](04-technical-spec/admin-api.md#3-鉴权与请求安全) 为唯一规范。

## 1. 范围、职责与证据

### 1.1 业务边界

- X-AI-field：Library 独立 Supabase 数据库、内容维护、受保护的 Admin、公开只读 HTTP API、资源 URL 组合。不把 Library 作品写入 Discovery Candidate，不增加审核/发布状态、LLM 调用、采集或 Pipeline 步骤。
- Xfield：读者 Home/Library/详情的展示与交互；只请求公开 API，不直接连接任一数据库，不调用 Admin API。保持现有页面风格，不全站重写。
- 静态服务：业务封面和作品 Icon 的文件通过独立资源目录/CDN 提供，数据库只保存路径。UI 属性图标、favicon 和 Source Logo 不因此逐条入库或强制迁移。
- 旧 Manage、Node API 与 MySQL 已在迁移验收后退役；历史审查记录保留作追溯，不作为当前运行架构。

### 1.2 已核验事实与目标变化

| 已核验事实 | 目标 / 剩余要求 |
|---|---|
| [IntroductionEditor](<../src/app/(admin)/review/in-depth/introduction-editor.tsx>) 是受控 textarea；有 draft/save/generate/冲突恢复，无公共工具栏/Markdown 预览 | 公共 MarkdownEditor 已按文本输入方式实现；旧编辑器及其生成/审核/CAS 逻辑不批量迁移 |
| X-AI-field [package](../package.json) 已有 Task 06 的 Markdown/HTML/CSS 解析依赖，Task 07B 未增加 UI 框架或新依赖 | 继续以 §7.2 的统一安全政策实现预览与渲染；Xfield 需单独适配 |
| Xfield [SafeMarkdown](../../Xfield/components/safe-markdown.tsx) 使用 react-markdown + remark-gfm，skipHtml | Library 使用独立安全渲染政策，不直接打开整个站点的 HTML 支持 |
| 旧 Manage 编辑器曾以 contentEditable 输出 HTML；summary 是普通 textarea（历史证据见 [架构审查](../../Xfield/docs/architecture-audit.md)） | why_recommend 目标为 Markdown + 受限 HTML；summary 仍纯文本；旧 Manage 源码已在 Task 10A/10B 移除 |
| [Admin Layout](<../src/app/(admin)/layout.tsx>) 已检查 Session；[Proxy](../src/proxy.ts) 已覆盖 Library | 后续 Library Page/API 仍须在各数据入口独立鉴权 |
| [DB](../src/db/index.ts) 已有独立 Library lazy pool/schema/config/Migration；原 [AI Drizzle config](../drizzle.config.ts) 未变 | 后续 Library API 按独立连接读取，不串用 AI 数据库 |

历史证据：[Task 02A 审查](library-design-audit.md)、Xfield [架构审查](../../Xfield/docs/architecture-audit.md)、[生产审查](../../Xfield/docs/production-audit.md)。这些报告保持原样，不跟随设计改写，不作为最终规则来源。原审查于 2026-11-26 采样；Task 05D 又从旧生产 MySQL 以只读一致性事务核对了四张表，结果见 §10.3 与 [Operations](09-operations.md#library-运行与迁移)。

此前离线解析两份互补历史 JSON 共54条，why_recommend 未发现 HTML；Task 01 的 SQL 采样发现生产 ID53 有 HTML（blockquote×1、span×4、strong×4，含16px字号、红/黄色文字、引用边框/间距）。Task 05D 的生产只读快照再次确认 ID53 有 HTML，原始日期为 2026-06-02；不能拿无 HTML 的历史 JSON 代替生产值。这不是新 renderer 已通过兼容验证。旧字符串的读写/转换必须包含这条验收样例。

### 1.3 本轮已确认决策

- 独立 Supabase project；三张多值关系表转数组；保留旧数字 ID、字段、长度、默认值和可空语义。
- 数组内唯一性采用**精确字符串比较**，区分大小写/重音/尾空格，不自动 trim、Unicode 规范化或折叠字符。用户已确认这一相对 MySQL unicode_ci 更宽松的目标规则。
- 增加 `why_recommend_format`，区分 `legacy_html` 和 `markdown_html`。旧记录先原样保留，只有人工确认后才转换保存；不猜格式、不批量转换。
- summary 纯文本；标准格式用 Markdown，颜色、高亮、字号用受限 HTML；PUT 为全量表单保存；`featured=1` 继续代表 classic，首页精选另用 `homepage=true`。

## 2. 双数据库与 Migration 隔离

### 2.1 连接边界

`src/db/index.ts` 按 AI / Library 两段管理独立池：原 `getDatabasePool()`、`getDatabase()`、`Database` 不改契约；新增 `getLibraryDatabasePool()`、必要时的 `getLibraryDatabase()` / `LibraryDatabase`。不新增通用数据库 registry、跨库事务或 Repository 层。

- 两个 Pool 均延迟初始化；import、共享 Layout/Sidebar 和 AI-only 启动不校验或连接 Library。
- Library 只使用其独立配置，缺值时只在 Library 请求中报错；**不得回退 DATABASE_URL 或与 AI 共用 Pool**，不得用 fixtures/空列表掩盖错误。
- Library 有独立连接预算、有限连接/语句等待与 idle error 处理。可复用现有 pool-options 的 web profile；总连接数是各进程、各池的合计，需对目标配额验收。
- Library 配置/连接/查询失败返回本模块503，不 end/reset AI pool；AI Worker/CLI 继续只用原 AI 配置，不 import Library 服务或增加 Library 启动探测。
- 共享 Next 进程仍共享 CPU/内存，不承诺进程级绝对故障隔离；本轮不拆服务。

### 2.2 环境配置契约（服务端专用）

| 变量 | 作用与要求 |
|---|---|
| `LIBRARY_DATABASE_URL` | Library runtime pg 连接，独立 Supabase project；缺值没有默认或 AI fallback |
| `LIBRARY_DATABASE_SSL` | `true`/`false` 显式配置，缺值按 pg/连接 URL 的 TLS 配置；为 true 时启用证书校验，不默认复制 AI 当前 rejectUnauthorized:false。URL 的 sslmode 与显式选项不得互相冲突；目标证书链须实际验证 |
| `LIBRARY_MIGRATION_DATABASE_URL` | 可选的独立 DDL 连接；缺值只允许使用已确认可执行 Migration 的 LIBRARY_DATABASE_URL，绝不使用 AI URL。需要专用 pooler/直连端点时配置它 |
| `LIBRARY_ASSET_BASE_URL` | 业务静态资源 origin，生产使用 `https://cdn.xfield.club`；只允许 scheme+host/可选端口，不含凭据、子路径、query/fragment；未配置时需拼资源的 Library 响应明确503，不返回本机或 undefined 地址 |
| `LIBRARY_ASSET_ROOT` | Admin 图片 API 写入使用的独立服务器文件根目录；本地配置已指向 `/var/www/xfield-assets`，生产启用前仍需配置和核验权限；不得回退到项目代码或部署目录 |

变量不放入 NEXT_PUBLIC_*，不返回浏览器。Next 环境由框架加载；Library CLI/config 沿用已验证的 `shell > .env.local > .env` 顺序，不顺带改变旧 Drizzle config 的加载行为。TLS、pooler/DDL 支持、配额、Data API/RLS 权限仍是部署验收项，不以“Supabase”名称代替验证。

### 2.3 Schema 与迁移隔离

| 维度 | 原 AI | Library 目标 |
|---|---|---|
| Schema | src/db/schema.ts | src/db/library-schema.ts，不 re-export 到原文件 |
| Drizzle config | drizzle.config.ts | drizzle.library.config.ts，只指向 Library schema |
| SQL / meta / journal / snapshots | drizzle/，历史保持 | drizzle-library/，独立从0000起步 |
| 目标连接 | DATABASE_URL | 本节 Library 配置 |
| 数据库迁移 history | AI project 的 Drizzle 元数据 | Library project 自己的 Drizzle 元数据，不跨库共享 |

禁止将主 config 扩为 `src/db/*.ts`、把 Library SQL 加进原0032、重写旧 AI SQL/journal/snapshot，或在 AI Pipeline 启动中顺便 migrate Library。操作入口见 [Operations 的 Library 运行段](09-operations.md#library-运行与迁移)。

**Task 05C 验收状态**：用户已手动应用独立 `0000` Migration；实际 Library 项目与 AI 数据库端点和服务器不同，已应用 hash 与本地 SQL 一致。真实 PostgreSQL 测试通过数组、日期、identity、sequence、trigger、精选唯一性及 RLS；测试事务回滚后表为0行、正式 sequence 未变化。部署和备份验收见 §10.3。

迁移前核对实际 project 身份/endpoint，不能仅以两个 URL 字符串不同断言数据库不同。runtime/admin 角色与 Supabase Data API 的 anon/authenticated 角色分离：不能让后者绕过本应用公开读写。采用限定暴露 schema 或 RLS/权限拒绝直访，不创建第二套用户认证。

## 3. 完整数据模型

### 3.1 `contents` 字段

Library project 内表名为 `contents`。表/字段约束仅在本文维护；Drizzle 声明和独立 SQL 必须实现这些定义。

| 字段 | PostgreSQL 类型 | NULL / DEFAULT / 语义 |
|---|---|---|
| id | integer GENERATED BY DEFAULT AS IDENTITY | PK NOT NULL；保留生产数字ID，导入显式旧ID后对齐sequence；不改UUID，不 MAX+1 |
| title | varchar(500) | NOT NULL，无默认；完整标题 |
| type | varchar(50) | NOT NULL，无默认；自由文本，无enum |
| platform | varchar(100) | NOT NULL，无默认；自由文本，无enum |
| author | varchar(200) | nullable，DEFAULT ''；NULL与空串分别保留 |
| link | text | nullable，DEFAULT NULL；旧记录可为空串，不用homepage替代 |
| homepage | varchar(500) | nullable，DEFAULT ''；这里是创作者主页URL，不是精选开关 |
| summary | text | NOT NULL，无默认；纯文本 |
| why_recommend | text | NOT NULL，无默认；原始源字符串，格式由下一字段说明 |
| why_recommend_format | text | NOT NULL DEFAULT 'markdown_html'；CHECK IN ('legacy_html','markdown_html')；旧记录导入必须显式legacy_html |
| time_cost | varchar(50) | nullable，DEFAULT ''；保留已有自由文本 |
| classic | boolean | NOT NULL DEFAULT false；仅与旧0/1等价，不代表首页精选 |
| score | jsonb | NOT NULL，无默认；对象契约见§3.4，不新增范围/五键齐全的数据库CHECK |
| score_labels | jsonb | NOT NULL，无默认；对象契约见§3.4，不重算 |
| added_at | date | NOT NULL，无默认；date-only，不带时区，不从created_at推断 |
| tags | text[] | NOT NULL DEFAULT '{}'；单元素最长50字符，数组规则见§3.2 |
| languages | text[] | NOT NULL DEFAULT '{}'；单元素最长10字符，无语言enum |
| audiences | text[] | NOT NULL DEFAULT '{}'；单元素最长200字符 |
| cover_path | text | nullable DEFAULT NULL；静态根相对路径，§4 |
| icon_path | text | nullable DEFAULT NULL；作品专用Icon覆盖，§4 |
| featured_order | integer | nullable DEFAULT NULL；非NULL必须>0且全表唯一；NULL=非首页精选，允许间断，不自动重排 |
| created_at | timestamptz | NOT NULL DEFAULT CURRENT_TIMESTAMP；真实创建/导入时刻，不伪造旧创建时间 |
| updated_at | timestamptz | NOT NULL DEFAULT CURRENT_TIMESTAMP；Library BEFORE UPDATE trigger置为当前事务时间，不接收客户端指定 |

沿用旧 NOT NULL 与默认值，不把旧 nullable 字段统一改成空串或反过来。旧MySQL TEXT列link/summary/why_recommend按UTF-8最多65,535字节保留，目标三列各加`CHECK (octet_length(column) <= 65535)`（nullable link仍允许NULL），API按UTF-8字节校验，不截断、不把它混同varchar字符上限或Introduction的32,000字符上限。依据：[MySQL TEXT定义](https://dev.mysql.com/doc/refman/8.0/en/string-type-syntax.html)、[PostgreSQL octet_length](https://www.postgresql.org/docs/18/functions-string.html)。NOT NULL text 在数据库层仍允许空串；API对title做非空白检查，其他字段是否空白不等同于NULL。公开读取不将summary改成HTML，不将why_recommend改成富文本JSON对象。

保留普通索引 `idx_type`、`idx_platform`、`idx_classic`、`idx_added_at`；增加 featured_order 非NULL唯一索引与正数CHECK。link无UNIQUE，不能虚构重复链接409；没有第三方词典FK、跨项目FK或旧关系表。初版不预建三套GIN/全文搜索索引。

历史导入显式保留 ID，并在同一 Library 目标库执行 `SELECT setval(pg_get_serial_sequence('contents', 'id'), COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM contents;` 对齐 identity sequence；空表保持下一值为1。Task 05 最终只读验收确认54条记录的 ID 为1–54，sequence 下一值55。

时间戳trigger只归属 Library；普通PUT不改created_at，每次成功UPDATE更新updated_at。迁移初始化两个时间戳为实际导入时刻；没有可靠历史时刻不能用added_at凌晨伪造。第一版不用updated_at引入额外CAS/版本系统：PUT为最后成功保存覆盖整份表单，UI必须明确全量保存语义。

### 3.2 数组约束与目标比较规则

三列都必须满足：一维、标准起点1（空数组例外）、元素非NULL、按字符长度限制、单条内容内精确唯一。同一标签可以在不同内容出现。空数组表示没有关系；空字符串元素在旧DDL合法，不能未经批准增加trim/filter/禁止空串的数据库约束。

目标比较是 UTF-8 字符串的精确等价，用 PostgreSQL确定性 `COLLATE "C"` 实现去重。示例：同数组 `['Science','Science']` 不合法；`['Science','science']`、`['é','e']`、`['a','a ']` 合法；Unicode合成/分解形式不自动合并。值不改写，API不静默Set去重后返回“已保存”。

这明确不同于旧 `utf8mb4_unicode_ci` 的大小写/重音/尾空格比较；该差异已获确认。不引入ICU自定义collation、unaccent、全文规范化服务或完整MySQL比较仿真。长度按数据库char_length，不按JavaScript UTF-16码元数截断，超长返回校验错误。

独立Migration中使用一个不可变SQL校验函数和三列CHECK，等价逻辑如下（已由 Task 05C 在实际 Library PostgreSQL 验证）：

```sql
CREATE FUNCTION library_array_is_valid(input_values text[], max_chars integer)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT cardinality(input_values) = 0 OR (
    array_ndims(input_values) = 1
    AND array_lower(input_values, 1) = 1
    AND NOT EXISTS (
      SELECT 1 FROM unnest(input_values) AS item(value)
      WHERE value IS NULL OR char_length(value) > max_chars
    )
    AND cardinality(input_values) = (
      SELECT count(DISTINCT value COLLATE "C")
      FROM unnest(input_values) AS item(value)
    )
  );
$$;
-- tags:      CHECK (library_array_is_valid(tags, 50))
-- languages: CHECK (library_array_is_valid(languages, 10))
-- audiences: CHECK (library_array_is_valid(audiences, 200))
```

容器本身另有NOT NULL，因此函数STRICT返回NULL不能绕过列约束；全部NULL元素不合法。CHECK不能仅留在UI。三关系的owner FK在同一行数组模型中自然消失，删除content不会留下孤立元素，不再维护关系DELETE顺序；不声称保留了三张独立表的FK形状。

数组保存输入顺序、不隐式排序；Public输出延续tags/languages稳定的精确去重后JS字符串排序、audiences按保存顺序。由于数据库已禁止重复，读取去重仅是兼容边界，不代替写入约束。不要用整个数组列UNIQUE，那会错误限制不同内容使用相同集合。

### 3.3 Type、Platform 与历史兼容

UI至少覆盖既有数据中的 type：书籍、视频、文章、播客、网站、纪录片；platform：Book、YouTube、BiliBili、Blog、Podcast、Website、Wechat、TED。它们是已知值，不是封闭enum。任何其他已存值必须显示并可原样回存，不因下拉框缺项自动改成首选项；新值受字段长度约束，不因Discovery七类Category而重新分类。

三张旧子表迁为同一行数组，旧54条作品及空值保持。生产快照旧ID56–83对应实际ID27–54；迁移以核准的生产ID映射为准，不能按封面文件名或历史JSON ID覆盖。生产ID53的推荐理由/日期修订不能被旧快照覆盖。

### 3.4 五维评分、标签与默认表单

对象键为 `difficulty`、`originality`、`depth`、`production_cost`、`expertise_required`。score为 `Partial<Record<Key,number|null>>`，score_labels为 `Partial<Record<Key,string|null>>`；API显式验证对象/键和JSON类型，保留缺键和null，不由null产生0，不补齐或重算历史值。不新增比原业务更窄的数据库JSON范围约束。

旧UI可选择的配对是目标UI初始选项，数值与文字同时改选；未改选时原样保留历史组合。历史缺键/null/未列出的组合应显示“当前值”而非自动修复，不新增“一键清空/重算”功能。数据库对象NOT NULL不等于五个嵌套值均NOT NULL。

| 维度 | 原有选项（数值：标签） | 新建表单默认 |
|---|---|---|
| difficulty | 1：入门；2：初级；3：中级；4：高级 | 1：入门 |
| originality | 2：部分原创；3：较为原创；4：高度原创；5：完全原创 | 3：较为原创 |
| depth | 1：浅层；2：基础；3：中等；4：深入；5：透彻 | 3：中等 |
| production_cost | 2：低成本；3：中等成本；4：高成本；5：极高成本 | 2：低成本 |
| expertise_required | 2：初级；3：中级；4：高级；5：专家 | 2：初级 |

服务端不从score推导labels；允许按原始结构回传/维护文字，UI改选时才使用表中配对。新建表单延续type文章、platform Website、languages=['zh']、classic=false，其他文本初始为空、数组为空、资源/featured_order为空；默认added_at使用Asia/Shanghai当前业务日期。表单默认与数据库默认分开；新增字段未填仍需遵守§5的显式请求规则。

## 4. 资源、Icon、首页精选与日期

### 4.1 路径与URL

cover_path/icon_path存单个`/`开头的静态路径，例如 `/covers/example.webp`、`/icons/notion/book_blue.svg`。允许真实Unicode文件名；拒绝协议相对`//`、scheme、凭据、反斜线、query/fragment、`.`/`..`目录、编码后等价的越根路径或控制字符。URL组合只在服务端进行，对路径段正确编码，不双重编码、不丢`/ai`或误加`/ai`到CDN。

API输出`cover: string|null`与`icon: string`计算值，不返回数据库连接或要求浏览器拼CDN域名。cover_path=NULL时cover=NULL；icon_path=NULL时按下表选默认资源路径再拼URL。维护页可同时看到path和计算后的URL，并使用已实现的图片管理接口处理新增资源。

| type | 默认作品Icon路径（相对静态根） |
|---|---|
| 视频 | /icons/notion/movie-clapboard-play_yellow.svg |
| 书籍 | /icons/notion/book-closed_brown.svg |
| 纪录片 | /icons/notion/video-camera_blue.svg |
| 网站 | /icons/notion/globe_blue.svg |
| 文章 | /icons/notion/pen_red.svg |
| 播客 | /icons/notion/bookmark_gray.svg |
| 其他/缺失 | /icons/notion/globe_blue.svg |

显式icon_path优先，类型默认其次。旧24条标题Icon配置在迁移清单中按生产ID核准并固化为icon_path，不在新API中继续按标题猜。UI属性行图标由Xfield的CDN静态资源 helper 提供，非作品字段。

Xfield 以 API 字段为权威：明确 cover=NULL 就是无封面，列表用 Icon，详情用已有默认装饰图；不再按标题查图。管理端清空 cover_path 会直接体现在读者端。

读者端已切换至 CDN 资源；详情默认装饰图使用实际存在的 JPG。坏图不能改变内容排序，不追加 Source Logo 新规则。作品 Icon 网络失败时可使用已核验的 CDN 类型 Icon 或非图片占位兜底，不能让失败的 API 图片遮住标题；读者端不依赖项目内作品 Icon。

**Task 08 图片管理**：Cover/Icon 共用图片上传组件和服务端处理逻辑，支持本地上传、输入远程 HTTP(S) URL 下载、引用既有相对路径。上传默认原文件名，下载默认 URL 文件名；无有效文件名时由用户填写，两者都可人工改名。按实际格式确定原图后缀并自动生成同主文件名的 WebP 后缀；提供查重按钮检查目标目录的原图及 WebP，保存时服务端再次检查并防并发覆盖。文件名须校验以防路径穿越；更换图片采用新文件名，不覆盖旧文件。

上传和下载进入同一校验、解码、尺寸调整、WebP 转换与存储流程。原图保留原格式、分辨率和内容；原图与 WebP 同目录同主文件名，原图已是 WebP 时可直接复用。转换保留宽高比、透明背景，不放大小图；具体尺寸和质量结合读者端展示在 Task 08 确定，先检查现有 Sharp 依赖及可用性。处理失败不得返回成功路径，也不能留下本次不完整文件。校验实际图片格式、文件大小和解码像素数；下载设置超时及大小限制，防范内网地址、DNS rebinding 和重定向绕过。接口复用 Admin Session 与写入 Origin 鉴权。

图片直接存储在腾讯云服务器独立于代码和部署目录的持久化目录，根目录由服务端环境变量配置；Cover/Icon 分目录，Nginx 提供静态资源，目标经 Cloudflare 和 `cdn.xfield.club` 分发。新增图片的数据库路径指向 WebP，已导入的历史路径保持原样；API 按现有契约拼 URL，不新增字段或资源表。具体目录先核对历史路径及 Nginx 配置。不使用 Supabase Storage、R2 或其他对象存储；首轮不做内容 hash 查重、旧图/孤立图自动删除、覆盖/版本管理、缓存清除、媒体中心或处理队列。Task 07C 仅提供路径编辑与预览，不预建上传接口或按钮。

**Task 08A 环境核对（2026-11-28，只读）**：生产库54行的51个封面路径和23个显式 Icon 路径与已批准映射一致；ID 1/10/23 封面仍为 NULL，ID 23 Icon 仍为 NULL。旧 Web 的 `public/covers` 为104文件（70.84 MiB），`public/icons/notion` 为27个SVG；61个实际需要的不同路径（含类型默认 Icon）在旧站均可读取，服务器与本地资源文件同一 Git 提交且工作树未修改资源。当前 `cdn.xfield.club` 直接解析至源站，公网响应未见 Cloudflare 代理；生效 Nginx 无该域名的静态站点，HTTP 404，HTTPS 证书域名不匹配。不能将现状当作已就绪 CDN。

**Task 08B 资源目录与复制结果（2026-11-28）**：独立持久化根目录确定为 `/var/www/xfield-assets/`，不设额外 Library 层级。旧 Xfield `apps/web/public/` 已完整复制到该根目录，包含 `covers/`、`icons/`、`home/`、`source-logos/` 及根部 favicon/logo 等文件；源、目标各187文件、75,599,072字节，逐文件相对路径和大小一致。此前 Cover/Icon 131文件的逐文件 SHA-256 也一致；扩展复制的其他文件按用户要求未做哈希检查。源文件与目标均保留，未压缩、转换、覆盖不同内容的同名文件或修改数据库。源/目标清单、Cover/Icon 哈希与验收记录保存在 Git 忽略的 `runtime/library-assets/task-08b-2026-11-28/`。54条数据库记录的51个封面、23个显式 Icon 与类型默认 Icon 共61个不同路径均在目标目录，且继续沿用旧路径；历史 ID45 的 GIF 保持原样。生产服务器 X-AI-field `.env.local` 尚未配置两个资源变量，本地 `.env.local` 已配置；本轮未改环境变量值。

**后续服务器门禁**：新增图片的原图与 WebP 将同目录同主文件名保存；启用上传前须核验应用的非 root 运行身份与目录最小写权限、Nginx 只读及生产环境变量。Task 08B 未修改 Nginx、证书、DNS、systemd 或部署流程；当时 CDN 不可用，未通过上线可访问性验收。

**Task 09B/09C 状态补充**：用户确认 `cdn.xfield.club` 可访问图片；本地只读 HEAD 核验首页图、详情默认 JPG、作品 Icon、Source Logo、favicon 在 HTTP 下均返回 200 与对应图片 MIME。用户随后确认当前尚无 CDN HTTPS 证书，读者代码仍使用已确定的 HTTPS origin；本轮不改服务器配置，部署前必须完成证书和浏览器图片验收。Cloudflare 回源/缓存、生产环境变量与图片写入权限未在本轮复核；Task 08A/08B 的不可用记录是当时的历史状态。

**Task 08 图片处理参数（已实施）**：依据读者端封面列表190px、首页最高320px、详情图最高320px与 Icon 最大58px，新增封面 WebP 最长边2048px、质量80，栅格 Icon WebP 最长边256px并优先无损；均不放大、保留透明背景及比例，原图字节和分辨率不变。新增输入支持 JPEG/PNG/WebP；历史 SVG Icon 和 GIF 保持原样引用。原图已是 WebP 时校验后可复用单文件，不生成同名第二份。远程下载对每次 DNS/连接及跳转目标校验公网地址，限制重定向、时长、字节数和解码像素；不信任 URL 后缀或 Content-Type 代替实际解码。具体限值与实现状态见下段。

**Task 08C/08D 实施状态**：共用服务端图片处理与 Admin 图片组件已接入 Cover/Icon；本地上传和远程下载均经 Sharp 实际解码校验，保留原图字节，生成相同主文件名的 WebP（原生 WebP 在尺寸限值内复用单文件，超限或带非默认方向的 WebP 明确拒绝）。单文件上限10 MiB、解码像素上限4000万；远程下载总超时12秒、最多3次重定向，每跳校验全部 DNS 地址并将连接固定到已核验的公网地址。文件名允许中文及内部空格，拒绝目录分隔符、控制字符、编码路径及首尾空格；查重检查同主文件名，保存使用排他创建，失败清理本次文件。上传返回资源相对路径和本次处理的 WebP 数据预览，不直接更改内容记录。历史 GIF/SVG 仍只作路径引用。CDN 未就绪时新图可用本地文件或返回的数据预览；旧图加载失败只影响预览。Task 07C 的 `next/image` 运行时导入错误已改为原生图片预览。正式资源目录和生产数据库未用于写入测试。

### 4.2 首页精选

featured_order非NULL表示首页精选，正整数唯一，允许空档。初始化保留既有15→1、3→2、2→3，其他NULL；classic完全独立。单项PUT遇到被占用顺序返回409，不移动其他行、不自动重排、不增加批量拖拽接口；管理员先显式取消/使用空闲序号再调整。

公开查询`homepage=true`只返回精选并按featured_order ASC、id ASC；为空就是空数组，不偷补其他内容。Xfield首页保留旧“没有任何精选时取普通列表前3条”的兜底行为，且必须由明确的普通列表请求完成，不伪造homepage查询结果；精选不为空则按接口顺序展示。取消该兜底属于另行产品变更。

### 4.3 added_at修复

added_at为真实DATE；pg/Drizzle使用字符串模式，API输出有效`YYYY-MM-DD`，不得对date-only执行`new Date(...).toISOString().slice(0,10)`。旧API已确认54条均比数据库早一天，**修复序列化，不给数据库加一天**。迁移从DB原始DATE读取；created_at/updated_at输出UTC ISO时刻，不与added_at互相推断。

## 5. Public / Admin API

**实施状态（Task 06）**：四个 Route Handler 已实现本节 Public/Admin 读取、写入和鉴权契约；历史54条只读 API 验收与临时表 CRUD/精选顺序测试通过。资源 URL 当前以临时测试 origin 核对拼接，实际 CDN 文件可访问性留待 Task 08。新格式写入代码已落地，生产开放仍须遵守 §5.2 的读者双格式先行门禁。

### 5.1 路由与执行边界

下面均为应用内路径；外部由Next basePath加`/ai`，源码matcher/Next Link不重复加前缀。全部Node runtime，响应no-store，不新增默认分页截断。

| 接口 | 方法 | 外部示例 |
|---|---|---|
| 公开列表 | GET /api/library/contents | /ai/api/library/contents |
| 公开详情 | GET /api/library/contents/:id | /ai/api/library/contents/15 |
| 管理列表/创建 | GET / POST /api/admin/library/contents | /ai/api/admin/library/contents |
| 管理详情/全量更新/删除 | GET / PUT / DELETE /api/admin/library/contents/:id | /ai/api/admin/library/contents/15 |
| 图片文件名查重/处理 | GET / POST /api/admin/library/assets | /ai/api/admin/library/assets |

图片查重 GET 必填 `kind=cover|icon` 与 `name`，返回 `{available:boolean,conflicts:string[]}`；非法参数400。图片处理 POST 使用 `multipart/form-data`，必填 `kind` 及 `file` 或 `url` 二选一；`name` 可选，缺省从源文件名或 URL 路径提取，无法得到合法名称时须人工填写。成功201返回 `{path,originalPath,previewDataUrl}`，其中 `path` 是供既有内容 POST/PUT 保存的 WebP 相对路径。保存时同名冲突409；文件过大413；不支持或无法解码的格式415；存储配置不可用503。两者独立执行 Admin Session 检查，POST 执行同源 Origin 检查，均不写 `contents`。不提供公开文件服务；预览数据仅包含本次已处理图片。

ID必须为正整数且在PostgreSQL integer范围内，非法/越界400；featured_order同样检查integer范围。已定义的单值query参数不接受重复，非法类型返回400；初版不接受让消费者误以为已分页的limit/cursor。Public用于同域/SSR，不新增通配CORS或依赖浏览器直连数据库。

公开匿名，Admin每个handler先鉴权和写入Origin检查，随后校验/DB；不新增PATCH或用生成接口保存内容。Route只做HTTP glue，契约、查询、资源映射在小的Library lib模块，复用db/index入口。参数化SQL，不拼接用户条件；公开查询显式DTO投影，不SELECT *直接返回。

### 5.2 Public DTO

列表`{source:'library', total:number, items:PublicContent[]}`，详情`{source:'library', item:PublicContent}`。total为本次筛选后items数量，初版全部返回；不存在详情404，不返回200/null。PublicContent字段全集：

```ts
type PublicContent = {
  id: number;
  title: string;
  type: string;
  platform: string;
  author: string | null;
  link: string | null;
  homepage: string | null;
  summary: string;
  why_recommend: string;
  why_recommend_format: 'legacy_html' | 'markdown_html';
  time_cost: string | null;
  classic: boolean;
  added_at: string; // YYYY-MM-DD
  tags: string[];
  languages: string[];
  audiences: string[];
  score: Partial<Record<ScoreKey, number | null>>;
  score_labels: Partial<Record<ScoreKey, string | null>>;
  cover: string | null;
  icon: string;
  featured_order: number | null;
};
```

ScoreKey全集由§3.4定义。Public不返回path、created_at/updated_at、内部错误或任何管理诊断；这些在Admin DTO中可用。公开why_recommend是源字符串，作为不可信格式化内容经§7 renderer呈现，不是可直接执行的HTML。type/platform/summary等类型较旧前端nullable更窄但兼容旧读取；字段名和数字ID不改。Public homepage延续旧DTO的空字符串→null归一化，Admin保留DB原始空串与NULL，避免全量保存丢语义。

新增why_recommend_format/cover/icon等不能被未升级消费者自动理解；**读者先具备双格式兼容，再开放新格式写入/切换API**。既有全站SafeMarkdown不因此改策略。

### 5.3 查询参数和排序

| 参数 | Public列表语义 |
|---|---|
| type / platform | 非空时精确筛选；不限制为已知enum，不忽略大小写或重音 |
| tag | 按§3.2精确字符串成员筛选 |
| featured | `1`=classic=true，`0`=不施加classic筛选；其他非法值400 |
| homepage | `true`=featured_order非NULL；`false`=NULL；缺省不筛选。与条目homepage URL字段无关 |
| q | 忽略大小写的字面子串；沿用旧公开title/summary/author/why_recommend源字符串/tags搜索范围；不把%或_当SQL通配符 |

条件AND组合；homepage=true用§4.2排序，否则`added_at DESC,id DESC`。q不做全文/拼音/重音折叠。初版小列表可沿用JavaScript精确筛选与toLowerCase/includes，避免引入依赖目标DBlocale的复杂搜索仿真。未知参数或重复标量参数400，缺省/空白q不筛选；空白可空字段不因查询政策而被改写。

Admin GET 的查询契约见 §5.4；其搜索范围与 Public 不同，不静默统一。

### 5.4 Admin查询与写入契约

Admin集合GET仅提供可选q，按旧Manage的title/author/platform/summary搜索；采用字面、不区分大小写子串，不将SQL通配符作为界面能力。返回`{items,total}`，total为本次筛选后的全部items数量；默认`added_at DESC,id DESC`，初版全量返回、无分页或200条数量限制。Admin详情GET返回`{item}`。不能拿Public的q列集直接覆盖管理搜索。

Admin item为所有§3.1字段再加计算后的cover/icon。POST/PUT写入字段完整清单为：

```text
title, type, platform, author, link, homepage, summary,
why_recommend, why_recommend_format, time_cost, classic,
score, score_labels, added_at, tags, languages, audiences,
cover_path, icon_path, featured_order
```

两者均为完整表单；全部键必传，可空字段显式null，空串按字段原样保存，数组清空必须[]，featured_order清空必须null。缺字段/未知字段400；不接收id、时间戳、计算URL，POST主键由DB生成，PUT路径ID为准。全量是表单字段全量，不是要求score内部五键强行补齐。请求JSON类型严格，不用Boolean('false')或Number(null)转换。

title必须有非空白内容，但不自动trim改写原文；其他旧NOT NULL文本允许''；varchar长度、真实日期、精确数组约束、JSON对象形状与§7格式政策都要校验。type/platform不以不完整下拉枚举拒绝历史值。link/homepage按原字段字符串保存，显示为链接前另做安全URL检查，不为兼容不可信URL而直接放行href执行。

legacy_html行的未改why_recommend与format原样回传可保存其他字段；不得在普通PUT中顺便自动转换或净化改写旧字符串。目标格式转换必须经§7.6的显式人工流程。新字符串若不符合安全契约，400并给字段问题，不用“静默删除格式后保存成功”代替校验。保存/预览层的安全净化与持久化原字符串是不同边界。

| 结果 | 状态 / 响应 |
|---|---|
| GET / PUT 成功 | 200，`{item}`或集合；PUT回数据库保存结果及更新后的时间戳 |
| POST成功 | 201，`{item}` |
| DELETE成功 | 200，`{ok:true}`；只删指定内容及其同一行数组，不删除CDN文件 |
| 输入/ID/格式错误 | 400，`{error:string, issues?:...}`，issues不得回SQL/凭证 |
| 无Session / 写Origin非法 | 401 / 403，沿用全局机制 |
| 目标不存在 | 404，包括对已删记录PUT/DELETE |
| featured_order占用 | 409，不静默修改其他内容 |
| Library配置/连接依赖不可用 | 503，通用错误；不得回fixtures或伪装空结果 |
| 未预期错误 | 500，通用错误；服务端记录脱敏诊断 |

写请求要求application/json（DELETE无body时不强求）；非法JSON400，错误媒体类型415。读写均no-store。没有link UNIQUE，不为重复link返回409。普通CRUD不触发模型、更新Prompt、审核或Pipeline状态。

## 6. Admin页面、组件与公共CSS

### 6.1 路由、导航和目录

**实施状态（Task 07C）**：`/library/contents` 列表及独立新增、编辑页已落地；服务端读取前独立检查 Session，客户端复用 Admin API、公共 MarkdownEditor/Renderer/转换预览与资源路径组件。真实54条只读查询及 ID53 格式解析通过；登录后浏览器视觉验收仍待完成。生产新格式写入继续受 §5.2 的读者适配先行门禁约束。

首个页面固定`src/app/(admin)/library/contents/`，应用内`/library/contents`、外部`/ai/library/contents`。在admin-navigation.ts增加LIBRARY分组、Contents入口，不传Daily date；不新增分类Tab、Library Dashboard或其他管理模块。Sidebar的移动展开、active、logout与skip-link复用。

建议最小组织如下，文件名可在不改变职责/契约时微调，不建立通用后台框架：

```text
src/app/(admin)/library/contents/page.tsx
src/app/(admin)/library/contents/content-manager.tsx
src/app/(admin)/library/contents/library.module.css
src/app/(admin)/components/markdown-editor.tsx
src/app/(admin)/components/markdown-editor.module.css
src/components/library-content-renderer.tsx
src/lib/library-contents.ts
src/lib/library-contracts.ts
src/lib/markdown-html-policy.ts
```

Server Page在读取管理数据前检查Session；Client表单负责draft、选择记录、CRUD、取消、请求忙状态和未保存提示。summary用textarea；why_recommend用公共MarkdownEditor或legacy兼容区。Type/Platform/评分保留当前值；资源显示path输入与安全预览，上传能力见§4，featured_order为可空正整数输入，不提供隐式重排。

内容表单的语言和标签共用受控多选：语言固定提供中文(zh)、English(en)、日本語(ja)、Español(es)、Français(fr)、Deutsch(de)、한국어(ko)、Русский(ru)，按此顺序展示且不创建新代码；历史未知代码仍显示并保留。标签预设数学、物理、化学、生物、计算机、投资、经济、心理学、哲学、历史、自然、创业、个人成长、DIY、Science、包罗万象，并合并现有内容中的标签；允许创建新标签。候选项按精确字符串去重，不因此改写记录数组。适合人群为每行一条的文本区，显示时转义条目内换行和反斜线，未编辑时全量PUT保留原数组。桌面语言/标签各半行，五维评分按难度、深度、专业度、原创性、制作成本排列。

新建/编辑/删除请求期间防重复提交，失败保留输入；全量保存成功更新当前记录并按服务端顺序刷新列表。保存成功但刷新失败应提示“已保存，列表刷新失败”，不误报未保存。删内容需现有风格的确认，不联动删除资源。普通PUT最后成功者覆盖，未提供并发版本/CAS功能，不复用Introduction的Generate。

新建表单保留旧默认：type=文章、platform=Website、classic=false、languages=[zh]、tags/audiences为空数组；作者/链接/主页/summary/推荐理由/耗时初值为空串，评分配对按§3.4，资源路径/featured_order为空，format=markdown_html。added_at填业务日期字符串（沿用项目上海日期语义），不以UTC截断生成可能偏一天的日期。编辑时文本输入可以把NULL显示为空，但未触碰字段的draft必须保留NULL；不能因整表单提交把它悄悄变成空串。

页面`/ai/library/contents`无末尾斜线时，管理请求可沿现有层级使用`../api/admin/library/contents`；未来子页/尾斜线必须独立验证相对解析。Next Link/matcher使用应用内路径，继续保留既有其他页面的./、../，不全站换URL策略。

### 6.2 公共CSS职责

**实施状态（Task 07A/07C）**：Admin 专属 tokens 与公共内容 Header 样式已落地，ReviewHeader 及 Library Contents 已接入；Dashboard、Memory 等历史页面仍使用各自的局部样式。

- 新`src/app/(admin)/admin-tokens.css`只由Admin Layout导入，在`[data-admin]`容器提供变量，不污染公开页面/登录页。按功能分组并注释；Review只做原值替换，Library页面后续复用。
- `admin-layout.module.css`拥有Shell/内容区域与**公共内容Header**；ReviewHeader继续保留React语义与dateForm逻辑，改引用公共Header类。Library使用同类但自己的eyebrow，不硬套Human Review文案/日期。
- Review业务卡片、sticky saveBar、ranking、split grid保持各模块，不把所有Admin样式统一重写。

初始token定义如下；它们的值就是当前Review/Sidebar实际值，不把接近的颜色或字重强行合并：

```css
[data-admin] {
  /* Surfaces */
  --admin-bg-page: #f4f6f5;
  --admin-bg-surface: #fff;
  --admin-bg-subtle: #f2f5f3;
  --admin-bg-active: #e6f0e9;
  /* Text */
  --admin-text-primary: #17201c;
  --admin-text-body: #34443c;
  --admin-text-muted: #607068;
  --admin-text-label: #5e6d65;
  --admin-text-control: #24322b;
  --admin-text-hint: #7b8981;
  --admin-text-on-accent: #fff;
  /* Borders / actions / states */
  --admin-border: #dce2df;
  --admin-border-subtle: #e7ebe9;
  --admin-border-control: #c5cfca;
  --admin-accent: #315a45;
  --admin-brand: #234a36;
  --admin-success: #356047;
  --admin-danger: #aa3f38;
  /* Typography */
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
  /* Spacing / geometry */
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

保留现有全局字体继承，不给所有控件强制body line-height；Header h1未显式设置字重的现状也保留。Header原有margin16px auto、gap24px、align-items:flex-end、h1 clamp/line-height1、说明max-width720px/margin12px、eyebrow优先级不变。Review的760px响应式Header部分迁到公共模块，page/saveBar仍在原模块；Sidebar仍800px，内容max-width1720px/min-width0/居中不变。不能把CSS变量直接当原生@media阈值，也不能漏搬组合选择器的另一半。

未来夜间模式只预留语义颜色覆盖位置，如`[data-admin][data-theme='dark']`；初版不实现开关/新配色。文章内部选定的文字/高亮颜色是内容格式，不随Admin tokens重写。Review迁移前后同数据同视口对照，公共样式提取不得改变其视觉效果。

## 7. 公共MarkdownEditor与渲染契约

**实施状态（Task 07B/07C）**：公共受控编辑器、双格式安全渲染器、同源格式政策与保守的人工转换预览已落地并接入 Library 编辑页。格式测试与临时浏览器预览已通过，跨仓读者端和真实历史 ID53 的浏览器对照仍待后续验收。

### 7.1 基础交互与业务隔离

用受控textarea保留现有IntroductionEditor的文本输入方式，外加小工具栏和Write/Preview（或并排）视图；接口以`value`、`onChange`、label/disabled等基础属性为限。用selectionStart/selectionEnd/setRangeText或等价方式插入语法并恢复焦点/选区；支持键盘操作、撤销/重做且不得因React更新丢光标，具体浏览器行为必须验收。

不包含contentId、Library DTO、保存请求、Generate、审核状态、score、资源URL拼接或CAS。旧Manage contentEditable不作为新编辑器底座，只复用能力/色板。IntroductionEditor及其他Admin输入本轮不批量替换；将来若接入，保持其外层生成/保存/冲突逻辑独立。

### 7.2 依赖评估与渲染流水线

**实现方式**：X-AI-field复用Task 06的`remark-parse + remark-gfm + remark-rehype + rehype-raw`、`rehype-parse`与`css-tree`，服务端校验和安全React渲染共用同一allowlist；Task 07B未增加依赖，也未使用jsdom/正则充当Markdown parser。Xfield在Library专用profile中补HTML解析/过滤，现有SafeMarkdown的skipHtml继续保护其他页面；两仓不跨仓import。

统一目标流水线：Markdown/CommonMark+GFM受支持子集 → 解析受限HTML为AST → 检查/规范化允许的style值和URL → 最终allowlist净化 → 受控React组件输出。后续插件/组件不得把不可信属性重新加回去。服务端校验、编辑预览和读者呈现使用同一格式政策；不能只在预览过滤。raw HTML解析必须配套净化，不能把`skipHtml=false`当安全实现。[react-markdown说明](https://github.com/remarkjs/react-markdown#appendix-a-html-in-markdown)、[rehype-sanitize说明](https://github.com/rehypejs/rehype-sanitize#security) 支持该边界。

两仓独立，不跨仓import、不新建公共npm平台；本文拥有政策，每仓有薄实现与同一套契约样例，变更要对两边跑相同测试。预览可bundle renderer，但不得bundle jsdom/DB/admin-auth；jsdom只用于服务端离线HTML检查和兼容测试。HTML→Markdown转换依赖不预先指定：只覆盖受限历史语法，无法保真就保留legacy并阻断转换；若真正需要通用转换能力再评估成熟库，不自写通用HTML/Markdown引擎。

### 7.3 支持的表达

| 能力 | 新内容的标准表达 |
|---|---|
| 加粗 / 斜体 / 删除线 | `**text**` / `*text*` / `~~text~~` |
| 标题 | `#`至`######`；两端同一层级映射：#→h2、##→h3，依次至h6封顶，避免文章内第二个页面h1 |
| 无序/有序列表 | `- ` / `1. `，支持嵌套和多段；不自动把每个换行当列表 |
| 引用 | `> `；保留旧引用能力；特殊引用样式才保留受限blockquote HTML |
| 链接 | `[text](https://...)`；安全外链属性由renderer添加 |
| 普通段落/换行 | 空行分段，显式Markdown hard break或br换行；soft break按CommonMark处理，不全局加white-space:pre-wrap改变新Markdown语义 |
| 文字颜色 / 高亮 | `<span style="color: #d44c47">text</span>` / `<span style="background-color: #fbf3db">text</span>` |
| 字号 | span的font-size，按钮16/18/22px，调整能力限制10–48px，保留旧范围 |
| 行内/块代码、分隔线 | CommonMark语法，代码中的HTML只作为文字，不执行；不引入高亮引擎 |
| 预览 | 与读者相同parser/profile/安全政策，呈现差异仅限外层容器布局 |

首轮无图片上传、MDX/JSX、iframe、交互任务表单或可执行代码；GFM删除线启用。静态GFM表格可保留thead/tbody/tr/th/td的结构，长表格容器内滚动，不扩展成表格编辑器。任务列表即使输入，也只能呈现无交互的受控标记，不能执行原始input。

Markdown出现在保留HTML块内部受CommonMark块规则影响，不能靠插入`**`假装已格式化。工具栏必须对该上下文做等价的受限HTML操作，或明确提示改在Markdown段落操作，不能无提示生成预览无效的标记。引用等原生能力优先输出Markdown；不把完整文档包进div导致内部Markdown不解析。

### 7.4 色板与受限HTML安全政策

色板沿旧Manage，界面“默认背景”代表移除background-color，不写透明色覆盖：

| 名称 | 文字 | 背景 |
|---|---|---|
| 默认 | #37352f | 移除背景 |
| 灰 | #787774 | #f1f1ef |
| 棕 | #9f6b53 | #f4eeee |
| 橙 | #d9730d | #faebdd |
| 黄 | #cb912f | #fbf3db |
| 绿 | #448361 | #edf3ec |
| 蓝 | #337ea9 | #e7f3f8 |
| 紫 | #9065b0 | #f6f3f9 |
| 粉 | #c14c8a | #faf1f5 |
| 红 | #d44c47 | #fdebec |

允许最终结构：p、br、strong/b、em/i、del/s、u、span、div、blockquote、h1–h6（按层级映射输出）、ul/ol/li、a、code/pre、hr及上述静态table结构。div只为兼容历史块，不给任意class/id能力。拒绝script/style/iframe/object/embed/svg/math/form/input等不可信活动节点；其子树不以unwrap方式重新激活。代码节点中的相同字符串保持转义文字。

属性默认拒绝。仅a可有经验证的href/title，ol可有合理整数start，表格对齐限定left/center/right；链接target/rel由renderer固定设置，外链`target=_blank, rel=noopener noreferrer`。剥除事件、id/name/class、任意data-*和DOM clobbering入口。链接只允许无凭据的HTTP(S)、单斜线站内路径，禁止javascript/data/file、协议相对URL和控制字符；不合规链接显示为文字并在管理预览提示。内容link/homepage字段的安全展示也遵此URL边界，原始DB值不被重写。

仅span/blockquote/div/p可保留以下已解析且完全合法的CSS；无通配style放行：

- color/background-color：#RGB/#RRGGBB或每通道0–255的rgb()；背景可接受transparent输入并规范化为移除。RGB与等价hex可规范化而不改变颜色。
- font-size：10–48的有限数值px。
- blockquote的border-left：0–8px的solid及上述合法颜色；margin：0–48px的一或两个有限值（0可无单位）；padding-left：0–48px。
- 不允许url()、var()、expression、@import、!important、position/display、负值/超界布局、任意CSS函数；不能仅按属性名白名单检查，更不能依赖“React会转义”代替CSS/URL校验。

预览/读者净化是在内存AST层发生，不回写源文；新源内容含不支持标签/属性/样式时，保存必须给出问题而非悄悄删除。历史不支持格式也需显式兼容报告，未经确认不得转换。所有样式先parse再判定完整值；不能用分号/冒号split+宽松正则承诺安全。

### 7.5 legacy_html分支与存储安全

legacy_html以HTML片段或纯文本原意处理，使用相同安全allowlist，不先跑Markdown，避免旧星号/下划线被当标记。保留旧换行的可见语义（legacy容器pre-wrap或等价受控换行），不对整段二次escape实体。不将未净化内容放入编辑contentEditable/innerHTML；可用只读source textarea与安全预览，不执行源HTML。

markdown_html只保存Markdown+受限HTML源，不存预览HTML。新建为此格式；全文没有HTML不意味着可自动改变legacy标志。两种格式使用同一允许能力/安全政策；历史分支仅解析入口和换行语义不同。renderer始终净化，即使API来自本项目。

未知或缺失format不能通过内容正则猜测。迁移导入显式legacy_html；过渡读取旧接口缺此字段时，仅由明确标识的旧接口适配器按legacy处理，不能把任意新接口缺字段默认为Markdown。新Library API缺格式是契约错误。

### 7.6 人工转换与兼容验收

普通读取、切换记录、保存其他字段均不转换源文。人工选择“转换为Markdown并预览”后生成独立草稿，显示旧安全预览、新预览和转换告警；取消保留原文。只有确认保真并提交PUT时，原子保存why_recommend及format=markdown_html；失败保留两份草稿。编辑器本身不认识Library行或请求。

| 旧HTML / 文本 | 转换原则 |
|---|---|
| 普通文字中的`* _ # [ ]` | 按需要转义为字面内容，不能新增原来没有的Markdown语义 |
| strong/b、em/i、普通blockquote | 可转标准Markdown；引用有需保留的特殊style时继续受限HTML |
| p/div/br、连续空行 | 显式区分段落/换行/空白，验证前后阅读结构，不简单strip标签 |
| span颜色/背景/字号 | 保留等价受限HTML样式，不因Markdown不支持而丢弃 |
| u、特殊引用布局 | 保留受限HTML；不能把u擅自变成斜体 |
| 实体/引号、嵌套格式 | 只decode/encode正确层级，`&amp;`不得变成可见`&amp;`或重复编码；嵌套组合做AST对照 |
| 未支持的标签/样式/活动内容 | 报告具体位置和差异；禁止静默损失后标为转换成功，保留legacy/原文，危险内容永不执行 |

ID53样例需保留加粗、16px、红/黄文字、引用3px solid #d7d4c8、margin8px 0、padding-left12px与#55584f文字色。另以人工构造的高亮、字号10/48、链接/标题/列表/斜体/删除线、非法CSS/URL与代码文字覆盖新能力。旧54条样本不能代替这些测试。

**实际验证状态**：已实现安全renderer与保守converter；converter保持合法HTML源码，仅在legacy与markdown_html两条解析分支的安全结构一致且无敏感空白时提供待确认草稿，否则明确阻断。它不承担通用HTML→Markdown语法改写。人工构造样本的结构、样式及浏览器预览已核验；真实ID53的浏览器视觉往返与跨仓对照尚未完成。正式开放转换前必须通过文本、结构、样式和浏览器视觉对照；有差异就阻断那条转换，不批量转换历史数据，不换其他Admin编辑器。

## 8. Authentication接入

所有Admin页面和API的唯一认证规范见 [Admin & API §3](04-technical-spec/admin-api.md#3-鉴权与请求安全)；不在此复制Session算法、Cookie、时效和文件格式。Library仅复用既有体系，不使用Library Supabase Auth、不新增用户/RBAC/权限表。

Library接入必须同时具备：Proxy matcher覆盖`/library/:path*`、Admin Layout补统一服务端Session检查、Library Server Page/管理数据读取入口在DB前检查，以及每个Admin Route Handler独立adminApiError。写入沿用sameOrigin；公开GET不需要管理员。Layout检查是补充，不能因为它redirect就假设children没有并行读取或RSC payload不会泄露。

统一页面helper的最小实现建议、partial rendering限制与全Admin验收范围以全局规范为准。Library连接失败不妨碍登录或其他Admin/AI页面；Session不依赖Library数据库。

**实施状态**：Task 04已完成全Admin共用页面鉴权、Layout检查和Proxy的Library matcher；Task 06已完成Library Admin API各入口的独立鉴权；Task 07C管理页面在读取业务数据前独立检查Session。全局规则见 [Admin & API §3](04-technical-spec/admin-api.md#3-鉴权与请求安全)。

## 9. 数据、资源与上线顺序

本节记录已完成的历史迁移原则与验收依据；当前可执行的操作入口见 [Operations](09-operations.md#library-运行与迁移)。正式导入曾经核对 dry-run 与源数据 hash；原始数据、DDL、恢复 SQL、SHA-256、report 和 plan 保留在 Git 忽略目录。用户已明确免除旧 MySQL 退役前的备份恢复演练；历史导入工具已删除，不再作为日常运行能力。

1. 从核准MySQL原始字段、DATE与三关系读取，保留ID/NULL/空串/评分/标签；三关系按§3.2验证后构成数组。正式导入须经 dry-run 确认，不拿API的偏移日期当迁移源。
2. 所有导入why_recommend保留原始字符串，format显式legacy_html；不批量HTML→Markdown、不重新生成摘要/推荐理由。分配首页精选顺序与created/updated初始化必须记录来源/真实导入时间。
3. 用生产ID关联核准的cover/icon清单；文件名中的旧编号不是DB ID。先迁当前51个展示版本、所需作品Icon及默认装饰图修正；其他原图/编码保留备份/状态，不凭后缀删除。图片版权/来源与资源哈希保留。
4. 实际验证独立Supabase、Schema/Migration、角色权限及CDN DNS/HTTPS/读取权限/缓存/回滚路径；生产报告中的未配置/风险项不视为已解决。
5. 先部署Xfield双格式renderer和新API字段适配，保持旧API可读；再启用新Library API/Admin和新格式写入。协调日期修正、首页查询与cover显式NULL语义，不只换baseURL。
6. 验收读写、作品数、旧详情URL、顺序、筛选、富文本、资源及错误状态；确认全部消费者切换和恢复窗口后，另行批准旧Manage/Node API/MySQL退役。生产公网3306/Manage风险另由负责人处理，不夹带本轮自动修复。

**Task 09A 读者端代码审查**：当前 Home、`/library`、`/library/[id]` 经 Web `lib/api.ts` 和独立 Node API 读取 MySQL；旧 Manage 有另一条直连 MySQL 写入链路。读者端已使用 `X_AI_API_BASE_URL` 的服务端公开 API 模式读取 Daily Brief/In-depth；Library 可沿用该模式与现有 `/ai` 代理。切换时以 Public DTO 的 `cover`、`icon` 和 `featured_order` 为权威：`homepage=true` 取精选并保序，空精选才另取普通列表前三条；显式 `cover=null` 不再按标题补图。旧详情默认 `/home/detail-cover.webp` 在已复制资源中不存在，实际有 `.jpg`。旧详情的正则 HTML/CSS 净化须替换为与 X-AI-field 同源的解析/白名单和双格式 renderer，跨仓通过同一份政策源码及相同用例核对。作品资源直接使用 API 完整 URL；首页装饰图、详情属性 Icon、Daily Brief source-logo 等项目内资源需独立改为 CDN 路径，favicon/站点品牌资源可按 metadata 使用方式保留。Xfield 业务代码与旧服务本轮均未修改。

**Task 09B/09C 代码实施状态**：Xfield Home、Library 列表和详情已改用 `X_AI_API_BASE_URL` 的服务端 Library Public API，保持动态/no-store；首页使用 `homepage=true` 的 API 顺序，成功返回空精选才另取普通列表前三条，失败不触发兜底。读者端保留原 URL、筛选与排版；显式 NULL 封面不按标题补图，作品 Icon/封面使用 API 完整 URL。Xfield 逐字节复制本仓 `src/lib/library-format.ts` 并移植安全 renderer；跨仓源码及相同安全用例已通过本地测试，后续改政策需同步复制与复测。首页图、详情属性 Icon、Source Logo 和文件 favicon 使用统一 CDN helper；详情默认图改为已存在的 JPG。旧 Manage 已由用户停写，旧 Node API、Manage、MySQL、标题映射和项目内静态文件保留至 Task 10；本轮未部署或修改历史业务数据。真实 Public API 只读核对54行、精选15→3→2、ID53日期、NULL封面和ID45 GIF；实际读者页对接本地 API 只读通过。浏览器视觉、HTTPS 资源及正式切换仍待验收。

**Task 10A/10B 仓库实施状态**：用户确认 Task 09 读者端人工浏览器验收通过后，Xfield 已将 Next.js Web 提升到仓库根目录，移除旧 Node API、Manage、MySQL/fixtures/标题封面映射及项目内内容图片副本；`cover-system/`、`prompt-generator/`、其输入 JSON 和历史审查文档保留。根目录依赖安装、类型检查、lint、build、Library/富文本/Daily Brief/In-depth 回归及本地 dev/start 已通过。仓库 PM2 与 Nginx 样本已调整，服务器服务和 MySQL 数据库尚未变更；生产部署与退役仍属 Task 10C 及后续操作。

**当前状态（2026-11-30）**：Xfield 读者端与 CDN 已正式运行，旧 Node API/Manage 已从 PM2 删除，旧 `xfield` MySQL 库及专用账号在最终 SQL 备份后删除，MySQL 服务已停止并禁用。上面的 Task 09/10A 记录是各阶段当时状态，不表示当前仍有旧运行依赖。备份位置和仍支持的命令见 [Operations](09-operations.md#library-运行与迁移)。

## 10. 实施范围、验收与待验证

### 10.1 最小实施范围

已实施独立 Library 模型/连接/Migration、内容 CRUD 与图片 API；Contents 管理页、LIBRARY 导航与鉴权；公共 MarkdownEditor/Library renderer 与安全契约；公共 tokens/Header；Xfield DTO、资源、双格式、日期与首页适配。Library 不增加采集、LLM、Pipeline、评论、收藏、登录用户、搜索平台、复杂分类/分页、整个 Admin 重构或批量更换编辑器。

### 10.2 验收标准

| 边界 | 必须验证 |
|---|---|
| 双库 | AI-only无Library配置仍可用；Library失败503不影响AI；两池和迁移输出/journal/目标互不串用；角色无匿名直写 |
| 模型 | 23字段的类型/默认/NULL/长度、真实DATE、时间戳更新、数组元素NULL/重复/长度/维度/精确比较、跨内容同值可用、featured_order正数唯一、旧ID与sequence |
| 历史 | 原54条、原评分标签、Type/Platform未知值、空link、ID53修订与format保留；不默默trim/转换 |
| API | 全量PUT缺字段/清空/unknown、无记录404、失败503/500、顺序占用409、source/total、两个搜索范围、featured/classic与homepage分离、默认无截断 |
| 认证 | 全Admin页面、RSC导航/直接数据入口、所有Admin API均拒未登录；写Origin拒跨站；补Layout检查但Page/handler仍校验；匿名Public仍可读 |
| 编辑渲染 | 同一政策的预览/读者、旧HTML和实体/嵌套/换行、高亮和字号、Markdown常用功能、选区/撤销、源文保存往返、非法标签/CSS/URL不执行且不静默损失 |
| CSS/UI | 六个Review Header视觉不变；375px与760/800px临界/桌面；色板/长链接/代码/表格不使整页横向滚动；失败保留草稿 |
| 资源/切换 | CDN HTTPS/哈希/Content-Type、Icon覆盖→类型默认、封面空值/默认图、旧数字URL、15/3/2顺序、精选成功为空时普通列表前三条兜底、无/ai/ai或本机浏览器URL |

实现后按修改边界运行typecheck/lint/build与focused tests；数据库约束测试原则上仅用独立测试库，不能让加载.env的诊断脚本随意写生产。Task 05C 经用户明确指定，在尚为空表的未来正式 Library 项目中执行了事务回滚测试并核对最终空表和 sequence。测试命令/上线操作的正式入口仍由 [Operations](09-operations.md) 维护。

### 10.3 尚需实际验证的事项

- 用户已在独立 Library Supabase Project 手动应用 Migration 并导入54条历史记录。Task 05C 已核验实际连接、迁移 hash 和真实约束。Task 05D 的旧 MySQL 只读快照含三表121/83/135条关系，dry-run 无数据/约束冲突；导入提交报告记录54行、ID 1–54、identity sequence 下一值55，源 hash 与原 plan 一致。原值、日期、精选顺序、51个封面和23个显式Icon的逐字段验收见迁移运行报告；用户免除了旧 MySQL 退役前的恢复演练，最终 SQL 备份已单独保存。项目配额与生产图片写入权限仍待验收。
- Task 07B复用现有解析依赖，Node/Next构建、同源CSS/URL净化、编辑选区与桌面/440px浏览器预览已验证；Task 09B/09C 已通过 Xfield 与本仓的政策源码逐字节及同例 AST 对比。真实历史 ID53 的跨站浏览器视觉往返、更多设备上的撤销/重做仍待验证。
- converter对ID53及其他保留格式的浏览器保真；无法保真不能切格式，不是允许丢失内容。
- 生产图片上传、非 root 运行身份及资源目录权限；作品 Icon 与素材权利。CDN HTTPS 和旧服务退役已完成。Task 05D 已确认 ID 1/10/23 缺失封面和 ID 23 不确定 Icon 保留 NULL。

数组比较和format字段已确认，不再列为未决。其他新发现若影响旧数据语义，先报告并留在实施门禁，不顺手改历史值。
