/**
 * 内部 Daily Workflow Dashboard 页面。
 *
 * 作为 Server Component 加载数据库业务统计，以及 DB-first 的 Stage execution summary；日期详情不会改变顶部最近七期数据。
 */
import { getDatabasePool } from '@/db/index.js';
import { requireAdminPageSession } from '@/lib/admin-page-auth.js';
import { getDiscoveryRunForDate, type DiscoveryDashboard } from '@/lib/discovery-dashboard.js';
import {
  discoveryRunCacheMetrics,
  discoveryStageTokenMetrics,
  getDiscoveryActiveRunForDate,
} from '@/lib/discovery-dashboard.js';
import { DiscoveryActions } from './discovery-actions.js';
import {
  formatContentCompletionRatio,
  formatCompletionSuccessRate,
  formatCompletionAverageLength,
  getDashboardData,
  type DashboardContentCompletionMetrics,
  type DashboardDuplicateFilterMetrics,
  type DashboardContentFunnel,
  type DashboardStageMetrics,
} from '@/lib/dashboard.js';
import { isCurrentDailyDate, isDailyWorkflowRunning } from '@/lib/daily-workflow-retry.js';
import { DailyRetryButton } from './daily-retry-button.js';
import { StepRetryButton } from './step-retry-button.js';
import { MetricInfo } from './metric-info.js';
import styles from './dashboard.module.css';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STAGE_LABELS = {
  stage1: 'Stage 1',
  stage2: 'Stage 2',
  stage3: 'Stage 3',
  stage4: 'Stage 4',
} as const;

type DashboardPageProps = {
  searchParams: Promise<{ date?: string | string[] }>;
};

