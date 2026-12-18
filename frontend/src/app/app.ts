import {
  afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, signal, viewChild
} from '@angular/core';
import { CdkTrapFocus } from '@angular/cdk/a11y';
import { darkMode } from './theme';
import { AccountDialog } from './account-dialog';
import { ModelDialog } from './model-dialog';
import { Models, providerIds, providers } from './models';
import { fits, VersionConflict, Workspace } from './account';
import { CdkMenu, CdkMenuItem, CdkMenuTrigger } from '@angular/cdk/menu';
import {
  LucideArchive, LucideArrowDown, LucideArrowUp, LucideBraces, LucideCopy, LucideEllipsis,
  LucideSettings, LucideUserRound, LucideChevronDown, LucideBrain, LucideKeyRound,
  LucideFileText, LucideKeyboard, LucideLayers, LucideMessageSquare,
  LucideMoon, LucidePanelLeft, LucidePencil, LucideSquarePen,
  LucideRotateCcw, LucideSearch, LucideSquare, LucideSun, LucideTrash, LucideX
} from '@lucide/angular';
import { bytes, context, download, Provider } from './conversation';
import { Chat, matches, titleFrom, Turn } from './history';
import { Bootstrap, bootstrap, ChatError, ReplyRequest, SessionExpired, Unavailable } from './stream';
import { verifyBrowser } from './turnstile';

type Modal = 'rename' | 'delete' | 'clear' | 'keys';

@Component({
  selector: 'mp-root',
  templateUrl: './app.html',
  providers: [Workspace, Models],
  imports: [
    AccountDialog, ModelDialog, LucideArchive, LucideSettings, LucideUserRound,
    LucideChevronDown, LucideBrain, LucideKeyRound,
    CdkMenu, CdkMenuItem, CdkMenuTrigger, CdkTrapFocus, LucideLayers,
    LucideArrowDown, LucideArrowUp, LucideBraces, LucideCopy, LucideEllipsis,
    LucideFileText, LucideKeyboard, LucideMessageSquare,
    LucideMoon, LucidePanelLeft, LucidePencil, LucideSquarePen,
    LucideRotateCcw, LucideSearch, LucideSquare, LucideSun, LucideTrash, LucideX
  ],
  host: {
    '(window:online)': 'offline.set(false)',
    '(window:offline)': 'offline.set(true)',
    '(window:keydown)': 'shortcut($event)',
    '(window:focus)': 'refocus()',
    '(window:pagehide)': 'leave()',
  }
})
export class App {
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly challenge = viewChild.required<ElementRef<HTMLElement>>('challenge');
  private readonly pane = viewChild<ElementRef<HTMLElement>>('pane');
  private readonly composer = viewChild.required<ElementRef<HTMLTextAreaElement>>('composer');
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  readonly accountDialog = viewChild.required(AccountDialog);
  readonly models = inject(Models);
  readonly modelDialog = viewChild.required(ModelDialog);
  readonly providers = providers;
  readonly providerIds = providerIds;
  readonly routeName = computed(() => {
    const model = this.models.selected();
    return model && this.models.live() ? model.name : this.provider()?.model === 'gemma3:12b' ? 'Gemma 3 12B' : 'Demo';
  });
  private resumeRetry = false;
  private readonly renameInput = viewChild<ElementRef<HTMLInputElement>>('renameInput');
  private readonly toggle = viewChild<ElementRef<HTMLButtonElement>>('toggle');
  private readonly screen = globalThis.matchMedia?.('(max-width: 760px)');
  private readonly appearance = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  private readonly sessionChanges = window.BroadcastChannel ? new BroadcastChannel('modelport-session') : null;
  private notification?: number;
  private refreshId = 0;

