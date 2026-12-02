import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import TOML from '@iarna/toml';

import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import type { IProviderModels } from '@/shared/interfaces.js';
import type {
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types.js';
import {
  buildDefaultProviderCurrentActiveModel,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

/** Used by the Codex adapter and its tests as an offline fallback catalog. */
export const CODEX_PREDEFINED_MODELS: ProviderModelsDefinition = {
  // Chats run the bundled `@openai/codex` CLI, which takes model metadata from
  // its own bundled catalog (`codex debug models --bundled`), from a slug-prefix
  // match against that catalog, or (signed in to ChatGPT) from OpenAI's remote
  // catalog; anything else runs on fallback metadata. So every entry must be
  // one of the bundled catalog's exact slugs, which codex-models.test.ts checks.
  OPTIONS: [
    {
      value: 'gpt-6.2-sol',
      label: 'GPT-6.2 Sol',
      description: 'Fast, go-to model for coding and everyday work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.2-astra',
      label: 'GPT-6.2 Astra',
      description: 'Our most capable model for complex coding and professional work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6-astra',
      label: 'GPT-6 Astra',
      description: 'Our most capable model for complex, demanding work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.1-sol',
      label: 'GPT-6.1 Sol',
      description: 'Latest workhorse model for coding and everyday work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.1-terra',
      label: 'GPT-6.1 Terra',
      description: 'Balanced agentic coding model for everyday work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6-sol',
      label: 'GPT-6 Sol',
      description: 'Workhorse model for coding and everyday work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6-luna',
      label: 'GPT-6 Luna',
      description: 'Fast and affordable model for easier tasks.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
        ],
      },
    },
    {
      value: 'gpt-5.6-sol',
      label: 'GPT-5.6 Sol',
      description: 'Latest frontier agentic coding model.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-5.6-terra',
      label: 'GPT-5.6 Terra',
      description: 'Balanced agentic coding model for everyday work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-5.6-luna',
      label: 'GPT-5.6 Luna',
      description: 'Fast and affordable agentic coding model.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
        ],
      },
    },
    {
      value: 'gpt-5.5',
      label: 'GPT-5.5',
      description: 'Frontier model for complex coding, research, and real-world work.',
      effort: {
        default: 'medium',
        values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
      },
    },
  ],
  DEFAULT: 'gpt-5.6-sol',
};

const CODEX_CONFIG_PATH = path.join(os.homedir(), '.codex', 'config.toml');
const CODEX_MODELS_CACHE_TTL_MS = 5 * 60_000;
const CODEX_MODELS_RETRY_MS = 30_000;
const CODEX_MODELS_TIMEOUT_MS = 8_000;
const execFileAsync = promisify(execFile);

/** The bundled CLI refreshes its account catalog without starting a conversation. */
const readInstalledCodexModels = async (): Promise<unknown> => {
  const { stdout } = await execFileAsync(
    process.execPath,
    [codexAppServer.resolveLauncher(), 'debug', 'models'],
    { timeout: CODEX_MODELS_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
  );
  return JSON.parse(stdout) as unknown;
};

/** Only public picker entries and effort levels our runtime accepts reach the UI. */
const parseCodexModelCatalog = (catalog: unknown): ProviderModelOption[] => {
  const models = readObjectRecord(catalog)?.models;
  if (!Array.isArray(models)) {
    return [];
  }

  const allowedEfforts = providerCapabilitiesService.getProviderCapabilities('codex').effortLevels;
  const seen = new Set<string>();
  return models.flatMap((entry): ProviderModelOption[] => {
    const model = readObjectRecord(entry);
    const value = readOptionalString(model?.slug);
    if (model?.visibility !== 'list' || !value || !/^[a-z0-9][a-z0-9._:/+-]{0,199}$/i.test(value) || seen.has(value)) {
      return [];
    }
    seen.add(value);
    const label = (readOptionalString(model.display_name) ?? value)
      .replace(/^(GPT-\d+(?:\.\d+)?)-(?=[A-Za-z])/, '$1 ');
    const description = readOptionalString(model.description);
    const levels = Array.isArray(model.supported_reasoning_levels) ? model.supported_reasoning_levels : [];
    const efforts = new Map<string, { value: string; description?: string }>();
    for (const level of levels) {
      const record = readObjectRecord(level);
      const effort = readOptionalString(record?.effort);
      if (effort && allowedEfforts.includes(effort)) {
        const effortDescription = readOptionalString(record?.description);
        efforts.set(effort, { value: effort, ...(effortDescription ? { description: effortDescription } : {}) });
      }
    }
    const defaultEffort = readOptionalString(model.default_reasoning_level);
    return [{
      value,
      label,
      ...(description ? { description } : {}),
      ...(efforts.size > 0 ? {
        effort: {
          ...(defaultEffort && efforts.has(defaultEffort) ? { default: defaultEffort } : {}),
          values: [...efforts.values()],
        },
      } : {}),
    }];
  });
};

/** Used by the provider registry to discover Codex models and read the active config. */
export class CodexProviderModels implements IProviderModels {
  /** Last successful catalog (or fallback) and its next refresh deadline. */
  private cachedModels: { options: ProviderModelOption[]; expiresAt: number } | null = null;

  /** Concurrent model requests share one bounded CLI invocation. */
  private pendingModels: Promise<ProviderModelOption[]> | null = null;

  constructor(
    private readonly readModels: () => Promise<unknown> = readInstalledCodexModels,
    private readonly now: () => number = Date.now,
  ) {}

  private refreshModels(): Promise<ProviderModelOption[]> {
    this.pendingModels ??= Promise.resolve()
      .then(() => this.readModels())
      .then(parseCodexModelCatalog)
      .catch(() => [] as ProviderModelOption[])
      .then((listed) => {
        const options = listed.length > 0
          ? listed
          : this.cachedModels?.options ?? CODEX_PREDEFINED_MODELS.OPTIONS;
        this.cachedModels = {
          options,
          expiresAt: this.now() + (listed.length > 0 ? CODEX_MODELS_CACHE_TTL_MS : CODEX_MODELS_RETRY_MS),
        };
        return options;
      })
      .finally(() => { this.pendingModels = null; });
    return this.pendingModels;
  }

  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    // Only the first request waits for discovery. Stale reads remain fast while
    // a single background refresh picks up newly released models and metadata.
    const options = this.cachedModels?.options ?? await this.refreshModels();
    if (this.cachedModels && this.now() >= this.cachedModels.expiresAt) {
      void this.refreshModels();
    }
    return {
      OPTIONS: structuredClone(options),
      DEFAULT: options.some((option) => option.value === CODEX_PREDEFINED_MODELS.DEFAULT)
        ? CODEX_PREDEFINED_MODELS.DEFAULT
        : options[0].value,
    };
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    try {
      const raw = await readFile(CODEX_CONFIG_PATH, 'utf8');
      const parsed = readObjectRecord(TOML.parse(raw));
      const model = readOptionalString(parsed?.model);
      if (!model) {
        return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
      }

      return {
        model,
      };
    } catch {
      return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
    }
  }
}
