// The command as a real process, its configuration and the password file.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { connect, createServer as createTcpServer } from 'node:net';
import { homedir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { defaultStateDir, loadPassword } from '../../src/auth.mjs';
import { assignIds, parseCommandLine } from '../../src/config.mjs';
import { gitIn, makeLargeRepo } from '../support/make-repo.mjs';
import { clone, send, tempDir } from './helpers.mjs';

const COMMAND = fileURLToPath(new URL('../../bin/git-visualisations.mjs', import.meta.url));

/** Runs the command to its end; resolves with {code, stdout, stderr}. */
const runCommand = (args, options) => new Promise((resolve) => {
  execFile(process.execPath, [COMMAND, ...args], { timeout: 10_000, ...options }, (error, stdout, stderr) => {
    resolve({ code: error ? error.code : 0, stdout, stderr });
  });
});

// Repositories told apart by their number of commits: 1, 2 and 3.
const shared = tempDir({ after });
const [one, two, three] = ['one', 'two', 'three'].map((name, i) => {
  makeLargeRepo(join(shared, name), { files: 1, commits: i + 1 });
  return join(shared, name);
});

/** An environment in which the command cannot reach the real home directory. */
function isolated(t) {
  const home = tempDir(t);
  const env = { ...process.env, HOME: home, XDG_STATE_HOME: join(home, 'state') };
  return { home, env, passwordFile: join(home, 'state', 'git-visualisations', 'password') };
}

function writeConfig(t, config) {
  const file = join(tempDir(t), 'config.json');
  writeFileSync(file, typeof config === 'string' ? config : JSON.stringify(config));
  return file;
}

/** Starts the command and waits until it says where it listens. */
async function start(t, args, env) {
  const child = spawn(process.execPath, [COMMAND, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'close');
  t.after(async () => {
    child.kill('SIGKILL');
    await exited;
  });
  let output = '';
  const port = await new Promise((resolve, reject) => {
    const read = (chunk) => {
      output += chunk;
      const url = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (url) resolve(Number(url[1]));
    };
    child.stdout.setEncoding('utf8').on('data', read);
    child.stderr.setEncoding('utf8').on('data', read);
    exited.then(() => reject(new Error(`The command ended early: ${output}`)));
  });
  return {
    port,
    output: () => output,
    get: (path, cookie) => send(port, { path, headers: { cookie } }),
    login: (password) => send(port, {
      method: 'POST',
      path: '/api/login',
      headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' },
      body: JSON.stringify({ password }),
    }),
    async stop(signal = 'SIGTERM') {
      child.kill(signal);
      await exited;
    },
  };
}

const cookieOf = (response) => response.headers['set-cookie'][0].split(';')[0];
const modeOf = (path) => (statSync(path).mode & 0o777).toString(8);

/** 'connected' or the error code. */
function tryConnect(host, port) {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 2000 });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.on('connect', () => done('connected'));
    socket.on('timeout', () => done('timeout'));
    socket.on('error', (error) => done(error.code));
  });
}

/** Takes a free port for the length of the test; whoever connects gets no answer. */
async function occupyPort(t, onConnection = () => {}) {
  const sockets = [];
  const server = createTcpServer((socket) => {
    sockets.push(socket);
    onConnection(socket);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    sockets.forEach((socket) => socket.destroy());
  });
  return server.address().port;
}

async function assertFails(t, args, message) {
  const { code, stdout, stderr } = await runCommand(args, { env: isolated(t).env });
  assert.ok(code > 0, `exit code ${code}`);
  assert.match(stderr, message);
  assert.doesNotMatch(stderr, /^\s+at |node:internal/m, 'no stack trace');
  assert.equal(stdout, '');
}

