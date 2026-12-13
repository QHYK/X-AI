import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getDatabasePool } from '../src/db/index.js';
import { loadPipelineEnvironment } from '../src/lib/pipeline-env.js';
import { resolveDailyScope } from '../src/lib/daily-scope.js';
import { enrichDailyXkcd } from '../src/processing/xkcd-postprocess.js';
import { resolveLlmModel } from '../src/processing/llm-client.js';
import {
  pipelineTriggerSource,
  safelyFinishPipelineRun,
  safelyStartPipelineRun,
  safelyRecordPipelineRuntime,
} from '../src/processing/pipeline-run-log.js';

loadPipelineEnvironment();

async function main() {
  const dailyDate = resolveDailyScope(process.env.DAILY_DATE).dailyDate;
  const started = new Date();
  const runDir = join(
    process.cwd(),
    'runtime',
    'xkcd-postprocess',
    started.toISOString().replaceAll(':', '-'),
  );
  await mkdir(runDir, { recursive: true });
  if (process.env.DAILY_STAGE_RUN_POINTER)
    await writeFile(process.env.DAILY_STAGE_RUN_POINTER, runDir);
  const pool = getDatabasePool();
  const runId = await safelyStartPipelineRun(pool, {
    dailyDate,
    step: 'xkcd_postprocess',
    triggerSource: pipelineTriggerSource(process.env.PIPELINE_TRIGGER_SOURCE),
    startedAt: started,
  });
  await safelyRecordPipelineRuntime(pool, runId, runDir);
  try {
    const result = await enrichDailyXkcd(pool, dailyDate);
    const status = result.failed ? 'partial' : 'success';
    await writeFile(
      join(runDir, 'run.json'),
      JSON.stringify({ daily_date: dailyDate, status, ...result }, null, 2),
    );
    await safelyFinishPipelineRun(pool, runId, {
      status,
      provider: result.requests ? 'codex' : null,
      model: result.requests
        ? process.env.XKCD_VISION_MODEL?.trim() || resolveLlmModel(undefined, 'codex')
        : null,
      metrics: {
        candidates: result.candidates,
        success: result.success,
        reused: result.reused,
        failed: result.failed,
        requests: result.requests,
        input_tokens: result.input_tokens,
        output_tokens: result.output_tokens,
        duration_ms: result.duration_ms,
      },
      errorSummary: result.failed ? `${result.failed} xkcd comic(s) could not be enriched` : null,
    });
    console.log(JSON.stringify({ daily_date: dailyDate, status, ...result }, null, 2));
    if (status === 'partial') process.exitCode = 2;
  } catch (error) {
    await safelyFinishPipelineRun(pool, runId, {
      status: 'partial',
      errorSummary: String(error).slice(0, 300),
    });
    console.error(
      '[xkcd postprocess] Step failed; published Daily content remains available.',
      error,
    );
    process.exitCode = 2;
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