  readonly history = inject(Workspace);
  readonly archived = signal(false);
  readonly updating = signal(false);
  readonly busy = computed(() => !!this.request() || this.checking() || this.updating());
  readonly query = signal('');
  readonly draft = signal('');
  private readonly guestDark = signal(darkMode());
  private readonly systemDark = signal(!!this.appearance?.matches);
  readonly dark = computed(() => {
    const theme = this.history.theme();
    if (!theme) return this.guestDark();
    return theme === 'system' ? this.systemDark() : theme === 'dark';
  });
  readonly offline = signal(!navigator.onLine);
  readonly mobile = signal(this.screen?.matches ?? false);
  readonly sidebar = signal(!this.mobile());
  readonly drawer = computed(() => this.mobile() && this.sidebar());
  readonly request = signal<ReplyRequest | null>(null);
  readonly verifying = signal(false);
  readonly provider = signal<Provider | null>(null);
  readonly checking = signal(false);
  readonly charLimit = computed(() => this.provider()?.limits.maxMessageChars ?? 4000);
  readonly byteLimit = computed(() => this.provider()?.limits.maxInputBytes ?? 65_536);
  readonly tooManyBytes = computed(() => bytes(this.draft().trim()) > this.byteLimit());
  readonly tooLong = computed(() => this.draft().length > this.charLimit() || this.tooManyBytes());
  readonly skipped = signal(false);
  readonly atBottom = signal(true);
  readonly toast = signal('');
  readonly modal = signal<Modal>('keys');
  readonly name = signal('');
  readonly modalError = signal('');
  readonly download = download;
  readonly filtered = computed(() => this.history.chats().filter(chat =>
    !!chat.archived === this.archived() && matches(chat, this.query())));
  readonly sendable = computed(() => this.history.loaded() && !this.busy() && !this.history.syncError() &&
    this.draft().trim().length > 0 && !this.tooLong() && !this.offline());

  constructor() {
    effect(() => { document.documentElement.classList.toggle('dark', this.dark()); });
    const onChange = () => {
      this.mobile.set(this.screen.matches);
      this.sidebar.set(!this.mobile());
    };
    this.screen?.addEventListener('change', onChange);
    const useSystemTheme = () => this.systemDark.set(!!this.appearance?.matches);
    this.appearance?.addEventListener('change', useSystemTheme);
    if (this.sessionChanges) this.sessionChanges.onmessage = () => this.expire();
    this.destroyRef.onDestroy(() => {
      this.models.reset();
      this.sessionChanges?.close();
      this.appearance?.removeEventListener('change', useSystemTheme);
      this.screen?.removeEventListener('change', onChange);
      window.clearTimeout(this.notification);
      this.request()?.abort.abort();
    });
    void this.refresh().then(() => {
      if (this.destroyRef.destroyed) return;
      const url = new URL(location.href);
      const result = url.searchParams.get('signin');
      if (result !== 'failed' && result !== 'cancelled') return;
      url.searchParams.delete('signin');
      window.history.replaceState(window.history.state, '', url);
      this.accountDialog().open(result === 'cancelled'
        ? 'Google sign-in was canceled.'
        : 'We couldn’t sign you in with Google. Try again.');
    });
  }

  private clearView(): void {
    this.models.reset();
    this.modelDialog().close();
    this.draft.set('');
    this.query.set('');
    this.name.set('');
    this.skipped.set(false);
    this.archived.set(false);
    if (this.dialog().nativeElement.open) this.dialog().nativeElement.close();
    this.accountDialog().close();
  }

  private async apply(info: Bootstrap, reload = false): Promise<void> {
    const changed = info.account?.id !== this.history.owner();
    const initial = !this.history.loaded();
    if (changed) this.clearView();
    this.models.update(info.model === 'demo' ? info.catalog : []);
    const { model, available, limits } = info;
    this.provider.set({ model, available, limits });
    await this.history.apply(info, reload);
    if (changed || initial) {
      this.archived.set(!!this.history.current()?.archived);
      this.scroll();
    }
  }

  async sessionChanged(info: Bootstrap): Promise<void> {
    this.models.reset();
    this.refreshId++;
    this.checking.set(false);
    this.updating.set(true);
    const changed = info.account?.id !== this.history.owner();
    if (changed) this.sessionChanges?.postMessage('changed');
    try {
      await this.apply(info, changed);
      if (changed) this.notify(info.account ? 'Signed in' : 'Signed out');
    } catch (error) {
      this.handleError(error);
    } finally {
      this.updating.set(false);
    }
  }

  expire(): void {
    this.refreshId++;
    this.checking.set(false);
    this.request()?.abort.abort();
    this.request.set(null);
    this.clearView();
    this.history.reset();
    this.notify('Your session changed. Checking your sign-in…');
    void this.refresh();
  }