describe('repositories and port', () => {
  test('repositories come from the arguments, in their order and named after their directories', async (t) => {
    const { env, passwordFile } = isolated(t);
    const server = await start(t, ['--port', '0', two, one], env);
    const cookie = cookieOf(await server.login(readFileSync(passwordFile, 'utf8').trim()));
    const { json } = await server.get('/api/repos', cookie);
    assert.deepEqual(json, { repos: [{ id: 'two', name: 'two' }, { id: 'one', name: 'one' }] });
  });

  test('repositories come from the configuration, and odd or repeated names still lead to the right one', async (t) => {
    const { env, passwordFile } = isolated(t);
    const names = ['Żółw / 100%?#', 'demo', 'demo'];
    const repos = [three, one, two].map((path, i) => ({ name: names[i], path }));
    const server = await start(t, ['--config', writeConfig(t, { port: 0, repos })], env);
    const cookie = cookieOf(await server.login(readFileSync(passwordFile, 'utf8').trim()));
    const listed = (await server.get('/api/repos', cookie)).json.repos;
    assert.deepEqual(listed.map(({ name }) => name), names);
    const counts = [];
    for (const { id } of listed) counts.push((await server.get(`/api/repos/${id}/versions`, cookie)).json.versions.length);
    assert.deepEqual(counts, [3, 1, 2]);
  });

  test('a bare repository and a linked worktree can be opened', async (t) => {
    const dir = tempDir(t);
    gitIn(one, ['clone', '--quiet', '--bare', `file://${one}`, join(dir, 'bare.git')]);
    clone(two, join(dir, 'clone'));
    gitIn(join(dir, 'clone'), ['worktree', 'add', '--quiet', '--detach', join(dir, 'linked')]);
    const { env, passwordFile } = isolated(t);
    const server = await start(t, ['--port', '0', join(dir, 'bare.git'), join(dir, 'linked')], env);
    const cookie = cookieOf(await server.login(readFileSync(passwordFile, 'utf8').trim()));
    const { repos } = (await server.get('/api/repos', cookie)).json;
    const counts = [];
    for (const { id } of repos) counts.push((await server.get(`/api/repos/${id}/versions`, cookie)).json.versions.length);
    assert.deepEqual(counts, [1, 2]);
  });

  test('--port wins over the port in the configuration', async (t) => {
    const taken = await occupyPort(t);
    const config = writeConfig(t, { port: taken, repos: [{ name: 'demo', path: one }] });
    const server = await start(t, ['--config', config, '--port', '0'], isolated(t).env);
    assert.notEqual(server.port, taken);
    assert.equal(parseCommandLine(['--config', config, '--port', '1234']).port, 1234);
    assert.equal(parseCommandLine(['--config', config]).port, taken);
  });

  test('the port is 4777 when none is given', (t) => {
    assert.equal(parseCommandLine([one]).port, 4777);
    assert.equal(parseCommandLine(['--config', writeConfig(t, { repos: [{ name: 'demo', path: one }] })]).port, 4777);
  });

  test('ids are unique and safe in a URL', () => {
    const lists = [
      ['a', 'a', 'a-2', 'a'],
      ['a-2', 'a', 'a'],
      ['a b', 'a-b', 'a/b', 'a?b'],
      ['.', '..', '../..', '-', '---', '/', ' ', 'ż', '日本'],
      ['__proto__', 'constructor', '<img src=x>', '%2e%2e', 'two\nlines', '-rf'],
    ];
    for (const names of lists) {
      const repos = assignIds(names.map((name) => ({ name, path: '/made-up' })));
      assert.deepEqual(repos.map(({ name }) => name), names);
      const ids = repos.map(({ id }) => id);
      assert.equal(new Set(ids).size, ids.length, `unique: ${ids}`);
      for (const id of ids) {
        assert.match(id, /^[\w.~-]+$/);
        assert.equal(new URL(`http://localhost/${id}/x`).pathname, `/${id}/x`);
      }
    }
    assert.equal(assignIds([{ name: 'demo', path: '/made-up' }])[0].id, 'demo');
  });
});

