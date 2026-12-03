import { AppError } from '@/shared/utils.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import type {
  ProviderSkill,
  ProviderSkillCreateInput,
  ProviderSkillListOptions,
  ProviderSkillRemoveInput,
} from '@/shared/types.js';

function requireSkills(providerName: string) {
  const { skills } = providerRegistry.resolveProvider(providerName);
  if (!skills) {
    throw new AppError(`Skill configuration is unavailable for "${providerName}".`, {
      code: 'PROVIDER_SKILLS_UNAVAILABLE',
      statusCode: 400,
    });
  }
  return skills;
}

export const providerSkillsService = {
  /**
   * Lists normalized skills visible to one provider.
   */
  async listProviderSkills(
    providerName: string,
    options?: ProviderSkillListOptions,
  ): Promise<ProviderSkill[]> {
    return providerRegistry.resolveProvider(providerName).skills?.listSkills(options) ?? [];
  },

  /**
   * Writes one or more global skills for one provider.
   */
  async addProviderSkills(
    providerName: string,
    input: ProviderSkillCreateInput,
  ): Promise<ProviderSkill[]> {
    return requireSkills(providerName).addSkills(input);
  },

  async removeProviderSkill(
    providerName: string,
    input: ProviderSkillRemoveInput,
  ): Promise<{ removed: boolean; provider: string; directoryName: string }> {
    return requireSkills(providerName).removeSkill(input);
  },
};
