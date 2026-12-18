import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { context, serialize } from './conversation';
import { Chat, HistoryStore, matches, titleFrom, Turn } from './history';
import { demo, gemma } from './providers.fixture';

const sample: Chat = {
  id: 'chat-1', title: 'Example', updated: 1,
  turns: [{ user: 'Question', reply: 'Answer', state: 'complete' }]
};

describe('browser history', () => {
  beforeEach(() => {
    // Angular can reuse a test worker across specs. Keep each database private to one test.
    vi.stubGlobal('indexedDB', new IDBFactory());
    sessionStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('titles the chat from the first message and searches title or text', () => {
    expect(titleFrom('  greeting  \n 🐱 ')).toBe('greeting 🐱');
    expect(titleFrom('a'.repeat(71) + '🐱a')).toBe('a'.repeat(71) + '🐱');
    expect(matches(sample, 'EXAMPLE')).toBe(true);
    expect(matches(sample, ' quest ')).toBe(true);
    expect(matches(sample, 'swEr')).toBe(true);
    expect(matches(sample, 'not found')).toBe(false);
  });

  it('round-trips partial text as interrupted, renames, deletes and clears in IndexedDB', async () => {
    const writer = new HistoryStore();
    await writer.save(sample);
    await writer.save({ ...sample, id: 'chat-2', updated: 2,
      turns: [{ ...sample.turns[0], state: 'pending' }] });
    writer.select('chat-2');

    const reader = new HistoryStore();
    await reader.load();
    expect(reader.current()?.turns[0]).toEqual({ ...sample.turns[0], state: 'interrupted' });
    expect(reader.chats().map(c => c.id)).toEqual(['chat-2', 'chat-1']);
    await reader.save({ ...sample, title: 'Renamed' });
    await reader.remove('chat-2');
    await writer.load();
    expect(writer.chats()).toEqual([{ ...sample, title: 'Renamed' }]);
    expect(writer.current()).toBeUndefined();
    await writer.remove();
    await reader.load();
    expect(reader.chats()).toEqual([]);
  });

  it('fails safely to memory when IndexedDB is blocked', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const store = new HistoryStore();
    await store.load();
    await store.save(sample);
    expect(store.unavailable()).toBe(true);
    expect(store.chats()).toEqual([sample]);
    expect(store.loaded()).toBe(true);
  });
});

describe('context and export', () => {
  it('omits unfinished turns and enforces turn, text and encoded size limits', () => {
    const turn = sample.turns[0];
    const turns: Turn[] = [turn, { ...turn, state: 'stopped' }];
    expect(context(turns, 'next', demo)).toEqual([
      { role: 'user', content: 'Question' }, { role: 'assistant', content: 'Answer' },
      { role: 'user', content: 'next' }
    ]);
    expect(context(Array(20).fill(turn), 'last', demo)).toHaveLength(31);
    const long = Array(12).fill({ ...turn, user: 'x'.repeat(4000) });
    expect(context(long, 'next', demo)).toHaveLength(7);
    const encoded = Array(10).fill({ ...turn, user: '\u0001'.repeat(3900) });
    expect(context(encoded, 'next', demo)).toHaveLength(5);
  });

  it('applies the local UTF-8 limit to all content and skips oversized historical replies', () => {
    const turn: Turn = { user: 'x', reply: '🐱'.repeat(1749), state: 'length' };
    expect(context([turn], 'abc', gemma)).toHaveLength(3);
    expect(context([turn], 'abcd', gemma)).toHaveLength(1);
    const oversized = { ...turn, reply: 'a'.repeat(4001) };
    expect(context([sample.turns[0], oversized], 'next', gemma)).toHaveLength(3);
    expect(context([sample.turns[0]], 'next', gemma)[1].content).toBe('Answer');
  });

  it('exports only the title, turns and states, treating markup as literal text', () => {
    const chat = { ...sample, title: '<img>', turns: [{ ...sample.turns[0], user: '<i>x</i>\n# title', error: 'internal' }] };
    expect(JSON.parse(serialize(chat, 'json'))).toEqual({
      title: '<img>', turns: [{ user: '<i>x</i>\n# title', reply: 'Answer', state: 'complete' }]
    });
    const md = serialize(chat, 'md');
    expect(md).toContain('## Chatport');
    expect(md).toContain('    <i>x</i>\n    # title');
    expect(md).not.toContain('<img>');
    expect(md).not.toContain('internal');
  });
});
