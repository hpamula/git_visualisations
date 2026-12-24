// The only place that starts git. No shell, no user text in arguments: callers
// pass fixed options and object ids they obtained from git itself.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const GLOBAL_ARGS = [
  '--literal-pathspecs',
  '--no-pager',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'log.showSignature=false',
  '-c', 'protocol.ext.allow=never',
];

// Variables that would point git at another repository (`git rev-parse --local-env-vars`).
const REPO_ENV = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_CONFIG', 'GIT_CONFIG_COUNT',
  'GIT_CONFIG_PARAMETERS', 'GIT_DIR', 'GIT_GRAFT_FILE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_INDEX_FILE',
  'GIT_NAMESPACE', 'GIT_NO_LAZY_FETCH', 'GIT_OBJECT_DIRECTORY', 'GIT_PREFIX',
  'GIT_REPLACE_REF_BASE', 'GIT_SHALLOW_FILE', 'GIT_WORK_TREE',
];

const KILL_GRACE_MS = 3000;
const LINGER_MS = 1000;
const running = new Set();

/** Git repeats text from the remote: no control characters may reach a terminal, no credentials a log. */
const printable = (text) => text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\/\/\S*@/g, '//').trim();

export class GitError extends Error {
  constructor(command, { exitCode, stderr, timedOut, network }) {
    super(`git ${command} ${timedOut ? 'timed out' : `failed (exit ${exitCode})`}: ${printable(stderr)}`);
    Object.assign(this, { exitCode, timedOut, network });
  }
}

function environment(network) {
  const env = { ...process.env };
  for (const name of REPO_ENV) delete env[name];
  Object.assign(env, {
    LC_ALL: 'C',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
  });
  if (!network) env.GIT_NO_LAZY_FETCH = '1';
  return env;
}

function signalGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Already gone.
  }
}

/** Stops every git process still running; used when the server shuts down. */
export function stopAll() {
  for (const child of running) signalGroup(child, 'SIGTERM');
}

/**
 * Runs git and resolves with its stdout as a Buffer.
 * @param {{gitDir: string, cwd: string}} location
 * @param {string[]} args
 * @param {{input?: string, network?: boolean, timeoutMs?: number}} [options]
 */
export function git(location, args, { input = '', network = false, timeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [`--git-dir=${location.gitDir}`, ...GLOBAL_ARGS, ...args], {
      cwd: location.cwd,
      env: environment(network),
      stdio: ['pipe', 'pipe', 'pipe'],
      // Its own session: ssh cannot prompt on our terminal, and a timeout can
      // stop the transport helpers together with git.
      detached: true,
    });
    const command = args.find((arg, i) => !arg.startsWith('-') && args[i - 1] !== '-c');
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    const timers = [];
    if (timeoutMs) {
      timers.push(setTimeout(() => {
        timedOut = true;
        signalGroup(child, 'SIGTERM'); // lets git remove its lock files
        timers.push(setTimeout(() => signalGroup(child, 'SIGKILL'), KILL_GRACE_MS));
      }, timeoutMs));
    }
    const finish = () => {
      timers.forEach(clearTimeout);
      running.delete(child);
    };
    running.add(child);
    child.on('error', (error) => {
      finish();
      if (error.code !== 'ENOENT') reject(error);
      else if (existsSync(location.cwd)) reject(new Error('git was not found; install it or add it to PATH'));
      else reject(new Error(`No such directory: ${location.cwd}`));
    });
    if (!child.stdout) return; // out of file descriptors; the error event follows
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.stdin.on('error', () => {}); // git may exit without reading its input
    if (network) {
      // A shared ssh connection may outlive git and keep the pipes open.
      child.on('exit', () => timers.push(setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, LINGER_MS)));
    }
    child.on('close', (exitCode) => {
      if (timedOut) signalGroup(child, 'SIGKILL'); // helpers that outlived git
      finish();
      if (exitCode === 0 && !timedOut) resolve(Buffer.concat(stdout));
      else reject(new GitError(command, { exitCode, stderr: Buffer.concat(stderr).toString(), timedOut, network }));
    });
    child.stdin.end(input);
  });
}

/** Like git(), but gives null when git exits with 1, its way of saying "not set". */
export async function gitOrNull(location, args) {
  try {
    return await git(location, args);
  } catch (error) {
    if (error.exitCode === 1) return null;
    throw error;
  }
}

/** Splits NUL-terminated output into Buffers. */
export function splitNul(buffer) {
  const parts = [];
  let start = 0;
  for (let end = buffer.indexOf(0); end !== -1; end = buffer.indexOf(0, start)) {
    parts.push(buffer.subarray(start, end));
    start = end + 1;
  }
  return parts;
}

/**
 * The lines of output, each as a string of its own with one character per byte. The whole of it may be longer
 * than a string can be, and a part cut out of a long string keeps all of it in memory. `length` leaves out the
 * end of longer lines, `separator` is the byte that ends them.
 */
export function* linesOf(buffer, length = Infinity, separator = 10) {
  let start = 0;
  while (start < buffer.length) {
    const next = buffer.indexOf(separator, start);
    const end = next === -1 ? buffer.length : next;
    yield buffer.toString('latin1', start, Math.min(end, start + length));
    start = end + 1;
  }
}
