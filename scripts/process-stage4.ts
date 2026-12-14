import { join } from 'node:path';
import {
  readRunBindings,
  withFilePrompts,
  runPath,
  writeRunFile,
} from '../src/lib/prompts/run-file.js';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import {
  assertStageLlmConfiguration,
  resolveStageLlmModel,
  resolveStageLlmProvider,
} from '../src/processing/llm-client.js';
import { processStage4 } from '../src/processing/stage4-job.js';
import { enrichCompanyGroups } from '../src/processing/company-enrichment.js';
import { resolveDailyScope } from '../src/lib/daily-scope.js';
import {
  pipelineTriggerSource,
  safelyFinishPipelineRun,
  safelyRecordPipelineRuntime,
  safelyStartPipelineRun,
} from '../src/processing/pipeline-run-log.js';
import { STAGE4_EVENT_ENRICHMENT_PROMPT_VERSION } from '../src/prompts/stage4-event-enrichment.js';
import { loadPipelineEnvironment } from '../src/lib/pipeline-env.js';

loadPipelineEnvironment();
const inheritedStage3RunDir = process.env.STAGE4_STAGE3_RUN_DIR;
const inheritedRunPointer = process.env.DAILY_STAGE_RUN_POINTER;

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required for Stage 4 processing.');
  }
  assertStageLlmConfiguration('stage4');

  const pool = new Pool({
    connectionString: databaseUrl,
    ssl:
      process.env.DATABASE_SSL === 'true'
        ? {
            rejectUnauthorized: false,
          }
        : undefined,
  });

  try {
    const startedAt = new Date();
    const dailyDate = resolveDailyScope(process.env.DAILY_DATE, startedAt).dailyDate;
    const pipelineRunId = await safelyStartPipelineRun(pool, {
      dailyDate,
      step: 'stage4',
      triggerSource: pipelineTriggerSource(process.env.PIPELINE_TRIGGER_SOURCE),
      startedAt,
    });
    try {
      let eventError: unknown = null;
      let result: Awaited<ReturnType<typeof processStage4>> | null = null;
      try {
        result = await processStage4(pool, {
          onRuntimeCreated: (directory) =>
            safelyRecordPipelineRuntime(pool, pipelineRunId, directory),
          stage3RunDir: inheritedStage3RunDir ?? process.env.STAGE4_STAGE3_RUN_DIR,
          dailyDate: process.env.DAILY_DATE,
          concurrency: parseOptionalPositiveInt(process.env.STAGE4_CONCURRENCY),
        });
      } catch (error) {
        eventError = error;
      }
      const companyRunPath = runPath('company-stage4', startedAt);
      let companyResult: Awaited<ReturnType<typeof enrichCompanyGroups>> | null = null;
      let companyError: string | null = null;
      try {
        companyResult = await withFilePrompts(pool, companyRunPath, () =>
          enrichCompanyGroups(pool, dailyDate),
        );
        await writeRunFile(companyRunPath, { company_enrichment: companyResult });
      } catch (error) {
        companyError = error instanceof Error ? error.message : String(error);
        console.error(
          '[stage4] Company Group enrichment failed; Event publication is unchanged.',
          error,
        );
      }
      if (eventError) throw eventError;
      if (!result) throw new Error('Stage 4 Event result unavailable.');
      const promptVersions = await readRunBindings(join(result.runDir, 'run.json'));
      await writeRunPointer(result.runDir);
      const status = result.success
        ? companyError || companyResult?.errors.length
          ? 'partial'
          : 'success'
        : result.enrichmentSuccessCount > 0
          ? 'partial'
          : 'failed';
      await safelyFinishPipelineRun(pool, pipelineRunId, {
        status,
        provider: resolveStageLlmProvider('stage4'),
        model: resolveStageLlmModel('stage4'),
        metrics: {
          selected_count: result.selectedEventCount,
          ready_count: result.enrichmentSuccessCount,
          failed_count:
            result.enrichmentFailureCount ??
            (status === 'partial' ? 1 : result.success ? 0 : result.selectedEventCount),
          draft_count: status === 'partial' ? result.enrichmentSuccessCount : 0,
          published_count: result.success ? result.eventsCreated : 0,
          llm_calls: result.llmCalls,
          stage4_dedup: result.dedup ?? null,
          stage4_dedup_usage: result.dedupUsage ?? null,
          prompt_version: promptVersions['daily.stage4.event_enrichment'] ?? null,
          prompt_versions: promptVersions,
          legacy_prompt_version: STAGE4_EVENT_ENRICHMENT_PROMPT_VERSION,
          retry_count: result.retryCount,
          duration_ms: Date.now() - startedAt.getTime(),
          llm_duration_ms: result.llmDurationMs,
          input_tokens: result.tokenUsage?.inputTokens ?? null,
          output_tokens: result.tokenUsage?.outputTokens ?? null,
          total_tokens: result.tokenUsage?.totalTokens ?? null,
          cached_input_tokens: result.tokenUsage?.cachedInputTokens ?? null,
          token_usage_complete: result.tokenUsage?.usageComplete ?? null,
          web_search_event_count: result.webSearchEventCount,
          total_web_search_calls: result.totalWebSearchCalls,
          company_enrichment: companyResult ?? { error: companyError },
        },
        errorSummary: result.error ?? companyError ?? companyResult?.errors.join('; ') ?? null,
      });
      console.log(
        JSON.stringify(
          { ...result, company_enrichment: companyResult, company_error: companyError },
          null,
          2,
        ),
      );
      if (!result.success) {
        process.exitCode = 1;
      }
    } catch (error) {
      await safelyFinishPipelineRun(pool, pipelineRunId, {
        status: 'failed',
        provider: resolveStageLlmProvider('stage4'),
        model: resolveStageLlmModel('stage4'),
        errorSummary: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  } finally {
    await pool.end();
  }
}

async function writeRunPointer(runDir: string): Promise<void> {
  const path = inheritedRunPointer ?? process.env.DAILY_STAGE_RUN_POINTER;
  if (path) {
    await writeFile(path, `${runDir}\n`);
  }
}

function parseOptionalPositiveInt(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Expected positive integer env value, got ${value}.`);
  }

  return parsed;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
