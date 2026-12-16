import { computed, Injectable, signal } from '@angular/core';
import { bytes } from './conversation';
import { Chat, HistoryStore } from './history';
import { Account, Bootstrap, ChatError, SessionExpired } from './stream';

export class VersionConflict extends ChatError {}
export class MailUnavailable extends ChatError {}
class StorageLimit extends ChatError {}

async function call<T>(path: string, csrf: string, body?: object, owner?: string, token?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (owner) headers['X-ModelPort-Account'] = owner;
  if (token && path === 'auth/request') headers['X-Turnstile-Token'] = token;
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers['X-CSRF-Token'] = csrf;
  }
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
    headers, signal: AbortSignal.timeout(15_000), body: body && JSON.stringify(body),
    keepalive: path === 'account'
  });
  if (response.ok) {
    if (response.status === 204 || response.status === 202) return undefined as T;
    return response.json();
  }
  if (response.status === 429) throw new ChatError('Too many attempts. Please wait and try again.');
  if (path === 'auth/verify' && [400, 401, 403].includes(response.status)) {
    throw new ChatError('Invalid or expired code. Try again or request a new code.');
  }
  if (path === 'auth/request' && [403, 503].includes(response.status)) {
    const error = await response.json().catch(() => null);
    if (error?.code === 'mail_unavailable') {
      throw new MailUnavailable('Email is unavailable. Try again later.');
    }
    if (error?.code === 'verification_failed') {
      throw new ChatError('Browser verification failed. Try sending the code again.');
    }
  }
  if ([401, 403].includes(response.status)) {
    throw new SessionExpired('Your session changed. Please sign in again.');
  }
  if ([404, 409].includes(response.status) && path.startsWith('conversations/')) {
    throw new VersionConflict('This chat changed on another device.');
  }
  if (response.status === 413) {
    const problem = await response.json().catch(() => null);
    throw new StorageLimit(problem?.code === 'library_full'
      ? 'Your account storage is full. Export and delete older chats to free up space.'
      : 'This chat exceeds the 1 MiB limit. Start a new chat.');
  }
  if (response.status === 400) throw new ChatError('Check the information you entered and try again.');
  throw new ChatError('The server couldn’t complete this request. Try again later.');
}

function payload(chat: Chat) {
  return {
    id: chat.id, title: chat.title, archived: !!chat.archived, version: chat.version ?? 0,
    turns: chat.turns.map(({ user, reply, state }) => ({ user, reply, state }))
  };
}

export function fits(chat: Chat): boolean {
  return chat.turns.length <= 500 && bytes(JSON.stringify(payload(chat))) <= 1_048_576;
}

// Guest transcripts stay in the browser, separate from the signed-in account.
@Injectable()
export class Workspace {
  readonly account = signal<Account | null>(null);
  private readonly pendingTheme = signal<Account['theme'] | null>(null);
  readonly theme = computed(() => this.pendingTheme() ?? this.account()?.theme);
  readonly savingTheme = computed(() => this.pendingTheme() !== null);
  readonly authEnabled = signal(false);
  readonly googleEnabled = signal(false);
  readonly turnstileSiteKey = signal<string | null>(null);
  readonly localMail = signal(false);
  readonly loaded = signal(false);
  readonly syncError = signal('');
  readonly unsaved = signal<Chat | null>(null);
  readonly canCopy = signal(false);

  private readonly remote = signal<Chat[]>([]);
  private readonly activeId = signal<string | null>(null);
  private readonly guest = signal<HistoryStore | null>(null);
  private csrf = '';
  private generation = 0;

  readonly chats = computed(() => this.account() ? this.remote() : this.guest()?.chats() ?? []);
  readonly current = computed(() => this.chats().find(chat => chat.id === this.selected()));
  readonly selected = computed(() => this.account() ? this.activeId() : this.guest()?.selected() ?? null);
  readonly unavailable = computed(() => !this.account() && !!this.guest()?.unavailable());
  readonly owner = computed(() => this.account()?.id);

  private requireOwner(): string {
    const owner = this.owner();
    if (!owner) throw new SessionExpired('Please sign in again.');
    return owner;
  }

  reset(): void {
    ++this.generation;
    if (this.owner()) this.select(null);
    this.remote.set([]);
    this.activeId.set(null);
    this.unsaved.set(null);
    this.canCopy.set(false);
    this.syncError.set('');
    this.pendingTheme.set(null);
    this.account.set(null);
    this.guest.set(null);
    this.loaded.set(false);
    this.csrf = '';
  }

  async apply(info: Bootstrap, reload = false): Promise<void> {
    const owner = info.account?.id;
    if (this.owner() !== owner) this.reset();
    this.csrf = info.csrfToken;
    this.authEnabled.set(!!info.authEnabled);
    this.googleEnabled.set(!!info.googleEnabled);
    this.turnstileSiteKey.set(info.turnstileSiteKey ?? null);
    this.localMail.set(!!info.localMail);
    this.account.set(info.account ?? null);
    const generation = this.generation;
    if (!owner) {
      if (!this.guest()) {
        const local = new HistoryStore();
        this.guest.set(local);
        await local.load();
      }
    } else if (reload || !this.loaded()) {
      try {
        const chats = await call<Chat[]>('conversations', this.csrf, undefined, owner);
        if (generation !== this.generation) return;
        this.remote.set(chats);
        this.unsaved.set(null);
        this.syncError.set('');
        if (!this.loaded()) {
          try {
            this.activeId.set(sessionStorage.getItem('modelport.selected.' + owner));
          } catch { /* Selection is optional. No transcript is stored here. */ }
        }
        if (this.selected() && !this.current()) this.select(null);
      } catch (error) {
        if (generation !== this.generation) return;
        if (error instanceof SessionExpired) throw error;
        this.syncError.set('Couldn’t load your account chats. Check your connection and refresh.');
      }
    }
    if (generation === this.generation) this.loaded.set(true);
  }

