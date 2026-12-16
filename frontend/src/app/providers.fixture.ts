import type { Provider } from './conversation';

export const demo: Provider = {
  model: 'demo', available: true,
  limits: {
    maxMessages: 31, maxMessageChars: 4000, maxContextChars: 16_000,
    contextTokens: 0, maxOutputTokens: 0, maxInputBytes: 65_536
  }
};

export const gemma: Provider = {
  model: 'gemma3:12b', available: true,
  limits: { ...demo.limits, contextTokens: 8192, maxOutputTokens: 512, maxInputBytes: 7000 }
};
