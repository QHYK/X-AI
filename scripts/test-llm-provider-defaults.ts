import assert from 'node:assert/strict';
import { resolveDiscoveryLlmProvider } from '../src/discovery/llm-config.js';
import { resolveEvaluationModels } from '../src/lib/evaluation-model-config.js';
import {
  buildChatCompletionRequest,
  createLlmClient,
  resolveLlmConfig,
  resolveLlmModel,
  resolveLlmProvider,
  resolveStageLlmProvider,
} from '../src/processing/llm-client.js';

const providerNames = [
  'LLM_PROVIDER',
  'DISCOVERY_LLM_PROVIDER',
  'DISCOVERY_D2_PROVIDER',
  'DISCOVERY_D4_PROVIDER',
  'STAGE1_LLM_PROVIDER',
  'STAGE2_LLM_PROVIDER',
  'STAGE3_LLM_PROVIDER',
  'STAGE4_LLM_PROVIDER',
  'LLM_MODEL',
  'CODEX_API_KEY',
  'CODEX_BASE_URL',
  'CODEX_MODEL',
] as const;
const saved = providerNames.map((name) => [name, process.env[name]] as const);

try {
  for (const name of providerNames) delete process.env[name];
  process.env.CODEX_API_KEY = 'fixture-key';
  process.env.CODEX_BASE_URL = 'http://fixture.invalid/v1';
  process.env.CODEX_MODEL = 'fixture-codex-model';

  assert.equal(resolveLlmProvider(), 'codex');
  for (const stage of ['stage1', 'stage2', 'stage3', 'stage4'] as const)
    assert.equal(resolveStageLlmProvider(stage), 'codex', stage);
  for (const stage of ['d2', 'd4'] as const)
    assert.equal(resolveDiscoveryLlmProvider(stage), 'codex', stage);
  assert.equal(resolveLlmModel(), 'fixture-codex-model');
  assert.deepEqual(resolveLlmConfig(), {
    provider: 'codex',
    apiKey: 'fixture-key',
    baseUrl: 'http://fixture.invalid/v1',
    model: 'fixture-codex-model',
  });
  const client = createLlmClient({ maxRetries: 0 });
  try {
    assert.equal(client.provider, 'codex');
    assert.equal(client.baseUrl, 'http://fixture.invalid/v1');
  } finally {
    await client.close();
  }
  const chat = buildChatCompletionRequest('codex', {
    model: 'fixture-codex-model',
    input: 'fixture',
    text: {
      format: {
        type: 'json_schema',
        name: 'fixture',
        schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      },
    },
  });
  assert.equal(chat.response_format?.type, 'json_schema');
  assert.deepEqual(
    resolveEvaluationModels({ environment: {} }).map((item) => item.provider),
    ['deepseek', 'kimi'],
  );

  for (const provider of ['openai', 'deepseek', 'kimi', 'codex'] as const)
    assert.equal(resolveLlmProvider(provider), provider);
  process.env.LLM_PROVIDER = 'deepseek';
  assert.equal(resolveLlmProvider(), 'deepseek');
  assert.equal(resolveDiscoveryLlmProvider('d2'), 'deepseek');
  assert.equal(resolveStageLlmProvider('stage2'), 'codex', 'Stage default remains independent');
  process.env.STAGE2_LLM_PROVIDER = 'openai';
  assert.equal(resolveStageLlmProvider('stage2'), 'openai');
  process.env.DISCOVERY_LLM_PROVIDER = 'openai';
  assert.equal(resolveDiscoveryLlmProvider('d2'), 'openai');
  process.env.DISCOVERY_D2_PROVIDER = 'kimi';
  assert.equal(resolveDiscoveryLlmProvider('d2'), 'kimi');
  assert.equal(resolveDiscoveryLlmProvider('d2', 'codex'), 'codex');

  assert.throws(() => resolveLlmProvider('invalid'));
} finally {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

console.log('Production Codex defaults, provider overrides and Evaluation isolation passed.');