/** 根据 query parameter 选择详情日期，并在服务端组装 Dashboard 数据。 */
export default async function DashboardPage({ searchParams }: DashboardPageProps) {
  await requireAdminPageSession();
  const { date } = await searchParams;
  const detailDate = Array.isArray(date) ? date[0] : date;
  const pool = getDatabasePool();
  const data = await getDashboardData(pool, { detailDate });
  const discovery = await getDiscoveryRunForDate(pool, data.detailDate);
  const activeDiscovery = await getDiscoveryActiveRunForDate(pool, data.detailDate);
  const canRetryDaily = isCurrentDailyDate(data.detailDate, data.latestDailyDate);
  const dailyWorkflowRunning = canRetryDaily ? await isDailyWorkflowRunning() : false;

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>X-AI-field · Internal</p>
          <h1 className={styles.title}>Daily Workflow Dashboard</h1>
          <p className={styles.subtitle}>
            最近 7 个已完成 Daily scope · 08:30 boundary（{data.timezone}）
          </p>
        </div>
        <div className={styles.headerActions}>
          <div className={styles.today}>Latest Daily · {data.latestDailyDate}</div>
        </div>
      </header>

      <section
        className={styles.summaryGrid}
        aria-label="Database totals"
      >
        <SummaryCard
          label="Raw Articles"
          value={data.totals.rawArticles}
        />
        <SummaryCard
          label="Processed Contents"
          value={data.totals.processedContents}
        />
        <SummaryCard
          label="Events"
          value={data.totals.events}
        />
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <div>
            <p className={styles.kicker}>Daily volume</p>
            <h2>最近 7 个已完成 Daily</h2>
          </div>
          <p>
            业务数据来自正式业务表；Stage1–4 执行摘要优先读取 pipeline_runs，缺失时才回退 runtime。
          </p>
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Date</th>
                <th>Raw</th>
                <th>Pending</th>
                <th>Selected</th>
                <th>Ignored</th>
                <th>Failed</th>
                <th>Completion</th>
                <th>
                  Completion Backlog{' '}
                  <MetricInfo text="当前 24h intake scope 中仍符合 Content Completion 条件的文章数。不同于 Content Completion 卡片中的 Remaining；Remaining 使用该次 Completion run 自己的 candidate scope。" />
                </th>
                <th>Completion Duration</th>
                <th>Stage1 Duration</th>
                <th>Processed Total</th>
                <th>Event</th>
                <th>Digest</th>
                <th>Long-form</th>
                <th>Inspiration</th>
                <th>Routing Corrections</th>
                <th>Stage2 Groups</th>
                <th>Stage3 Events</th>
                <th>Published Events</th>
                <th>Draft Events</th>
                <th>
                  LLM Calls{' '}
                  <MetricInfo text="各 Stage 实际发出的模型 API 请求总数，包含 retry 和 Stage4 context-decision 请求，不包含 Web Search tool calls。" />
                </th>
                <th>Input Tokens</th>
                <th>Output Tokens</th>
                <th>Duration</th>
              </tr>
            </thead>
            <tbody>
              {data.days.map((day, index) => (
                <tr
                  key={day.date}
                  className={index === 0 ? styles.currentRow : undefined}
                >
                  <th scope="row">{day.date}</th>
                  <td>{formatNumber(day.raw.total)}</td>
                  <td>{formatNumber(day.raw.pending)}</td>
                  <td>{formatNumber(day.raw.selected)}</td>
                  <td>{formatNumber(day.raw.ignored)}</td>
                  <td>{formatNumber(day.raw.failed)}</td>
                  <td>{formatContentCompletionRatio(day.runtime.contentCompletion)}</td>
                  <td>{formatNumber(day.completionBacklog)}</td>
                  <td>{formatDuration(day.runtime.contentCompletion?.durationMs)}</td>
                  <td>{formatDuration(day.runtime.stages.stage1?.durationMs)}</td>
                  <td>{formatNumber(day.processed.total)}</td>
                  <td>{formatNumber(day.processed.event)}</td>
                  <td>{formatNumber(day.processed.digest)}</td>
                  <td>{formatNumber(day.processed.long_form)}</td>
                  <td>{formatNumber(day.processed.inspiration)}</td>
                  <td>{formatNumber(day.routingCorrections)}</td>
                  <td>{formatMetric(day.runtime.stages.stage2?.groupCount)}</td>
                  <td>{formatMetric(day.runtime.stages.stage3?.selectedEventCount)}</td>
                  <td>{formatNumber(day.events.published)}</td>
                  <td>{formatNumber(day.events.draft)}</td>
                  <td>{formatMetric(day.runtime.llmCalls)}</td>
                  <td>{formatMetric(day.runtime.inputTokens)}</td>
                  <td>{formatMetric(day.runtime.outputTokens)}</td>
                  <td>{formatDuration(day.runtime.durationMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={styles.details}>
        <div className={styles.sectionHeading}>
          <div>
            <p className={styles.kicker}>Date details</p>
            <div className={styles.detailsTitle}>
              <h2>{data.detailDate}</h2>
              {canRetryDaily ? (
                <DailyRetryButton
                  dailyDate={data.detailDate}
                  initiallyRunning={dailyWorkflowRunning}
                />
              ) : null}
            </div>
          </div>
          <form
            action="./dashboard"
            className={styles.dateForm}
          >
            <label htmlFor="dashboard-date">Select date</label>
            <input
              id="dashboard-date"
              name="date"
              type="date"
              defaultValue={data.detailDate}
            />
            <button type="submit">View</button>
          </form>
        </div>

        {data.details.scopeCompleted && data.details.contentFunnel ? (
          <>
            <div className={styles.detailSummaryGrid}>
              <ContentFunnel funnel={data.details.contentFunnel} />
              <CategoryPanel
                title="Processed by Category"
                counts={data.details.processedByCategory}
              />
              <CategoryPanel
                title="Digest by Category"
                counts={data.details.digestByCategory}
              />
              <DuplicateFilterCard
                metrics={data.details.duplicateFilter}
                dailyDate={data.detailDate}
              />
            </div>

            <div className={styles.stageGrid}>
              <ContentCompletionCard
                metrics={data.details.contentCompletion}
                dailyDate={data.detailDate}
              />
              {Object.entries(data.details.stages).map(([stage, metrics]) => (
                <StageCard
                  key={stage}
                  label={STAGE_LABELS[stage as keyof typeof STAGE_LABELS]}
                  metrics={metrics}
                  dailyDate={data.detailDate}
                />
              ))}
            </div>
          </>
        ) : (
          <article
            className={styles.scopeNotice}
            role="status"
          >
            <strong>Daily scope has not completed yet</strong>
            <p>Details and Content Funnel are unavailable until the 08:30 boundary.</p>
          </article>
        )}
      </section>
      <section
        className={styles.details}
        aria-label="Discovery actions"
      >
        <h2>Discovery · {data.detailDate}</h2>
        <DiscoveryActions
          key={`regular:${data.detailDate}:${activeDiscovery?.id ?? ''}`}
          date={data.detailDate}
          mode="regular"
          active={activeDiscovery}
        />
      </section>
      {discovery ? (
        <DiscoveryRunCard
          run={discovery}
          date={data.detailDate}
          active={activeDiscovery}
        />
      ) : null}
    </main>
  );
}

function DiscoveryRunCard({
  run,
  date,
  active,
}: {
  run: DiscoveryDashboard;
  date: string;
  active: { id: string; status: string; errorSummary: string | null } | null;
}) {
  const regular = run.regularRun;
  const cache = regular ? discoveryRunCacheMetrics('regular', regular.stages) : null;
  const time = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat('zh-CN', {
          timeZone: 'Asia/Shanghai',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        }).format(new Date(value))
      : 'N/A';
  return (
    <section
      className={styles.details}
      aria-label="Selected date Discovery Run"
    >
      <div className={styles.sectionHeading}>
        <div>
          <p className={styles.kicker}>Discovery · Selected business date</p>
          <h2>Latest Discovery Run</h2>
          <p className={styles.subtitle}>
            {regular
              ? `所选业务日期共 ${regular.runCount} 次 Regular Run，汇总及 D2–D4 展示最新 Regular Run。`
              : '所选业务日期没有 Regular Run，汇总及 D2–D4 为 N/A。'}
            D5 独立展示最近执行的一次。
          </p>
        </div>
        <StatusBadge status={regular?.status ?? null} />
      </div>
      {regular?.errorSummary ? <p role="alert">{regular.errorSummary}</p> : null}
      <div className={styles.stageGrid}>
        <article className={`${styles.stageCard} ${styles.discoverySummary}`}>
          <dl className={styles.metricList}>
            <Metric
              label="Regular Run ID"
              value={regular?.id ?? 'N/A'}
            />
            <Metric
              label="Started · Shanghai"
              value={time(regular?.startedAt ?? null)}
            />
            <Metric
              label="Finished · Shanghai"
              value={time(regular?.finishedAt ?? null)}
            />
            <Metric
              label="Duration"
              value={formatDuration(regular?.durationMs)}
            />
            <Metric
              label="End reason"
              value={regular?.endReason ?? 'N/A'}
            />
            <Metric
              label="Candidates"
              value={regular ? formatNumber(regular.candidateCount) : 'N/A'}
            />
            <Metric
              label="Selected Articles · submitted for review"
              value={regular ? formatNumber(regular.reviewCount) : 'N/A'}
            />
            <Metric
              label="Cached input tokens"
              value={cache?.cachedInputTokens == null ? '—' : formatNumber(cache.cachedInputTokens)}
            />
            <Metric
              label="Cache hit rate"
              value={
                cache?.cacheHitRate == null ? '—' : `${(cache.cacheHitRate * 100).toFixed(1)}%`
              }
            />
          </dl>
        </article>
        {(['d2', 'd3', 'd4', 'd5'] as const).map((stage) => {
          const state = stage === 'd5' ? run.d5?.state : regular?.stages[stage];
          const tokens = discoveryStageTokenMetrics(state?.usage);
          return (
            <article
              key={stage}
              className={styles.stageCard}
            >
              <div className={styles.stageHeader}>
                <h3>{stage.toUpperCase()}</h3>
                <StatusBadge status={state?.status ?? null} />
              </div>
              {stage === 'd2' && regular && state?.status === 'failed' ? (
                <DiscoveryActions
                  key={`d2:${regular.id}:${active?.id ?? ''}`}
                  date={date}
                  mode="d2"
                  runId={regular.id}
                  available={regular.d2RetryAvailable === true}
                  active={active}
                />
              ) : null}
              {stage === 'd5' ? (
                <DiscoveryActions
                  key={`open:${date}:${active?.id ?? ''}`}
                  date={date}
                  mode="open"
                  active={active}
                />
              ) : null}
              <dl className={styles.metricList}>
                <Metric
                  label="Prompt version"
                  value={
                    (stage === 'd5' ? run.d5?.promptVersion : regular?.promptVersions?.[stage]) ??
                    '—'
                  }
                />
                {stage === 'd5' && run.d5 ? (
                  <>
                    <Metric
                      label={run.d5.runType === 'open' ? 'Open Run ID' : 'Regular Run ID'}
                      value={run.d5.runId}
                    />
                    <Metric
                      label="Executed · Shanghai"
                      value={time(run.d5.executedAt)}
                    />
                  </>
                ) : null}
                <Metric
                  label="Model"
                  value={state?.model ?? 'N/A'}
                />
                <Metric
                  label="Duration"
                  value={formatDuration(state?.elapsedMs)}
                />
                <Metric
                  label="LLM calls"
                  value={formatMetric(state?.usage?.requests)}
                />
                <Metric
                  label="Input tokens"
                  value={formatMetric(state?.usage?.inputTokens)}
                />
                <Metric
                  label="Output tokens"
                  value={formatMetric(state?.usage?.outputTokens)}
                />
                <Metric
                  label="Total tokens"
                  value={formatMetric(tokens.totalTokens)}
                />
                <Metric
                  label="Cached input tokens"
                  value={formatMetric(tokens.cachedInputTokens)}
                />
                <Metric
                  label="Cache hit rate"
                  value={
                    tokens.cacheHitRate === null
                      ? 'N/A'
                      : `${(tokens.cacheHitRate * 100).toFixed(1)}%`
                  }
                />
                <Metric
                  label="End reason"
                  value={state?.endReason ?? 'N/A'}
                />
              </dl>
              {state?.errorSummary ? <p className={styles.empty}>{state.errorSummary}</p> : null}
              {stage === 'd3' ? (
                <section
                  className={styles.topicQuestions}
                  aria-label="Topic Questions"
                >
                  <h4>Topic Questions</h4>
                  {regular?.topicQuestions.length ? (
                    regular.topicQuestions.map((question, index) => <p key={index}>{question}</p>)
                  ) : (
                    <p>N/A</p>
                  )}
                </section>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}

function ContentFunnel({ funnel }: { funnel: DashboardContentFunnel }) {
  const rows = [
    {
      label: 'Raw Content',
      chars: funnel.rawChars,
      ratio: '100%',
    },
    {
      label: 'Selected Content',
      chars: funnel.selectedChars,
      ratio: `${formatPercentage(funnel.selectedChars, funnel.rawChars)} of Raw`,
    },
    {
      label: 'Processed Summary',
      chars: funnel.processedSummaryChars,
      ratio: `${formatPercentage(funnel.processedSummaryChars, funnel.rawChars)} of Raw`,
    },
    {
      label: 'Daily Brief',
      chars: funnel.dailyBriefChars,
      ratio: `${formatPercentage(funnel.dailyBriefChars, funnel.rawChars)} of Raw`,
    },
  ];

  return (
    <article className={styles.funnelCard}>
      <div className={styles.funnelHeading}>
        <div>
          <h3>Content Funnel</h3>
          <p>Character volume · Daily 08:30 boundary</p>
        </div>
        <span>Null values count as 0</span>
      </div>
      <dl className={styles.funnelList}>
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>
              <strong>{formatNumber(row.chars)} chars</strong>
              <span>{row.ratio}</span>
            </dd>
          </div>
        ))}
      </dl>
      <dl className={styles.funnelRatios}>
        <div>
          <dt>Summary / Selected</dt>
          <dd>{formatPercentage(funnel.processedSummaryChars, funnel.selectedChars)}</dd>
        </div>
        <div>
          <dt>
            Daily Brief / Raw{' '}
            <MetricInfo text="Raw 使用 24h published-at scope；Daily Brief 使用 workflow daily_date。存在 late-arrival 时，该比例仅为近似值。" />
          </dt>
          <dd>{formatPercentage(funnel.dailyBriefChars, funnel.rawChars)}</dd>
        </div>
      </dl>
    </article>
  );
}

function ContentCompletionCard({
  metrics,
  dailyDate,
}: {
  metrics: DashboardContentCompletionMetrics | null;
  dailyDate: string;
}) {
  if (!metrics) {
    return (
      <article className={styles.stageCard}>
        <div className={styles.stageHeader}>
          <h3>Content Completion</h3>
          <StepRetryButton
            dailyDate={dailyDate}
            step="content_completion"
            label="Content Completion"
            initiallyRunning={false}
          />
          <span className={styles.naBadge}>N/A</span>
        </div>
        <p className={styles.empty}>No execution summary for this date.</p>
      </article>
    );
  }

  return (
    <article className={styles.stageCard}>
      <div className={styles.stageHeader}>
        <h3>Content Completion</h3>
        {metrics.status !== 'success' ? (
          <StepRetryButton
            dailyDate={dailyDate}
            step="content_completion"
            label="Content Completion"
            initiallyRunning={metrics.status === 'running'}
            pipelineRunId={metrics.pipelineRunId}
          />
        ) : null}
        <StatusBadge status={metrics.status} />
      </div>
      <dl className={styles.metricList}>
        <Metric
          label="Candidates"
          value={formatMetric(metrics.candidateCount)}
          info="本次 Content Completion run 开始时，在该 run 实际 candidate scope 内符合 completion eligibility 的全部文章数。正常 Daily workflow 当前通常使用约 72h catch-up window，不等于当天 24h Raw Articles。"
        />
        <Metric
          label="Selected"
          value={metrics.selectedCount == null ? '—' : formatMetric(metrics.selectedCount)}
        />
        <Metric
          label="Completed"
          value={metrics.successCount == null ? '—' : formatMetric(metrics.successCount)}
        />
        <Metric
          label="Success Rate"
          value={formatCompletionSuccessRate(metrics)}
        />
        <Metric
          label="Avg Length"
          value={formatCompletionAverageLength(metrics)}
        />
        <Metric
          label="Requests"
          value={
            metrics.firecrawlRequestCount == null
              ? '—'
              : formatMetric(metrics.firecrawlRequestCount)
          }
        />
        <Metric
          label="Unusable"
          value={metrics.unusableCount == null ? '—' : formatMetric(metrics.unusableCount)}
        />
        <Metric
          label="Failed"
          value={formatMetric(metrics.failedCount)}
        />
        <Metric
          label="Remaining"
          value={formatMetric(metrics.remainingCount)}
          info="本次 Completion run 结束后，按相同 eligibility 与 scope 再次查询得到的剩余候选数；包括未被 limit 选中的文章以及仍未补全成功的文章。"
        />
        <Metric
          label="Duration"
          value={formatDuration(metrics.durationMs)}
        />
        <Metric
          label="Limit"
          value={formatMetric(metrics.limit)}
        />
      </dl>
    </article>
  );
}

function DuplicateFilterCard({
  metrics,
  dailyDate,
}: {
  metrics: DashboardDuplicateFilterMetrics | null;
  dailyDate: string;
}) {
  if (!metrics)
    return (
      <article className={styles.stageCard}>
        <div className={styles.stageHeader}>
          <h3>Exact Duplicate Filter</h3>
          <StepRetryButton
            dailyDate={dailyDate}
            step="exact_duplicate_filter"
            label="Exact Duplicate Filter"
            initiallyRunning={false}
          />
          <span className={styles.naBadge}>N/A</span>
        </div>
        <p className={styles.empty}>No execution summary for this date.</p>
      </article>
    );
  return (
    <article className={styles.stageCard}>
      <div className={styles.stageHeader}>
        <h3>Exact Duplicate Filter</h3>
        {metrics.status !== 'success' ? (
          <StepRetryButton
            dailyDate={dailyDate}
            step="exact_duplicate_filter"
            label="Exact Duplicate Filter"
            initiallyRunning={metrics.status === 'running'}
            pipelineRunId={metrics.pipelineRunId}
          />
        ) : null}
      </div>
      <dl className={styles.metricList}>
        <Metric
          label="Duplicates ignored"
          value={formatMetric(metrics.duplicateCount)}
        />
        <Metric
          label="Dedup rate"
          value={`${(metrics.duplicateRate * 100).toFixed(1)}%`}
        />
        <Metric
          label="Remaining unique articles"
          value={formatMetric(metrics.outputCount)}
          info="本次 Exact Duplicate Filter 的输出数量，即 inputCount - duplicateCount。不是当前 DB 中全部 unique articles，也不是 Completion Remaining。"
        />
      </dl>
      <summary style={{ marginTop: '10px' }}>Duplicate categories</summary>
      <dl className={styles.metricList}>
        <Metric
          label="URL only"
          value={formatMetric(metrics.sameUrlCount)}
        />
        <Metric
          label="Title only"
          value={formatMetric(metrics.sameTitleCount)}
        />
        <Metric
          label="URL + Title"
          value={formatMetric(metrics.sameUrlAndTitleCount)}
        />
      </dl>
    </article>
  );
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return (
    <article className={styles.summaryCard}>
      <p>{label}</p>
      <strong>{formatNumber(value)}</strong>
      <span>database total</span>
    </article>
  );
}

function CategoryPanel({ title, counts }: { title: string; counts: Record<string, number> }) {
  const entries = Object.entries(counts);
  return (
    <article className={styles.detailCard}>
      <h3>{title}</h3>
      {entries.length === 0 ? (
        <p className={styles.empty}>No data for this date</p>
      ) : (
        <dl className={styles.countList}>
          {entries.map(([category, value]) => (
            <div key={category}>
              <dt>{category}</dt>
              <dd>{formatNumber(value)}</dd>
            </div>
          ))}
        </dl>
      )}
    </article>
  );
}

function StageCard({
  label,
  metrics,
  dailyDate,
}: {
  label: string;
  metrics: DashboardStageMetrics | null;
  dailyDate: string;
}) {
  const step = label.toLowerCase().replace(' ', '') as 'stage1' | 'stage2' | 'stage3' | 'stage4';
  if (!metrics) {
    return (
      <article className={styles.stageCard}>
        <div className={styles.stageHeader}>
          <h3>{label}</h3>
          <StepRetryButton
            dailyDate={dailyDate}
            step={step}
            label={label}
            initiallyRunning={false}
          />
          <span className={styles.naBadge}>N/A</span>
        </div>
        <p className={styles.empty}>No execution summary for this date.</p>
      </article>
    );
  }

  const stageMetrics = stageSpecificMetrics(metrics);
  return (
    <article className={styles.stageCard}>
      <div className={styles.stageHeader}>
        <h3>
          {label}{' '}
          <MetricInfo text="该状态表示目标 Daily 此步骤最新一次执行的结果。优先读取数据库 pipeline_runs；仅在没有对应运行记录时使用 legacy runtime artifact。" />
        </h3>
        {metrics.status !== 'success' ? (
          <StepRetryButton
            dailyDate={dailyDate}
            step={step}
            label={label}
            initiallyRunning={metrics.status === 'running'}
            pipelineRunId={metrics.pipelineRunId}
          />
        ) : null}
        <StatusBadge
          status={metrics.status}
          partialReady={metrics.readyCount ?? metrics.enrichmentSuccessCount}
        />
        {metrics.status?.toLowerCase() === 'failed' && metrics.errorSummary ? (
          <MetricInfo text={`Latest attempt error\n${metrics.errorSummary}`} />
        ) : null}
      </div>
      <dl className={styles.metricList}>
        {metrics.stage === 'stage3' ? (
          <>
            <Metric
              label="Prompt · Event"
              value={metrics.promptVersions?.event ?? '—'}
            />
            <Metric
              label="Prompt · Digest"
              value={metrics.promptVersions?.digest ?? '—'}
            />
            <Metric
              label="Prompt · Long-form"
              value={metrics.promptVersions?.longForm ?? '—'}
            />
          </>
        ) : metrics.stage !== 'stage4' || metrics.promptVersionRecorded ? (
          <Metric
            label="Prompt version"
            value={metrics.promptVersion ?? '—'}
          />
        ) : null}
        {metrics.stage === 'stage4' && metrics.dedup ? (
          <>
            <Metric
              label="Dedup Prompt"
              value={metrics.dedupPromptVersion ?? '—'}
            />
            <Metric
              label="Dedup status"
              value={String(metrics.dedup.status ?? '—')}
            />
            <Metric
              label="Dedup calls (Run)"
              value={String(metrics.dedup.calls ?? 0)}
            />
            <Metric
              label="Dedup duplicates"
              value={String(
                Array.isArray(metrics.dedup.duplicate_ids) ? metrics.dedup.duplicate_ids.length : 0,
              )}
            />
            <Metric
              label="Dedup selected"
              value={String(
                Array.isArray(metrics.dedup.selected_ids) ? metrics.dedup.selected_ids.length : 0,
              )}
            />
            <Metric
              label="Dedup reason"
              value={String(metrics.dedup.reason ?? '—')}
            />
            <Metric
              label="Dedup input tokens (attempt)"
              value={
                metrics.dedupUsage?.usageComplete === false
                  ? 'Incomplete'
                  : String(metrics.dedupUsage?.inputTokens ?? 'N/A')
              }
            />
            <Metric
              label="Dedup output tokens (attempt)"
              value={
                metrics.dedupUsage?.usageComplete === false
                  ? 'Incomplete'
                  : String(metrics.dedupUsage?.outputTokens ?? 'N/A')
              }
            />
            <Metric
              label="Dedup total tokens (attempt)"
              value={
                metrics.dedupUsage?.usageComplete === false
                  ? 'Incomplete'
                  : String(metrics.dedupUsage?.totalTokens ?? 'N/A')
              }
            />
          </>
        ) : null}
        {metrics.stage === 'stage2' && metrics.companyGrouping ? (
          <>
            <Metric
              label="Company grouping status"
              value={String(metrics.companyGrouping.status ?? '—')}
            />
            <Metric
              label="Company candidates"
              value={String(metrics.companyGrouping.candidate_count ?? '—')}
            />
            <Metric
              label="Company groups"
              value={String(metrics.companyGrouping.group_count ?? '—')}
            />
            <Metric
              label="Company Prompt"
              value={String(metrics.companyGrouping.prompt_version ?? '—')}
            />
            <Metric
              label="Company requests"
              value={String(metrics.companyGrouping.requests ?? '—')}
            />
            <Metric
              label="Company input tokens"
              value={String(metrics.companyGrouping.input_tokens ?? '—')}
            />
            <Metric
              label="Company output tokens"
              value={String(metrics.companyGrouping.output_tokens ?? '—')}
            />
            <Metric
              label="Company duration"
              value={formatDuration(Number(metrics.companyGrouping.duration_ms ?? 0))}
            />
            {metrics.companyGrouping.error ? (
              <Metric
                label="Company error"
                value={String(metrics.companyGrouping.error)}
              />
            ) : null}
          </>
        ) : null}
        {metrics.stage === 'stage4' && metrics.companyEnrichment ? (
          <>
            <Metric
              label="Company enrichment"
              value={
                metrics.companyEnrichment.error
                  ? 'failed'
                  : Array.isArray(metrics.companyEnrichment.errors) &&
                      metrics.companyEnrichment.errors.length
                    ? 'partial'
                    : 'success'
              }
            />
            <Metric
              label="Company published"
              value={String(metrics.companyEnrichment.published ?? '—')}
            />
            <Metric
              label="Company fallback"
              value={String(metrics.companyEnrichment.fallback ?? '—')}
            />
            <Metric
              label="Company reused"
              value={String(metrics.companyEnrichment.reused ?? '—')}
            />
            <Metric
              label="Company Prompt"
              value={String(metrics.companyEnrichment.promptVersion ?? '—')}
            />
            <Metric
              label="Company requests"
              value={String(metrics.companyEnrichment.requests ?? '—')}
            />
            <Metric
              label="Company input tokens"
              value={String(metrics.companyEnrichment.inputTokens ?? '—')}
            />
            <Metric
              label="Company output tokens"
              value={String(metrics.companyEnrichment.outputTokens ?? '—')}
            />
            <Metric
              label="Company duration"
              value={formatDuration(Number(metrics.companyEnrichment.durationMs ?? 0))}
            />
            {metrics.companyEnrichment.error ||
            (Array.isArray(metrics.companyEnrichment.errors) &&
              metrics.companyEnrichment.errors.length) ? (
              <Metric
                label="Company errors"
                value={String(metrics.companyEnrichment.error ?? metrics.companyEnrichment.errors)}
              />
            ) : null}
          </>
        ) : null}
        <Metric
          label="Model"
          value={metrics.model ?? 'N/A'}
        />
        <Metric
          label="Duration"
          value={formatDuration(metrics.durationMs)}
        />
        <Metric
          label="LLM duration"
          value={formatDuration(metrics.llmDurationMs)}
        />
        <Metric
          label="LLM calls"
          value={formatMetric(metrics.llmCalls)}
        />
        <Metric
          label="Retries"
          value={formatMetric(metrics.retryCount)}
        />
        <Metric
          label="Input tokens"
          value={formatMetric(metrics.inputTokens)}
        />
        <Metric
          label="Output tokens"
          value={formatMetric(metrics.outputTokens)}
        />
        <Metric
          label="Total tokens"
          value={formatMetric(metrics.totalTokens)}
        />
        <Metric
          label="Cached input tokens"
          value={formatMetric(metrics.cachedInputTokens)}
        />
        <Metric
          label="Cache hit rate"
          value={formatCacheHitRate(
            metrics.cachedInputTokens,
            metrics.inputTokens,
            metrics.tokenUsageComplete,
          )}
        />
        {stageMetrics.map(([metricLabel, value, info]) => (
          <Metric
            key={metricLabel}
            label={metricLabel}
            value={formatMetric(value)}
            info={info}
          />
        ))}
      </dl>
      {metrics.stage === 'stage4' && metrics.dedup ? (
        <details>
          <summary>Dedup result</summary>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {JSON.stringify(
              {
                duplicate_ids: metrics.dedup.duplicate_ids,
                selected_ids: metrics.dedup.selected_ids,
                errors: metrics.dedup.errors,
              },
              null,
              2,
            )}
          </pre>
        </details>
      ) : null}
    </article>
  );
}

function formatCacheHitRate(
  cachedInputTokens: number | null,
  inputTokens: number | null,
  usageComplete: boolean | null,
): string {
  if (usageComplete !== true || cachedInputTokens === null || inputTokens === null) {
    return usageComplete === false ? 'Incomplete' : 'N/A';
  }
  return inputTokens > 0 ? `${((cachedInputTokens / inputTokens) * 100).toFixed(1)}%` : 'N/A';
}

function stageSpecificMetrics(
  metrics: DashboardStageMetrics,
): Array<[string, number | null, string?]> {
  switch (metrics.stage) {
    case 'stage1':
      return [
        ['Batches', metrics.batchCount],
        ['Fallback batches', metrics.fallbackBatchCount],
        ['Splits', metrics.splitCount],
        ['Singleton batches', metrics.singletonBatchCount],
      ];
    case 'stage2':
      return [
        ['Candidates', metrics.candidateCount],
        ['Groups', metrics.groupCount],
        [
          'Warnings',
          metrics.warningCount,
          'Stage2 输出可安全使用，但发现重复归属、同组重复或未分组内容等非致命异常；这些异常不会阻断后续 Pipeline。',
        ],
      ];
    case 'stage3':
      return [
        ['Event inputs', metrics.groupCount],
        ['Selected events', metrics.selectedEventCount],
        ['Digest inputs', metrics.digestInputCount],
        ['Digest after consolidation', metrics.digestAfterConsolidation],
        ['Long-form', metrics.longFormCount],
        [
          'Warnings',
          metrics.warningCount,
          'Stage3 Ranking 输出存在可确定性修复的非致命异常，例如重复或遗漏 ID；系统已规范化结果并继续 Pipeline。',
        ],
      ];
    case 'stage4':
      return [
        ['Selected input', metrics.selectedEventCount],
        ['Ready', metrics.readyCount],
        ['Drafts', metrics.draftCount],
        ['Published', metrics.publishedCount],
        ['Enrichment success', metrics.enrichmentSuccessCount],
        ['Failed', metrics.enrichmentFailureCount],
        ['Events created', metrics.eventsCreated],
        ['Web Search Events', metrics.webSearchEventCount],
        ['Web Search Calls', metrics.totalWebSearchCalls],
      ];
  }
}

function Metric({ label, value, info }: { label: string; value: string; info?: string }) {
  return (
    <div>
      <dt>
        {label}
        {info ? <MetricInfo text={info} /> : null}
      </dt>
      <dd>{value}</dd>
    </div>
  );
}

function StatusBadge({
  status,
  partialReady = null,
}: {
  status: string | null;
  partialReady?: number | null;
}) {
  const normalized = status?.toLowerCase() ?? 'unknown';
  const className =
    normalized === 'success' ||
    normalized === 'completed' ||
    (normalized === 'partial' && (partialReady ?? 0) > 0)
      ? styles.successBadge
      : normalized === 'failed'
        ? styles.failedBadge
        : styles.naBadge;
  return (
    <span className={className}>
      {normalized === 'partial' && (partialReady ?? 0) > 0 ? 'partial success' : (status ?? 'N/A')}
    </span>
  );
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

function formatMetric(value: number | null | undefined): string {
  return value === null || value === undefined ? 'N/A' : formatNumber(value);
}

function formatPercentage(value: number, total: number): string {
  return total === 0 ? 'N/A' : `${((value / total) * 100).toFixed(1)}%`;
}

function formatDuration(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return 'N/A';
  }
  if (value < 1_000) {
    return `${value}ms`;
  }
  const seconds = value / 1_000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}
