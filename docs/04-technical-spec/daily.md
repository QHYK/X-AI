# Daily Pipeline 技术边界

本文件维护 Daily 的模块关系、持久化和发布一致性。AI 判断职责见 [AI Workflow](../03-ai-workflow-spec.md)，业务执行顺序、scope、eligibility 与 Retry 见 [Daily Workflow](../06-workflow-spec/daily.md)，字段与约束见 [Data Model](../05-data-model/daily.md)。

## 1. 模块与持久化边界

| 模块 | 技术职责 | 持久化边界 |
|---|---|---|
| Collection | RSS / Gmail 来源采集、标准化和原始身份去重；Gmail 先保存邮件再写 Raw。 | `newsletter_emails`、`raw_articles` 与来源元数据 |
| Content Completion | 三个独立 Firecrawl Pool；仅有效正文写库后计为 success，运行统计与持久化边界见 [Workflow](../06-workflow-spec/daily.md#5-content-completion)。 | Raw 正文与本次运行统计 |
| Stage1 | 共享 LLM Client 完成内容理解，验证输出后映射 Routing | 保留内容写入 `processed_contents`；Ignored 状态留在 Raw，不创建对应处理结果 |
| Stage2 | 将 Event Candidates 合并为中间分组，不生成最终 Event | `event_groups` / `event_group_items`，由 `src/processing/event-group-persistence.ts` 写入 |
| Stage3 | Event / Digest Category / Long-form 独立排名 | Event 写 Review Snapshot；每个 Digest Category 和 Long-form 独立事务写排名 |
| Stage4 | 对选中 Review Items 独立 enrichment；按需使用外部上下文 | `stage4_runs`、Event drafts，完整后事务发布 |
| xkcd Post-processing | Stage4 后按 Workflow 日期处理 xkcd Inspiration；图片理解与可选 Explain xkcd 参考 | `processed_contents` 双语解析、Raw xkcd metadata；不改变 Event 发布 |

业务编排在 `src/processing/*-job.ts` 与 Daily CLI，HTTP / Review 复用业务服务；不在 UI 维护第二套 Pipeline。Prompt 通过数据库 Published Version 加载，Schema、模型参数与工具由代码管理，通用边界见 [Architecture §5](architecture.md#5-llm-integration)。

### Content Memory

Stage1 / Stage3 复用 [Memory Runtime](discovery.md#memory-runtime)。Stage1、Stage3 Digest / Long-form 仅使用启用的 `content`；Stage3 Event Ranking 使用启用的 `content + event`。Stage3 一次读取两种 Type，再按任务过滤并保持优先级 / 创建时间顺序；以独立 `memory` 字段加入动态 User Input。每次模型调用的自动重试复用已构造请求，不重复追加 Memory；空结果不增加字段，读取失败明确失败且不调用模型。

Memory 不写入 Published Prompt，也不保存历史 Snapshot。重新执行时允许读取当前 Memory。Evaluation 复用调用层时不自动查询 Memory。

### Stage4 来源覆盖

Stage4 使用选中 Group 的完整文章输入。生成预算随来源数增长（4,000–16,000 output tokens）。失败继续按既有 Retry / Resume 处理；成功历史 Event 不会因此自动重新生成。具体字段见 [Stage4 Prompt Contract](../07-prompt-spec/daily.md#stage-4--selected-event-enrichment)。

## 2. Event Group、Review 与最终 Event

Company Digest Group 使用独立的 `company_group_snapshots`、`company_groups`、`company_group_items`，不复用 Event Group 的按日替换和 Review / Event 发布语义。Stage 2 每次创建独立快照；Stage 3 在 Consolidation 后校验成员、持久化有效 membership，并与独立 Company Digest 在同一分类排名；Stage 4 独立生成与发布，失败 Group 退回有效成员文章。表定义见 [Data Model](../05-data-model/daily.md#company_group_snapshots)，执行与恢复见 [Daily Workflow](../06-workflow-spec/daily.md#7-stage-2--event-merge)。

```text
processed_contents (event)
    ↕ event_group_items
 event_groups
    ↓ Stage3 Review Snapshot
 event_review_items (review_run_id)
    ↓ Stage4 Run (review_run_id / daily_date)
 events (stage4_run_id / event_review_item_id)
```

- `event_group_items` 是正式来源 membership，允许同一 Candidate 属于不同 Groups；唯一约束仅防止同一 Group 内重复成员。
- Review Snapshot 固定该次 Event 排名及关联 Group，`ai_rank` 与人工 `display_rank` 分开保存。
- 同一内容可能是多个 Event 的来源。公开来源查询通过 Group membership 读取，不能要求单值 `processed_contents.event_id` 覆盖多对多关系。
- `event_id` 只是兼容 backlink：`syncPublishedProcessedContentBacklinks()` 仅在当前发布 Run 内唯一归属时回填，多重归属保持空值。

关联实现见 `src/processing/stage4-persistence.ts`、`src/lib/ranking-review.ts` 与 `src/lib/daily-brief.ts`。不要将允许共享来源解释为 Event 已在业务语义上去重。

## 3. Stage4 Run 与 Event 复用

### 3.1 精确执行上下文

数据库主路径由 `src/processing/stage4-job.ts` 读取最新 Review Selection，`loadOrCreateStage4Run()` 按 `review_run_id` 复用 Run。Event 的 `(stage4_run_id, event_review_item_id)` 唯一关系防止同 Run 重复记录，不是跨 Run 的业务去重约束。

`loadGeneratedReviewItemIds()` 同时核对 Run、Review Snapshot、Daily 日期与 Event 日期，仅将匹配的 `draft` / `published` / `archived` Event 视为已有成功 enrichment。不能只凭 `publication_status` 复用其他 Snapshot 的内容。

已有成功 Event 跳过模型调用；Partial Run 只补缺失项。历史 NULL Selection Snapshot 的成功 Run 保持原有完整性校验和发布同步；新 Run 成功后 Retry 直接复用，不重新发布。该复用不等于并发 enrichment 的严格 exactly-once 保证。

自动 Run 的批量 Selection 由 `src/processing/stage4-selection.ts` 实现。候选 Snapshot 与 Run 创建一起落库；按 Run ID 的 Session Advisory Lock 串行化 Dedup，模型调用期间保留一条专用连接、不保留事务，要求直连 / Session Pooling（拒绝已知 Transaction Pooling 配置）。最终 Snapshot 与 `expected_count` 同一 SQL 写入，失败不开始 enrichment；锁占用明确拒绝，失去连接后不再重试模型或提交选择。Prompt 使用现有 Stage4 数据库版本绑定；已完成选择不再读取 Active。连接失效与跨进程锁仍需独立 PostgreSQL 环境验证。

### 3.2 Draft 与原子发布

每项成功 enrichment 立即写 `draft`，未发布前不切换正式来源关联。`persistStage4Draft()` 遇到同 Run / Review Item 冲突不覆盖旧内容。

`publishStage4Run()` 在短事务内：

1. 新 Run 根据 `selection_snapshot` 锁住固定 Review Item 集合，再锁 Stage4 Run；只同步这些成员的当前人工排名，不根据最新排名重新选择成员。历史 NULL Snapshot Run 继续按原有人工排序选择。已成功的新 Run 不重新发布，避免撤销后续人工发布。
2. 确认当前入选项全部已有匹配的成功 Event；不完整则回滚，不发布部分新结果。
3. 归档同日期旧 Published Events，发布本 Run 的当前入选项，从 Review Items 同步 `display_rank`，刷新兼容 backlink。
4. 将 Run 标记为 `success` 后提交；失败整体回滚。

生成阶段失败可留下可复用 Draft，并将 Run 更新为 `partial` / `failed`；Draft 不自动成为公开结果。此发布事务不跨 LLM 请求。

### 3.3 归档与 Human Review 恢复

`src/lib/ranking-review.ts` 复用 Stage4 的 draft / 发布服务。移出 Top10 的 Event 归档，重新移入时匹配同一 Review Snapshot 的已有 Event（包括 archived），无需重新 enrichment；确实缺失才生成。

Review 保存事务校验 enrichment 对应集合仍与当前排序一致，随后更新入选状态、排名和 Feedback。失配明确失败，不能把另一个 Snapshot 的 Event 当作缺失项的替代品。状态转换为：

```text
新生成 → draft → published → archived → published
```

## 4. 排名与人工操作一致性

- Stage3 的 `ai_rank` 可更新；`src/processing/stage3-persistence.ts` 仅在 `display_rank` 未人工偏离旧 AI 排名时跟随更新，否则保留人工顺序。
- Event Review 在事务内锁排名行，并先用负数临时排名再写连续正排名，避免交换过程中的唯一键冲突；只为实际触碰且顺序改变的项目记录 Feedback。
- Digest Put Back 与 Stage3 共用短事务排名锁。Put Back 初次追加末尾，后续 Stage3 可将其纳入重新排名并清除 `put_back_at`；不承诺永久置底。完整操作与技术约束见 [Manual Operations](../06-workflow-spec/manual-operations.md#2-digest-put-back) 和 [Digest Put Back](admin-api.md#digest-put-back)。
- Human Review 调用生产 enrichment 与持久化能力；Model Evaluation 仅保存隔离输入和输出，不回写正式排名或 Event。接口边界见 [Admin & API](admin-api.md#73-human-review)。

## 5. 当前一致性边界

以下为已接受、暂未修复的限制，不应将事务内校验描述为全局幂等保证：

- **Stage2 重跑**：`event-group-persistence.ts` 按日期删除并重建 Groups；已发布 Event 的历史来源关联可能受影响。
- **跨 Stage4 Run 发布**：单 Run 发布具有事务原子性，但同日期不同 Run 的并发发布尚无日期级全局串行保证，仍可能留下重复 Published 结果。

本文件只说明上述限制对技术行为的影响，不定义新的修复方案或操作入口。运行与恢复仍以 [Daily Workflow](../06-workflow-spec/daily.md) 为准。

### Stage3 检查点与恢复一致性

Stage3 付费执行前必须创建 durable `pipeline_runs`。`details` 保存当次 Event Ranking、Consolidation / Digest 各分类和 Long-form 状态；结构见 [Data Model](../05-data-model/daily.md#pipeline_runs)。写入使用 SQL `jsonb_set` 与分类级合并，不在应用层读改写整个 JSONB；CLI 结束记录不替换 details。

Event Review Snapshot、Consolidation routing / membership / Feedback、各分类排名及 Long-form 排名分别与自己的成功标记在同一短事务提交。Consolidation 与 Digest Ranking 使用既有排名锁，事务内重新校验成员，不跨模型调用持有事务。人工 display_rank 的保护规则不变。

恢复查询同日期的各次 Stage3 Attempt，逐项验证输入 Hash、UUID 映射、Request / Fragment 版本和实际业务结果，不能只读取 Latest Attempt 或依据父 Run 状态判断。Event 恢复沿用原 Review UUID；仅通过 Consolidation 新增且有 Feedback 证据的成员不反向改变 Event Ranking 输入，Stage4 仍从完整 event_group_items 读取来源。Consolidation 校验剩余 Digest 输入及已转入 Event 的成员关系。

新检查点不依赖 runtime 文件。历史 `metrics.stage3_digest_checkpoints` 继续只读兼容；旧 Digest 文件只作为严格验证后的付费输出缓存，不能替代当前数据库输入。同类结果不拼接不同历史 Run；复用记录 source_run_id，本次调用与 tokens 为零。恢复流程见 [Daily Workflow](../06-workflow-spec/daily.md#8-stage-3--channel-ranking)。