  select(id: string | null): void {
    const owner = this.owner();
    if (!owner) return this.guest()?.select(id);
    this.activeId.set(id);
    try {
      const key = 'modelport.selected.' + owner;
      if (id) sessionStorage.setItem(key, id);
      else sessionStorage.removeItem(key);
    } catch { /* Keep this selection in memory. */ }
  }

  requestCode(email: string, token?: string) {
    if (this.turnstileSiteKey() && !token) throw new ChatError('Please complete browser verification.');
    return call<void>('auth/request', this.csrf, { email }, undefined, token);
  }
  verify(email: string, code: string) { return call<Bootstrap>('auth/verify', this.csrf, { email, code }); }
  async google(): Promise<string> {
    const result = await call<{ url: string }>('auth/google', this.csrf, {});
    const invalid = new ChatError('We couldn’t start Google sign-in safely. Please try again.');
    let destination: URL;
    try {
      destination = new URL(result.url);
    } catch { throw invalid; }
    if (destination.origin !== 'https://accounts.google.com' ||
        destination.pathname !== '/o/oauth2/v2/auth' ||
        destination.username || destination.password || destination.hash) throw invalid;
    return destination.href;
  }
  logout() { return call<Bootstrap>('auth/logout', this.csrf, {}, this.requireOwner()); }

  async setTheme(theme: Account['theme']): Promise<void> {
    const account = this.account();
    if (!account || theme === this.theme()) return;
    const saving = this.savingTheme();
    this.pendingTheme.set(theme);
    if (saving) return;

    // Send one request at a time. While it runs, preview only the latest choice.
    const generation = this.generation;
    try {
      while (this.pendingTheme()) {
        const choice = this.pendingTheme();
        try {
          const result = await call<Bootstrap>('account', this.csrf,
            { displayName: account.displayName, theme: choice }, account.id);
          if (generation !== this.generation) return;
          if (result.account?.id !== account.id) throw new SessionExpired('Your session changed.');
          this.account.set(result.account);
        } catch (error) {
          if (generation !== this.generation) return;
          if (error instanceof SessionExpired || this.pendingTheme() === choice) throw error;
        }
        if (this.pendingTheme() === choice) return;
      }
    } finally {
      if (generation === this.generation) this.pendingTheme.set(null);
    }
  }

  private show(chat: Chat): void {
    this.remote.update(chats => [chat, ...chats.filter(c => c.id !== chat.id)]);
  }

  private async upload(chat: Chat, owner: string): Promise<void> {
    if (!fits(chat)) throw new StorageLimit('This chat exceeds the 500-turn or 1 MiB limit.');
    const generation = this.generation;
    const stored = await call<Chat>('conversations/save', this.csrf, payload(chat), owner);
    if (generation !== this.generation || this.owner() !== owner) return;
    // Keep an actionable error in the current view. It is never uploaded.
    const last = chat.turns.at(-1);
    if (last?.error && stored.turns.length) stored.turns[stored.turns.length - 1].error = last.error;
    this.show(stored);
  }

  async save(chat: Chat): Promise<void> {
    const owner = this.owner();
    if (!owner) return this.guest()?.save(chat);
    this.show(chat);
    if (chat.turns.some(turn => turn.state === 'pending')) return;
    try {
      await this.upload(chat, owner);
    } catch (error) {
      if (error instanceof SessionExpired) throw error;
      if (this.owner() !== owner) return;
      this.unsaved.set(chat);
      this.canCopy.set(!(error instanceof StorageLimit));
      if (error instanceof StorageLimit) {
        this.syncError.set(error.message + ' Export this unsaved version before reloading.');
        return;
      }
      this.syncError.set(error instanceof VersionConflict
        ? 'Another device changed this chat. Save your version as a copy or reload the server version.'
        : 'Changes are only in memory. Save a copy or export before reloading.');
    }
  }

  async saveCopy(): Promise<void> {
    const chat = this.unsaved();
    if (!chat) return;
    const title = Array.from(chat.title).slice(0, 153).join('') + ' (copy)';
    const copy = { ...chat, id: crypto.randomUUID(), version: 0, title };
    const owner = this.requireOwner();
    await this.upload(copy, owner);
    if (this.owner() !== owner) return;
    this.select(copy.id);
    this.unsaved.set(null);
  }

  async remove(id?: string): Promise<void> {
    const owner = this.owner();
    if (!owner) return this.guest()?.remove(id);
    if (id) {
      const chat = this.chats().find(c => c.id === id);
      if (!chat) return;
      await call('conversations/delete', this.csrf, { id, version: chat.version }, owner);
    } else {
      await call('conversations/clear', this.csrf, {}, owner);
    }
    if (owner !== this.owner()) return;
    this.remote.update(chats => id ? chats.filter(chat => chat.id !== id) : []);
    if (!id || this.selected() === id) this.select(null);
  }
}
