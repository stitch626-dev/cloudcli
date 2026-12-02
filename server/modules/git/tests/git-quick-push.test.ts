import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';

import express from 'express';
import spawn from 'cross-spawn';

import { listQuickPushTargets, quickPush } from '../git-quick-push.service.js';
import { createGitRouter } from '../git.routes.js';

const exec = promisify(execFile);
const git = (args: string[], cwd: string) => exec('git', args, {
  cwd, env: { ...process.env, LC_ALL: 'C', GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' },
});

async function fixture(t: TestContext) {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'explorer-push-')));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const project = path.join(temp, 'workspace');
  const repository = '测试 repo';
  const cwd = path.join(project, repository);
  const remote = path.join(temp, 'gitlab.git');
  await mkdir(cwd, { recursive: true });
  await git(['init', '--bare', '--initial-branch=main', remote], temp);
  await git(['init', '--initial-branch=main'], cwd);
  await git(['config', 'user.email', 'explorer@example.test'], cwd);
  await git(['config', 'user.name', 'Explorer Test'], cwd);
  await git(['remote', 'add', 'gitlab', remote], cwd);
  const [target] = await listQuickPushTargets(project, git);
  assert.ok('id' in target && target.id);
  const push = (message = '') => quickPush(project, repository, target.id, message, git);
  return { project, repository, cwd, remote, push, target, temp };
}

test('pushes only the selected child, including initial commits, additions, edits and deletions', async t => {
  const { project, remote, cwd, push } = await fixture(t);
  await assert.rejects(push(), { code: 'NO_COMMITS' });
  await writeFile(path.join(project, 'outside'), 'sibling file');
  await writeFile(path.join(cwd, '.gitignore'), 'ignored\n');
  await writeFile(path.join(cwd, 'ignored'), 'ignore me');
  await writeFile(path.join(cwd, 'remove'), 'remove me');
  await writeFile(path.join(cwd, 'edit'), 'first');
  assert.deepEqual(await push('   '), { committed: true, upToDate: false });
  assert.equal((await git(['log', '-1', '--format=%s'], remote)).stdout.trim(), 'chore: sync workspace changes');
  await rm(path.join(cwd, 'remove'));
  await writeFile(path.join(cwd, 'edit'), 'second');
  await writeFile(path.join(cwd, 'new'), 'new file');
  assert.deepEqual(await push('feat: change files'), { committed: true, upToDate: false });
  assert.equal((await git(['ls-tree', '--name-only', 'main'], remote)).stdout, '.gitignore\nedit\nnew\n');
  assert.equal((await git(['show', 'main:edit'], remote)).stdout, 'second');
  assert.equal((await git(['log', '-1', '--format=%s'], remote)).stdout.trim(), 'feat: change files');
  assert.deepEqual(await push(), { committed: false, upToDate: true });
  assert.equal((await git(['rev-list', '--count', 'main'], remote)).stdout.trim(), '2');
});

test('preserves a rejected local commit, then retries without creating another one', async t => {
  const { cwd, remote, push } = await fixture(t);
  await writeFile(path.join(cwd, 'file'), 'one');
  await push();
  // A remote pre-receive hook can reject protected branches independently of local commit success.
  const hook = path.join(remote, 'hooks/pre-receive');
  await writeFile(hook, '#!/bin/sh\necho "protected branch" >&2\nexit 1\n', { mode: 0o755 });
  await writeFile(path.join(cwd, 'file'), 'two');
  await assert.rejects(push('fix: local'), { code: 'COMMITTED_PUSH_FAILED', message: /protected branch/ });
  assert.equal((await git(['rev-list', '--count', 'HEAD'], cwd)).stdout.trim(), '2');
  assert.equal((await git(['rev-list', '--count', 'HEAD'], remote)).stdout.trim(), '1');
  await rm(hook);
  assert.deepEqual(await push(), { committed: false, upToDate: false });
  assert.equal((await git(['rev-parse', 'HEAD'], remote)).stdout, (await git(['rev-parse', 'HEAD'], cwd)).stdout);
});