  leave(): void {
    this.models.reset();
    this.modelDialog().close();
    this.request()?.abort.abort();
  }

  refocus(): void {
    if ((this.history.authEnabled() || this.history.googleEnabled() || this.history.account())
      && !this.accountDialog().busy() && !this.history.savingTheme() && !this.busy()) {
      void this.refresh(false);
    }
  }

  async refresh(manual = true): Promise<void> {
    if (this.request() || this.checking()) return;
    const id = ++this.refreshId;
    this.checking.set(true);
    try {
      const info = await bootstrap();
      if (id !== this.refreshId || this.destroyRef.destroyed) return;
      const reload = manual || (!this.history.unsaved() && !this.dialog().nativeElement.open);
      await this.apply(info, reload);
    } catch (error) {
      if (id !== this.refreshId || this.destroyRef.destroyed) return;
      if (error instanceof SessionExpired) {
        this.clearView();
        this.history.reset();
      }
      this.provider.set(null);
    } finally {
      if (id === this.refreshId) this.checking.set(false);
    }
  }

  async switchTheme(): Promise<void> {
    if (this.history.account()) {
      try {
        await this.history.setTheme(this.dark() ? 'light' : 'dark');
      } catch (error) {
        this.handleError(error);
      }
      return;
    }
    this.guestDark.update(value => !value);
    try {
      localStorage.setItem('modelport.theme', this.dark() ? 'dark' : 'light');
    } catch { /* Keep the preference for this view. */ }
  }

  private afterRender(fn: () => void): void {
    if (!this.destroyRef.destroyed) afterNextRender(fn, { injector: this.injector });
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
    if (!id) this.archived.set(false);
    this.history.select(id);
    const chat = this.history.current();
    const previous = chat && this.models.previous(chat);
    if (previous) this.models.select(previous);
    if (this.mobile()) this.sidebar.set(false);
    if (focus) this.afterRender(() => this.composer().nativeElement.focus());
    this.scroll();
  }

  destinationChanged(): void {
    if (!this.history.current() || this.history.unsaved()) return;
    this.history.select(null);
    this.skipped.set(false);
    this.archived.set(false);
    this.query.set('');
    this.notify('Started a new chat');
  }

  enterText(input: HTMLTextAreaElement | HTMLInputElement, rename = false): void {
    if (this.models.containsKey(input.value)) {
      input.value = rename ? this.name() : this.draft();
      this.notify('Use Add key for API keys. Keep them out of chat history.');
      return;
    }
    if (rename) this.name.set(input.value);
    else this.draft.set(input.value);
  }

