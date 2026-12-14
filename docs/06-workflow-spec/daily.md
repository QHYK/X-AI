# Processing Workflow

本文档定义 X-AI-field **Production Processing Workflow 的实际执行逻辑**：每一步何时执行、读取什么数据、如何判断、产生什么结果、如何失败与重跑，以及各 Stage 之间如何保持明确 lineage。

本文档不重复定义 AI 的判断标准或 Prompt Contract：

- AI 各 Stage 的职责与语义：见 `../03-ai-workflow-spec.md`
- 系统架构与稳定技术决策：见 `../04-technical-spec/architecture.md`
- 数据表、字段、约束与索引：见 [Data Model](../05-data-model/daily.md)
- Structured Output / Prompt Contract：见 `../07-prompt-spec/daily.md`
- 完整系统总览：见 `../02-workflow-overview.md`

> 本文档描述“系统怎么跑”，而不是“模型应该怎么判断”。

---

## 1. Workflow Overview

正式 Daily Workflow 由一个 Orchestrator 顺序执行：

```text
Collection
    ↓
Pre-Stage1 Exact Dedup
    ↓
Content Completion
    ↓
Stage 1 — Content Understanding & Selection
    ↓
Stage 2 — Event Merge
    ↓
Stage 3 — Channel Ranking
    ↓
Stage 4 — Selected Event Enrichment
    ↓
Post-processing — xkcd Inspiration Enrichment
    ↓
Publish-ready data
```

正式入口：

```bash
npm run daily
```

各阶段也允许人工单独执行，用于开发、诊断和局部重跑：

```bash
npm run collect:rss
npm run complete:content
npm run process:stage1
npm run process:stage2
npm run process:stage3
npm run process:stage4
npm run postprocess:xkcd
```

Daily Workflow 不引入独立 Workflow Engine、Message Queue 或多套定时器。Collection 内依次执行 RSS、Gmail，两者独立捕获结果。任一 Collector 整体失败时，将 Daily 标为 failed，不进入后续步骤。已安全保存原始邮件、仅来源 / 模板尚未支持的 unsupported 记录 Warning（邮件 ID、原因及 warning_count），不导致 partial；skipped 为正常完成。MIME、Source 配置、模块校验、持久化等真实失败及 conflict、RSS 部分来源失败仍标记 Collection partial，保留成功数据并继续下游；若下游完成，Daily 最终仍为 partial 且 CLI 非零退出，不误报 success。下游步骤整体失败仍立即停止。

---

## 2. Daily Scope

### 2.1 Daily Date

系统统一使用：

```text
Timezone: Asia/Shanghai
Daily boundary: 08:30
```

一个 Daily Date 表示“截至该日 08:30 已结束的一期”。

例如：

```text
Daily 2026-08-25

base published_at scope:
2026-08-24 08:30
<= raw_articles.published_at <
2026-08-25 08:30
```

如果未显式指定日期，Orchestrator 选择**最近一个已经结束的 08:30 boundary**。

显式重跑 / backfill：

```bash
DAILY_DATE=2026-08-25 npm run daily
```

同一 `DAILY_DATE` 必须得到同一个固定 24 小时 base scope，不能因为实际执行时间变化而漂移。

### 2.2 `published_at` 与 `daily_date`

需要区分两个概念：

**`raw_articles.published_at`**

- 表示内容原始发布时间；
- 用于定义 Daily 的基础时间范围；
- 用于 Content Completion / Stage 1 的时间 eligibility；
- `collected_at` 只表示系统何时采集，不用于 Daily 内容归属。

**`processed_contents.daily_date`**

- 表示该内容实际在哪一期 Daily 中首次进入 Production Workflow；
- Stage 1 在 Selected 内容写入 `processed_contents` 时赋值；
- Stage 2 / Stage 3 后续以该字段读取当前 Daily 的候选内容；
- 用于容纳延迟采集（late-arrival）的内容。

因此，late-arrival 文章即使原始 `published_at` 早于当前 Daily 的 24 小时 base scope，只要仍处于 Stage 1 catch-up window，并在当前 run 首次被选中，就归入当前 `daily_date`。

### 2.3 72 小时 Catch-up Window

Daily Workflow 中：

```text
Content Completion
Stage 1
```

不只读取 24 小时 base scope，而使用：

```text
daily_end - 72 hours
<= raw_articles.published_at <
daily_end
```

目的：覆盖 RSS / Source 延迟进入系统但仍值得处理的内容。

Daily scope 本身仍是 24 小时；72 小时只是一层 **catch-up eligibility window**。

相关环境值由 Orchestrator 统一生成并传给子步骤。子步骤不得重新按“当前时间”独立计算 Daily 范围。

---

## 3. Collection

### 3.1 Responsibility

Collection 负责：

```text
External Source
    ↓
Fetch
    ↓
Normalize
    ↓
Basic identity dedup
    ↓
raw_articles
```

不同 Collector 最终必须输出统一 Raw Article 结构。

当前正式实现以 RSS/Gmail Collector 为主。

### 3.2 Source Selection

Collector 读取 `sources` 配置，只处理启用的 Source，并根据 `collection_method` 选择对应 Adapter。

概念上的 Adapter：