async function advanceRemote(temp: string, remote: string, file = 'other-file') {
  const other = path.join(temp, 'other');
  await git(['clone', remote, other], temp);
  await writeFile(path.join(other, file), 'remote work');
  await git(['add', '.'], other);
  await git(['-c', 'user.email=other@example.test', '-c', 'user.name=Other', 'commit', '-m', 'other'], other);
  await git(['push', 'origin', 'main'], other);
  return (await git(['rev-parse', 'HEAD'], other)).stdout.trim();
}

const http408 = Object.assign(new Error('git push failed'), {
  stderr: 'error: RPC failed; HTTP 408 curl 22 The requested URL returned error: 408\n' +
    'send-pack: unexpected disconnect while reading sideband packet\nfatal: the remote end hung up unexpectedly',
});

test('recovers from HTTP 408 after merging the remote changes in the same click', async t => {
  const { cwd, remote, temp, push, project, repository, target } = await fixture(t);
  await writeFile(path.join(cwd, 'base'), 'base');
  await push();
  const upstream = await advanceRemote(temp, remote);
  await writeFile(path.join(cwd, 'edit'), 'local work');
  let pushes = 0;
  const result = await quickPush(project, repository, target.id, 'my commit', async (args, dir) => {
    if (args.includes('push') && ++pushes === 2) throw http408;
    return git(args, dir);
  });
  assert.deepEqual(result, { committed: true, upToDate: false, synced: true });
  assert.equal(pushes, 3);
  assert.equal((await git(['rev-parse', 'main'], remote)).stdout, (await git(['rev-parse', 'HEAD'], cwd)).stdout);
  assert.equal((await git(['rev-parse', 'main^2'], remote)).stdout.trim(), upstream);
  assert.equal((await git(['rev-list', '--count', 'main'], remote)).stdout.trim(), '4');
});

test('a lost acknowledgement retries the accepted commit and leaves newer local work for the next click', async t => {
  const { cwd, remote, project, repository, target } = await fixture(t);
  await writeFile(path.join(cwd, 'file'), 'original');
  let pushes = 0;
  const result = await quickPush(project, repository, target.id, 'original', async (args, dir) => {
    const output = await git(args, dir);
    if (args.includes('push') && ++pushes === 1) {
      await writeFile(path.join(cwd, 'file'), 'another edit');
      await git(['commit', '-am', 'concurrent commit'], cwd);
      throw http408;
    }
    return output;
  });
  assert.deepEqual(result, { committed: true, upToDate: true });
  assert.equal(pushes, 2);
  assert.equal((await git(['rev-parse', 'main'], remote)).stdout, (await git(['rev-parse', 'HEAD^'], cwd)).stdout);
  assert.equal((await git(['rev-list', '--count', 'HEAD'], cwd)).stdout.trim(), '2');
});

test('retries a persistent 408 once and immediately reports authentication failures', async t => {
  const { cwd, project, repository, target } = await fixture(t);
  await writeFile(path.join(cwd, 'file'), 'original');
  for (const [status, attempts] of [[408, 2], [403, 1]]) {
    const stderr = `fatal: unable to access 'https://git.example/repo/': The requested URL returned error: ${status}`;
    let pushes = 0;
    await assert.rejects(quickPush(project, repository, target.id, '', async (args, dir) => {
      if (args.includes('push')) {
        pushes++;
        throw Object.assign(new Error('push failed'), { stderr });
      }
      return git(args, dir);
    }), { code: status === 408 ? 'COMMITTED_PUSH_FAILED' : 'PUSH_FAILED', message: stderr });
    assert.equal(pushes, attempts);
  }
  assert.equal((await git(['rev-list', '--count', 'HEAD'], cwd)).stdout.trim(), '1');
});

test('rejects a destination changed during a timed-out push', async t => {
  const { cwd, project, remote, repository, target } = await fixture(t);
  await writeFile(path.join(cwd, 'file'), 'original');
  let pushes = 0;
  await assert.rejects(quickPush(project, repository, target.id, '', async (args, dir) => {
    if (args.includes('push')) {
      pushes++;
      await git(['remote', 'set-url', '--push', 'gitlab', remote + '-changed'], cwd);
      throw http408;
    }
    return git(args, dir);
  }), { code: 'STALE_TARGET' });
  assert.equal(pushes, 1);
});