describe('mistakes end with a clear message and a non-zero exit code', () => {
  test('neither a configuration nor repositories', (t) => assertFails(t, [], /repositor/i));

  test('both a configuration and repositories', async (t) => {
    const config = writeConfig(t, { port: 0, repos: [{ name: 'demo', path: one }] });
    await assertFails(t, ['--config', config, two], /--config.*not both/);
  });

  test('an unknown option', (t) => assertFails(t, ['--prot', '0', one], /--prot/));

  test('a missing configuration file', async (t) => {
    const file = join(tempDir(t), 'missing.json');
    await assertFails(t, ['--config', file], /missing\.json/);
  });

  test('broken JSON', async (t) => {
    await assertFails(t, ['--config', writeConfig(t, '{"port": 0, "repos": [')], /config\.json.*JSON/);
  });

  test('a configuration of the wrong shape', async (t) => {
    await assertFails(t, ['--config', writeConfig(t, { port: 0, repos: [{ name: 'demo' }] })], /config\.json.*repos/);
    const wrong = ['null', '[]', '{}', '{"repos":{}}', '{"repos":[]}', '{"repos":[null]}', '{"repos":["demo"]}',
      '{"repos":[{"name":"demo","path":7}]}', '{"repos":[{"name":"","path":"/made-up"}]}'];
    for (const text of wrong) {
      assert.throws(() => parseCommandLine(['--config', writeConfig(t, text)]), /repos/i, text);
    }
  });

  test('a bad port', async (t) => {
    await assertFails(t, ['--port', '65536', one], /port.*65536/i);
    for (const port of ['', 'http', '-1', '1.5', '0x50', '8e2', ' 80', '99999999']) {
      assert.throws(() => parseCommandLine([`--port=${port}`, one]), /invalid port/i, `--port=${port}`);
    }
    for (const port of ['', 'http', -1, 1.5, 65536, true, {}]) {
      const config = writeConfig(t, { port, repos: [{ name: 'demo', path: one }] });
      assert.throws(() => parseCommandLine(['--config', config]), /invalid port/i, `config ${JSON.stringify(port)}`);
    }
  });

  test('a repository that does not exist', async (t) => {
    await assertFails(t, ['--port', '0', one, join(shared, 'nowhere')], /nowhere/);
  });

  test('a directory or a file that is not a repository', async (t) => {
    const dir = join(tempDir(t), 'plain');
    mkdirSync(dir);
    writeFileSync(join(dir, 'file.txt'), 'made-up\n');
    await assertFails(t, ['--port', '0', dir], /not a git repository.*plain/i);
    await assertFails(t, ['--port', '0', join(dir, 'file.txt')], /no such directory.*file\.txt/i);
  });

  test('git that cannot be found or refuses the repository is named as the reason', async (t) => {
    const dir = tempDir(t);
    const { env } = isolated(t);
    const noGit = await runCommand(['--port', '0', one], { env: { ...env, PATH: dir } });
    assert.equal(noGit.code, 1);
    assert.match(noGit.stderr, /git was not found/);

    const odd = clone(one, join(dir, 'odd'));
    gitIn(odd, ['config', 'core.repositoryFormatVersion', '1']);
    gitIn(odd, ['config', 'extensions.madeup', '1']);
    await assertFails(t, ['--port', '0', odd], /odd: .*madeup/);
    const treeless = join(dir, 'treeless');
    gitIn(one, ['clone', '--quiet', '--no-checkout', '--filter=tree:0', `file://${one}`, treeless]);
    await assertFails(t, ['--port', '0', treeless], /without trees/);
  });

  test('a port already in use', async (t) => {
    const port = await occupyPort(t);
    await assertFails(t, ['--port', String(port), one], new RegExp(`in use.*${port}|${port}.*in use`));
  });

  test('a state directory that cannot be made', async (t) => {
    const file = join(tempDir(t), 'file.txt');
    writeFileSync(file, '');
    await assertFails(t, ['--port', '0', '--state-dir', join(file, 'state'), one], /file\.txt/);
  });
});

