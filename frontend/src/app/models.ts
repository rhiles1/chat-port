import { computed, Injectable, signal } from '@angular/core';
import type { Chat } from './history';

export const providers = {
  openai: { name: 'OpenAI', url: 'https://platform.openai.com/api-keys' },
  anthropic: { name: 'Anthropic', url: 'https://platform.claude.com/keys/api-keys' },
  google: { name: 'Google', url: 'https://aistudio.google.com/apikey' }
} as const;
export type ProviderId = keyof typeof providers;
export const providerIds = Object.keys(providers) as ProviderId[];

export interface Model {
  id: string;
  name: string;
  provider: ProviderId;
  reasoning: string[];
}

export interface RemoteRequest {
  model: string;
  provider: ProviderId;
  key: string;
  reasoning?: string;
}

export function keyProblem(provider: ProviderId, text: string): string {
  if (!/^[A-Za-z0-9_.=-]{8,512}$/.test(text)) {
    return 'Check the key length and remove any spaces.';
  }
  const expected = text.startsWith('sk-ant-') ? 'anthropic' : text.startsWith('sk-') ? 'openai'
    : /^(?:AIza|AQ\.)/.test(text) ? 'google' : null;
  return expected && expected !== provider ? 'This key looks like it belongs to ' + providers[expected].name + '. Check the provider.' : '';
}

// A new instance is scoped to each chat workspace. Only connection indicators,
// never credentials, participate in Angular's reactive state.
@Injectable()
export class Models {
  #keys = new Map<ProviderId, string>();
  #chats = new Map<string, { model: Model; version?: number; updated: number }>();
  readonly connected = signal<ReadonlySet<ProviderId>>(new Set());
  readonly catalog = signal<Model[]>([]);
  readonly selected = signal<Model | null>(null);
  readonly live = computed(() => {
    const model = this.selected();
    return !!model && this.connected().has(model.provider);
  });
  readonly effort = signal('');
  readonly levels = computed(() => this.selected()?.reasoning.filter(v => v && v !== 'default') ?? []);

  update(catalog: Model[] = []): void {
    const valid = catalog.filter(item => item && providerIds.includes(item.provider) &&
      typeof item.id === 'string' && item.id.startsWith(item.provider + '/') &&
      !!item.name && Array.isArray(item.reasoning));
    this.catalog.set(valid);
    const current = this.selected();
    const match = valid.find(m => m.id === current?.id && m.provider === current.provider);
    // Keep the last choice if it vanished so a paid send fails visibly, never as a demo.
    if (match) this.selected.set(match);
    if (!this.levels().includes(this.effort())) this.effort.set('');
  }

  select(model: Model | null): void {
    if (this.selected()?.id !== model?.id) this.effort.set('');
    this.selected.set(model);
  }

  use(provider: ProviderId, key: string): void {
    if (keyProblem(provider, key)) throw new Error('Invalid API key.');
    const options = this.catalog().filter(m => m.provider === provider);
    const target = options.find(m => m.id === this.selected()?.id) ?? options[0];
    if (!target) throw new Error('No matching model.');
    this.forget(provider);
    this.#keys.set(provider, key);
    this.connected.set(new Set(this.#keys.keys()));
    this.select(target);
  }

  forget(provider: ProviderId): void {
    this.#keys.delete(provider);
    this.connected.set(new Set(this.#keys.keys()));
    for (const [id, saved] of this.#chats) {
      if (saved.model.provider === provider) this.#chats.delete(id);
    }
  }

  reset(): void {
    this.#keys.clear();
    this.#chats.clear();
    this.connected.set(new Set());
    this.select(null);
  }

  containsKey(text: string): boolean {
    for (const key of this.#keys.values()) if (text.includes(key)) return true;
    return /\b(?:sk-|AIza|AQ\.)[A-Za-z0-9_.=-]{16,}/.test(text);
  }

  // The request is created just for a single send. Neither it nor a provider
  // association gets written to history, export files or account data.
  request(): RemoteRequest | undefined {
    const choice = this.selected();
    if (!choice) return;
    const key = this.#keys.get(choice.provider);
    if (!key) return;
    return { model: choice.id, provider: choice.provider, key, reasoning: this.effort() || undefined };
  }

  remember(chat: Chat): void {
    const model = this.selected();
    if (!model || !this.live()) return;
    this.#chats.set(chat.id, { model, version: chat.version, updated: chat.updated });
  }

  previous(chat: Chat): Model | null {
    const saved = this.#chats.get(chat.id);
    return saved && saved.version === chat.version && saved.updated === chat.updated ? saved.model : null;
  }
}
