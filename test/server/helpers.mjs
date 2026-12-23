// Shared set-up for the server tests.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assignIds } from '../../src/config.mjs';
import { openRepository } from '../../src/repository.mjs';
import { createServer } from '../../src/server.mjs';
import { gitIn } from '../support/make-repo.mjs';

// Keep the user's own git configuration out of the tests.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';

export const PASSWORD = 'made-up-password-for-tests-0123456789';

/** A new directory, removed by `t.after`; in a suite pass `{ after }` from node:test. */
export function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'git-visualisations-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Clones over file://, without a checkout; `partial` leaves the blobs out. */
export function clone(source, target, { partial = false } = {}) {
  gitIn(source, ['clone', '--quiet', '--no-checkout', ...(partial ? ['--filter=blob:none'] : []), `file://${source}`, target]);
  return target;
}

/** Raw request: every header is under the test's control and nothing is normalised. */
export function send(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * Starts a server on a free port and logs in.
 * @param t test context
 * @param {{repos?: {name: string, path: string}[], publicDir?: string, password?: string,
 *   repositoryOptions?: object, now?: () => number}} options
 * @returns `{port, origin, cookie, logs, get(path), post(path, body), login(password)}`;
 *   get and post send the session cookie, post also the right Origin
 */
export async function startServer(t, { repos = [], publicDir = '/nonexistent', password = PASSWORD, repositoryOptions = {}, now } = {}) {
  const logs = [];
  const log = (line) => logs.push(line);
  const opened = await Promise.all(assignIds(repos).map(async (repo) => (
    { ...repo, repository: await openRepository(repo.path, { log, ...repositoryOptions }) }
  )));
  const server = createServer({ repos: opened, password, publicDir, log, now });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  const login = (attempt) => send(port, {
    method: 'POST',
    path: '/api/login',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ password: attempt }),
  });
  const cookie = (await login(password)).headers['set-cookie'][0].split(';')[0];
  return {
    port,
    origin,
    cookie,
    logs,
    login,
    get: (path) => send(port, { path, headers: { cookie } }),
    post: (path, body) => send(port, { method: 'POST', path, headers: { cookie, origin }, body }),
  };
}

/** Runs the command to its end; resolves with {code, stdout, stderr}. */
export function runCommand(args, options = {}) {
  const command = new URL('../../bin/git-visualisations.mjs', import.meta.url).pathname;
  return new Promise((resolve) => {
    execFile(process.execPath, [command, ...args], { timeout: 10_000, ...options }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}
