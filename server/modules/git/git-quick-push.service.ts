import { createHash, randomUUID } from 'node:crypto';
import { access, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import type { GitCommandRunner } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

const activeRepositories = new Set<string>();

function failure(message: string, code: string, statusCode = 409) {
  return new AppError(message, { code, statusCode });
}

function gitMessage(error: unknown) {
  const result = error as { stderr?: string; stdout?: string; message?: string };
  // Porcelain push puts the rejected ref and reason on stdout, while hooks and authentication use stderr.
  const output = [result.stderr?.trim(), result.stdout?.trim()].filter(Boolean).join('\n');
  const message = output || result.message || 'Git failed';
  return message.replace(/(\w+:\/\/)[^\s/]+@/g, '$1').replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/g, '$1').slice(0, 2000);
}

async function exists(file: string) {
  try {
    await access(file);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

function displayDestination(url: string) {
  if (url.includes('://')) {
    const parsed = new URL(url);
    return parsed.host + parsed.pathname;
  }
  // SSH scp syntax is common for self-hosted GitLab remotes.
  return url.replace(/^[^/@:]+@([^:]+):/, '$1/').replace(/[?#].*$/, '');
}

async function inspectRepository(cwd: string, repository: string, git: GitCommandRunner) {
  const name = path.basename(cwd);
  const run = async (...args: string[]) => (await git(args, cwd)).stdout.trimEnd();
  const root = await run('rev-parse', '--show-toplevel');
  if (await realpath(root) !== cwd) throw new Error('Open the repository root to push its changes.');
  const branch = await run('branch', '--show-current');
  if (!branch) throw failure('Choose a local branch before pushing.', 'DETACHED_HEAD');
  const remotes = (await run('remote')).split('\n').filter(Boolean);
  if (!remotes.length) throw failure('Configure a Git remote for this repository.', 'NO_REMOTE');

  const tracking = await run('for-each-ref', '--format=%(upstream:remotename)%09%(upstream:remoteref)', `refs/heads/${branch}`);
  const [trackingRemote, trackingRef] = tracking.split('\t');
  return Promise.all(remotes.map(async remote => {
    const remoteBranch = remote === trackingRemote && trackingRef?.startsWith('refs/heads/')
      ? trackingRef.slice('refs/heads/'.length) : branch;
    const urls = await run('remote', 'get-url', '--push', '--all', '--', remote);
    // A single click has exactly one destination. Git otherwise pushes to every pushurl.
    const destinations = urls.split('\n');
    if (destinations.length !== 1 || !urls) {
      return { repository, name, remote, error: 'This remote must have a single push URL.', code: 'MULTIPLE_PUSH_URLS' };
    }
    const id = createHash('sha256').update(JSON.stringify([cwd, branch, remote, remoteBranch, urls])).digest('hex');
    return { id, repository, name, branch, remote, remoteBranch, destination: displayDestination(urls) };
  }));
}

/** Used by the explorer Git route to list the workspace repository or its immediate child repositories. */
export async function listQuickPushTargets(projectPath: string, git: GitCommandRunner) {
  const root = await realpath(projectPath);
  const repositories: string[] = [];
  if (await exists(path.join(root, '.git'))) {
    repositories.push('.');
  } else {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.isDirectory() && await exists(path.join(root, entry.name, '.git'))) repositories.push(entry.name);
    }
    repositories.sort((a, b) => a.localeCompare(b));
  }
  const targets = [];
  for (const repository of repositories) {
    const cwd = path.join(root, repository);
    try {
      targets.push(...await inspectRepository(cwd, repository, git));
    } catch (error) {
      targets.push({ repository, name: path.basename(cwd), error: gitMessage(error), code: error instanceof AppError ? error.code : undefined });
    }
  }
  return targets;
}

function remoteMoved(error: unknown) {
  // Only Git's per-ref status signals divergence.
  const { stdout } = error as { stdout?: string };
  return /^!\t[^\n\t]+\t\[rejected\] \((?:non-fast-forward|fetch first)\)\r?$/m.test(stdout ?? '');
}

function httpPushTimedOut(error: unknown) {
  const { stderr = '', stdout = '' } = error as { stderr?: string; stdout?: string };
  if (/^!\t/m.test(stdout)) return false;
  return /^error: RPC failed; HTTP 408\b/m.test(stderr) ||
    /^fatal: unable to access '[^\r\n]+': The requested URL returned error: 408\s*$/m.test(stderr);
}

async function ensureGitIdle(cwd: string, git: GitCommandRunner) {
  const gitDir = (await git(['rev-parse', '--absolute-git-dir'], cwd)).stdout.trimEnd();
  const markers = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_START'];
  const inProgress = await Promise.all(markers.map(marker => exists(path.join(gitDir, marker))));
  if (inProgress.includes(true) || (await git(['ls-files', '--unmerged'], cwd)).stdout) {
    throw failure('Finish the current Git operation and resolve conflicts before pushing.', 'GIT_IN_PROGRESS');
  }
}

/** Used by the explorer Git route to commit saved changes and push the exact destination shown in the selector. */
export async function quickPush(projectPath: string, repository: string, targetId: string, message: string, git: GitCommandRunner) {
  const root = await realpath(projectPath);
  if (!repository || repository === '..' || /[/\\\0]/.test(repository)) {
    throw failure('Invalid repository selection.', 'INVALID_TARGET', 400);
  }
  const cwd = path.join(root, repository);
  if (!await exists(path.join(cwd, '.git')) || await realpath(cwd) !== cwd) {
    throw failure('The repository selection has changed.', 'STALE_TARGET');
  }
  if (activeRepositories.has(cwd)) throw failure('A push is already in progress.', 'PUSH_BUSY');
  activeRepositories.add(cwd);
  try {
    const targets = await inspectRepository(cwd, repository, git);
    const target = targets.find(candidate => candidate.id === targetId);
    if (!target?.id) throw failure('The branch or remote has changed. Select the destination again.', 'STALE_TARGET');

    const run = (...args: string[]) => git(args, cwd);
    await ensureGitIdle(cwd, git);

    await run('add', '-A', '--', '.');
    let committed = false;
    try {
      await run('diff', '--cached', '--quiet', '--exit-code', '--');
    } catch (error) {
      if ((error as { code?: number }).code !== 1) throw error;
      await run('commit', '-m', message.trim() || 'chore: sync workspace changes');
      committed = true;
    }

    let head: string;
    try {
      head = (await run('rev-parse', '--verify', '--quiet', 'HEAD')).stdout.trim();
    } catch (error) {
      if ((error as { code?: number }).code !== 1) throw error;
      throw failure('There are no changes or commits to push.', 'NO_COMMITS');
    }

    const { remote, branch, remoteBranch } = target;
    const remoteRef = `refs/heads/${remoteBranch}`;
    const ensureSameTarget = async () => {
      const currentTargets = await inspectRepository(cwd, repository, git);
      if (!currentTargets.some(candidate => candidate.id === targetId)) {
        throw failure('The branch or remote changed during synchronization.', 'STALE_TARGET');
      }
    };
    const send = (source: string) => run('-c', `remote.${remote}.mirror=false`, 'push', '--porcelain', '--no-force',
      '--no-follow-tags', '--recurse-submodules=no', '--', remote, `${source}:${remoteRef}`);
    let retriedTimeout = false;
    const push = async (expectedHead: string) => {
      try {
        return await send(`refs/heads/${branch}`);
      } catch (error) {
        if (retriedTimeout || !httpPushTimedOut(error)) throw error;
        retriedTimeout = true;
        await ensureSameTarget();
        // The remote may already have accepted the commit. Replay that exact object once,
        // even if another process has since added commits to the local branch.
        return send(expectedHead);
      }
    };
    try {
      try {
        const { stdout } = await push(head);
        return { committed, upToDate: /^=\t/m.test(stdout) };
      } catch (error) {
        if (!remoteMoved(error)) throw error;
      }

      // Fetch the push destination (which may differ from the fetch remote). A private ref cannot
      // be replaced by another tool fetching into FETCH_HEAD or the normal tracking branch.
      const pushUrl = (await run('remote', 'get-url', '--push', '--', remote)).stdout.trimEnd();
      const incoming = `refs/cloudcli/quick-push/${randomUUID()}`;
      try {
        await run('fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--',
          pushUrl, `${remoteRef}:${incoming}`);
        await ensureSameTarget();
        await ensureGitIdle(cwd, git);
        if ((await run('rev-parse', 'HEAD')).stdout.trim() !== head ||
            (await run('status', '--porcelain', '--untracked-files=all')).stdout) {
          throw failure('The working copy changed during synchronization. Review the changes and retry.', 'SYNC_WORKTREE_CHANGED');
        }

        // Detect conflicts without changing the index or leaving the workspace in a half-merged state.
        try {
          await run('merge-tree', '--write-tree', '--name-only', '-z', head, incoming);
        } catch (error) {
          const result = error as { code?: number; stdout?: string };
          if (result.code !== 1 || !result.stdout?.includes('\0')) throw error;
          const files = result.stdout.split('\0\0')[0].split('\0').slice(1);
          throw failure(files.join('\n') || 'Merge conflict', 'SYNC_CONFLICT');
        }
        await run('merge', '--ff', '--no-edit', '--no-autostash', '--no-squash', '--no-overwrite-ignore',
          '-m', `Merge ${remote}/${remoteBranch} into ${branch}`, '--', incoming);
      } finally {
        await run('update-ref', '-d', incoming);
      }
      try {
        const mergedHead = (await run('rev-parse', 'HEAD')).stdout.trim();
        const { stdout } = await push(mergedHead);
        return { committed, upToDate: /^=\t/m.test(stdout), synced: true };
      } catch (error) {
        if (remoteMoved(error)) throw failure('The remote advanced again during synchronization. Retry to include the newest commits.', 'SYNC_REMOTE_MOVED');
        throw error;
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw failure(gitMessage(error), committed ? 'COMMITTED_PUSH_FAILED' : 'PUSH_FAILED');
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw failure(gitMessage(error), 'GIT_FAILED');
  } finally {
    activeRepositories.delete(cwd);
  }
}
