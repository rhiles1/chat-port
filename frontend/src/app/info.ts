import { Component, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LucideArrowRight, LucideCpu, LucideDatabase, LucideGlobe, LucideMonitor, LucidePrinter,
  LucideServer, LucideTimer, LucideWaypoints
} from '@lucide/angular';
import { bootstrap } from './stream';
import { darkMode } from './theme';

@Component({
  selector: 'mp-info',
  templateUrl: './info.html',
  styleUrl: './info.scss',
  imports: [RouterLink, LucideArrowRight, LucideCpu, LucideDatabase, LucideGlobe, LucideMonitor,
    LucidePrinter, LucideServer, LucideTimer, LucideWaypoints]
})
export class Info {
  readonly status = signal('Checking runtime…');
  readonly ready = signal(false);
  readonly selected = signal(2);
  readonly layers = [
    {
      name: 'Angular 22', role: 'Browser', tools: 'TypeScript · Signals · CDK · SCSS',
      headline: 'Keep conversations on the device',
      detail: 'The browser decodes partial UTF-8 frames as they arrive and saves replies in IndexedDB. Reloading mid-stream preserves the partial answer and marks it interrupted. Search, rename and exports all work locally.'
    },
    {
      name: 'Nginx', role: 'Gateway', tools: 'HTTP/1.1 · Same origin · Docker DNS',
      headline: 'Deliver each chunk as it arrives',
      detail: 'Nginx serves the Angular build and forwards API requests without buffering, compression or automatic retries. Only the web service publishes a port, bound to the loopback interface.'
    },
    {
      name: 'Spring Boot 4', role: 'Java API', tools: 'Java 25 · Spring MVC · REST · OpenAPI',
      headline: 'Own the request from start to stop',
      detail: 'Java checks the guest session, origin, CSRF token and request ID before streaming. Stop cancels the upstream HTTP request. If cancellation and completion arrive together, only the first outcome is recorded.'
    },
    {
      name: 'Ollama', role: 'Inference', tools: 'Gemma 3 12B · Q4_K_M · NVIDIA GPU',
      headline: 'Run inference on a private network',
      detail: 'A Java adapter translates Ollama’s streamed JSON into Server-Sent Events. The local profile uses an 8,192-token context and caps replies at 512 tokens. When the runtime goes offline, the app waits for a manual retry.'
    }
  ];

  constructor() {
    document.documentElement.classList.toggle('dark', darkMode());
    // The overview needs only public provider state, never conversation history.
    void bootstrap().then(({ model, available }) => {
      this.ready.set(available);
      const name = model === 'demo' ? 'Demo' : 'Gemma 3 12B';
      this.status.set(name + (available ? ' ready' : ' unavailable'));
    }).catch(() => this.status.set('Runtime unavailable'));
  }

  print(): void { window.print(); }
}
