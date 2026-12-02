import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CODEX_PREDEFINED_MODELS, CodexProviderModels } from '@/modules/providers/list/codex/codex-models.provider.js';

const require = createRequire(import.meta.url);

const findCodexModel = (value: string) =>
  CODEX_PREDEFINED_MODELS.OPTIONS.find((option) => option.value === value);

/**
 * Runs the Codex CLI that chats spawn, with a throwaway CODEX_HOME so no user
 * config or login is read. The SDK spawns the native binary of the
 * `@openai/codex-<platform>` package installed next to the `@openai/codex` it
 * resolves; that package's own launcher, resolved the same way, runs it too.
 */
const runChatCodexCli = async (args: string[]): Promise<string> => {
  const sdkRequire = createRequire(import.meta.resolve('@openai/codex-sdk'));
  const packageJsonPath = sdkRequire.resolve('@openai/codex/package.json');
  const { bin } = sdkRequire('@openai/codex/package.json') as { bin: { codex: string } };
  const codexHome = await mkdtemp(path.join(os.tmpdir(), 'cloudcli-codex-models-'));
  try {
    return execFileSync(process.execPath, [path.join(path.dirname(packageJsonPath), bin.codex), ...args], {
      encoding: 'utf8',
      env: { ...process.env, CODEX_HOME: codexHome },
      // Piped, not inherited: the CLI warns on stderr that it skips its helper
      // binaries under a temp CODEX_HOME, which these commands do not need.
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
  } finally {
    await rm(codexHome, { recursive: true, force: true });
  }
};

test('lists GPT-6 Sol and GPT-6 Luna with the effort levels the Codex CLI accepts', () => {
  const sol = findCodexModel('gpt-6-sol');
  assert.equal(sol?.label, 'GPT-6 Sol');
  assert.equal(sol?.effort?.default, 'medium');
  assert.deepEqual(
    sol?.effort?.values.map((effort) => effort.value),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );

  const luna = findCodexModel('gpt-6-luna');
  assert.equal(luna?.label, 'GPT-6 Luna');
  assert.equal(luna?.effort?.default, 'medium');
  assert.deepEqual(
    luna?.effort?.values.map((effort) => effort.value),
    ['low', 'medium', 'high', 'xhigh', 'max'],
  );
});

test('lists GPT-6.1 Sol and GPT-6.1 Terra with the effort levels the Codex CLI accepts', () => {
  const sol = findCodexModel('gpt-6.1-sol');
  assert.equal(sol?.label, 'GPT-6.1 Sol');
  assert.equal(sol?.effort?.default, 'low');
  assert.deepEqual(
    sol?.effort?.values.map((effort) => effort.value),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );

  const terra = findCodexModel('gpt-6.1-terra');
  assert.equal(terra?.label, 'GPT-6.1 Terra');
  assert.equal(terra?.effort?.default, 'low');
  assert.deepEqual(
    terra?.effort?.values.map((effort) => effort.value),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );
});

test('lists only models the bundled Codex CLI has metadata for', async () => {
  // Any other model still runs, but on fallback metadata: the CLI warns "Model
  // metadata ... not found" (the chat never shows it), sends no default effort
  // and leaves tools such as apply_patch out. Codex 0.158.0 dropped gpt-5.4
  // from its bundled catalog. The CLI also matches a model by slug prefix,
  // which hands it another model's metadata, so each entry must be a slug.
  const { models } = JSON.parse(await runChatCodexCli(['debug', 'models', '--bundled'])) as {
    models: Array<{ slug: string }>;
  };
  const bundledSlugs = new Set(models.map((model) => model.slug));
  assert.deepEqual(
    CODEX_PREDEFINED_MODELS.OPTIONS
      .map((option) => option.value)
      .filter((value) => !bundledSlugs.has(value)),
    [],
  );
});

test('GPT-6.2 fallback metadata matches the CLI used by conversations', async () => {
  const { models } = JSON.parse(await runChatCodexCli(['debug', 'models', '--bundled'])) as {
    models: Array<{
      slug: string;
      default_reasoning_level: string;
      supported_reasoning_levels: Array<{ effort: string }>;
    }>;
  };
  for (const slug of ['gpt-6.2-sol', 'gpt-6.2-astra']) {
    const bundled = models.find((model) => model.slug === slug);
    const option = findCodexModel(slug);
    assert.ok(bundled, `The installed CLI must know ${slug} even offline`);
    assert.ok(option, `The offline picker must include ${slug}`);
    assert.equal(option.effort?.default, bundled.default_reasoning_level);
    assert.deepEqual(option.effort?.values.map(({ value }) => value), bundled.supported_reasoning_levels.map(({ effort }) => effort));
  }
});

const publicModel = (slug: string, fields: Record<string, unknown> = {}) => ({
  slug,
  display_name: slug,
  visibility: 'list',
  ...fields,
});

test('discovers new public models and supported effort metadata without exposing hidden entries', async () => {
  const provider = new CodexProviderModels(async () => ({ models: [
    publicModel('gpt-6.2-sol', {
      display_name: 'GPT-6.2-Sol',
      description: 'Current model',
      default_reasoning_level: 'low',
      supported_reasoning_levels: [
        { effort: 'low', description: 'Quick' }, { effort: 'ultra' },
        { effort: 'future-effort' }, { effort: 'low', description: 'Quick' }, null,
      ],
    }),
    publicModel('future-model', { default_reasoning_level: 'unknown', supported_reasoning_levels: [{ effort: 'high' }] }),
    publicModel('internal-model', { visibility: 'hide' }),
    { slug: 'missing-visibility' },
    publicModel('bad model id'),
    publicModel('gpt-6.2-sol'),
    null,
  ] }));
  const catalog = await provider.getSupportedModels();
  assert.deepEqual(catalog.OPTIONS, [
    { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', description: 'Current model', effort: {
      default: 'low', values: [{ value: 'low', description: 'Quick' }, { value: 'ultra' }],
    } },
    { value: 'future-model', label: 'future-model', effort: { values: [{ value: 'high' }] } },
  ]);
  assert.equal(catalog.DEFAULT, 'gpt-6.2-sol');
});

test('concurrent first reads share discovery and callers cannot mutate the cached catalog', async () => {
  let reads = 0;
  let release!: (catalog: unknown) => void;
  const discovered = new Promise<unknown>((resolve) => { release = resolve; });
  const provider = new CodexProviderModels(() => { reads++; return discovered; });
  const first = provider.getSupportedModels();
  const second = provider.getSupportedModels();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);
  release({ models: [publicModel('gpt-6.2-sol')] });
  const [a, b] = await Promise.all([first, second]);
  a.OPTIONS[0].label = 'Changed by caller';
  assert.equal(b.OPTIONS[0].label, 'gpt-6.2-sol');
  assert.equal((await provider.getSupportedModels()).OPTIONS[0].label, 'gpt-6.2-sol');
  assert.equal(reads, 1);
});