```text
RSS
Email
Web
```

当前没有必要建立通用复杂 Collector Framework；不同来源只在确有差异时增加轻量 Adapter。

### 3.3 Collection-level Exact Dedup

Collection 阶段优先使用来源提供的稳定 identity：

```text
source_id + source_item_origin_id
```

例如：

```text
RSS GUID
Atom ID
Email module identity
```

没有稳定 item ID 时，再使用 URL 等稳定字段。

确定为同一 Source Item 的内容不再次插入 `raw_articles`。

Newsletter 以人工验收的 Source-guided Selection 为唯一规则；生产与 Review 调用 `src/collectors/gmail/`，人工标注不参与解析。手动 Collector 先按 Gmail Message ID 独立提交原始邮件到 [newsletter_emails](../05-data-model/daily.md#newsletter_emails)，再从已保存邮件解析并将全部结构类型写入 Raw；Daily Collection 与手动命令复用同一正式入口。

Gmail 自身的滚动窗口为执行时刻前 72 小时，按 `received_at`，与 Stage 1 catch-up 独立。每次采集同时重试库内窗口内的 collected / unsupported / failed，跳过 success、明确允许零模块的 skipped 和 conflict；无接收时间或窗口外邮件保留，仅显式 Message ID 手动重跑。success / skipped / conflict 在获得邮件行锁后再次检查，避免并发重复处理。

原始邮件获取、解析、模块入库是不同结果：未知来源或不支持格式记 unsupported，Raw 失败记 failed；明确允许的广告零模块记 skipped。模块及成功映射、success 状态在同一事务提交。邮件行锁及既有 Source 行锁保护模块写入，不按 URL 合并。已有 Raw 时按实际标题、正文、URL、接收时间、结构类型、原文边界和 Source 一对一比较；相同内容复用原记录，不仅因 Parser 版本变化判冲突；集合或内容不同则 conflict，不新增、覆盖或删除。success 不自动重解析，conflict 暂停自动处理。Origin 约定见 [Raw Article](../05-data-model/daily.md#source_item_origin_id)；运行及手动恢复入口见 [Operations](../09-operations.md#gmail-newsletter-手动采集)。

---

## 4. Pre-Stage1 Exact Dedup

Collection 后、进入正文补全 / Stage 1 前，对 Raw Articles 做第二层 **exact duplicate** 处理。

该步骤只处理可确定为同一原文的重复，不进行语义相似度判断，也不做 Event merge。

当前规则包括：

```text
normalized / trimmed URL 相同
或
title 相同
```

若存在重复：

```text
winner → 保持可处理
loser  → raw_articles.stage1_status = ignored
          processing_error = "duplicate"
```

winner 使用确定性的 Application Code comparator，依次考虑：

1. `content_text` 长度更长；
2. Source 名称长度更短；
3. ID 作为最后稳定 tie-breaker。

当前 comparator 不使用 `created_at`。该规则只用于 exact duplicate 中选择保留记录，不表达 Source 质量或内容重要性。

跨媒体报道同一现实事件不属于这里的重复：

```text
Reuters: Fed ...
Bloomberg: Fed ...
FT: Fed ...
```

这些必须全部保留，交给 Stage 2 判断是否属于同一 Event。

Newsletter `non_content` 不参与候选或历史参考去重；`standalone_content` 按模块身份处理，不因标题或引用 URL 与 RSS 相同而合并。`external_reference` 继续使用既有 URL / title exact dedup，不另建 URL 解析或重定向去重系统。

---

## 5. Content Completion

### 5.1 Responsibility

Content Completion 只解决：

> 当前 Raw Article 是否有足够正文供 Stage 1 理解？

它不负责内容价值判断，也不调用 LLM。

xkcd 是独立的来源元数据例外：同一步骤按本次 published scope 调用官方漫画 JSON，补充图片、Title Text、transcript 和原始发布日期；失败保留 RSS 内容，可从已有 HTML 的 `img.title` 降级。xkcd 不进入 Firecrawl 正文 Pool，也不消耗其配额。

```text
raw_articles
    ↓
content sufficient?
    ├─ yes → keep
    └─ no
        ↓
      Firecrawl scrape
        ↓
      extract article-relevant content
        ↓
      update content_text
```

### 5.2 Eligibility

只有正文不足且具有可抓取 URL 的 Raw Article 才需要进入正文补全。

所有持久化 Source 的 `collection_method = Email`（忽略大小写及首尾空白）均跳过 Content Completion；不抓取邮件中的外部链接、不覆盖邮件正文。非 Email 的 `non_content` 同样不补全，其余来源行为不变。

标准 URL 解析后，hostname 为 `bloomberg.com` 或其合法子域，且 pathname 以 `/news/audio/` 或 `/news/videos/` 开头的文章不进入 Completion 候选，不依赖 Source Name / ID。URL 预筛选发生在 source 排名、per-source / 总 limit 和 Pool 分配之前；候选数与剩余数使用同一规则。非法 URL、其他域名或其他路径保持既有行为。此排除仅用于 Completion，不写 Raw、不算抓取失败，也不影响 RSS Collection 或后续 Stage 1。

典型情况：

```text
content_text = null
content_text = empty
内容明显不足以支撑 Stage 1 理解
```

具体正文充分性判断由 Content Completion implementation 维护，不在 Prompt 中实现。

### 5.3 Fetch & Persistence

当前使用 Firecrawl `/v2/scrape` 获取 Markdown。

一次 Content Completion 最多选择 90 个既有排序后的候选；按顺序固定分为三个并行工作池：A 使用 `FIRECRAWL_API_KEY` 处理前 30 篇，B 使用 `FIRECRAWL_API_KEY_2` 处理接下来的 30 篇，C 使用 `FIRECRAWL_API_KEY_3` 处理剩余最多 30 篇。不足的批次为空，不在 Key 间转移或接管任务；每池沿用既有并发、重试、超时和限流。三个 Key 均须在启动时配置，即使没有候选也会验证。90 为处理上限，不是成功保证。具体环境变量见 [Operations](../09-operations.md#53-collection-与-content-completion)。

提取优先关注：

```text
Abstract
Takeaways
Key Points
Summary
Article body
```

结果：

- Stage 1 所需正文写入 `raw_articles.content_text`；
- 原始 Firecrawl Markdown 只进入 runtime artifact；
- 只有经过清洗、足够完整且具有后续详情复用价值的正文才写入 `full_content_text`；
- Stage 1 不读取 `full_content_text`。

runtime 会额外记录每个工作池的分配、成功/失败、Firecrawl 请求、retry，以及最终可识别的 429 / timeout 错误计数；这些仅用于运行观测。

### 5.4 Failure

补抓失败不会删除 Raw Article。

```text
Completion failed
    ↓
Raw Article remains
    ↓
Stage 1 may still judge from available title / metadata / content
```

Content Completion 失败和 Stage 1 失败是两个独立概念。

补全 success 仅在现有提取 / 清洗标准通过、最终 `content_text` 写入 Raw 且更新恰好一行后计入；Firecrawl 响应成功但正文无效为 unusable，不计成功。单篇处理 / 写入失败会记录 failed，其他 Pool 继续；处理 / 写入异常使本次 Run 为 failed，但保留其他已完成统计。平均有效长度只使用本次 success 文章写入的 `content_text.length`，不使用原始 Markdown 或独立保留的 `full_content_text`；无成功时为 null。`attempted_count` 统计非 skipped 文章，`firecrawl_request_count` 包含实际重试请求，两者不等同。

### 5.5 Runtime

每次运行创建：

```text
runtime/content-completion/<timestamp>/run.json
```

至少记录：

- candidate count
- selected count
- success / failed / skipped
- remaining backlog
- duration
- effective limit / per-source limit
- effective scope

失败 run 也保留真实已获得 metrics；未知值保持 `null`，不根据数据库当前状态反推历史结果。

---

## 6. Stage 1 — Content Understanding & Selection

### 6.1 Eligibility

只处理：

```text
raw_articles.stage1_status IN ("pending", "failed")
```

并满足当前执行的时间范围。

在查询、LIMIT 和分批之前排除持久化 `metadata.newsletter.content_type = non_content`；Evaluation 输入读取同样排除。`standalone_content` 与 `external_reference` 保留进入 Stage 1 的资格，允许 URL 为 NULL，业务 routing 仍由 Stage 1 判断。结构分类的存储契约见 [Raw Article metadata](../05-data-model/daily.md#metadata)。

两种执行方式：

**Daily Workflow**

```text
使用 daily_end 向前 72 小时的 published_at catch-up window
```

**Standalone**

```text
默认读取最近 24 小时 published_at
```

### 6.2 Micro-batch

Stage 1 为减少请求数量使用 micro-batch，但每篇文章仍独立判断。

Provider 按逻辑 Batch 编号分配，不受并发完成顺序影响。初始批次优先尝试 Codex；其既有 retry 耗尽后，仅该 Batch 回退到当前配置的 Stage1 Provider；其余批次直接使用当前配置的 Provider。批次边界以 `src/processing/stage1-job.ts` 的 `CODEX_LOGICAL_BATCH_COUNT` / `stage1ProviderForLogicalBatch()` 为准，配置与诊断入口见 `../09-operations.md` §5.4，本节不重复维护该数值。

当前默认：

```text
batch size:                15 articles
single article threshold:  20,000 characters
batch total threshold:     60,000 characters
concurrency:               3
```

Long-form 或超出单篇正文阈值的文章单独处理。

Workflow-relevant overrides：

```bash
STAGE1_CONCURRENCY=2 npm run process:stage1
STAGE1_BATCH_SIZE=10 npm run process:stage1
STAGE1_BATCH_MAX_CONTENT_CHARS=15000 npm run process:stage1
STAGE1_BATCH_MAX_TOTAL_CHARS=50000 npm run process:stage1
```

Standalone diagnostic / limited run 可使用：

```bash
STAGE1_LIMIT=20 npm run process:stage1
```

完整 CLI / environment parameter reference 后续统一维护在 Operations / Commands 文档；本文只保留影响 Workflow 行为的参数。

### 6.3 Retry and Split Fallback

一个 micro-batch 的 LLM retry 耗尽后：

```text
failed batch
    ↓
split in original order
    ↓
left half + right half
    ↓
only failed subsets continue splitting
    ↓
singleton
```

已经成功的子集不再次调用。

该机制用于隔离异常 input，而不是通过无限 retry 掩盖问题。

### 6.4 Persistence

Stage 1 的结果：

**Ignore**

```text
raw_articles.stage1_status = ignored
不创建 processed_contents
```

**Selected**

```text
raw_articles.stage1_status = selected
创建 processed_contents
processed_contents.daily_date = current workflow dailyDate
```

**Failed**

```text
raw_articles.stage1_status = failed
raw_articles.processing_error = ...
```

Stage 1 rerun 只重新处理 `pending` / `failed`；已经 `selected` / `ignored` 的文章不重复处理。


### 6.5 Runtime

每次 Stage 1 run 保存可审计 input / attempt / summary，例如：

```text
runtime/stage1/<run-id>/
    batches/
    attempts.jsonl
    summary.json
```

runtime 用于诊断、统计和 lineage，不代替 Production DB。

---

## 7. Stage 2 — Event Merge

### 7.1 Candidate Loading

Stage 2 从 Production DB 读取当前：

```text
processed_contents.daily_date = target dailyDate
routing = event
raw_articles.stage1_status = selected
```

Stage 1 runtime 只作为本次 Workflow lineage / debug 信息保存，不作为 Stage 2 业务候选筛选条件。

### 7.2 Execution

```text
Event Candidates
    ↓
build Stage2Input
    ↓
single long-context LLM call
    ↓
Stage2Output
    ↓
Event Groups
```

Stage 2 当前不做：

- batch merge；
- cross-batch reconciliation；
- Event ranking；
- 最终 Event enrichment；
- `events` persistence。

Event Group 是可重建的 Production 中间态。Stage 2 成功后，将当前 `daily_date` 的 Event Groups 作为可替换 snapshot 写入 `event_groups` / `event_group_items`。Stage 3 从该 DB snapshot 读取 Event Groups；runtime artifacts 只用于 observability / debug，不作为 Stage 3 的业务输入。

### 7.3 Validation

模型输出应满足：

```text
每个 candidate 恰好属于一个 group
不遗漏 ID
不重复 ID
不生成不存在的 ID
```

Stage 2 优先保留可安全解释的 Structured Output。assignment anomaly 分级如下：

```text
同内容跨 Group 引用 / 同 Group 重复 / missing ID
→ runtime warning
→ 保留跨 Group membership；同 Group deterministic dedupe；继续 replace snapshot

invented / modified ID
→ fatal validation
→ 写入 failed runtime diagnostic，且不 replace Event Group snapshot
```

### 7.4 Persistence and Runtime

Stage 2 成功后，以当前 `daily_date` 为 scope replace 对应的 Event Group snapshot：

```text
event_groups
    ↓
event_group_items
```

该 DB snapshot 是 Stage 3 的正式业务输入。重复执行 Stage 2 可以重建并替换当前 Daily 的 snapshot，不直接创建最终 `events`。

Stage 2 同时写入 runtime artifacts：

```text
runtime/stage2/<run-id>/
    input.json
    id-map.json
    output.json
    run.json
```

`run.json` 记录 model / prompt version、token usage、retry / duration、assignment validation、warnings、success / failed 等运行信息。`llm_attempts` 记录每个请求的编号、provider、耗时与脱敏错误诊断。warnings 保存 cross-group memberships、same-group duplicates 与 missing IDs；`pipeline_runs.metrics` 只保存相应的计数摘要。runtime artifacts 用于 observability / debug，不作为 Stage 3 的 Production Source of Truth。

---

### 7.5 Company Digest Grouping

同一 Stage 2 独立处理当前 Daily 中仍为 `digest`、`Company` 且 Raw 已被 Stage 1 选中的文章。模型依据标题、摘要、可用 Entities、来源和 URL 判断主要公司；同一公司不同事件可分组，背景提及或行业相同不构成分组。只保存至少两个唯一有效成员的 Group，未分组文章继续独立参与排名。未知 ID、跨组重复成员或结构非法导致本次 Company Grouping 失败，Event Merge 的成功结果保留。每次尝试生成带输入 Hash 的独立 Company snapshot；失败或重跑不复用与当前输入不匹配的旧快照。Prompt Contract 见 [Stage 2 Company Grouping](../07-prompt-spec/daily.md#company-digest-grouping)，表见 [Data Model](../05-data-model/daily.md#company_group_snapshots)。

## 8. Stage 3 — Channel Ranking

Stage 3 不是一次单一 Ranking，而是多个有顺序依赖的步骤。

### 8.1 Inputs

**Event**

```text
读取 event_groups / event_group_items
where daily_date = target dailyDate
```

Stage 3 读取 Stage 2 已持久化的当前 Daily Event Group snapshot，不从 Stage 2 runtime artifact 重建业务输入。

**Digest / Long-form**

```text
processed_contents.daily_date = target dailyDate
raw_articles.stage1_status = selected
```

Digest 分组和输入 Hash 计算前，Stage3 将当前 Daily、`routing=digest`、Raw 为 `selected` 且不属于六个 Digest 分类的记录统一写回 `General`，保留 routing。六分类集合复用 `DIGEST_CATEGORY_KEYS`，不修改全局 Category 枚举。每条修正保存 `invalid_digest_category` Warning（内容 ID、原分类、General）；修正失败停止执行，修正成功本身不导致 PARTIAL，后续 Retry 不重复统计。

### 8.2 Execution Order

```text
Event Groups
    ↓
Event Global Ranking
    ↓
persist Event Top 50 Review Snapshot
    ↓
Code selects Top 15 Events
    ↓
Event–Digest Semantic Consolidation (per Category, excluding Science)
    ↓
Science Publication Enrichment
    ↓
Digest Ranking by Category
+
Long-form Global Ranking
```

### 8.3 Event Ranking

LLM 最多返回 50 个 Event Groups。

```text
AI ranking
    ↓
event_review_items snapshot
    ↓
Code Top N selection
```

最终 Top N 由 Application Code 决定，不由 LLM 自行决定展示数量。

当前正式 Stage 4 cutoff：

```text
Top 15 Events
```

#### Ranking ID normalization

Stage 3 只持久化本次候选集合中的唯一 ID。模型返回的 unknown / modified ID 与后续重复 ID 会被剔除并写入 runtime warning / diagnostics；保留其余合法 ID 的模型相对顺序。

- Event Ranking 不补齐模型遗漏项；只要候选非空且仍有至少一个合法 ID，即可输出不超过 50 项的连续排名。
- Digest 与 Long-form 将遗漏的合法候选按稳定输入顺序追加到末尾，形成覆盖全部候选的连续排名。
- 若候选非空且模型没有返回任何合法 ID，该子 Ranking 失败；不会把未知 ID 写入业务数据。

`pipeline_runs.details` 保存各子步骤状态、验证计数和失败原因，`metrics` 保存聚合调用与消耗；runtime 为辅助诊断。每次执行的 `run.json` 汇总 unknown / duplicate / deterministic fallback 计数；各 Ranking 的 `ranking-diagnostics.json` 保存具体 ID 和计数。即使子 Ranking 最终失败，已发生的 LLM attempts、retry、duration 与可用 token usage 也会保留在 `run.json` / `pipeline_runs.metrics`，失败详情写入 `ranking-failure-diagnostics.json`。

### 8.4 Event–Digest Semantic Consolidation

<!-- 保留 §4 的 Pre-Stage1 Exact Dedup；Stage3 不再执行 Cross-channel 或 Digest Global Exact Dedup。 -->

按 Event Ranking 的 Top 15、逐个 Digest Category 判断同一具体事件的报道；Science 不参与。独立分析、趋势研究及同一主体的不同事件保留 Digest。输入输出及严格 ID 校验见 [Consolidation Contract](../07-prompt-spec/daily.md#eventdigest-consolidation)。

每类验证成功后，立即在同一事务中将匹配文章的 routing 从 digest 改为 event、加入原 Event Group、写 routing_error Feedback 和成功检查点；不创建 Group、不改 Event 排名或已保存的 Review Items。未匹配文章保留 Digest。

模型失败继续其他分类；事务失败则整类回滚并使本次执行 failed。Resume 对未完成或失败分类重新调用模型；成功分类须结合检查点、输入、版本及实际成员关系验证后复用。后续 Digest / Long-form 失败不回滚已提交的 Consolidation。Digest Ranking 重新读取当前 routing=digest 集合。

### Company Membership Validation and Mixed Ranking

Event–Digest Consolidation 完成后、Company Digest Ranking 前，代码重新验证 Group 成员的 Daily、routing、category 和当前 Digest Ranking 资格。失效成员标记 `active=false`；剩余不足两篇的 Group 不再作为 Ranking Unit，剩余文章独立参与。成员变化后，Ranking Input 使用当前有效成员的标题与摘要，不使用旧 hint 或 summary，也不额外调用模型。Company Group 与独立文章进入同一次分类 Ranking Request；Group 成员不另占排名位置。输入 Hash 覆盖当前成员和实际请求字段，旧排名仅在输入及 Prompt 版本验证通过时复用。Group 排名与 Company 文章排名、成功检查点在同一短事务提交。

### 8.5 Science Publication Enrichment

Science Digest 在 Ranking 前允许补充可靠 publication / journal 信息。

该步骤只补充 ranking 所需 metadata，不改写文章核心内容，也不把 subject feed 名称误当成真实 journal。

### 8.6 Digest / Long-form Ranking

```text
Digest    → 按 Category 独立排序
Long-form → 全局排序
```

Event Review snapshot、每个 Consolidation Category、每个 Digest Ranking Category、Long-form 是独立持久化单元。Category 通过 parse、validation、确定性 normalization 后立即原子提交；某类模型失败继续其他 Category 和 Long-form，不回滚成功分类。所有有效 Ranking 完成为 `success`（可带 Warning）；部分产物成功、部分失败为 `partial`；关键数据库写入失败仍为 `failed`。Stage4 只依赖有效 Event Review snapshot。

Retry 对各 Category 分别核对输入 Hash、同一 Digest Request 的 Published UUID / Fragment 快照、成功记录及当前完整排名；其他分类变化不使本类失效。Hash 覆盖 Category、候选的实际模型字段、输入顺序与内容 UUID 映射。不能只凭 ai_rank 非空复用，也不能把遗漏 ID 再补齐后宣称旧产物完整。成功结果复用不计本次 LLM calls，失败或输入变化的分类才重新调用。

旧 Run 的分类输出即使未落库，也可在输入、ID 映射、Prompt/Fragment UUID 及完整唯一连续排名均验证通过后，作为已付费结果重新原子落库；不能验证则重新生成。恢复技术及状态载体见 [Daily Technical Spec](../04-technical-spec/daily.md#4-排名与人工操作一致性)。

结果写入：

```text
processed_contents.ai_rank
```

首次建立 rank 时：

```text
display_rank = ai_rank
```

如果已有人工 Review 修改过 `display_rank`，普通 Daily rerun 不应覆盖人工排序。

### 8.7 Event Review Snapshot

Event Ranking 成功后创建新的：

```text
event_review_items.review_run_id
```

完整保存当次 Event Top 50（不足 50 时保存全部）。

Stage 4 最终创建 Event 时，将对应：

```text
ai_rank
display_rank
event_review_item_id
```

一并写入 `events`。

---

## 9. Stage 4 — Selected Event Enrichment

### 9.1 Trigger

Stage 3 完成后，Stage4 从当前 Review Snapshot 按人工 `display_rank` 取 Top 20，执行内部批量跨天 Dedup Selection，再处理最多 15 个选中 Event Groups。

新 Run 先保存候选 Snapshot，再读取目标 `dailyDate` 前两天成功 Stage4 Run 的 Published Events。历史为空时记录 `skipped` 并取原始 Top 15；有历史时按 [Dedup Contract](../07-prompt-spec/daily.md#stage-4--event-dedup) 调用一次模型，失败最多重试两次，全部失败记录 `fallback` 并取原始 Top 15。成功仅过滤 `duplicate_ids`，保留原顺序并截取最多 15 条；不修改原始排名，不从 Top 20 外补齐。

最终集合持久化后，Enrichment、Retry / Resume 和自动发布均复用它，不因人工排名或 Active Prompt 改变而重选。历史 `selection_snapshot IS NULL` Run 保留原有恢复语义，不补做 Dedup。已成功的新 Run 再次执行只返回已有状态，不撤销后续显式人工调整；人工晋级不执行整批 Dedup。

每个 Event 独立 enrichment。当前 Production DB path 按 Selected Events 顺序串行执行 enrichment；不把并发参数作为当前 Production Workflow contract。具体可执行参数见 `../09-operations.md`。

### 9.2 Execution

```text
Selected Event Group
    ↓
context need pre-check
    ├─ existing sources sufficient
    │      ↓
    │   Chat Completions
    │
    └─ external context materially needed
           ↓
       Responses API + web_search
           ↓
       final structured Event
    ↓
Schema Validation
    ↓
Persistence Plan
```

普通 Structured Output 默认使用 Chat Completions。

只有当上下文预判确认现有 source 不足以理解事件时，才进入 Responses API + Web Search 路径。

是否真的执行过 Web Search，Application Code 必须根据真实 tool usage / provenance 判断，不能只相信模型在输出 JSON 中自行声明。

### 9.3 `event_date` and Daily Attribution

`event_date` 不由 LLM 输出。

当前 Production 语义中，Stage 4 Event 属于一个明确的 Workflow Daily：

```text
events.event_date = stage4_runs.daily_date = target dailyDate
```

因此 `event_date` 表示该 Event 在 Production 中所属的 Daily attribution date，不再根据组成 Event 的 source article 最早 `published_at` 单独推导。

Source article 的原始发布时间继续保存在 `raw_articles.published_at`；late-arrival 内容进入哪一期 Daily，由 Stage 1 写入的 `processed_contents.daily_date` 以及后续当前 Daily snapshot 决定。不要混用 source publication time、现实事件发生时间与 Production Daily attribution。

### 9.4 Draft Persistence and Atomic Publish

Stage 4 的持久化 scope 以当前 `daily_date` / `stage4_run` 为边界，而不是从 Event source timestamps 推导多个 `event_date` scope。

```text
target dailyDate
    ↓
create Stage 4 Run
    ↓
persist Top 20 → Dedup / fallback / skip → fixed selection (≤15)
    ↓
enrich each Selected Event
    ↓
persist durable draft Event immediately
    ↓
draft count == expected_count ?
    ├─ no  → run remains partial; do not replace previous published run
    └─ yes → atomic publish current complete set
             + archive previous published set for the same Daily
```

每个 enrichment 成功后立即把对应 Event 作为当前 `stage4_run` 的 draft 持久化，避免前面已经完成的 Event 因后续单项失败而丢失。发布校验固定选中集合的每个成员都有匹配的成功 Event，不能仅凭总 draft 数量判定完整。

同一 Daily 的 publish / archive 只作用于该 `daily_date` 的 publication state，不影响其他 Daily 的历史 Event。发布时不得形成“部分新 Event + 部分旧 published Event”的混合正式集合。

Stage 4 创建 Event 时保存对应的：

- `stage4_run_id`；
- `publication_status`；
- `event_review_item_id`；
- `ai_rank` / `display_rank`；
- 真实 external context provenance（仅真实发生 Web Search 时）。

`event_group_items` 是组成 Event 的 source membership truth，经 `event_review_items.event_group_id` 关联到最终 Event，允许 source content 被多个 Event 共享。`processed_contents.event_id` 仅为单值兼容 backlink；共享内容不写任意一个 Event ID。系统不创建额外 `event_articles` join table。

### 9.5 Daily Brief Visibility

Daily Brief 对同一 `daily_date` 只读取一个一致的 Stage 4 generation state：

- 当前 Run 已完整 publish：读取该 Run 的 published Event set；
- 已有旧 published set、当前 Run 仍为 running / partial：继续读取旧 published Event set；不返回 draft，也不混合两套结果；
- 尚无 published set、当前 Run 仍为 running / partial：可以返回该 Run 已完成的 draft partial set，并明确保持 partial 状态；新 Run 仅返回已完成 Selection Snapshot 中的成员，pending 选择不暴露 draft；
- complete-set publish 后原子归档并替换同一 Daily 的旧 published set。

因此 Stage 4 的 durable draft、complete-set publish、previous-set archive 与 Daily Brief read behavior 共同构成同一个 Production consistency contract。

---

### Company Group Enrichment and Publication

Stage 4 仅处理已排名且至少有两个当前有效成员的 Company Group；以成员标题、摘要和来源生成双语标题与摘要，不进行 Web Search。输入 Hash 与精确 Prompt Version 匹配且正文完整时可复用。每个 Group 独立生成，单个失败标记 fallback；最终在一个短事务中归档旧 Company snapshot、发布本次 snapshot 及各 Group 状态。该边界独立于 Event 发布，失败不阻止其他 Channel。Published Group 占一个排名位置；fallback 时仅在该位置按原文发布时间倒序、创建时间及 ID 稳定排序有效成员，展示数量可增加。成员 Routing 改动或 Put Back 不可让旧 Group 与独立文章同时展示。Prompt Contract 见 [Company Group Enrichment](../07-prompt-spec/daily.md#company-group-enrichment)。

## 10. Post-processing

<a id="xkcd-post-processing"></a>

### xkcd Inspiration Enrichment

Stage 4 后，独立步骤只查询当前 `daily_date` 的 `routing='inspiration'` 且 Source 为 xkcd 的记录；当日无候选时跳过网络和 LLM。逐篇读取官方 Title Text 与漫画图片，可选实时提取 Explain xkcd 的 Explanation 正文；社区资料缺失不阻止图片解析。模型结果通过结构化校验后，单篇事务同时写入双语解析和 Raw metadata。单篇失败保留原有 Summary，步骤记为 `partial`，不撤销已经发布的 Events；其他 Inspiration 不进入此步骤。

执行与 Prompt 导入入口见 [Operations](../09-operations.md)；模型输出约束见 [Daily Prompt](../07-prompt-spec/daily.md)。

---

## 11. Failure Handling

系统只处理已经实际出现的失败模式，不引入复杂 Workflow Engine。

### Collection

- 单个 Source 失败独立记录；
- 不应删除其他 Source 已成功采集的数据；
- 可单独重新运行 Collection。

### Content Completion

- 单篇 scrape 失败不删除 Raw Article；
- 后续 Stage 1 可以使用已有内容继续判断；
- runtime 保留真实 success / failed / backlog。

### Stage 1

- 单篇最终失败写 `stage1_status = failed`；
- 后续 run 可重试 failed article；
- 已成功 selected / ignored 内容不重复执行；
- batch failure 使用 split fallback 隔离问题输入。

### Stage 2

- Event Groups 是按 `daily_date` 保存的可重建 DB snapshot；
- Stage 2 rerun 可以 replace 当前 Daily 的 Event Group snapshot；
- Stage 2 不直接写最终 `events`；
- runtime failure 不应被 Stage 3 当作业务输入来源；
- invented / modified ID 等 fatal validation 失败时保留 failed runtime diagnostic，且不替换现有 snapshot；跨 Group、同 Group 重复和 missing assignment 是 warning，不阻断可安全的 snapshot replacement。

### Stage 3

- Ranking rerun 可以重新计算 `ai_rank`；
- 不覆盖已人工调整的 `display_rank`；
- 新 Event Ranking 成功后创建 Review snapshot；Resume 验证输入、版本与数据库结果后复用既有成功 Snapshot，不重复调用模型。

### Stage 4

- 每个成功 enrichment 先保存 durable draft；
- draft 未达到 `expected_count` 时 Run 保持 partial，不提交半套正式 Events；
- 只有 complete draft set 才能 atomic publish，并归档同一 Daily 的上一套 published Events；
- Daily Brief 不混合旧 published Events 与当前 Run drafts；
- Stage 4 publication / replacement 必须限定在当前 `daily_date` / `stage4_run` scope；
- 不修改其他 Daily 的历史 Event；
- 失败 run 保留 runtime artifacts 用于诊断。

---

## 12. Idempotency

### xkcd Inspiration Enrichment

已有双语 Summary 和成功标记的 xkcd 条目在普通重跑时直接复用，不重复请求模型；未成功的条目仍可在重跑时处理。显式 `DAILY_DATE` 重跑只检查该日候选，不改变其他 Daily 的结果。执行流程见 [Post-processing](#10-post-processing)。

Daily Workflow 必须能够安全重复执行。

当前核心规则：

```text
Collection
→ source item identity / URL dedup

Pre-Stage1 Dedup
→ duplicate Raw Article loser 标记 ignored，不重复进入 Stage 1

Stage 1
→ only pending / failed
→ processed_contents.raw_article_id unique

Stage 2
→ 当前 `daily_date` 的 Event Group DB snapshot 可重建 / replace
→ Stage 3 从 DB snapshot 读取
→ 不直接创建最终 events

Stage 3
→ ai_rank 可重算
→ display_rank 保护人工结果
→ Event Review 使用新 snapshot 保留历史

Stage 4
→ 以 `daily_date` / `stage4_run` 为 publication scope
→ 同一 Daily 重跑不影响其他 Daily 的历史 Event
```

显式 `DAILY_DATE` retry / backfill 必须继续使用同一 Daily scope。

---

## 13. Runtime Artifacts and Lineage

### 13.1 Prompt 绑定与原子运行记录（B3.2）

Request Type 第一次真正发出请求前选择 Active 并持久化精确 Version ID；同一 Stage 内后续批次、分类、自动重试和 Provider fallback 固定该版本。Stage3 的 Event / Consolidation / Digest / Long-form 各自懒绑定；Digest 任一分类匹配先前输入时继承该 Run 的 Digest 绑定，所有分类（含变化分类）固定同一 Request 版本；不存在匹配证据时选择当前 Active。Event / Long-form 沿用原 Resume 输入快照规则，复用不改写旧 Run。尚未执行的类型不提前绑定。Stage1/2 的重新启动本来就是新 Stage 执行，并不新增 Resume 模式。

Stage4 先按 Review snapshot 获取唯一 Run，再锁该数据库行首次绑定 Decision / Enrichment；数据库提交后才发请求。CLI Retry 与后台 Event Review 均复用相同 Run；全新 Run 不复制其他 Run 的版本。文件镜像失败明确报错，不以镜像取代数据库权威。字段位置见 [版本绑定载体](../05-data-model/prompt-registry.md#版本绑定载体)。

相关 Daily / Stage 的 `run.json` 使用同目录临时文件 + rename 原子写入，同进程按路径串行合并，保留已保存的版本映射。版本编号用于阅读，精确 UUID 用于恢复；字段与旧格式兼容规则见 [版本绑定载体](../05-data-model/prompt-registry.md#版本绑定载体)。Daily 父进程等待 Stage 子进程结束后才继续写；各独立执行有自己的 runtime 目录，因此不增加跨进程文件锁。

独立 Editorial / Put Back / Evaluation 的版本边界统一见 `../07-prompt-spec/registry.md` 的执行版本边界；它们不是 Daily Stage。


`runtime/` 用于：

- Debug；
- 可观测性；
- LLM input / output review；
- step metrics；
- upstream/downstream execution references；
- 必要时的数据恢复分析。

它不是：

- Production Database；
- Domain Source of Truth；
- 长期业务数据存储；
- 允许业务逻辑随意读取的“latest state”。

Daily Orchestrator 自身保存：

```text
runtime/daily/<run-id>/run.json
```

记录：

- `daily_date`
- timezone
- base scope
- catch-up scope / relevant step scope
- Collection / Completion / Stage 1 / Stage 2 / Stage 3 / Stage 4 run references
- `xkcd_postprocess_run`：`postprocess:xkcd` 子步骤报告的独立 runtime 目录路径；未取得时为 `null`
- step status
- duration
- failed step

Orchestrator 在 Stage 4 后运行 `postprocess:xkcd`，并将其执行状态记录在 `steps`。该子步骤另写 `runtime/xkcd-postprocess/<timestamp>/run.json`，同时记录 `pipeline_runs.step='xkcd_postprocess'`；子步骤非零退出在 Daily 中记为 `partial`，不回滚已发布 Event。Daily 的路径引用只用于运行关系与诊断，不作为 Post-processing 的业务输入。

核心原则：

> runtime artifacts 记录运行关系与诊断信息，但 Production stage 之间的业务输入以对应 DB state / snapshot 为准；不得通过扫描 runtime 目录寻找 “latest state” 来建立业务依赖。

---

## 14. Manual Execution

### Full Workflow

```bash
npm run daily
```

指定 Daily：

```bash
DAILY_DATE=2026-08-25 npm run daily
```

### Individual Steps

```bash
npm run collect:rss
npm run complete:content
npm run process:stage1
npm run process:stage2
npm run process:stage3
npm run process:stage4
npm run postprocess:xkcd
```

Standalone 命令主要用于：

- 开发；
- 调试；
- 单步骤验证；
- 局部恢复。

正式 Daily Production 应优先通过 Orchestrator 运行，以保证统一 scope 和明确 lineage。

本文只记录影响 Workflow 语义的关键参数。Provider diagnostics、Evaluation、测试、repair/backfill、数据库命令与全部 CLI 参数统一放到单独的 Operations / Commands 文档维护，避免 README 与 Workflow Spec 同时维护一份易漂移的命令清单。

---