describe('password', () => {
  test('is made at the first start, long and random, in a private file and directory', async (t) => {
    const { env, passwordFile } = isolated(t);
    const server = await start(t, ['--port', '0', one], env);
    const password = readFileSync(passwordFile, 'utf8').trim();
    assert.match(password, /^[\w-]+$/);
    assert.ok(Buffer.from(password, 'base64url').length >= 24);
    assert.equal(modeOf(passwordFile), '600');
    assert.equal(modeOf(join(passwordFile, '..')), '700');
    assert.equal((await server.login(password)).status, 204);
    assert.notEqual(loadPassword(join(tempDir(t), 'other')).password, password);
  });

  test('is kept across starts', async (t) => {
    const { env, passwordFile } = isolated(t);
    await (await start(t, ['--port', '0', one], env)).stop();
    const password = readFileSync(passwordFile, 'utf8').trim();
    const server = await start(t, ['--port', '0', one], env);
    assert.equal(readFileSync(passwordFile, 'utf8').trim(), password);
    assert.equal((await server.login(password)).status, 204);
  });

  test('--state-dir wins over XDG_STATE_HOME', async (t) => {
    const { home, env } = isolated(t);
    const stateDir = join(home, 'elsewhere');
    const { stdout } = await runCommand(['--print-password', '--state-dir', stateDir], { env });
    assert.equal(loadPassword(stateDir).password, stdout.trim());
    assert.equal(modeOf(stateDir), '700');
    assert.ok(!existsSync(env.XDG_STATE_HOME));
  });

  test('is kept under ~/.local/state without XDG_STATE_HOME', async (t) => {
    const { home, env } = isolated(t);
    delete env.XDG_STATE_HOME;
    const { stdout } = await runCommand(['--print-password'], { env });
    const file = join(home, '.local', 'state', 'git-visualisations', 'password');
    assert.equal(readFileSync(file, 'utf8').trim(), stdout.trim());
    assert.equal(defaultStateDir({}), join(homedir(), '.local', 'state', 'git-visualisations'));
  });

  test('--print-password prints only the password and starts no server', async (t) => {
    const { env, passwordFile } = isolated(t);
    const first = await runCommand(['--print-password'], { env });
    const password = readFileSync(passwordFile, 'utf8').trim();
    assert.deepEqual(first, { code: 0, stdout: `${password}\n`, stderr: '' });
    assert.deepEqual(await runCommand(['--print-password', '--port', '0', one], { env }), first);
  });

  test('never appears in the output of a running server', async (t) => {
    const { env, passwordFile } = isolated(t);
    const server = await start(t, ['--port', '0', one], env);
    const password = readFileSync(passwordFile, 'utf8').trim();
    assert.equal((await server.login(`${password}x`)).status, 401);
    const good = await server.login(password);
    assert.equal(good.status, 204);
    assert.ok(!cookieOf(good).includes(password));
    await server.stop();
    assert.ok(!server.output().includes(password));
  });

  test('is the same for commands started at once', async (t) => {
    const { env, passwordFile } = isolated(t);
    const results = await Promise.all(Array.from({ length: 6 }, () => runCommand(['--print-password'], { env })));
    const password = readFileSync(passwordFile, 'utf8').trim();
    assert.deepEqual(results.map(({ stdout }) => stdout.trim()), Array(6).fill(password));
    assert.deepEqual(readdirSync(join(passwordFile, '..')), ['password'], 'nothing left over');
  });

  test('is the same however closely two first starts coincide', async (t) => {
    const dir = tempDir(t);
    const rounds = 100;
    // Both threads wait for each other before every round, then make the same password.
    const code = `
      const { workerData: { url, dir, rounds, arrivals }, parentPort } = require('node:worker_threads');
      import(url).then(({ loadPassword }) => {
        const passwords = [];
        for (let round = 0; round < rounds; round++) {
          Atomics.add(arrivals, round, 1);
          while (Atomics.load(arrivals, round) < 2);
          passwords.push(loadPassword(dir + '/' + round).password);
        }
        parentPort.postMessage(passwords);
      });`;
    const workerData = {
      url: new URL('../../src/auth.mjs', import.meta.url).href,
      dir,
      rounds,
      arrivals: new Int32Array(new SharedArrayBuffer(4 * rounds)),
    };
    const workers = [1, 2].map(() => new Worker(code, { eval: true, workerData }));
    t.after(() => Promise.all(workers.map((worker) => worker.terminate())));
    const [[first], [second]] = await Promise.all(workers.map((worker) => once(worker, 'message')));
    assert.equal(first.length, rounds);
    assert.deepEqual(first, second);
  });

  test('is the same for two servers started at once', async (t) => {
    const { env, passwordFile } = isolated(t);
    const servers = await Promise.all([start(t, ['--port', '0', one], env), start(t, ['--port', '0', two], env)]);
    const password = readFileSync(passwordFile, 'utf8').trim();
    for (const server of servers) assert.equal((await server.login(password)).status, 204);
  });

  test('is never read from a file that others can read, or cut short', (t) => {
    const dir = join(tempDir(t), 'state');
    const { password, file } = loadPassword(dir);
    chmodSync(file, 0o644);
    assert.equal(loadPassword(dir).password, password);
    assert.equal(modeOf(file), '600');
    for (const text of ['', '\n', 'short\n']) {
      writeFileSync(file, text);
      assert.throws(() => loadPassword(dir), (error) => error.message.includes(file));
    }
  });
});

