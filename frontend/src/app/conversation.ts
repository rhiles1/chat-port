import type { Chat, Turn } from './history';

export interface Message {
  role: 'user' | 'assistant';
  content: string;
}

export interface Provider {
  model: 'demo' | 'gemma3:12b';
  available: boolean;
  limits: {
    maxMessages: number;
    maxMessageChars: number;
    maxContextChars: number;
    contextTokens: number;
    maxOutputTokens: number;
    maxInputBytes: number;
  };
}

const encoder = new TextEncoder();
export const bytes = (text: string) => encoder.encode(text).length;

export function context(previous: Turn[], user: string, provider: Provider,
                        model: string = provider.model, reasoning?: string): Message[] {
  const { limits } = provider;
  const messages: Message[] = [{ role: 'user', content: user }];
  let length = user.length;
  let inputBytes = bytes(user);
  for (let index = previous.length - 1; index >= 0; index--) {
    const turn = previous[index];
    if (turn.state !== 'complete' && turn.state !== 'length') continue;
    if (!turn.reply.trim() || turn.reply.length > limits.maxMessageChars ||
        turn.user.length > limits.maxMessageChars) continue;
    length += turn.user.length + turn.reply.length;
    inputBytes += bytes(turn.user) + bytes(turn.reply);
    if (length > limits.maxContextChars || messages.length + 2 > limits.maxMessages ||
        inputBytes > limits.maxInputBytes) break;
    messages.unshift({ role: 'user', content: turn.user }, { role: 'assistant', content: turn.reply });
    if (bytes(JSON.stringify({ model, messages, reasoning })) > 65_536) {
      messages.splice(0, 2);
      break;
    }
  }
  return messages;
}

export type Format = 'md' | 'json';

export function serialize(chat: Chat, format: Format): string {
  if (format === 'json') {
    const turns = chat.turns.map(({ user, reply, state }) => ({ user, reply, state }));
    return JSON.stringify({ title: chat.title, turns }, null, 2);
  }

  // Treat message text as literal in Markdown renderers, including HTML and links.
  const block = (text: string) => text.split(/\r\n?|\n/).map(line => '    ' + line).join('\n');
  const title = chat.title.replace(/[^\p{L}\p{N} ]/gu, character => '&#' + character.codePointAt(0) + ';');
  const turns = chat.turns.map(({ user, reply, state }) => [
    '## You', block(user), '## ModelPort' + (state === 'complete' ? '' : ' (' + state + ')'), block(reply)
  ].join('\n\n'));
  return ['# ' + title, ...turns].join('\n\n') + '\n';
}

export function download(chat: Chat, format: Format): void {
  const type = format === 'md' ? 'text/markdown' : 'application/json';
  const url = URL.createObjectURL(new Blob([serialize(chat, format)], { type: type + ';charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'modelport-' + chat.id + '.' + format;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