  resume(live: boolean): void {
    if (!live) this.models.select(null);
    void this.submit(this.resumeRetry, true);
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

  async submit(retry = false, confirmed = false): Promise<void> {
    if (this.busy() || this.history.syncError() || this.offline() || (!retry && !this.sendable())) return;
    const owner = this.history.owner();
    const current = this.history.current();
    const chat: Chat = current ?? {
      id: crypto.randomUUID(), title: titleFrom(this.draft()), updated: Date.now(), turns: []
    };
    const user = retry ? chat.turns.at(-1)?.user : this.draft().trim();
    if (!user) return;

    if (this.models.containsKey(user)) {
      this.notify('Remove the API key from this message before sending.');
      return;
    }
    const previous = retry ? chat.turns.slice(0, -1) : chat.turns;
    if (this.models.containsKey(chat.title) || previous.some(turn =>
      this.models.containsKey(turn.user) || this.models.containsKey(turn.reply))) {
      this.notify('This chat may contain a key. Start a new chat instead.');
      return;
    }
    const remote = this.models.request();
    if (remote && current && !confirmed && this.models.previous(current)?.id !== remote.model) {
      this.resumeRetry = retry;
      this.modelDialog().askToResume();
      return;
    }
    if (owner && !fits({ ...chat, turns: [...previous, { user, reply: '', state: 'complete' }] })) {
      this.notify('Chat limit reached. Start a new chat to continue.');
      return;
    }
    this.toast.set('');
    this.skipped.set(false);
    const active = new ReplyRequest();
    this.request.set(active);
    if (!retry) this.draft.set('');
    this.query.set('');
    this.history.select(chat.id);
    let reply = '';
    const save = (state: Turn['state'], error?: string) => {
      const turns = [...previous, { user, reply, state, error }];
      if (this.request() !== active || owner !== this.history.owner()) return;
      const saved = this.history.save({ ...chat, turns, updated: Date.now() });
      if (this.atBottom()) this.scroll();
      return saved;
    };
    this.atBottom.set(true);
    save('pending');
    try {
      const info = await bootstrap(active.signal);
      active.signal.throwIfAborted();
      if (info.account?.id !== owner) {
        await this.apply(info, true);
        this.notify('Your sign-in changed. The message was not sent.');
        return;
      }
      await this.apply(info);
      active.signal.throwIfAborted();
      if (!info.available) throw new Unavailable('Chat is unavailable. Please try again later.');
      if (user.length > info.limits.maxMessageChars || bytes(user) > info.limits.maxInputBytes) {
        throw new ChatError('This message exceeds the input limit. Send a shorter message.');
      }
      const messages = context(previous, user, info, remote?.model, remote?.reasoning);
      this.skipped.set(messages.length < previous.length * 2 + 1);
      const state = await active.run(messages, text => {
        reply += text;
        save('pending');
      }, info, async siteKey => {
        this.verifying.set(true);
        try {
          return await verifyBrowser(this.challenge().nativeElement, siteKey, active.signal, 'guest');
        } finally {
          this.verifying.set(false);
        }
      }, remote);
      await save(active.stopped ? 'stopped' : state);
    } catch (error) {
      if (this.request() !== active) return;
      if (error instanceof SessionExpired) {
        this.models.reset();
        if (owner) return this.expire();
      }
      if (!active.stopped && (error instanceof Unavailable || !(error instanceof ChatError))) {
        this.provider.update(value => value && { ...value, available: false });
      }
      try {
        if (active.stopped) await save('stopped');
        else await save(reply ? 'interrupted' : 'failed', error instanceof ChatError
          ? error.message : 'Couldn’t connect to ModelPort. Check your connection and retry.');
      } catch (failure) {
        this.handleError(failure);
      }
    } finally {
      if (this.request() === active) {
        const saved = this.history.current();
        if (remote && saved && saved.id === chat.id && !this.history.unsaved()) this.models.remember(saved);
        this.request.set(null);
      }
      if (!this.destroyRef.destroyed && !this.mobile() && !this.dialog().nativeElement.open) {
        this.composer().nativeElement.focus();
      }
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

  notify(message: string): void {
    window.clearTimeout(this.notification);
    this.toast.set(message);
    this.notification = window.setTimeout(() => this.toast.set(''), 2800);
  }

  private handleError(error: unknown): void {
    if (error instanceof SessionExpired) return this.expire();
    this.notify(error instanceof ChatError ? error.message : 'Couldn’t update your account. Please try again.');
  }

  async saveCopy(): Promise<void> {
    this.updating.set(true);
    try {
      await this.history.saveCopy();
      await this.refresh();
    } catch (error) {
      this.handleError(error);
    } finally {
      this.updating.set(false);
    }
  }

  async archive(chat: Chat): Promise<void> {
    this.updating.set(true);
    try {
      await this.history.save({ ...chat, archived: !chat.archived, updated: Date.now() });
      if (!this.history.syncError()) {
        this.open(null);
        this.notify(chat.archived ? 'Chat restored' : 'Chat archived');
      }
    } catch (error) {
      this.handleError(error);
    } finally {
      this.updating.set(false);
    }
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
    this.updating.set(true);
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
    } catch (error) {
      if (error instanceof SessionExpired) return this.expire();
      if (error instanceof VersionConflict) {
        this.dialog().nativeElement.close();
        this.history.syncError.set('This chat changed elsewhere. Refresh your account chats before deleting.');
        return;
      }
      this.modalError.set('Couldn’t update chat history. Please try again.');
    } finally {
      this.updating.set(false);
    }
  }

  shortcut(event: KeyboardEvent): void {
    if (this.dialog().nativeElement.open || this.accountDialog().isOpen() || this.modelDialog().isOpen() ||
        event.defaultPrevented || event.isComposing) return;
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