test('stale reads return immediately while one background refresh discovers a later release', async () => {
  let time = 0;
  let reads = 0;
  let release!: (catalog: unknown) => void;
  const provider = new CodexProviderModels(async () => {
    reads++;
    if (reads === 1) return { models: [publicModel('gpt-6.2-sol')] };
    return new Promise<unknown>((resolve) => { release = resolve; });
  }, () => time);
  await provider.getSupportedModels();
  time = 5 * 60_000 - 1;
  await provider.getSupportedModels();
  assert.equal(reads, 1);
  time++;
  assert.equal((await provider.getSupportedModels()).OPTIONS[0].value, 'gpt-6.2-sol');
  assert.equal((await provider.getSupportedModels()).OPTIONS[0].value, 'gpt-6.2-sol');
  assert.equal(reads, 2);
  release({ models: [publicModel('future-release'), publicModel('gpt-6.2-sol')] });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal((await provider.getSupportedModels()).OPTIONS[0].value, 'future-release');
});

test('discovery failures keep the picker available, retry soon, and retain the last good list', async () => {
  let time = 0;
  let reads = 0;
  const provider = new CodexProviderModels(async () => {
    reads++;
    if (reads !== 2) throw new Error('CLI unavailable');
    return { models: [publicModel('gpt-6.2-sol')] };
  }, () => time);
  assert.deepEqual(await provider.getSupportedModels(), CODEX_PREDEFINED_MODELS);
  time = 29_999;
  await provider.getSupportedModels();
  assert.equal(reads, 1);
  time = 30_000;
  await provider.getSupportedModels();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual((await provider.getSupportedModels()).OPTIONS.map(({ value }) => value), ['gpt-6.2-sol']);
  time += 5 * 60_000;
  await provider.getSupportedModels();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reads, 3);
  assert.deepEqual((await provider.getSupportedModels()).OPTIONS.map(({ value }) => value), ['gpt-6.2-sol']);
});

test('empty, malformed, or hidden-only catalogs fall back to the built-in picker', async () => {
  for (const result of [null, {}, { models: 'invalid' }, { models: [] }, { models: [publicModel('hidden', { visibility: 'hide' })] }]) {
    const provider = new CodexProviderModels(async () => result);
    assert.deepEqual(await provider.getSupportedModels(), CODEX_PREDEFINED_MODELS);
  }
});

test('discovery preserves the existing default while it remains in the native catalog', async () => {
  const provider = new CodexProviderModels(async () => ({ models: [
    publicModel('gpt-6.2-sol'), publicModel(CODEX_PREDEFINED_MODELS.DEFAULT),
  ] }));
  assert.equal((await provider.getSupportedModels()).DEFAULT, CODEX_PREDEFINED_MODELS.DEFAULT);
});

test('defaults Codex chats to a model the picker lists', () => {
  assert.ok(
    CODEX_PREDEFINED_MODELS.OPTIONS.some((option) => option.value === CODEX_PREDEFINED_MODELS.DEFAULT),
    `DEFAULT ${CODEX_PREDEFINED_MODELS.DEFAULT} is not a listed Codex model`,
  );
});

test('bundles a Codex CLI new enough to know the GPT-6.1 Sol and Terra models', () => {
  // The GPT-6.1 models entered the CLI's bundled catalog in 0.160.0. An older
  // CLI still sends the request, but on fallback metadata: it warns
  // "Model metadata ... not found" and quietly drops `ultra` to a lower tier.
  const { version } = require('@openai/codex/package.json') as { version: string };
  const [major, minor] = version.split('.').map(Number);
  assert.ok(major > 0 || minor >= 160, `bundled @openai/codex ${version} predates 0.160.0`);
});

test('bundles a Codex CLI new enough to know the GPT-6 Sol and Luna models', () => {
  // Codex only ships metadata for gpt-6-sol / gpt-6-luna from 0.155.0 on. An
  // older CLI still sends the request, but on fallback metadata: it warns
  // "Model metadata ... not found" and quietly drops `ultra` to `medium`.
  const { version } = require('@openai/codex/package.json') as { version: string };
  const [major, minor] = version.split('.').map(Number);
  assert.ok(major > 0 || minor >= 155, `bundled @openai/codex ${version} predates 0.155.0`);
});