test('automatically integrates disjoint remote changes and pushes the original local commit', async t => {
  const { cwd, remote, temp, push } = await fixture(t);
  await writeFile(path.join(cwd, 'file'), 'base');
  await push();
  const upstream = await advanceRemote(temp, remote);
  await writeFile(path.join(cwd, 'file'), 'local work');
  assert.deepEqual(await push('local edit'), { committed: true, upToDate: false, synced: true });
  assert.equal((await git(['rev-parse', 'HEAD^2'], cwd)).stdout.trim(), upstream);
  assert.equal((await git(['log', '-1', '--format=%s', 'HEAD^1'], cwd)).stdout.trim(), 'local edit');
  assert.equal((await git(['rev-parse', 'main'], remote)).stdout, (await git(['rev-parse', 'HEAD'], cwd)).stdout);
  assert.equal((await git(['show', 'main:file'], remote)).stdout, 'local work');
  assert.equal((await git(['show', 'main:other-file'], remote)).stdout, 'remote work');
  assert.equal((await git(['status', '--porcelain'], cwd)).stdout, '');
  assert.equal((await git(['for-each-ref', 'refs/cloudcli'], cwd)).stdout, '');
});

test('fast-forwards an unmodified checkout from its selected push URL and differently named branch', async t => {
  const { cwd, remote, temp, push, project, repository } = await fixture(t);
  await writeFile(path.join(cwd, 'file'), 'base');
  await push();
  await git(['push', '-u', 'gitlab', 'HEAD:refs/heads/release'], cwd);
  const incoming = await advanceRemote(temp, remote);
  await git(['push', 'origin', 'HEAD:refs/heads/release'], path.join(temp, 'other'));
  // The fetch remote points at a different repository, which has no release branch.
  const fetchOnly = path.join(temp, 'fetch-only.git');
  await git(['init', '--bare', fetchOnly], temp);
  await git(['remote', 'set-url', 'gitlab', fetchOnly], cwd);
  await git(['remote', 'set-url', '--push', 'gitlab', remote], cwd);
  const [current] = await listQuickPushTargets(project, git);
  assert.ok('id' in current && current.id && current.remoteBranch === 'release');
  assert.deepEqual(await quickPush(project, repository, current.id, '', git), { committed: false, upToDate: true, synced: true });
  assert.equal((await git(['rev-parse', 'HEAD'], cwd)).stdout.trim(), incoming);
  assert.equal(await readFile(path.join(cwd, 'other-file'), 'utf8'), 'remote work');
});

test('on conflict reports paths and leaves both commits, index and working files intact on retry', async t => {
  const { cwd, remote, temp, push } = await fixture(t);
  await writeFile(path.join(cwd, 'file'), 'base');
  await push();
  const upstream = await advanceRemote(temp, remote, 'file');
  await writeFile(path.join(cwd, 'file'), 'local work');
  await assert.rejects(push('local edit'), { code: 'SYNC_CONFLICT', message: /^file$/ });
  const local = (await git(['rev-parse', 'HEAD'], cwd)).stdout;
  await assert.rejects(push(), { code: 'SYNC_CONFLICT', message: /^file$/ });
  assert.equal((await git(['rev-parse', 'HEAD'], cwd)).stdout, local);
  assert.equal((await git(['rev-parse', 'main'], remote)).stdout.trim(), upstream);
  assert.equal(await readFile(path.join(cwd, 'file'), 'utf8'), 'local work');
  assert.equal((await git(['status', '--porcelain'], cwd)).stdout, '');
  assert.equal((await git(['for-each-ref', 'refs/cloudcli'], cwd)).stdout, '');
  await assert.rejects(fs.access(path.join(cwd, '.git/MERGE_HEAD')), { code: 'ENOENT' });
});

test('refuses unresolved merges before staging, including after the user stages a resolution', async t => {
  const { cwd, push } = await fixture(t);
  await writeFile(path.join(cwd, 'file'), 'base\n');
  await push();
  await git(['switch', '-c', 'side'], cwd);
  await writeFile(path.join(cwd, 'file'), 'side\n');
  await git(['commit', '-am', 'side'], cwd);
  await git(['switch', 'main'], cwd);
  await writeFile(path.join(cwd, 'file'), 'main\n');
  await git(['commit', '-am', 'main'], cwd);
  await assert.rejects(git(['merge', 'side'], cwd));
  const index = (await git(['ls-files', '-u'], cwd)).stdout;
  assert.ok(index);
  await assert.rejects(push(), { code: 'GIT_IN_PROGRESS' });
  assert.equal((await git(['ls-files', '-u'], cwd)).stdout, index);
  await git(['add', 'file'], cwd);
  await assert.rejects(push(), { code: 'GIT_IN_PROGRESS' });
  assert.ok(await readFile(path.join(cwd, '.git/MERGE_HEAD'), 'utf8'));
});

