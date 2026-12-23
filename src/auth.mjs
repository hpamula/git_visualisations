// Password file, login attempts and session cookies.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const PASSWORD_BYTES = 32;
const MIN_PASSWORD_LENGTH = 32; // 24 bytes in base64url
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 60_000;

export function defaultStateDir(env = process.env) {
  // The XDG specification says to ignore relative paths.
  const base = env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME)
    ? env.XDG_STATE_HOME
    : join(homedir(), '.local', 'state');
  return join(base, 'git-visualisations');
}

function createPassword(file) {
  const draft = `${file}.${randomBytes(4).toString('hex')}`;
  writeFileSync(draft, `${randomBytes(PASSWORD_BYTES).toString('base64url')}\n`, { mode: 0o600, flag: 'wx' });
  try {
    linkSync(draft, file); // atomic, and never replaces a password made in the meantime
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  } finally {
    unlinkSync(draft);
  }
}

/** Reads the password, creating it on first use. Returns it with the path of its file. */
export function loadPassword(stateDir) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  if (statSync(stateDir).mode & 0o022) {
    throw new Error(`Other users can write to ${stateDir}; run: chmod 700 ${stateDir}`);
  }
  const file = join(stateDir, 'password');
  if (!existsSync(file)) createPassword(file);
  if (statSync(file).mode & 0o077) chmodSync(file, 0o600);
  const password = readFileSync(file, 'utf8').trim();
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`The password in ${file} is too short; delete the file to get a new one`);
  }
  return { password, file };
}

const hmac = (key, text) => createHmac('sha256', key).update(text).digest('base64url');

function sameText(a, b) {
  const digest = (text) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Sessions need no storage: a cookie is an expiry time signed with a key derived from
 * the password. It survives restarts and ends when the password changes.
 */
export function createAuth(password, { now = Date.now } = {}) {
  const key = hmac(password, 'session key');
  // Cookies on localhost are shared between ports, so each instance needs its own name.
  const cookieName = `git-visualisations-${hmac(password, 'cookie name').replace(/[^a-z0-9]/gi, '').slice(0, 12)}`;
  let failures = 0;
  let windowEnd = 0;

  return {
    /** Seconds to wait before the next attempt is accepted; 0 when it may go ahead. */
    retryAfter() {
      if (now() >= windowEnd) failures = 0;
      return failures < MAX_FAILURES ? 0 : Math.ceil((windowEnd - now()) / 1000);
    },

    checkPassword(attempt) {
      if (sameText(attempt, password)) {
        failures = 0;
        return true;
      }
      if (failures === 0) windowEnd = now() + FAILURE_WINDOW_MS;
      failures += 1;
      return false;
    },

    /** Value of the Set-Cookie header for a new session. */
    sessionCookie() {
      const expires = String(Math.floor(now() / 1000) + SESSION_SECONDS);
      return `${cookieName}=${expires}.${hmac(key, expires)}; Max-Age=${SESSION_SECONDS}; Path=/; HttpOnly; SameSite=Strict`;
    },

    hasSession(cookieHeader = '') {
      return cookieHeader.split(';').some((pair) => {
        const [name, value = ''] = pair.trim().split('=');
        if (name !== cookieName) return false;
        const [expires, signature = ''] = value.split('.');
        return sameText(signature, hmac(key, expires)) && Number(expires) > now() / 1000;
      });
    },
  };
}
