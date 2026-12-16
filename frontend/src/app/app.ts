import {
  afterNextRender, Component, computed, DestroyRef, ElementRef, inject, Injector, signal, viewChild
} from '@angular/core';
import { CdkTrapFocus } from '@angular/cdk/a11y';
import { CdkMenu, CdkMenuItem, CdkMenuTrigger } from '@angular/cdk/menu';
import {
  LucideArrowDown, LucideArrowUp, LucideBraces, LucideCopy, LucideEllipsis,
  LucideFileText, LucideKeyboard, LucideLaptopMinimal, LucideMessageSquare,
  LucideMessagesSquare, LucideMoon, LucidePanelLeft, LucidePencil, LucidePlus,
  LucideRotateCcw, LucideSearch, LucideSquare, LucideSun, LucideTrash, LucideX
} from '@lucide/angular';
import { context, download } from './conversation';
import { Chat, HistoryStore, matches, titleFrom, Turn } from './history';
import { ChatError, ReplyRequest } from './stream';

type Modal = 'rename' | 'delete' | 'clear' | 'keys';

function darkMode(): boolean {
  const preference = globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  try {
    const stored = localStorage.getItem('modelport.theme');
    return stored ? stored === 'dark' : preference;
  } catch {
    return preference;
  }
}

@Component({
  selector: 'mp-root',
  templateUrl: './app.html',
  imports: [
    CdkMenu, CdkMenuItem, CdkMenuTrigger, CdkTrapFocus,
    LucideArrowDown, LucideArrowUp, LucideBraces, LucideCopy, LucideEllipsis,
    LucideFileText, LucideKeyboard, LucideLaptopMinimal, LucideMessageSquare,
    LucideMessagesSquare, LucideMoon, LucidePanelLeft, LucidePencil, LucidePlus,
    LucideRotateCcw, LucideSearch, LucideSquare, LucideSun, LucideTrash, LucideX
  ],
  host: {
    '(window:online)': 'offline.set(false)',
    '(window:offline)': 'offline.set(true)',
    '(window:keydown)': 'shortcut($event)',
  }
})
export class App {
  private readonly injector = inject(Injector);
  private readonly pane = viewChild<ElementRef<HTMLElement>>('pane');
  private readonly composer = viewChild.required<ElementRef<HTMLTextAreaElement>>('composer');
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly renameInput = viewChild<ElementRef<HTMLInputElement>>('renameInput');
  private readonly toggle = viewChild<ElementRef<HTMLButtonElement>>('toggle');
  private readonly screen = globalThis.matchMedia?.('(max-width: 760px)');
  private notification?: number;

  readonly history = inject(HistoryStore);
  readonly query = signal('');
  readonly draft = signal('');
  readonly dark = signal(darkMode());
  readonly offline = signal(!navigator.onLine);
  readonly mobile = signal(this.screen?.matches ?? false);
  readonly sidebar = signal(!this.mobile());
  readonly drawer = computed(() => this.mobile() && this.sidebar());
  readonly request = signal<ReplyRequest | null>(null);
  readonly skipped = signal(false);
  readonly atBottom = signal(true);
  readonly toast = signal('');
  readonly modal = signal<Modal>('keys');
  readonly name = signal('');
  readonly modalError = signal('');
  readonly download = download;
  readonly filtered = computed(() => this.history.chats().filter(chat => matches(chat, this.query())));
  readonly sendable = computed(() => this.history.loaded() && !this.request() &&
    this.draft().trim().length > 0 && this.draft().length <= 4000 && !this.offline());

  constructor() {
    this.updateTheme();
    const onChange = () => {
      this.mobile.set(this.screen.matches);
      this.sidebar.set(!this.mobile());
    };
    this.screen?.addEventListener('change', onChange);
    inject(DestroyRef).onDestroy(() => {
      this.screen?.removeEventListener('change', onChange);
      window.clearTimeout(this.notification);
      this.request()?.abort.abort();
    });
    void this.history.load().then(() => this.scroll());
  }

  updateTheme(): void {
    document.documentElement.classList.toggle('dark', this.dark());
  }

  switchTheme(): void {
    this.dark.update(value => !value);
    this.updateTheme();
    try {
      localStorage.setItem('modelport.theme', this.dark() ? 'dark' : 'light');
    } catch { /* Keep the preference for this view. */ }
  }

  private afterRender(fn: () => void): void {
    afterNextRender(fn, { injector: this.injector });
  }

  toggleSidebar(): void {
    this.sidebar.update(open => !open);
    this.afterRender(() => this.toggle()?.nativeElement.focus());
  }

