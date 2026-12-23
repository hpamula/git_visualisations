// One git clone, read-only apart from fetching: remote-tracking branches, tags and
// missing objects. The working tree and local branches are never touched.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { git, gitOrNull, splitNul } from './git.mjs';
import { describeHistory } from './history.mjs';
import { compareTrees, parseTree, sortByPath } from './tree.mjs';

const FETCH_TIMEOUT_MS = 120_000;
const RETRY_AFTER_TIMEOUT_MS = 30_000;
const SHA = /^[0-9a-f]{40}$/;
const ORIGIN_HEAD = 'refs/remotes/origin/HEAD';
const REF_FORMAT = ['refname', 'objectname', 'objecttype', '*objectname', '*objecttype', 'symref']
  .map((field) => `%(${field})`).join('%00');
const LOG_FIELDS = ['%H', '%P', '%ct', '%an', '%s'];

const lines = (buffer) => buffer.toString('utf8').split('\n').filter(Boolean);

/** Opens a work tree, a linked work tree or a bare repository. */
export async function openRepository(path, options) {
  const cwd = resolve(path);
  const gitDir = [join(cwd, '.git'), cwd].find((candidate) => existsSync(candidate));
  if (!gitDir) throw new Error(`No such directory: ${cwd}`);
  let format;
  try {
    format = (await git({ gitDir, cwd }, ['rev-parse', '--show-object-format'])).toString().trim();
  } catch (error) {
    throw new Error(`Not a git repository: ${cwd}`, { cause: error });
  }
  if (format !== 'sha1') throw new Error(`Unsupported object format ${format}: ${cwd}`);
  return new Repository({ gitDir, cwd }, options);
}

class Repository {
  #location;
  #fetchTimeoutMs;
  #log;
  #history = { fingerprint: null };
  #sizes = new Map(); // blob id -> bytes
  #queue = Promise.resolve(); // everything that talks to the remote, one at a time
  #refreshing = null;
  #refreshedAt = null;
  #retryAt = 0;

  constructor(location, { fetchTimeoutMs = FETCH_TIMEOUT_MS, log = () => {} } = {}) {
    this.#location = location;
    this.#fetchTimeoutMs = fetchTimeoutMs;
    this.#log = log;
  }

  async versions() {
    const { defaultSha, defaultBranch, versions } = await this.#loadHistory();
    return { defaultSha, defaultBranch, refreshedAt: this.#refreshedAt, versions };
  }

  /** Files of a version, or null when no branch or tag leads to it. */
  async files(sha) {
    if (!(await this.#isKnown([sha]))) return null;
    const tree = await this.#tree(sha);
    await this.#loadSizes([sha], tree);
    return { sha, files: sortByPath(tree).map((file) => ({ path: file.path, size: this.#sizeOf(file) })) };
  }

  /** Every file of both versions with its status, or null when either is unknown. */
  async compare(from, to) {
    if (!(await this.#isKnown([from, to]))) return null;
    const [fromTree, toTree] = await Promise.all([this.#tree(from), this.#tree(to)]);
    await this.#loadSizes([from, to], [...fromTree, ...toTree]);
    return { from, to, files: compareTrees(fromTree, toTree, (file) => this.#sizeOf(file)) };
  }

  /** Fetches from origin. A call made while another one is under way shares its result. */
  refresh() {
    this.#refreshing ??= this.#enqueue(() => this.#fetchRefs()).finally(() => {
      this.#refreshing = null;
    });
    return this.#refreshing;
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
    try {
      const output = await this.#git(args, { input, network: true, timeoutMs: this.#fetchTimeoutMs });
      this.#retryAt = 0;
      return output;
    } catch (error) {
      if (error.timedOut) this.#retryAt = Date.now() + RETRY_AFTER_TIMEOUT_MS;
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
    const fingerprint = JSON.stringify([refs, head]);
    if (this.#history.fingerprint !== fingerprint) {
      const tips = new Set([...refs, head].map((ref) => ref?.commit).filter(Boolean));
      const commits = tips.size ? await this.#readCommits([...tips]) : [];
      this.#history = {
        fingerprint,
        known: new Set(commits.map((commit) => commit.sha)),
        ...describeHistory(commits, refs, head),
      };
    }
    return this.#history;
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

  async #isKnown(shas) {
    if (!shas.every((sha) => SHA.test(sha))) return false;
    const { known } = await this.#loadHistory();
    return shas.every((sha) => known.has(sha));
  }

  // --- files and sizes

  async #tree(sha) {
    return parseTree(await this.#git(['ls-tree', '-r', '-z', '--full-tree', sha]));
  }

  #sizeOf(file) {
    return file.isBlob ? this.#sizes.get(file.oid) ?? null : 0; // a submodule has no content here
  }

  /**
   * Fills #sizes for the files of the given versions. In a partial clone the missing
   * blobs are fetched first, all in one request. What cannot be fetched stays unknown.
   */
  async #loadSizes(shas, files) {
    const wanted = new Set(files.filter((file) => file.isBlob && !this.#sizes.has(file.oid)).map((file) => file.oid));
    if (!wanted.size) return;
    let missing = await this.#missingBlobs(shas, wanted);
    if (missing.length) missing = await this.#enqueue(() => this.#fetchBlobs(shas, wanted));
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

  async #missingBlobs(shas, wanted) {
    const output = await this.#git(['rev-list', '--objects', '--no-object-names', '--no-walk', '--missing=print', ...shas]);
    return lines(output).filter((line) => line.startsWith('?')).map((line) => line.slice(1)).filter((oid) => wanted.has(oid));
  }

  /** Returns the blobs that are still missing afterwards. */
  async #fetchBlobs(shas, wanted) {
    const missing = await this.#missingBlobs(shas, wanted); // an earlier request may have brought them
    if (!missing.length || Date.now() < this.#retryAt || !(await this.#isPartialClone())) return missing;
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

  // --- refresh

  async #fetchRefs() {
    if (!(await gitOrNull(this.#location, ['config', '--get', 'remote.origin.url']))) {
      this.#refreshedAt = new Date().toISOString();
      return { changed: false, refreshedAt: this.#refreshedAt };
    }
    const before = JSON.stringify(await this.#readRefs());
    // --force lets a tag moved on the remote move here as well.
    await this.#network(['fetch', '--prune', '--tags', '--force', '--no-write-fetch-head',
      '--recurse-submodules=no', ...(await this.#fetchSource())]);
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
   * The remote alone (its configured refspecs apply), unless those would write outside refs/remotes/.
   * They would still apply next to refspecs given here, hence the empty --refmap.
   */
  async #fetchSource() {
    const configured = await gitOrNull(this.#location, ['config', '--get-all', 'remote.origin.fetch']);
    const refspecs = configured ? lines(configured) : [];
    const safe = refspecs.length > 0
      && refspecs.every((refspec) => refspec.startsWith('^') || refspec.split(':')[1]?.startsWith('refs/remotes/'));
    return safe ? ['origin'] : ['--refmap=', 'origin', '+refs/heads/*:refs/remotes/origin/*'];
  }
}
