import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { parseCliVersion } from '@/shared/index.js';
import type { IProviderAuth, IProviderModels } from '@/shared/interfaces.js';
import type { CliVersionProbe, ProviderModelOption } from '@/shared/types.js';

const execute = promisify(execFile);

/** Chat, status and terminal login use the same executable, including on LaunchAgents with a minimal PATH. */
export function resolveAntigravityCommand(): string {
  const configured = process.env.AGY_CLI_PATH?.trim();
  if (configured) return configured;
  const local = path.join(os.homedir(), '.local', 'bin', 'agy');
  return existsSync(local) ? local : 'agy';
}

async function checkInstalled(): Promise<CliVersionProbe> {
  try {
    const { stdout } = await execute(resolveAntigravityCommand(), ['--version'], { timeout: 5_000 });
    return { installed: true, exitCode: 0, version: parseCliVersion(stdout) };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { killed?: boolean };
    return { installed: Boolean(failure.killed || typeof failure.code === 'number'), exitCode: typeof failure.code === 'number' ? failure.code : null, version: null };
  }
}

type GoogleVerification = { verificationRequired: true; verificationUrl?: string };

/** ACP and the model catalog both use the quota probe to distinguish a Google account challenge from a transient error. */
export async function checkAntigravityVerification(): Promise<GoogleVerification | null> {
  let diagnostic: string;
  try {
    const { stdout, stderr } = await execute(resolveAntigravityCommand(), ['usage', '--json'], {
      timeout: 8_000, maxBuffer: 1024 * 1024,
    });
    diagnostic = stdout + '\n' + stderr;
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    diagnostic = (failure.stdout ?? '') + '\n' + (failure.stderr ?? '');
  }
  if (!/verify your account (?:in your browser )?to continue/i.test(diagnostic)) return null;

  // This account-specific URL is only returned to the signed-in settings page. Never log or persist it.
  for (const token of diagnostic.match(/https?:\/\/[^\s"'<>]+/gi) ?? []) {
    try {
      const url = new URL(token);
      if (url.protocol === 'https:' && url.hostname === 'accounts.google.com' && !url.port
        && !url.username && !url.password && url.pathname === '/v3/signin/continue') {
        return { verificationRequired: true, verificationUrl: url.href };
      }
    } catch { /* Ignore an unrelated or malformed URL in the command's output. */ }
  }
  return { verificationRequired: true };
}

async function discoverModels() {
  const options: ProviderModelOption[] = [];
  let issue: string | undefined;
  try {
    const { stdout, stderr } = await execute(resolveAntigravityCommand(), ['models'], {
      timeout: 20_000, maxBuffer: 1024 * 1024,
    });
    if (/account ineligible|not eligible|eligibility check failed/i.test(stdout + stderr)) {
      issue = 'This Google account is not eligible for Antigravity.';
    } else {
      const seen = new Set<string>();
      for (const line of stdout.split(/\r?\n/)) {
        // agy prints ID<TAB>display name on stdout, interspersed with diagnostic headings in some versions.
        const match = /^([a-z0-9][\w./:+-]*)\t+(.+)$/.exec(line.trim());
        if (!match || seen.has(match[1])) continue;
        seen.add(match[1]);
        options.push({ value: match[1], label: match[2].trim() });
      }
      if (!options.length) issue = 'Antigravity returned no models. Check the Google login with agy models.';
    }
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; killed?: boolean };
    const diagnostic = (failure.stderr ?? '') + (failure.stdout ?? '');
    issue = /authenticat|log[ -]?in|sign[ -]?in/i.test(diagnostic)
      ? 'Sign in to Google on the server with agy acp --login.'
      : failure.killed ? 'Antigravity model discovery timed out.' : 'Antigravity could not load the account model catalog.';
  }
  return { options, issue };
}

// Settings requests account status and models together. Share only concurrent probes so account switches
// and login retries always see fresh entitlements.
async function discoverAccountCatalog() {
  const [catalog, verification] = await Promise.all([discoverModels(), checkAntigravityVerification()]);
  return verification
    ? { options: [], issue: 'Google requires account verification before starting a Gemini chat.', verification }
    : { ...catalog, verification };
}

let pending: ReturnType<typeof discoverAccountCatalog> | undefined;
function readCatalog() {
  pending ??= discoverAccountCatalog().finally(() => { pending = undefined; });
  return pending;
}

/** The registry exposes only model IDs reported by the installed, authenticated CLI. */
export const antigravityModels: IProviderModels = {
  async getSupportedModels() {
    const { options } = await readCatalog();
    return { OPTIONS: options, DEFAULT: options[0]?.value ?? '' };
  },
  async getCurrentActiveModel() {
    return { model: (await this.getSupportedModels()).DEFAULT };
  },
};

/** The settings page tests usable credentials through the account catalog without reading credential files. */
export const antigravityAuth: IProviderAuth = {
  checkInstalled,
  async getStatus() {
    const { installed, version } = await checkInstalled();
    const { options, issue, verification } = installed
      ? await readCatalog()
      : { options: [], issue: 'Antigravity CLI is not installed.', verification: null };
    const authenticated = options.length > 0 || Boolean(verification);
    return {
      provider: 'antigravity', installed, installedVersion: version, authenticated,
      method: authenticated ? 'agy' : null, email: null, ...(issue ? { error: issue } : {}), ...verification,
    };
  },
};