  open(id: string | null, focus = !this.mobile()): void {
    if (this.request()) return;
    this.query.set('');
    this.draft.set('');
    this.skipped.set(false);
    this.history.select(id);
    if (this.mobile()) this.sidebar.set(false);
    if (focus) this.afterRender(() => this.composer().nativeElement.focus());
    this.scroll();
  }

  private scroll(): void {
    this.afterRender(() => {
      const pane = this.pane()?.nativeElement;
      if (pane) pane.scrollTop = pane.scrollHeight;
      this.atBottom.set(true);
    });
  }

  scrollToEnd(): void {
    this.scroll();
  }

  trackScroll(pane: HTMLElement): void {
    this.atBottom.set(pane.scrollHeight - pane.clientHeight - pane.scrollTop < 64);
  }

  onEnter(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void this.submit();
    }
  }

  async submit(retry = false): Promise<void> {
    if (this.request() || this.offline() || (!retry && !this.sendable())) return;
    const current = this.history.current();
    const chat: Chat = current ?? {
      id: crypto.randomUUID(), title: titleFrom(this.draft()), updated: Date.now(), turns: []
    };
    const user = retry ? chat.turns.at(-1)?.user : this.draft().trim();
    if (!user) return;

    const previous = retry ? chat.turns.slice(0, -1) : chat.turns;
    const messages = context(previous, user);
    this.skipped.set(messages.length < previous.length * 2 + 1);
    const active = new ReplyRequest();
    this.request.set(active);
    if (!retry) this.draft.set('');
    this.query.set('');
    this.history.select(chat.id);
    let reply = '';
    const save = (state: Turn['state'], error?: string) => {
      const turns = [...previous, { user, reply, state, error }];
      void this.history.save({ ...chat, turns, updated: Date.now() });
      if (this.atBottom()) this.scroll();
    };
    this.atBottom.set(true);
    save('pending');
    try {
      const state = await active.run(messages, text => {
        reply += text;
        save('pending');
      });
      save(active.stopped ? 'stopped' : state);
    } catch (error) {
      if (active.stopped) save('stopped');
      else save(reply ? 'interrupted' : 'failed', error instanceof ChatError
        ? error.message : 'Couldn’t connect to ModelPort. Check the local server and retry.');
    } finally {
      this.request.set(null);
      if (!this.mobile() && !this.dialog().nativeElement.open) this.composer().nativeElement.focus();
    }
  }

  async stop(): Promise<void> {
    try {
      await this.request()?.stop();
    } catch {
      this.notify('Reply stopped here. Server cancellation could not be confirmed.');
    }
  }

  async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.notify('Reply copied');
    } catch {
      this.notify('Clipboard access is blocked. Select and copy the reply instead.');
    }
  }

  private notify(message: string): void {
    window.clearTimeout(this.notification);
    this.toast.set(message);
    this.notification = window.setTimeout(() => this.toast.set(''), 2800);
  }

  show(type: Modal): void {
    this.modal.set(type);
    this.modalError.set('');
    this.name.set(this.history.current()?.title ?? '');
    this.afterRender(() => {
      this.dialog().nativeElement.showModal();
      if (type === 'rename') {
        const input = this.renameInput()?.nativeElement;
        input?.focus();
        input?.select();
      }
    });
  }

  async confirm(): Promise<void> {
    const chat = this.history.current();
    try {
      switch (this.modal()) {
        case 'rename':
          if (!chat || !this.name().trim()) return;
          await this.history.save({ ...chat, title: this.name().trim(), updated: Date.now() });
          break;
        case 'delete':
          if (!chat) return;
          await this.history.remove(chat.id);
          this.open(null);
          break;
        case 'clear':
          await this.history.remove();
          this.open(null);
          break;
      }
      this.dialog().nativeElement.close();
    } catch {
      this.modalError.set('Couldn’t update this browser’s history. Check storage permissions and try again.');
    }
  }

  shortcut(event: KeyboardEvent): void {
    if (this.dialog().nativeElement.open || event.defaultPrevented || event.isComposing) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (key === 'k') {
        this.sidebar.set(true);
        this.afterRender(() => this.search()?.nativeElement.focus());
      } else if (key === 'o' && event.shiftKey) this.open(null, true);
      else if (key === 'b') this.toggleSidebar();
      else if (key === '/') this.show('keys');
      else return;
      event.preventDefault();
    } else if (key === 'escape') {
      if (this.drawer()) this.toggleSidebar();
      else if (this.request()) void this.stop();
    }
  }
}
