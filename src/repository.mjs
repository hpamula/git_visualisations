// One git clone, read-only apart from fetching: remote-tracking branches, tags and
// missing objects. The working tree and local branches are never touched.
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sortByPath } from '../public/order.mjs';
import { describeChanges, readFileChanges } from './changes.mjs';
import { extensionShares } from './extensions.mjs';
import { git, gitOrNull, linesOf, splitNul } from './git.mjs';
import { describeHistory } from './history.mjs';
import { readChanges, settle, totalSizes } from './totals.mjs';
import { parseTree } from './tree.mjs';

const FETCH_TIMEOUT_MS = 300_000;
const SIZE_WAIT_MS = 30_000;
const PACK_IDLE_MS = 1000;
const COMMITS_AT_ONCE = 2000; // bounds the memory for what git says about them, and the time spent on it without a pause
// Gives up on a silent HTTP connection long before the limit for a slow one.
const HTTP_STALL = ['-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=30'];
const SHA = /^[0-9a-f]{40}$/;
const ORIGIN_HEAD = 'refs/remotes/origin/HEAD';
const REF_FORMAT = ['refname', 'objectname', 'objecttype', '*objectname', '*objecttype', 'symref']
  .map((field) => `%(${field})`).join('%00');
const LOG_FIELDS = ['%H', '%P', '%ct', '%an', '%s'];

const lines = (buffer) => buffer.toString('utf8').split('\n').filter(Boolean);

/** Half-received packs: Map of path -> size and time of the last write. */
function unfinishedPacks(dir) {
  const names = existsSync(dir) ? readdirSync(dir).filter((name) => name.startsWith('tmp_')) : [];
  return new Map(names.map((name) => {
    const stats = statSync(join(dir, name), { throwIfNoEntry: false });
    return [join(dir, name), `${stats?.size} ${stats?.mtimeMs}`];
  }));
}

/** A failed fetch leaves its pack behind. One that still grows belongs to another git process. */
async function removeAbandonedPacks(dir, before) {
  const added = [...unfinishedPacks(dir)].filter(([path]) => !before.has(path));
  if (!added.length) return;
  await delay(PACK_IDLE_MS);
  const now = unfinishedPacks(dir);
  for (const [path, state] of added) {
    if (now.get(path) === state) rmSync(path, { force: true });
  }
}

/** Runs `task` one at a time. Calls made during a run share one more, which knows also what is new since then. */
function oneAtATime(task) {
  let last = Promise.resolve();
  let next = null; // the run that has not begun yet
  return () => {
    next ??= last.then(() => {
      next = null;
      return task();
    });
    last = next.catch(() => {});
    return next;
  };
}

/** Opens a work tree, a linked work tree or a bare repository. */
export async function openRepository(path, options) {
  const cwd = resolve(path);
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`No such directory: ${cwd}`);
  const gitDir = existsSync(join(cwd, '.git')) ? join(cwd, '.git') : cwd;
  const location = { gitDir, cwd };
  let shallowFile;
  try {
    let format;
    [format, shallowFile] = lines(await git(location,
      ['rev-parse', '--show-object-format', '--path-format=absolute', '--git-path', 'shallow']));
    if (format !== 'sha1') throw new Error(`unsupported object format ${format}`);
    const filter = await gitOrNull(location, ['config', '--get', 'remote.origin.partialclonefilter']);
    if (filter?.includes('tree:')) throw new Error('clones without trees are not supported, use --filter=blob:none');
  } catch (error) {
    throw new Error(`Cannot open ${cwd}: ${error.message}`, { cause: error });
  }
  return new Repository(location, shallowFile, options);
}

class Repository {
  #location;
  #shallowFile;
  #fetchTimeoutMs;
  #sizeWaitMs;
  #log;
  #history = { fingerprint: null };
  #extensions = { sha: null, shares: new Map() };
  #sizes = new Map(); // blob id -> bytes
  #changes = new Map(); // commit -> { parent, bytes, unknown }: what it changed, see totals.mjs
  #totals = { history: null }; // the last answer of versionSizes(), when nothing was missing in it
  #fileChanges = new Map(); // commit -> { parent, added, changed, removed }: which files, see changes.mjs
  #fileNumbers = new Map(); // path -> the number that stands for it there
  #versionSizes = oneAtATime(() => this.#countVersions());
  #fileHistory = oneAtATime(() => this.#readFileHistory());
  #queue = Promise.resolve(); // everything that talks to the remote, one at a time
  #reads = new Set(); // file lists being prepared
  #refreshing = null;
  #refreshedAt = null;

  constructor(location, shallowFile, { fetchTimeoutMs = FETCH_TIMEOUT_MS, sizeWaitMs = SIZE_WAIT_MS, log = () => {} } = {}) {
    this.#location = location;
    this.#shallowFile = shallowFile;
    this.#fetchTimeoutMs = fetchTimeoutMs;
    this.#sizeWaitMs = sizeWaitMs;
    this.#log = log;
  }

