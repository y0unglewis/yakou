import type {
  PairAvailabilityMap,
  TranslationProvider,
  TranslationProviderId,
} from '@yakou/shared-types';

export class TranslationProviderRegistry {
  private readonly providers = new Map<TranslationProviderId, TranslationProvider>();

  register(provider: TranslationProvider): this {
    this.providers.set(provider.id, provider);
    return this;
  }

  get(id: TranslationProviderId): TranslationProvider | undefined {
    return this.providers.get(id);
  }

  list(): TranslationProvider[] {
    return [...this.providers.values()];
  }

  async checkAllCapabilities(): Promise<Partial<Record<TranslationProviderId, PairAvailabilityMap>>> {
    const out: Partial<Record<TranslationProviderId, PairAvailabilityMap>> = {};
    for (const provider of this.providers.values()) {
      const [vi, en] = await Promise.all([
        provider.checkAvailability('vi'),
        provider.checkAvailability('en'),
      ]);
      out[provider.id] = { vi, en };
    }
    return out;
  }
}
