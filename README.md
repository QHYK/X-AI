# What is X-AI-field

X-AI-field 是一个 AI 驱动的信息筛选系统：持续收集可信信息源，通过 AI
完成内容理解、筛选、事件合并、排序与事件补全，生成帮助用户了解每天最重要的财经、商业、科技和科学事件的中文 Daily Brief。

## Current Status

当前已形成完整可运行链路：

-   Source Collection / Content Completion
-   Stage 1--4 AI Processing
-   Daily Workflow Orchestrator
-   PostgreSQL Production Data
-   Daily Brief Public API
-   Internal Dashboard
-   Human Review & Feedback
-   Manual Model Evaluation
-   In-depth Discovery 候选审核与公开分页 API
-   Discovery CLI、Dashboard 异步提交、Worker 与 Scheduled CLI
-   独立 Library PostgreSQL、Public/Admin API、内容管理与图片处理

本仓库提供 Pipeline、后台与公开 API；独立的 Xfield Next.js 项目负责 Home、Library、Daily Brief 和 In-depth 读者页面。Library 内容与资源路径由本仓维护，Xfield 通过 Public API 读取。首页 `/` 仍为启动占位页。

## Daily Brief

Daily Brief 包含四个部分：

-   **Today's Events** --- 重大事件，多来源合并并保留来源差异
-   **Source Digests** --- 值得关注的分析、研究、科技、商业和科学内容
-   **Long-form Reads** --- 值得投入时间完整阅读的深度内容
-   **Daily Inspiration** --- xkcd、NASA Image of the Day 等轻量内容

具体产品定义与内容标准见
[`docs/01-product-spec.md`](docs/01-product-spec.md)。

## System Overview

``` text
Sources
  ↓
Collection → Exact Dedup → Content Completion
  ↓
Stage 1 — Understand / Select / Route
  ↓
Event / Digest / Long-form / Inspiration
  ↓
Stage 2 — Event Merge
  ↓
Stage 3 — Channel Ranking + Exact Dedup
  ↓
Stage 4 — Selected Event Enrichment
  ↓
PostgreSQL
  ↓
Daily Brief API / Dashboard
```

系统同时包含 Human Review 和独立的 Model Evaluation Workflow。
Discovery 独立消费已完成的 Daily 数据，不接入 Daily Job；技术边界见
[`docs/04-technical-spec/discovery.md`](docs/04-technical-spec/discovery.md)，执行规则见 [`docs/06-workflow-spec/discovery.md`](docs/06-workflow-spec/discovery.md)。

完整高层工作流见
[`docs/02-workflow-overview.md`](docs/02-workflow-overview.md)。

## Tech Stack

-   **Application:** Next.js + TypeScript
-   **DB:** 独立的 AI 与 Library PostgreSQL
-   **ORM:** Drizzle ORM
-   **AI:** OpenAI-compatible LLM providers, Structured Output, optional
    Web Search
-   **Content Retrieval:** RSS + Firecrawl
-   **Scheduling:** External Cron / Scheduled Job

应用保持 Next.js + PostgreSQL 架构；Discovery Worker 独立消费数据库中的持久化任务，不引入外部消息队列或 Workflow Engine。

## Quick Start

``` bash
npm install
cp .env.example .env.local
npm run dev
```

项目配置 `basePath=/ai`，开发服务器默认后台入口为 `http://localhost:3000/ai/dashboard`，登录入口为 `/ai/login`。

后台登录还需配置 `ADMIN_PASSWORD_HASH`（运行 `npm run admin:hash-password` 生成）及 `ADMIN_COOKIE_SECURE`。

数据库、LLM Provider、Firecrawl 等完整环境变量说明，及任务、脚本命令均见
[`docs/09-operations.md`](docs/09-operations.md)。

## Core Commands

``` bash
npm run dev
npm run build
npm run start

npm run typecheck
npm run lint

npm run db:migrate
npm run db:seed

npm run daily
npm run daily -- --date=YYYY-MM-DD
```

Discovery 的 CLI、Worker 安装与启动、Scheduled CLI / Cron 配置统一见
[`Operations`](docs/09-operations.md)；定时入口只提交任务，需要 Worker 消费。

独立 Stage、Evaluation、Regression Tests、Diagnostics、Backfill /
Recovery 等操作入口统一见
[`docs/09-operations.md`](docs/09-operations.md)。

## Documentation

项目采用 **One Fact, One Source of Truth**
具体规则只在其所属文档维护，其他文档只引用。

完整文件索引与按任务阅读入口见 [`docs/00-index.md`](docs/00-index.md)；下表仅提供高层导航。

| Document | Responsibility |
|---|---|
| [`01-product-spec.md`](docs/01-product-spec.md)               | 产品目标、产品规则、Daily Brief 结构、内容与 Review |
| [`02-workflow-overview.md`](docs/02-workflow-overview.md)     | 系统高层工作流与主要模块关系 |
| [`03-ai-workflow-spec.md`](docs/03-ai-workflow-spec.md)       | Stage 1--4 AI Capability Semantic Contract |
| [`04-technical-spec`](docs/04-technical-spec)           | 技术架构、模块边界与稳定技术决策 |
| [`05-data-model/README.md`](docs/05-data-model/README.md)                   | AI 与 Library 数据模型导航 |
| [`library-spec.md`](docs/library-spec.md) | Library 业务、API、资源与编辑渲染契约 |
| [`06-workflow-spec`](docs/06-workflow-spec) | Production Daily｜Discovery 流程 |
| [`07-prompt-spec`](docs/07-prompt-spec)                 | Application ↔ LLM Prompt / Structured Output Contract |
| [`08-source-list.md`](docs/08-source-list.md)                 | Source 配置 |
| [`09-operations.md`](docs/09-operations.md)                   | Commands、CLI、环境变量、测试、诊断与人工操作 |

Coding Agent 的工作方式与 Context Loading 规则见 [`AGENTS.md`](AGENTS.md)。

## Engineering Principles

KISS · YAGNI · LLM-first · Rules only when necessary · One Fact, One Source of Truth
