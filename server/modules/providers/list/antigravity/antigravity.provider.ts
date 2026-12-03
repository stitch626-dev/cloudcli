import { antigravityAuth, antigravityModels } from '@/modules/providers/list/antigravity/antigravity-cli.js';
import { antigravityRuntime } from '@/modules/providers/list/antigravity/antigravity-runtime.provider.js';
import { antigravitySessions } from '@/modules/providers/list/antigravity/antigravity-sessions.provider.js';
import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';

/** Registers the account-backed CLI and its ACP session adapters with the Providers module. */
export class AntigravityProvider extends AbstractProvider {
  readonly runtime = antigravityRuntime;
  readonly sessions = antigravitySessions;
  readonly auth = antigravityAuth;
  readonly models = antigravityModels;

  // CloudCLI indexes its ACP sessions when it allocates and binds their IDs.
  readonly sessionSynchronizer: IProviderSessionSynchronizer = {
    async synchronize() { return 0; },
    async synchronizeFile() { return null; },
  };

  constructor() {
    super('antigravity');
  }
}
