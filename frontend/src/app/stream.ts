import type { Message } from './conversation';

export class ChatError extends Error {}

function interrupted(): never {
  throw new ChatError('The reply was interrupted. Retry when you’re ready.');
}

export async function readReply(
  stream: ReadableStream<Uint8Array>,
  requestId: string,
  onText: (text: string) => void,
): Promise<'complete' | 'stopped'> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let skipLF = false;
  let event = '';
  let data: string[] = [];
  let started = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) interrupted();
      const chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      // A trailing CR can be a complete separator or half of a split CRLF.
      buffer += skipLF && chunk.startsWith('\n') ? chunk.slice(1) : chunk;
      skipLF = chunk.endsWith('\r');
      let lineBreak;
      while ((lineBreak = /\r\n|[\r\n]/.exec(buffer))) {
        const line = buffer.slice(0, lineBreak.index);
        buffer = buffer.slice(lineBreak.index + lineBreak[0].length);
        if (line) {
          const [field, ...parts] = line.split(':');
          const value = parts.join(':').replace(/^ /, '');
          if (field === 'event') event = value;
          if (field === 'data') data.push(value);
          continue;
        }
        if (!data.length) {
          event = '';
          continue;
        }
        const payload = JSON.parse(data.join('\n'));
        if (!started) {
          if (event !== 'start' || payload.requestId !== requestId || payload.model !== 'demo') interrupted();
          started = true;
        } else if (event === 'delta' && typeof payload.text === 'string') {
          onText(payload.text);
        } else if (event === 'done' && payload.reason === 'stop') {
          return 'complete';
        } else if (event === 'done' && payload.reason === 'canceled') {
          return 'stopped';
        } else {
          interrupted();
        }
        event = '';
        data = [];
      }
    }
  } catch {
    interrupted();
  } finally {
    void reader.cancel().catch(() => {});
  }
}

interface Bootstrap {
  model: string;
  available: boolean;
  sessionActive: boolean;
  csrfToken: string;
}

async function checked(path: string, options: RequestInit): Promise<Response> {
  const result = await fetch('/api/' + path, { credentials: 'same-origin', cache: 'no-store', ...options });
  if (result.ok) return result;
  if (result.status === 401 || result.status === 403) {
    throw new ChatError('Your guest session expired. Retry to start a new one.');
  }
  if (result.status === 409) throw new ChatError('This request was already sent.');
  if (result.status === 413) throw new ChatError('This message is too long. Try a shorter one.');
  if (result.status === 400) throw new ChatError('The message was rejected. Check the text and try again.');
  throw new ChatError('ModelPort is unavailable. Check the local server and retry.');
}

export class ReplyRequest {
  readonly id = crypto.randomUUID();
  readonly abort = new AbortController();
  private csrf?: string;
  stopped = false;

  async run(messages: Message[], onText: (text: string) => void) {
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(30_000)]);
    const bootstrap = await checked('bootstrap', { signal });
    let info: Bootstrap = await bootstrap.json();
    if (!info.available || info.model !== 'demo') throw new ChatError('The demo is unavailable. Try again later.');
    if (!info.sessionActive) {
      const guest = await checked('sessions/guest', {
        signal, method: 'POST', headers: { 'X-CSRF-Token': info.csrfToken }
      });
      info = await guest.json();
    }
    signal.throwIfAborted();
    this.csrf = info.csrfToken;
    const response = await checked('chat/stream', {
      signal,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': this.id,
        'X-CSRF-Token': this.csrf,
      },
      body: JSON.stringify({ model: 'demo', messages })
    });
    if (!response.body) interrupted();
    return readReply(response.body, this.id, text => {
      if (!this.stopped) onText(text);
    });
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    try {
      if (this.csrf) {
        await checked('chat/' + this.id + '/cancel', {
          method: 'POST', headers: { 'X-CSRF-Token': this.csrf }, signal: AbortSignal.timeout(3000)
        });
      }
    } finally {
      this.abort.abort();
    }
  }
}
