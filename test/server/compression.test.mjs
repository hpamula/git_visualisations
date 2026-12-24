// Long answers are compressed for whoever can read that, and their contents stay the same.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { makeLargeRepo } from '../support/make-repo.mjs';
import { startServer, tempDir } from './helpers.mjs';

/** The answer as it came: { status, headers, bytes }. */
const ask = ({ port, cookie }, path, { method = 'GET', encoding } = {}) => new Promise((resolve, reject) => {
  const headers = { cookie, ...(encoding === undefined ? {} : { 'accept-encoding': encoding }) };
  request({ host: '127.0.0.1', port, method, path, headers, agent: false }, async (res) => {
    resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(await res.toArray()) });
  }).on('error', reject).end();
});

async function serve(t) {
  const [path, publicDir] = [join(tempDir(t), 'big'), tempDir(t)];
  const newest = makeLargeRepo(path, { files: 400, commits: 60 });
  writeFileSync(join(publicDir, 'long.css'), 'body { margin: 0 } /* zażółć */\n'.repeat(500));
  writeFileSync(join(publicDir, 'short.css'), 'body { margin: 0 }\n');
  const server = await startServer(t, { repos: [{ name: 'big', path }], publicDir });
  return { server, lists: ['versions', 'history', `files/${newest}`].map((name) => `/api/repos/big/${name}`) };
}

test('long answers are compressed, and hold the same', async (t) => {
  const { server, lists } = await serve(t);
  for (const path of [...lists, '/long.css']) {
    const plain = await ask(server, path);
    assert.equal(plain.headers['content-encoding'], undefined, path);
    assert.equal(plain.bytes.length, Number(plain.headers['content-length']));
    for (const encoding of ['gzip', 'gzip, deflate, br, zstd']) {
      const zipped = await ask(server, path, { encoding });
      assert.equal(zipped.status, 200);
      assert.equal(zipped.headers['content-encoding'], 'gzip', path);
      assert.equal(zipped.headers['content-type'], plain.headers['content-type']);
      assert.equal(zipped.bytes.length, Number(zipped.headers['content-length']));
      assert.ok(gunzipSync(zipped.bytes).equals(plain.bytes), path);
      assert.ok(zipped.bytes.length < plain.bytes.length * 0.6, `${path}: ${zipped.bytes.length} of ${plain.bytes.length}`);
    }
  }
});

test('short answers, errors and answers without contents go as they are', async (t) => {
  const { server } = await serve(t);
  for (const path of ['/api/repos', '/short.css', '/api/repos/none/versions', '/none.css']) {
    const { headers, bytes } = await ask(server, path, { encoding: 'gzip' });
    assert.equal(headers['content-encoding'], undefined, path);
    assert.equal(bytes.length, Number(headers['content-length']), path);
  }
  const { headers, bytes } = await ask(server, '/long.css', { method: 'HEAD', encoding: 'gzip' });
  assert.equal(headers['content-length'], (await ask(server, '/long.css', { encoding: 'gzip' })).headers['content-length']);
  assert.equal(bytes.length, 0);
});
