// Command line and configuration file.
import { readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const DEFAULT_PORT = 4777;

export const USAGE = `Usage: git-visualisations [options] <repository>...
       git-visualisations [options] --config <file.json>

  --config <file>     {"port": 4777, "repos": [{"name": "demo", "path": "/abs/path"}]}
  --port <number>     port on 127.0.0.1 (default ${DEFAULT_PORT}; 0 picks a free one)
  --state-dir <dir>   where the password is kept
  --print-password    print the password and exit
  --help              print this text and exit`;

/** A mistake in the arguments or the configuration; its message is meant for the user. */
export class UsageError extends Error {}

function checkPort(value) {
  const port = /^\d{1,5}$/.test(String(value)) ? Number(value) : NaN;
  if (!(port <= 65535)) throw new UsageError(`Invalid port: ${value}`);
  return port;
}

function readConfig(file) {
  let config;
  try {
    config = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new UsageError(`Cannot read ${file}: ${error.message}`);
  }
  const isText = (value) => typeof value === 'string' && value !== '';
  if (!Array.isArray(config?.repos) || !config.repos.every((repo) => isText(repo?.name) && isText(repo?.path))) {
    throw new UsageError(`${file}: "repos" must be a list of {"name": "...", "path": "..."}`);
  }
  return {
    port: config.port,
    repos: config.repos.map(({ name, path }) => ({ name, path: resolve(dirname(file), path) })),
  };
}

/** Gives every repository an id that is safe in a URL and unique. */
export function assignIds(repos) {
  const used = new Set();
  return repos.map((repo) => {
    const base = repo.name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|-+$/g, '') || 'repo';
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return { ...repo, id };
  });
}

export function parseCommandLine(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        config: { type: 'string' },
        port: { type: 'string' },
        'state-dir': { type: 'string' },
        'print-password': { type: 'boolean' },
        help: { type: 'boolean' },
      },
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values, positionals } = parsed;
  const common = { help: values.help, printPassword: values['print-password'], stateDir: values['state-dir'] };
  if (common.help || common.printPassword) return common;

  if (values.config !== undefined && positionals.length) {
    throw new UsageError('Give either --config or repository paths, not both');
  }
  const config = values.config !== undefined
    ? readConfig(values.config)
    : { repos: positionals.map((path) => ({ name: basename(resolve(path), '.git'), path: resolve(path) })) };
  if (!config.repos.length) throw new UsageError('No repositories given');
  return { ...common, port: checkPort(values.port ?? config.port ?? DEFAULT_PORT), repos: assignIds(config.repos) };
}
