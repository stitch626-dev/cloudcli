import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

import { resolveAntigravityCommand } from '@/modules/providers/list/antigravity/antigravity-cli.js';
import type { AnyRecord } from '@/shared/types.js';
import { readObjectRecord } from '@/shared/utils.js';

/** One bidirectional JSON-RPC connection owned by one Antigravity runtime turn. */
export class AntigravityAcpClient {
  private readonly child;
  private readonly pending = new Map<number, { resolve(value: AnyRecord): void; reject(error: Error): void }>();
  private nextId = 0;
  private failure?: Error;
  private shutdown?: Promise<void>;
  private readonly closed: Promise<void>;

  constructor(cwd: string, bypass: boolean, onMessage: (frame: AnyRecord) => void) {
    const args = bypass ? ['acp', '--dangerously-skip-permissions'] : ['acp'];
    this.child = spawn(resolveAntigravityCommand(), args, {
      cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, detached: process.platform !== 'win32',
    });
    this.closed = new Promise((resolve) => this.child.once('close', (code, signal) => {
      this.fail(new Error(`Antigravity ACP exited (${signal ?? code ?? 'unknown'}).`));
      resolve();
    }));
    this.child.on('error', (error) => this.fail(error));
    this.child.stdin.on('error', (error) => this.fail(error));
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (!line.trim() || this.failure) return;
      try {
        const frame = readObjectRecord(JSON.parse(line));
        if (frame?.jsonrpc !== '2.0') throw new Error('Invalid Antigravity ACP frame.');
        if (typeof frame.method === 'string') {
          onMessage(frame);
          return;
        }
        const request = this.pending.get(frame.id);
        if (!request) return;
        this.pending.delete(frame.id);
        if (frame.error) {
          const detail = frame.error.data?.details ?? frame.error.data?.message;
          const message = frame.error.message || 'Antigravity ACP request failed';
          request.reject(new Error(typeof detail === 'string' ? `${message}: ${detail}` : message));
        } else {
          request.resolve(readObjectRecord(frame.result) ?? {});
        }
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error('Invalid Antigravity ACP response.'));
      }
    });
  }

  send(frame: AnyRecord): void {
    if (!this.failure && !this.child.stdin.destroyed && !this.child.stdin.writableEnded) {
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
    }
  }

  async request(method: string, params: AnyRecord, timeoutMs = 30_000): Promise<AnyRecord> {
    if (this.failure) throw this.failure;
    const id = ++this.nextId;
    const timer = timeoutMs > 0 ? setTimeout(() => this.fail(new Error(`Antigravity timed out during ${method}.`)), timeoutMs) : undefined;
    try {
      return await new Promise<AnyRecord>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.send({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const request of this.pending.values()) request.reject(this.failure);
    this.pending.clear();
  }

  close(): Promise<void> {
    if (!this.shutdown) {
      // EOF gives agy a chance to persist the conversation. A stuck agent and its owned
      // terminal subprocesses must also stop before the gateway accepts another turn.
      const terminate = () => {
        if (process.platform !== 'win32' && this.child.pid) {
          try { process.kill(-this.child.pid, 'SIGKILL'); } catch { /* Already exited. */ }
        } else {
          this.child.kill('SIGKILL');
        }
      };
      const timer = setTimeout(terminate, 2_500);
      this.fail(new Error('Antigravity ACP connection closed.'));
      this.child.stdin.end();
      this.shutdown = this.closed.finally(() => clearTimeout(timer));
    }
    return this.shutdown;
  }
}