describe('running server', () => {
  test('listens only on 127.0.0.1', async (t) => {
    const { port } = await start(t, ['--port', '0', one], isolated(t).env);
    assert.equal(await tryConnect('127.0.0.1', port), 'connected');
    const others = Object.values(networkInterfaces()).flat()
      .map(({ address }) => address)
      .filter((address) => address !== '127.0.0.1' && !address.startsWith('fe80:'));
    for (const address of ['127.0.0.2', ...others]) {
      assert.notEqual(await tryConnect(address, port), 'connected', address);
    }
  });

  for (const signal of ['SIGTERM', 'SIGINT']) {
    test(`${signal} stops it, also with a connection open`, { timeout: 10_000 }, async (t) => {
      const server = await start(t, ['--port', '0', one], isolated(t).env);
      const socket = connect(server.port, '127.0.0.1');
      socket.on('error', () => {}); // a reset is as good as a close
      await once(socket, 'connect');
      const closed = once(socket, 'close');
      socket.resume();
      await server.stop(signal);
      await closed;
      assert.equal(await tryConnect('127.0.0.1', server.port), 'ECONNREFUSED');
    });
  }

  test('stopping it also stops a fetch in progress', { timeout: 10_000 }, async (t) => {
    let connected;
    const remote = new Promise((resolve) => { connected = resolve; });
    const remotePort = await occupyPort(t, connected);
    const dir = clone(one, join(tempDir(t), 'clone'));
    gitIn(dir, ['remote', 'set-url', 'origin', `git://127.0.0.1:${remotePort}/made-up`]);
    const { env, passwordFile } = isolated(t);
    const server = await start(t, ['--port', '0', dir], env);
    const cookie = cookieOf(await server.login(readFileSync(passwordFile, 'utf8').trim()));
    const refresh = send(server.port, {
      method: 'POST',
      path: '/api/repos/clone/refresh',
      headers: { cookie, origin: `http://127.0.0.1:${server.port}` },
    });
    const interrupted = assert.rejects(refresh);
    const socket = await remote;
    socket.on('error', () => {});
    const gitGone = once(socket, 'close');
    socket.resume();
    await server.stop();
    await gitGone;
    await interrupted;
  });

  test('a cookie works after a restart, but not on an instance with another password', async (t) => {
    const { env, passwordFile } = isolated(t);
    const before = await start(t, ['--port', '0', one], env);
    const cookie = cookieOf(await before.login(readFileSync(passwordFile, 'utf8').trim()));
    await before.stop();
    const restarted = await start(t, ['--port', '0', one], env);
    assert.equal((await restarted.get('/api/repos', cookie)).status, 200);

    const second = isolated(t);
    const other = await start(t, ['--port', '0', one], second.env);
    assert.equal((await other.get('/api/repos', cookie)).status, 401);
    const otherCookie = cookieOf(await other.login(readFileSync(second.passwordFile, 'utf8').trim()));
    assert.notEqual(otherCookie.split('=')[0], cookie.split('=')[0], 'instances do not overwrite each other\'s cookie');
  });
});
