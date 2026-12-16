import { Component, computed, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LucideArrowRight, LucideCpu, LucideDatabase, LucideGlobe, LucideMonitor, LucidePrinter,
  LucideServer, LucideTimer, LucideWaypoints
} from '@lucide/angular';
import type { Provider } from './conversation';
import { bootstrap, isHosted } from './stream';
import { darkMode } from './theme';

@Component({
  selector: 'mp-info',
  templateUrl: './info.html',
  styleUrl: './info.scss',
  imports: [RouterLink, LucideArrowRight, LucideCpu, LucideDatabase, LucideGlobe, LucideMonitor,
    LucidePrinter, LucideServer, LucideTimer, LucideWaypoints]
})
export class Info {
  readonly hosted = isHosted();
  readonly model = signal<Provider['model'] | null>(null);
  readonly status = signal('Checking availability…');
  readonly ready = signal(false);
  readonly auth = signal(false);
  readonly google = signal(false);
  readonly selected = signal(2);
  private readonly sharedLayers = [
    {
      name: 'Angular 22', role: 'Browser', tools: 'TypeScript · Signals · CDK · SCSS',
      headline: 'Keep guest chats in the browser',
      detail: 'Angular sends the message and recent context to the API. It decodes incoming UTF-8 text and stores guest conversations in IndexedDB. Search and exports run in the browser.'
    },
    {
      name: 'Nginx', role: 'Gateway', tools: 'Same origin · Reverse proxy',
      headline: 'Deliver each chunk as it arrives',
      detail: 'Nginx serves Angular and forwards API requests to Spring Boot. It disables buffering and compression so the browser can display the first chunk before the reply finishes.'
    },
    {
      name: 'Spring Boot 4', role: 'Java API', tools: 'Java 25 · Spring MVC · REST · OpenAPI',
      headline: 'Own the request from start to stop',
      detail: 'Java checks the session, origin, CSRF token and request ID before streaming. Stop cancels the active reply. If cancellation and completion arrive together, only the first outcome is recorded.'
    }
  ];
  readonly layers = computed(() => {
    switch (this.model()) {
      case 'demo':
        return [...this.sharedLayers, {
          name: 'Java demo', role: 'Fixed reply', tools: 'Java scheduler · Server-Sent Events',
          headline: 'Stream a fixed greeting',
          detail: 'The demo provider runs inside Spring Boot. It sends three pieces of text about 400 milliseconds apart using Server-Sent Events. No AI model is involved.'
        }];
      case 'gemma3:12b':
        return [...this.sharedLayers, {
          name: 'Ollama', role: 'Inference', tools: 'Gemma 3 12B · Q4_K_M',
          headline: 'Run inference on a private network',
          detail: 'A Java adapter translates Ollama’s streamed JSON into Server-Sent Events. The local profile uses an 8,192-token context and caps replies at 512 tokens. When the runtime goes offline, the app waits for a manual retry.'
        }];
      default:
        return this.sharedLayers;
    }
  });

  constructor() {
    document.documentElement.classList.toggle('dark', darkMode());
    // The overview needs only public provider state, never conversation history.
    void bootstrap().then(({ model, available, authEnabled, account, googleEnabled }) => {
      this.auth.set(!!(authEnabled || account || googleEnabled));
      this.google.set(!!googleEnabled);
      if (account) {
        const dark = account.theme === 'system'
          ? !!globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches : account.theme === 'dark';
        document.documentElement.classList.toggle('dark', dark);
      }
      this.model.set(model);
      this.ready.set(available);
      const name = model === 'demo' ? 'Demo' : 'Gemma 3 12B';
      this.status.set(name + (available ? ' ready' : ' unavailable'));
    }).catch(() => this.status.set('Provider status unavailable'));
  }

  print(): void { window.print(); }
}