test('checks the destination again and respects differently named upstream branches', async t => {
  const { cwd, project, remote, repository, push } = await fixture(t);
  await writeFile(path.join(cwd, 'file'), 'first');
  await push();
  await git(['push', '-u', 'gitlab', 'HEAD:refs/heads/publish'], cwd);
  await writeFile(path.join(cwd, 'file'), 'next');
  await assert.rejects(push(), { code: 'STALE_TARGET' });
  assert.equal((await git(['diff', '--cached', '--name-only'], cwd)).stdout, '');
  const [updated] = await listQuickPushTargets(project, git);
  assert.ok('id' in updated && updated.id);
  assert.equal(updated.remoteBranch, 'publish');
  await quickPush(project, repository, updated.id, '', git);
  assert.equal((await git(['show', 'publish:file'], remote)).stdout, 'next');
  assert.equal((await git(['show', 'main:file'], remote)).stdout, 'first');
});

test('limits target selection to repository roots in the workspace and hides URL credentials', async t => {
  const { cwd, project, repository, target, temp } = await fixture(t);
  const [root] = await listQuickPushTargets(cwd, git);
  assert.equal(root.repository, '.');
  await symlink(temp, path.join(project, 'escape'));
  await assert.rejects(quickPush(project, 'escape', target.id, '', git), { code: 'STALE_TARGET' });
  await assert.rejects(quickPush(project, '../outside', target.id, '', git), { code: 'INVALID_TARGET' });
  await git(['remote', 'set-url', '--push', 'gitlab', 'https://oauth2:secret@gitlab.test/group/project.git?token=secret'], cwd);
  const targets = await listQuickPushTargets(project, git);
  assert.equal(targets.length, 1);
  assert.doesNotMatch(JSON.stringify(targets), /secret|oauth2/);
  await assert.rejects(quickPush(project, repository, target.id, '', git), { code: 'STALE_TARGET' });
  await git(['remote', 'set-url', '--add', '--push', 'gitlab', 'https://somewhere.test/second.git'], cwd);
  const [ambiguous] = await listQuickPushTargets(project, git);
  assert.ok('code' in ambiguous && ambiguous.code === 'MULTIPLE_PUSH_URLS');
});

test('overlapping pushes to the same repository are rejected while a different request is active', async t => {
  const { project, repository, target, cwd } = await fixture(t);
  await writeFile(path.join(cwd, 'file'), 'file');
  let resume!: () => void;
  let reached!: () => void;
  const paused = new Promise<void>(resolve => { reached = resolve; });
  const release = new Promise<void>(resolve => { resume = resolve; });
  const first = quickPush(project, repository, target.id, '', async (args, dir) => {
    if (args[0] === 'add') { reached(); await release; }
    return git(args, dir);
  });
  await paused;
  try {
    await assert.rejects(quickPush(project, repository, target.id, '', git), { code: 'PUSH_BUSY' });
  } finally {
    resume();
    await first;
  }
});

test('routes resolve the registered project, reject invalid input and accept an omitted message', async t => {
  const { project, cwd } = await fixture(t);
  const unexpectedProvider = async (): Promise<never> => { throw new Error('unexpected provider'); };
  const app = express().use(express.json()).use('/git', createGitRouter({
    fileSystem: fs, spawnProcess: spawn, resolveProjectPathById: id => id === 'project-id' ? project : null,
    queryClaude: unexpectedProvider, queryCursor: unexpectedProvider,
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/git/quick-push`;
  const { targets } = await (await fetch(url + '/targets?project=project-id')).json() as { targets: { repository: string; id: string }[] };
  const payload = { project: 'project-id', repository: targets[0].repository, targetId: targets[0].id };
  const post = (body: object) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ ...payload, message: 123 })).status, 400);
  await writeFile(path.join(cwd, 'file'), 'hello');
  const response = await post(payload);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { committed: true, upToDate: false });
});
