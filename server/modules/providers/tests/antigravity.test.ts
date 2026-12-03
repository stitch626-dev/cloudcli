import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { antigravityAuth, antigravityModels } from '@/modules/providers/list/antigravity/antigravity-cli.js';
import { antigravityRuntime } from '@/modules/providers/list/antigravity/antigravity-runtime.provider.js';
import { antigravitySessions } from '@/modules/providers/list/antigravity/antigravity-sessions.provider.js';
import type { AnyRecord, ProviderRuntimeContext } from '@/shared/types.js';

let temp: string;
let log: string;
const envKeys = ['AGY_CLI_PATH', 'TEST_AGY_LOG', 'TEST_AGY_LOGIN', 'TEST_AGY_USAGE'] as const;
const initial = new Map(envKeys.map((key) => [key, process.env[key]]));
before(async () => {
  temp = await mkdtemp(path.join(os.tmpdir(), 'cloudcli-agy-test-'));
  log = path.join(temp, 'cli.log');
  const shim = path.join(temp, 'agy');
  const fixture = fileURLToPath(new URL('./fixtures/fake-antigravity.ts', import.meta.url));
  await writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o700 });
  Object.assign(process.env, { AGY_CLI_PATH: shim, TEST_AGY_LOG: log });
});
after(async () => {
  for (const [key, value] of initial) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(temp, { force: true, recursive: true });
});

async function start(command: string, mode = 'default', selected = 'gemini-low', resumeId: string | null = null) {
  await writeFile(log, '');
  const frames: AnyRecord[] = [];
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => resumeId, resolveResumeModel: async () => selected,
    getProviderModels: async () => ({ OPTIONS: [], DEFAULT: '' }),
    normalizeMessage: antigravitySessions.normalizeMessage, isProviderInstalled: async () => true,
  };
  const run = antigravityRuntime.run(command, { sessionId: 'app-id', cwd: temp, permissionMode: mode },
    { send(message) { frames.push(message as AnyRecord); } }, context);
  return { frames, run, requests: async () => (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as AnyRecord) };
}

async function waitForFrame(frames: AnyRecord[], kind: string) {
  for (let attempt = 0; attempt < 500; attempt++) {
    const found = frames.find((frame) => frame.kind === kind);
    if (found) return found;
    await delay(10);
  }
  throw new Error(`Missing frame ${kind}`);
}

test('account and model discovery share the CLI and never advertise fallback models', async () => {
  const [status, catalog] = await Promise.all([antigravityAuth.getStatus(), antigravityModels.getSupportedModels()]);
  assert.equal(status.installedVersion, '1.5.22');
  assert.equal(status.authenticated, true);
  assert.deepEqual(catalog, { OPTIONS: [{ value: 'gemini-low', label: 'Gemini (Low)' }], DEFAULT: 'gemini-low' });
  process.env.TEST_AGY_LOGIN = 'required';
  try {
    assert.equal((await antigravityAuth.getStatus()).authenticated, false);
    assert.deepEqual((await antigravityModels.getSupportedModels()).OPTIONS, []);
  } finally { delete process.env.TEST_AGY_LOGIN; }
});

test('Google verification overrides a cached catalog and exposes only the official challenge URL', async () => {
  const official = 'https://accounts.google.com/v3/signin/continue?test=1';
  const required = 'Please verify your account in your browser to continue:';
  try {
    process.env.TEST_AGY_USAGE = required + '\n' + official;
    const [status, catalog] = await Promise.all([antigravityAuth.getStatus(), antigravityModels.getSupportedModels()]);
    assert.equal(status.authenticated, true);
    assert.equal(status.verificationRequired, true);
    assert.equal(status.verificationUrl, official);
    assert.deepEqual(catalog.OPTIONS, []);
    for (const address of [
      'https://bad.example/v3/signin/continue', 'http://accounts.google.com/v3/signin/continue',
      'https://name@accounts.google.com/v3/signin/continue', 'https://accounts.google.com:8443/v3/signin/continue',
      'https://accounts.google.com/some-other-path',
    ]) {
      process.env.TEST_AGY_USAGE = required + '\n' + address;
      const rejected = await antigravityAuth.getStatus();
      assert.equal(rejected.verificationRequired, true);
      assert.equal(rejected.verificationUrl, undefined);
    }
    process.env.TEST_AGY_USAGE = 'Service unavailable';
    assert.equal((await antigravityAuth.getStatus()).authenticated, true);
    assert.equal((await antigravityModels.getSupportedModels()).DEFAULT, 'gemini-low');
  } finally { delete process.env.TEST_AGY_USAGE; }
});

test('a confirmed ACP verification notice ends the turn as an error, while quoting the text remains valid', async () => {
  process.env.TEST_AGY_USAGE = 'Verify your account to continue.';
  try {
    const { run, frames } = await start('challenge');
    await assert.rejects(run, /account verification required/);
    assert.equal(frames.find(frame => frame.kind === 'error')?.context?.code, 'ANTIGRAVITY_ACCOUNT_VERIFICATION_REQUIRED');
    assert.equal(frames.some(frame => frame.kind === 'stream_delta'), false);
    assert.equal(frames.at(-1)?.success, false);
  } finally { delete process.env.TEST_AGY_USAGE; }
  const quoted = await start('challenge');
  await quoted.run;
  assert.match(quoted.frames.find(frame => frame.kind === 'stream_delta')?.content, /Verification Required/);
  assert.equal(quoted.frames.at(-1)?.success, true);
});

