import { describe, expect, it } from 'vitest';
import { readReply } from './stream';

const id = '4ee4077c-5678-4099-8791-a4a7ba47cd9e';
const start = 'event: start\ndata: {"requestId":"' + id + '","model":"demo"}\n\n';
const delta = 'event: delta\ndata: {"text":"hé🌱: " }\n\n';
const done = 'event: done\ndata: {"reason":"stop"}\n\n';

function stream(text: string, oneByte = false): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      const encoded = new TextEncoder().encode(text);
      if (oneByte) encoded.forEach(byte => controller.enqueue(Uint8Array.of(byte)));
      else controller.enqueue(encoded);
      controller.close();
    }
  });
}

describe('POST event stream', () => {
  it('reads combined frames, comments and multiline data in order', async () => {
    const input = start + ': heartbeat\n\n' + delta + 'event: delta\ndata: {\ndata:"text":"→"}\n\n' + done;
    const chunks: string[] = [];
    expect(await readReply(stream(input), id, text => chunks.push(text), 'demo')).toBe('complete');
    expect(chunks).toEqual(['hé🌱: ', '→']);
  });

  it.each(['\r\n', '\r'])('decodes split UTF-8 and %j across byte boundaries', async separator => {
    const input = (start + delta + done).replaceAll('\n', separator);
    const chunks: string[] = [];
    expect(await readReply(stream(input, true), id, text => chunks.push(text), 'demo')).toBe('complete');
    expect(chunks).toEqual(['hé🌱: ']);
  });

  it('recognizes the server cancellation terminal event', async () => {
    const input = start + done.replace('stop', 'canceled');
    expect(await readReply(stream(input), id, () => {}, 'demo')).toBe('stopped');
  });

  it('recognizes a matching model and length finish, rejects an unexpected demo fallback', async () => {
    const input = start.replace('demo', 'gemma3:12b') + delta + done.replace('stop', 'length');
    expect(await readReply(stream(input, true), id, () => {}, 'gemma3:12b')).toBe('length');
    await expect(readReply(stream(start + delta + done), id, () => {}, 'gemma3:12b'))
      .rejects.toThrow('interrupted');
  });

  it.each([
    ['early EOF', start + delta],
    ['truncated terminal', start + done.trimEnd()],
    ['error event', start + 'event: error\ndata: {"code":"stream_failed"}\n\n'],
    ['malformed JSON', start + 'event: delta\ndata: invalid\n\n'],
    ['wrong request ID', start.replace(id, 'foreign') + done],
    ['missing start', delta + done]
  ])('rejects %s', async (_, input) => {
    await expect(readReply(stream(input), id, () => {}, 'demo')).rejects.toThrow('interrupted');
  });
});
