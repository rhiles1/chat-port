import type { Message, Provider } from './conversation';

export class ChatError extends Error {}
export class Unavailable extends ChatError {}
export class SessionExpired extends ChatError {}

export interface Account {
  id: string;
  email: string;
  displayName: string;
  theme: 'light' | 'dark' | 'system';
}

// Used for display only. Bootstrap determines which provider handles a request.
export function isHosted(hostname = location.hostname): boolean {
  return !['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

function interrupted(): never {
  throw new ChatError('The reply was interrupted. Retry when you’re ready.');
}

export async function readReply(
  stream: ReadableStream<Uint8Array>,
  requestId: string,
  onText: (text: string) => void,
  model: Provider['model'],
): Promise<'complete' | 'length' | 'stopped'> {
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
          if (event !== 'start' || payload.requestId !== requestId || payload.model !== model) interrupted();
          started = true;
        } else if (event === 'delta' && typeof payload.text === 'string') {
          onText(payload.text);
        } else if (event === 'done' && payload.reason === 'stop') {
          return 'complete';
        } else if (event === 'done' && payload.reason === 'length') {
          return 'length';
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

export interface Bootstrap extends Provider {
  sessionActive: boolean;
  csrfToken: string;
  authEnabled?: boolean;
  accessEmail?: string | null;
  account?: Account | null;
  localMail?: boolean;
  turnstileSiteKey?: string | null;
}

async function checked(path: string, options: RequestInit): Promise<Response> {
  const result = await fetch('/api/' + path, { credentials: 'same-origin', cache: 'no-store', ...options });
  if (result.ok) return result;
  if (result.status === 403 && path === 'sessions/guest') {
    const problem = await result.json().catch(() => null);
    if (problem?.code === 'verification_failed') {
      throw new ChatError('Browser verification failed. Retry to start a new check.');
    }
  }
  if (result.status === 401 || result.status === 403) {
    throw new SessionExpired('Your session expired. Check your sign-in and try again.');
  }
  if (result.status === 409) throw new ChatError('This request was already sent.');
  if (result.status === 413) throw new ChatError('This message is too long. Try a shorter one.');
  if (result.status === 400) throw new ChatError('The message was rejected. Check the text and try again.');
  if (result.status === 429) throw new ChatError('Too many requests. Wait a moment and retry.');
  throw new Unavailable('ModelPort is unavailable. Please try again later.');
}

export async function bootstrap(signal = AbortSignal.timeout(10_000)): Promise<Bootstrap> {
  const response = await checked('bootstrap', { signal });
  const info: Bootstrap = await response.json();
  if (!info.limits || (info.model !== 'demo' && info.model !== 'gemma3:12b')) {
    throw new Unavailable('The server reported an unsupported provider or configuration.');
  }
  return info;
}

export class ReplyRequest {
  readonly id = crypto.randomUUID();
  readonly abort = new AbortController();
  readonly signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(130_000)]);
  private csrf?: string;
  private accountId?: string;
  stopped = false;

  async run(messages: Message[], onText: (text: string) => void, info: Bootstrap,
            verify: (siteKey: string) => Promise<string>) {
    const { signal } = this;
    if (!info.account && !info.sessionActive) {
      const headers: Record<string, string> = { 'X-CSRF-Token': info.csrfToken };
      if (info.turnstileSiteKey) {
        headers['X-Turnstile-Token'] = await verify(info.turnstileSiteKey);
        signal.throwIfAborted();
      }
      const guest = await checked('sessions/guest', {
        signal, method: 'POST', headers
      });
      const session: Bootstrap = await guest.json();
      if (session.account) throw new SessionExpired('Your sign-in changed. Please check your account.');
      if (!session.available || session.model !== info.model) {
        throw new Unavailable('The chat provider changed or stopped. Check availability and retry.');
      }
      info = session;
    }
    signal.throwIfAborted();
    this.csrf = info.csrfToken;
    this.accountId = info.account?.id;
    const response = await checked('chat/stream', {
      signal,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.accountId ? { 'X-ModelPort-Account': this.accountId } : {}),
        'Idempotency-Key': this.id,
        'X-CSRF-Token': this.csrf,
      },
      body: JSON.stringify({ model: info.model, messages })
    });
    if (!response.body) interrupted();
    return readReply(response.body, this.id, text => {
      if (!this.stopped) onText(text);
    }, info.model);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    try {
      if (this.csrf) {
        await checked('chat/' + this.id + '/cancel', {
          method: 'POST', headers: {
            'X-CSRF-Token': this.csrf,
            ...(this.accountId ? { 'X-ModelPort-Account': this.accountId } : {})
          }, signal: AbortSignal.timeout(3000)
        });
      }
    } finally {
      this.abort.abort();
    }
  }
}
