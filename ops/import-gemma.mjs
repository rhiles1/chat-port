import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';

// Pin the locally verified Gemma 3 12B Q4_K_M manifest. Nothing is pulled.
const manifest = 'manifests/registry.ollama.ai/library/gemma3/12b';
const pinned = 'c0b76384be40635ad28390e0fd2386390838ead3e95ac5dbfcec1be652057ffa';
const source = await readFile('/source/' + manifest);
assert.equal(createHash('sha256').update(source).digest('hex'), pinned,
  'Expected the verified gemma3:12b manifest. Check MODELPORT_MODELS_DIR.');
const { config, layers } = JSON.parse(source);
await mkdir('/models/blobs', { recursive: true });
await mkdir('/models/metadata', { recursive: true });

async function copyBlob({ digest, size }) {
  assert.match(digest, /^sha256:[a-f0-9]{64}$/);
  const filename = '/blobs/' + digest.replace(':', '-');
  const target = '/models' + filename;
  const hash = createHash('sha256');
  const temporary = target + '.' + randomUUID();
  try {
    // Check existing data on repeat imports and publish new files atomically.
    const exists = await stat(target).then(info => info.size === size, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    if (exists) {
      for await (const chunk of createReadStream(target)) hash.update(chunk);
    } else {
      const input = createReadStream('/source' + filename);
      input.on('data', chunk => hash.update(chunk));
      await pipeline(input, createWriteStream(temporary, { flags: 'wx' }));
      assert.equal((await stat(temporary)).size, size);
    }
    assert.equal('sha256:' + hash.digest('hex'), digest);
    if (!exists) await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

// This manifest includes its upstream manifest as a blob. Its referenced layers
// and config are the same as the outer manifest's, so no other files are needed.
for (const blob of [config, ...layers]) await copyBlob(blob);

async function publish(path, bytes) {
  const target = '/models/' + path;
  await mkdir(dirname(target), { recursive: true });
  const staging = target + '.' + randomUUID();
  await writeFile(staging, bytes, { flag: 'wx' });
  await rename(staging, target);
}

// Ollama 0.40 consults both the upstream and the local registry layout.
const upstream = layers.at(-1).digest.replace(':', '-');
await publish('manifests-v2/ollama.com/library/gemma3/12b', await readFile('/models/blobs/' + upstream));
await publish(manifest, source);
console.log('Verified gemma3:12b, manifest ' + pinned + ', ' + (layers.length + 1) + ' blobs');