test('ACP resumes the native session and applies the selected account model and each permission mode', async () => {
  for (const [mode, nativeMode] of [['default', 'default'], ['acceptEdits', 'accept-edits'], ['plan', 'plan'], ['bypassPermissions', 'default']]) {
    const { run, frames, requests } = await start('hello', mode, 'gemini-low', 'native-test');
    await run;
    const rpc = await requests();
    assert.deepEqual(rpc[0].args, mode === 'bypassPermissions' ? ['acp', '--dangerously-skip-permissions'] : ['acp']);
    assert.equal(rpc.find((f) => f.method === 'session/resume')?.params.sessionId, 'native-test');
    assert.equal(rpc.find((f) => f.method === 'session/set_mode')?.params.modeId, nativeMode);
    assert.equal(rpc.find((f) => f.method === 'session/set_config_option')?.params.value, 'gemini-low');
    assert.equal(frames.filter((f) => f.kind === 'stream_delta').map((f) => f.content).join(''), 'some text');
    assert.equal(frames.at(-1)?.success, true);
  }
});

test('an unavailable or revoked selection fails before submitting a prompt', async () => {
  const { run, requests, frames } = await start('hello', 'default', 'expired');
  await assert.rejects(run, /did not offer/);
  assert.equal((await requests()).some((f) => f.method === 'session/prompt'), false);
  assert.equal(frames.some((frame) => frame.kind === 'session_created'), false);
  assert.equal(frames.at(-1)?.success, false);
});

test('a refreshed chat can deny the pending tool and stop the entire turn', async () => {
  const { run, frames, requests } = await start('request', 'acceptEdits');
  const approval = await waitForFrame(frames, 'permission_request');
  const gateway = antigravityRuntime.permissions!;
  assert.equal(gateway.listPending('app-id').length, 1);
  assert.equal(gateway.listPending('other').length, 0);
  gateway.resolve(approval.requestId, { allow: false });
  gateway.resolve(approval.requestId, { allow: true });
  await run;
  const rpc = await requests();
  assert.equal(rpc.find((f) => f.id === 'permission-1')?.result.outcome.optionId, 'deny');
  assert.ok(rpc.some((f) => f.method === 'session/cancel'));
  assert.equal(gateway.listPending('app-id').length, 0);
  assert.equal(frames.at(-1)?.aborted, true);
  await assert.rejects(access(path.join(temp, 'allowed')), { code: 'ENOENT' });
});

test('an ambiguous ACP choice never becomes a blanket permission', async () => {
  const { run, frames, requests } = await start('ambiguous');
  await assert.rejects(run, /unambiguous one-time/);
  const rpc = await requests();
  assert.equal(rpc.find((frame) => frame.id === 'permission-1')?.result.outcome.outcome, 'cancelled');
  assert.ok(rpc.some((frame) => frame.method === 'session/cancel'));
  assert.equal(frames.at(-1)?.success, false);
});

test('allow executes the approved tool once and abort cancels a running prompt', async () => {
  const allowed = await start('request');
  const approval = await waitForFrame(allowed.frames, 'permission_request');
  antigravityRuntime.permissions!.resolve(approval.requestId, { allow: true });
  await allowed.run;
  assert.equal(await readFile(path.join(temp, 'allowed'), 'utf8'), 'yes');
  assert.equal(allowed.frames.at(-1)?.success, true);
  const hanging = await start('hang');
  await waitForFrame(hanging.frames, 'stream_delta');
  assert.equal(await antigravityRuntime.abort('app-id'), true);
  await hanging.run;
  assert.ok((await hanging.requests()).some((f) => f.method === 'session/cancel'));
  assert.ok(!hanging.frames.some((f) => f.kind === 'complete'), 'stop gateway emits the sole terminal event');
});

test('full transcript survives refresh with the native ID, exact user XML and pagination', async (t) => {
  t.mock.method(os, 'homedir', () => temp);
  const dir = path.join(temp, '.gemini', 'antigravity-cli', 'brain', 'native-test', '.system_generated', 'logs');
  await mkdir(dir, { recursive: true });
  const rows = [
    { source: 'USER_EXPLICIT', type: 'USER_INPUT', step_index: 0, content: '<USER_REQUEST>\nHello <xml/>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>hidden</ADDITIONAL_METADATA>' },
    { source: 'MODEL', type: 'PLANNER_RESPONSE', step_index: 1, model: 'gemini-low', content: 'answer' },
  ];
  await writeFile(path.join(dir, 'transcript_full.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n{"partial');
  const full = await antigravitySessions.fetchHistory('app-id', { providerSessionId: 'native-test' });
  assert.deepEqual(full.messages.map((m) => [m.sessionId, m.role, m.content]), [['app-id', 'user', 'Hello <xml/>'], ['app-id', 'assistant', 'answer']]);
  const page = await antigravitySessions.fetchHistory('app-id', { providerSessionId: 'native-test', limit: 1 });
  assert.equal(page.hasMore, true);
  assert.equal(page.messages[0]?.model, 'gemini-low');
  await assert.rejects(antigravitySessions.fetchHistory('app-id', { providerSessionId: '../elsewhere' }));
});
