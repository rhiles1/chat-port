import { ChatError } from './stream';

interface Turnstile {
  render(element: HTMLElement, options: {
    sitekey: string;
    action: 'guest' | 'email';
    appearance: 'interaction-only';
    size: 'normal' | 'compact';
    retry: 'never';
    'response-field': false;
    callback(token: string): void;
    'error-callback'(): boolean;
    'expired-callback'(): void;
    'timeout-callback'(): void;
    'unsupported-callback'(): void;
  }): string;
  remove(id: string): void;
}

declare global {
  interface Window { turnstile?: Turnstile }
}

// One challenge per attempt. Only the SDK can be reused, never the token.
export async function verifyBrowser(
  element: HTMLElement, sitekey: string, request: AbortSignal, action: 'guest' | 'email'
): Promise<string> {
  request.throwIfAborted();
  const signal = AbortSignal.any([request, AbortSignal.timeout(90_000)]);
  let script: HTMLScriptElement | undefined;
  let widget: string | undefined;
  let cancel: () => void = () => {};
  const failure = 'Browser verification failed. Check your connection or content blocker, then retry.';
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new ChatError(failure));
      const timedOut = () => reject(new ChatError('Browser verification timed out. Retry to start a new check.'));
      cancel = () => request.aborted ? reject(request.reason) : timedOut();
      signal.addEventListener('abort', cancel, { once: true });
      const render = () => {
        if (signal.aborted) return;
        if (!window.turnstile) return fail();
        try {
          widget = window.turnstile.render(element, {
            sitekey, action, appearance: 'interaction-only',
            size: element.clientWidth >= 300 ? 'normal' : 'compact',
            retry: 'never', 'response-field': false,
            callback: token => token ? resolve(token) : fail(),
            'error-callback': () => { fail(); return true; },
            'expired-callback': timedOut,
            'timeout-callback': timedOut,
            'unsupported-callback': fail
          });
        } catch {
          fail();
        }
      };
      if (window.turnstile) return render();
      script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.onload = render;
      script.onerror = fail;
      document.head.append(script);
    });
  } finally {
    signal.removeEventListener('abort', cancel);
    if (script) {
      script.onload = script.onerror = null;
      if (!window.turnstile) script.remove();
    }
    if (widget !== undefined) window.turnstile?.remove(widget);
    element.replaceChildren();
  }
}
