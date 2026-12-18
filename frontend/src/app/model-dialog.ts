import { Component, computed, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import {
  LucideArrowUpRight, LucideBrain, LucideCheck, LucideKeyRound, LucideLockKeyhole, LucideSearch, LucideX
} from '@lucide/angular';
import { keyProblem, Model, Models, ProviderId, providerIds, providers } from './models';

@Component({
  selector: 'mp-model-dialog',
  templateUrl: './model-dialog.html',
  styleUrl: './model-dialog.scss',
  imports: [LucideArrowUpRight, LucideBrain, LucideCheck, LucideKeyRound, LucideLockKeyhole, LucideSearch, LucideX]
})
export class ModelDialog {
  readonly models = inject(Models);
  readonly hasChat = input(false);
  readonly changed = output<void>();
  readonly notice = output<string>();
  readonly resume = output<boolean>();
  readonly providers = providers;
  readonly providerIds = providerIds;
  readonly filter = signal<ProviderId | 'all'>('all');
  readonly search = signal('');
  readonly tab = signal<ProviderId>('openai');
  readonly error = signal('');
  readonly entered = signal(false);
  readonly configured = computed(() => this.models.connected().has(this.tab()));
  readonly results = computed(() => {
    const words = this.search().toLowerCase().trim().split(/\s+/);
    return this.models.catalog().filter(item => {
      if (this.filter() !== 'all' && item.provider !== this.filter()) return false;
      const summary = (item.name + ' ' + item.id + ' ' + item.provider).toLowerCase();
      return words.every(word => summary.includes(word));
    });
  });
  readonly showDemo = computed(() => this.filter() === 'all' && 'demo'.includes(this.search().toLowerCase().trim()));
  private readonly chooser = viewChild.required<ElementRef<HTMLDialogElement>>('chooser');
  private readonly keys = viewChild.required<ElementRef<HTMLDialogElement>>('keys');
  private readonly history = viewChild.required<ElementRef<HTMLDialogElement>>('history');
  private readonly password = viewChild.required<ElementRef<HTMLInputElement>>('password');
  private readonly query = viewChild.required<ElementRef<HTMLInputElement>>('query');

  isOpen(): boolean {
    return [this.chooser(), this.keys(), this.history()].some(ref => ref.nativeElement.open);
  }

  close(): void {
    this.clearEntry(true);
    for (const ref of [this.chooser(), this.keys(), this.history()]) {
      if (ref.nativeElement.open) ref.nativeElement.close();
    }
  }

  choose(): void {
    this.search.set('');
    this.filter.set('all');
    this.chooser().nativeElement.showModal();
    this.query().nativeElement.focus();
  }

  navigate(event: KeyboardEvent): void {
    if (event.isComposing || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    const all = Array.from(this.chooser().nativeElement.querySelectorAll<HTMLButtonElement>('.model'));
    const index = all.findIndex(button => button === event.target);
    if (index < 0 && event.target !== this.query().nativeElement) return;
    if (event.key === 'Enter') {
      if (index < 0) {
        event.preventDefault();
        all[0]?.click();
      }
      return;
    }
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? all.length - 1 : index - 1;
    (all[next] ?? this.query().nativeElement).focus();
  }

  select(model: Model | null): void {
    const before = this.models.selected()?.id;
    const wasLive = this.models.live();
    this.models.select(model);
    this.close();
    if (before !== model?.id && (this.models.live() || wasLive)) this.changed.emit();
  }

  manage(): void {
    this.changeTab(this.models.selected()?.provider ?? this.models.catalog()[0]?.provider ?? 'openai');
    this.password().nativeElement.disabled = false;
    this.keys().nativeElement.showModal();
    this.password().nativeElement.focus();
  }

  changeTab(provider: ProviderId): void {
    this.clearEntry();
    this.tab.set(provider);
  }

  clearEntry(disable = false): void {
    this.password().nativeElement.value = '';
    if (disable) this.password().nativeElement.disabled = true;
    this.entered.set(false);
    this.error.set('');
  }

  add(): void {
    const provider = this.tab();
    const value = this.password().nativeElement.value.trim();
    const error = keyProblem(provider, value);
    if (error || !this.models.catalog().some(m => m.provider === provider)) {
      this.error.set(error || 'This provider is unavailable. Try again later.');
      return;
    }
    this.models.use(provider, value);
    this.close();
    this.changed.emit();
  }

  remove(): void {
    const active = this.models.selected()?.provider === this.tab();
    this.models.forget(this.tab());
    this.close();
    if (active) this.changed.emit();
    this.notice.emit(providers[this.tab()].name + ' key cleared');
  }

  askToResume(): void {
    this.history().nativeElement.showModal();
  }

  confirmResume(live: boolean): void {
    this.close();
    this.resume.emit(live);
  }
}
