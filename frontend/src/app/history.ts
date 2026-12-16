import { Injectable, computed, signal } from '@angular/core';
import { DBSchema, openDB } from 'idb';

export interface Turn {
  user: string;
  reply: string;
  state: 'pending' | 'complete' | 'length' | 'interrupted' | 'stopped' | 'failed';
  error?: string;
}

export interface Chat {
  id: string;
  title: string;
  updated: number;
  archived?: boolean;
  version?: number;
  turns: Turn[];
}

interface ChatDatabase extends DBSchema {
  chats: { key: string; value: Chat };
}

export function titleFrom(text: string): string {
  return Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, 72).join('');
}

export function matches(chat: Chat, term: string): boolean {
  const includes = (s: string) => s.toLowerCase().includes(term.toLowerCase().trim());
  return includes(chat.title) || chat.turns.some(turn => includes(turn.user) || includes(turn.reply));
}

const selectedKey = 'modelport.selected';

@Injectable({ providedIn: 'root' })
export class HistoryStore {
  readonly chats = signal<Chat[]>([]);
  readonly selected = signal<string | null>(null);
  readonly current = computed(() => this.chats().find(chat => chat.id === this.selected()));
  readonly loaded = signal(false);
  readonly unavailable = signal(false);
  private readonly db = Promise.resolve().then(() => openDB<ChatDatabase>('modelport', 1, {
    upgrade(db) { db.createObjectStore('chats', { keyPath: 'id' }); }
  })).catch(() => {
    this.unavailable.set(true);
    return null;
  });

  async load(): Promise<void> {
    try {
      const db = await this.db;
      if (!db) return;
      const chats = await db.getAll('chats');
      this.chats.set(chats.sort((a, b) => b.updated - a.updated));
      try {
        this.selected.set(sessionStorage.getItem(selectedKey));
      } catch { /* A blocked tab preference does not affect IndexedDB. */ }
    } catch {
      this.unavailable.set(true);
    } finally {
      this.loaded.set(true);
    }
  }

  async copies(): Promise<Chat[]> {
    const db = await this.db;
    if (!db) throw new Error('Storage unavailable');
    return db.getAll('chats');
  }

  select(id: string | null): void {
    this.selected.set(id);
    try {
      if (id) sessionStorage.setItem(selectedKey, id);
      else sessionStorage.removeItem(selectedKey);
    } catch { /* History remains accessible from the sidebar. */ }
  }

  async save(chat: Chat): Promise<void> {
    this.chats.update(chats => [chat, ...chats.filter(c => c.id !== chat.id)]);
    // Persist each delta as interrupted until the server confirms completion.
    const turns = chat.turns.map(turn => turn.state === 'pending'
      ? { ...turn, state: 'interrupted' as const } : turn);
    try {
      const db = await this.db;
      await db?.put('chats', { ...chat, turns });
    } catch {
      this.unavailable.set(true);
    }
  }

  async remove(id?: string): Promise<void> {
    const db = await this.db;
    if (id) {
      await db?.delete('chats', id);
      this.chats.update(chats => chats.filter(chat => chat.id !== id));
    } else {
      await db?.clear('chats');
      this.chats.set([]);
    }
    if (!id || this.selected() === id) this.select(null);
  }
}
