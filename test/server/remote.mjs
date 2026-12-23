// Set-up shared by the tests that need a remote: a local repository behind file://.
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gitIn, makeRepo } from '../support/make-repo.mjs';
import { clone, startServer, tempDir } from './helpers.mjs';

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
export const DEMO = '/api/repos/demo';

export async function until(condition, what) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `gave up waiting until ${what}`);
    await delay(10);
  }
}

/** Makes the clone reach its remote through a script that logs every connection and can hold it. */
export function watchRemote(dir, target) {
  const log = join(dir, 'connections');
  const barrier = join(dir, 'hold');
  const script = join(dir, 'upload-pack');
  writeFileSync(log, '');
  writeFileSync(script, `#!/bin/sh
echo $$ >> '${log}'
while [ -e '${barrier}' ]; do sleep 0.02; done
exec git upload-pack "$@"
`, { mode: 0o755 });
  gitIn(target, ['config', 'remote.origin.uploadpack', script]);
  const pids = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(Number);
  return {
    pids,
    connections: () => pids().length,
    hold: () => writeFileSync(barrier, ''),
    release: () => rmSync(barrier),
    reached: () => until(() => pids().length > 0, 'the remote is contacted'),
  };
}

/** A made-up remote, its clone and a server showing the clone as "demo". */
export async function setUp(t, { partial = false, makeClone = clone, repositoryOptions } = {}) {
  const dir = tempDir(t);
  const source = join(dir, 'source');
  const commits = makeRepo(source);
  const target = makeClone(source, join(dir, 'clone'), { partial });
  const remote = watchRemote(dir, target);
  const start = () => startServer(t, { repos: [{ name: 'demo', path: target }], repositoryOptions });
  return { dir, source, target, commits, remote, start, server: await start() };
}

export async function getJson(server, path) {
  const response = await server.get(DEMO + path);
  assert.equal(response.status, 200, response.text);
  return response.json;
}

export async function refresh(server) {
  const response = await server.post(`${DEMO}/refresh`);
  assert.equal(response.status, 200, response.text);
  assert.match(response.json.refreshedAt, ISO);
  return response.json;
}

export function assertFetchFailed(response) {
  assert.equal(response.status, 502);
  assert.equal(response.json.error.code, 'fetch_failed');
}

/** Blobs the clone does not have, of the given versions or of all of them. */
export function missingBlobs(target, revisions = ['--all']) {
  return gitIn(target, ['rev-list', '--objects', '--missing=print', ...revisions])
    .split('\n').filter((line) => line.startsWith('?')).map((line) => line.slice(1));
}

export const missingIn = (target, sha) => missingBlobs(target, ['--no-walk', sha]);
export const shasOf = ({ versions }) => versions.map(({ sha }) => sha);
export const sizeOf = ({ files }, path) => files.find((file) => file.path === path).size;
export const unknownSizes = ({ files }) => files.filter(({ size }) => size === null).map(({ path }) => path);

export function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
