import type { Chat, Turn } from './history';

export interface Message {
  role: 'user' | 'assistant';
  content: string;
}

export function context(previous: Turn[], user: string): Message[] {
  const messages: Message[] = [{ role: 'user', content: user }];
  let length = user.length;
  const encoder = new TextEncoder();
  for (let index = previous.length - 1; index >= 0; index--) {
    const turn = previous[index];
    if (turn.state !== 'complete') continue;
    length += turn.user.length + turn.reply.length;
    if (length > 16_000 || messages.length === 31) break;
    messages.unshift({ role: 'user', content: turn.user }, { role: 'assistant', content: turn.reply });
    if (encoder.encode(JSON.stringify({ model: 'demo', messages })).length > 65_536) {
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