  async versions() {
    const { defaultSha, defaultBranch, versions } = await this.#loadHistory();
    return { defaultSha, defaultBranch, refreshedAt: this.#refreshedAt, versions };
  }

  /**
   * Files of a version, or null when no branch or tag leads to it.
   * `signal` tells that nobody waits for the answer any more.
   */
  files(sha, signal) {
    return this.#read(async () => {
      if (!(await this.#isKnown(sha))) return null;
      const tree = await this.#tree(sha);
      await this.#loadSizes(sha, tree, signal);
      return { sha, files: sortByPath(tree).map((file) => ({ path: file.path, id: file.oid, size: this.#sizeOf(file) })) };
    });
  }

  /**
   * The size of every version: the sum of its files, null when some of them are not in the clone.
   * Nothing is fetched for this.
   */
  versionSizes() {
    return this.#versionSizes();
  }

  /** What every commit did to which files, compared with its first parent; see describeChanges(). */
  fileHistory() {
    return this.#fileHistory();
  }

  /** Shares of extensions in the newest version of the default branch. Needs no file contents. */
  async extensionShares() {
    const sha = await this.#defaultSha();
    if (sha !== this.#extensions.sha) {
      this.#extensions = { sha, shares: sha ? extensionShares(await this.#tree(sha)) : new Map() };
    }
    return this.#extensions.shares;
  }

  /**
   * Fetches from origin. A call made while another one is under way shares its result.
   * File lists already asked for go first, so that they need not wait for the refresh.
   */
  refresh() {
    this.#refreshing ??= Promise.allSettled(this.#reads)
      .then(() => this.#enqueue(() => this.#fetchRefs()))
      .finally(() => {
        this.#refreshing = null;
      });
    return this.#refreshing;
  }

  #read(task) {
    const result = task().finally(() => this.#reads.delete(result));
    this.#reads.add(result);
    return result;
  }

  #git(args, options) {
    return git(this.#location, args, options);
  }

  #enqueue(task) {
    const result = this.#queue.then(task);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #network(args, input) {
    const packs = (await this.#git(['rev-parse', '--path-format=absolute', '--git-path', 'objects/pack'])).toString().trim();
    const before = unfinishedPacks(packs);
    try {
      return await this.#git([...HTTP_STALL, ...args], { input, network: true, timeoutMs: this.#fetchTimeoutMs });
    } catch (error) {
      await removeAbandonedPacks(packs, before);
      throw error;
    }
  }

  // --- versions

  async #readRefs() {
    const output = await this.#git(['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags']);
    const refs = lines(output).map((line) => {
      const [name, oid, type, peeledOid, peeledType, symref] = line.split('\0');
      if (type === 'commit') return { name, symref, commit: oid };
      if (type === 'tag' && peeledType === 'commit') return { name, symref, commit: peeledOid };
      return { name, symref, commit: null, nestedTag: peeledType === 'tag' ? oid : null };
    });
    const nested = refs.filter((ref) => ref.nestedTag);
    if (nested.length) {
      const input = nested.map((ref) => `${ref.nestedTag}^{commit}\n`).join('');
      const resolved = lines(await this.#git(['cat-file', '--batch-check=%(objectname)'], { input }));
      nested.forEach((ref, i) => {
        if (SHA.test(resolved[i])) ref.commit = resolved[i];
      });
    }
    return refs;
  }

  async #readHead() {
    const [symref, commit] = await Promise.all([
      gitOrNull(this.#location, ['symbolic-ref', '--quiet', 'HEAD']),
      gitOrNull(this.#location, ['rev-parse', '--quiet', '--verify', 'HEAD^{commit}']),
    ]);
    return { symref: symref?.toString().trim() ?? '', commit: commit?.toString().trim() ?? null };
  }

  async #loadHistory() {
    const refs = await this.#readRefs();
    const hasOriginHead = refs.some((ref) => ref.name === ORIGIN_HEAD && ref.commit);
    const head = hasOriginHead ? null : await this.#readHead();
    // Where a shallow clone ends: deepening it changes the history, but no branch.
    const shallow = await readFile(this.#shallowFile, 'utf8').catch(() => '');
    const fingerprint = JSON.stringify([refs, head, shallow]);
    if (this.#history.fingerprint !== fingerprint) {
      const tips = new Set([...refs, head].map((ref) => ref?.commit).filter(Boolean));
      const commits = tips.size ? await this.#readCommits([...tips]) : [];
      this.#history = {
        fingerprint,
        parents: new Map(commits.map(({ sha, parents }) => [sha, parents])),
        firstParents: new Map(commits.map(({ sha, parents }) => [sha, parents[0]])),
        ...describeHistory(commits, refs, head),
      };
    }
    return this.#history;
  }

  /** The same `defaultSha` as in the list of versions, in most clones without reading the history. */
  async #defaultSha() {
    const refs = await this.#readRefs();
    const originHead = refs.find((ref) => ref.name === ORIGIN_HEAD && ref.commit);
    if (originHead) return originHead.commit;
    if (!refs.some((ref) => ref.name.startsWith('refs/remotes/'))) {
      const { commit } = await this.#readHead();
      if (commit) return commit;
    }
    return (await this.#loadHistory()).defaultSha; // a local branch next to a remote one: ancestry decides
  }

  async #readCommits(tips) {
    const output = await this.#git(
      ['log', '--stdin', '-z', '--date-order', '--encoding=UTF-8', `--format=${LOG_FIELDS.join('%x00')}`],
      { input: tips.join('\n') + '\n' },
    );
    const fields = splitNul(output);
    const commits = [];
    for (let i = 0; i < fields.length; i += LOG_FIELDS.length) {
      const [sha, parents, time, author, subject] = fields.slice(i, i + LOG_FIELDS.length).map(String);
      commits.push({ sha, parents: parents.split(' ').filter(Boolean), time: Number(time), author, subject });
    }
    return commits;
  }

  async #isKnown(sha) {
    return SHA.test(sha) && (await this.#loadHistory()).parents.has(sha);
  }

  // --- files and sizes

  async #tree(sha) {
    return parseTree(await this.#git(['ls-tree', '-r', '-z', '--full-tree', sha]));
  }

  #sizeOf(file) {
    return file.isBlob ? this.#sizes.get(file.oid) ?? null : 0; // a submodule has no content here
  }

  /**
   * Fills #sizes for the files of a version. In a partial clone the missing
   * blobs are fetched first, all in one request. What cannot be fetched stays unknown,
   * and so does what takes too long; that fetch goes on, for the next time.
   */
  async #loadSizes(sha, files, signal) {
    const wanted = new Set(files.filter((file) => file.isBlob && !this.#sizes.has(file.oid)).map((file) => file.oid));
    if (!wanted.size) return;
    let missing = await this.#missingBlobs(sha, wanted);
    if (missing.length) {
      const absent = new Set(missing); // `wanted` may change before the queue gets there
      const fetched = this.#enqueue(() => (signal?.aborted ? [...absent] : this.#fetchBlobs(sha, absent)));
      let timer;
      const tooLong = new Promise((resolve) => {
        timer = setTimeout(resolve, this.#sizeWaitMs, missing);
      });
      missing = await Promise.race([fetched, tooLong]).finally(() => clearTimeout(timer));
    }
    // Asking for the size of a missing blob is an error, so those are left out.
    for (const oid of missing) wanted.delete(oid);
    if (!wanted.size) return;
    const output = await this.#git(
      ['cat-file', '--batch-check=%(objectname) %(objectsize)', '--buffer'],
      { input: [...wanted].join('\n') + '\n' },
    );
    for (const line of lines(output)) {
      const [oid, size] = line.split(' ');
      if (/^\d+$/.test(size)) this.#sizes.set(oid, Number(size));
    }
  }

  async #missingBlobs(sha, wanted) {
    const output = await this.#git(['rev-list', '--objects', '--no-object-names', '--no-walk', '--missing=print', sha]);
    return lines(output).filter((line) => line.startsWith('?')).map((line) => line.slice(1)).filter((oid) => wanted.has(oid));
  }

  /** Returns the blobs that are still missing afterwards. */
  async #fetchBlobs(sha, wanted) {
    const missing = await this.#missingBlobs(sha, wanted); // an earlier request may have brought them
    if (!missing.length || !(await this.#isPartialClone())) return missing;
    try {
      await this.#network(
        ['-c', 'fetch.negotiationAlgorithm=noop', 'fetch', 'origin', '--no-tags', '--no-write-fetch-head',
          '--recurse-submodules=no', '--filter=blob:none', '--no-auto-gc', '--stdin'],
        missing.join('\n') + '\n',
      );
      return [];
    } catch (error) {
      this.#log(`${missing.length} file sizes unavailable: ${error.message}`);
      return missing;
    }
  }

  async #isPartialClone() {
    const value = await gitOrNull(this.#location, ['config', '--type=bool', '--get', 'remote.origin.promisor']);
    return value?.toString().trim() === 'true';
  }

  // --- what commits changed

  async #countVersions() {
    const history = await this.#loadHistory();
    if (this.#totals.history !== history) {
      const { firstParents } = history;
      await Promise.all([this.#loadAllSizes(), this.#loadChanges(firstParents)]);
      for (const change of this.#changes.values()) settle(change, this.#sizes);
      const sizes = [...totalSizes(firstParents, this.#changes)].map(([sha, size]) => ({ sha, size }));
      if (sizes.some(({ size }) => size === null)) return { sizes };
      this.#totals = { history, sizes };
    }
    return { sizes: this.#totals.sizes };
  }

  /** Fills #sizes with everything that the clone has. */
  async #loadAllSizes() {
    const objects = await this.#git(['cat-file', '--batch-all-objects', '--unordered', '--buffer',
      '--batch-check=%(objecttype) %(objectname) %(objectsize)']);
    for (const line of linesOf(objects)) {
      if (!line.startsWith('blob ')) continue;
      const [, oid, size] = line.split(' ');
      if (!this.#sizes.has(oid)) this.#sizes.set(oid, Number(size));
    }
  }

  /** Makes #changes hold exactly the given commits. */
  async #loadChanges(firstParents) {
    // Submodules have no size, and for their settings git would read a file that a clone may lack.
    const options = ['--raw', '--no-abbrev', '--ignore-submodules=all'];
    for await (const { commits, output } of this.#newChanges(this.#changes, firstParents, options)) {
      const changes = readChanges(output);
      for (const [sha, parent] of commits) {
        const change = { parent, bytes: 0, unknown: [], ...changes.get(sha) }; // git says nothing about a commit without changes
        settle(change, this.#sizes); // the sooner, the less has to be remembered
        this.#changes.set(sha, change);
      }
    }
  }

  async #readFileHistory() {
    const { parents, firstParents } = await this.#loadHistory();
    // Whatever the settings say, a submodule is a file like any other; reading them could need a file that a clone may lack.
    const options = ['--name-status', '-z', '--ignore-submodules=none'];
    for await (const { commits, output } of this.#newChanges(this.#fileChanges, firstParents, options)) {
      const changes = readFileChanges(output, this.#fileNumbers);
      for (const [sha, parent] of commits) {
        this.#fileChanges.set(sha, { parent, added: [], changed: [], removed: [], ...changes.get(sha) });
      }
    }
    return describeChanges(parents, this.#fileChanges, this.#fileNumbers);
  }

  /**
   * Removes from `known` (commit -> { parent, ... }) what is not among the given commits any more, then gives
   * in parts what git says about those that are not there yet, each compared with its first parent.
   */
  async *#newChanges(known, firstParents, options) {
    for (const [sha, { parent }] of known) {
      if (!firstParents.has(sha) || firstParents.get(sha) !== parent) known.delete(sha);
    }
    const added = [...firstParents].filter(([sha]) => !known.has(sha));
    for (let start = 0; start < added.length; start += COMMITS_AT_ONCE) {
      const commits = added.slice(start, start + COMMITS_AT_ONCE);
      const input = commits.map(([sha, parent]) => (parent ? `${sha} ${parent}\n` : `${sha}\n`)).join('');
      yield { commits, output: await this.#git(['diff-tree', '--stdin', '-r', '--root', '--no-renames', ...options], { input }) };
    }
  }

  // --- refresh

  async #fetchRefs() {
    const before = JSON.stringify(await this.#readRefs());
    if (!(await gitOrNull(this.#location, ['config', '--get', 'remote.origin.url']))) {
      this.#refreshedAt = new Date().toISOString();
      return { changed: false, refreshedAt: this.#refreshedAt };
    }
    // --force lets a tag moved on the remote move here as well. The configured refspecs
    // would apply next to those given here, were it not for the empty --refmap.
    await this.#network(['fetch', '--prune', '--tags', '--force', '--no-write-fetch-head',
      '--recurse-submodules=no', '--refmap=', '--', 'origin', ...(await this.#fetchRefspecs())]);
    let refs = await this.#readRefs();
    if (!refs.some((ref) => ref.name === ORIGIN_HEAD)) {
      // Missing, or left pointing at a branch that is gone.
      await this.#network(['remote', 'set-head', 'origin', '--auto']).catch(() => {});
      refs = await this.#readRefs();
    }
    this.#refreshedAt = new Date().toISOString();
    return { changed: JSON.stringify(refs) !== before, refreshedAt: this.#refreshedAt };
  }

  /**
   * The configured refspecs, without those that would write outside refs/remotes/.
   * Branches are always fetched, also into a bare or mirror clone.
   */
  async #fetchRefspecs() {
    const output = await gitOrNull(this.#location, ['config', '--get-all', 'remote.origin.fetch']);
    const configured = output ? lines(output) : [];
    const safe = configured.filter((refspec) => refspec.split(':')[1]?.startsWith('refs/remotes/'));
    const hasBranches = safe.some((refspec) => /^\+?refs\/(heads\/|\*)/.test(refspec));
    if (!hasBranches) safe.push('+refs/heads/*:refs/remotes/origin/*');
    return [...safe, ...configured.filter((refspec) => refspec.startsWith('^'))];
  }
}
