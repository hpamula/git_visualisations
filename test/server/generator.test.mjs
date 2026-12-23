import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { addCommit, BIG_FILE_SIZE, gitIn, makeLargeRepo, makeRepo } from '../support/make-repo.mjs';
import { tempDir } from './helpers.mjs';

const SCRIPT = fileURLToPath(new URL('../support/make-repo.mjs', import.meta.url));

/** Map of path (one character per byte) -> {mode, type, size}. */
function tree(dir, version) {
  const output = execFileSync('git', ['ls-tree', '-r', '-l', '-z', version], { cwd: dir, encoding: 'latin1' });
  return new Map(output.split('\0').filter(Boolean).map((record) => {
    const tab = record.indexOf('\t');
    const [mode, type, , size] = record.slice(0, tab).split(/ +/);
    return [record.slice(tab + 1), { mode, type, size: Number(size) }];
  }));
}

const bytes = (text) => Buffer.from(text).toString('latin1');
const refs = (dir) => gitIn(dir, ['for-each-ref', '--format=%(refname) %(objectname)']);
const parents = (dir, sha) => gitIn(dir, ['rev-parse', `${sha}^@`]).split('\n');
const runScript = (args, env) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

function assertSound(dir) {
  const { status, stdout, stderr } = spawnSync('git', ['fsck', '--full', '--strict', '--no-progress'], { cwd: dir, encoding: 'utf8' });
  assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: '', stderr: '' });
}

describe('repository with every odd case', () => {
  const dir = join(tempDir({ after }), 'odd');
  const commits = makeRepo(dir);
  const files = tree(dir, commits.first);

  test('git finds no errors in it', () => assertSound(dir));

  test('has files at every depth from 0 to 9, in the first version and in the newest', () => {
    for (const version of [commits.first, commits.last]) {
      const depths = new Set([...tree(dir, version).keys()].map((path) => path.split('/').length - 1));
      assert.deepEqual([...depths].sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    }
  });

  test('has names with a space, diacritics, markup, a newline and a leading dash', () => {
    const paths = [...files.keys()];
    const names = paths.map((path) => path.split('/').at(-1));
    assert.ok(names.some((name) => /\w \w/.test(name)), 'space');
    assert.ok(names.some((name) => /^ .* $/.test(name)), 'space at both ends');
    assert.ok(names.some((name) => name.includes(bytes('żółć'))), 'diacritics');
    assert.ok(names.some((name) => /<img .*onerror=.*>/.test(name)), 'markup');
    assert.ok(names.some((name) => name.includes('\n')), 'newline');
    assert.ok(paths.some((path) => /^-\w/.test(path)), 'short option');
    assert.ok(paths.some((path) => /^--\w+=/.test(path)), 'long option');
  });

  test('has two names outside UTF-8 that look the same once decoded', () => {
    const decoded = [...files.keys()].map((path) => Buffer.from(path, 'latin1').toString('utf8')).filter((path) => path.includes('\ufffd'));
    assert.equal(decoded.length, 2);
    assert.equal(decoded[0], decoded[1]);
  });

  test('has an empty file, one of several MB, an executable, a symbolic link and a submodule', () => {
    assert.deepEqual(files.get('empty.txt'), { mode: '100644', type: 'blob', size: 0 });
    assert.deepEqual(files.get('big.bin'), { mode: '100644', type: 'blob', size: BIG_FILE_SIZE });
    assert.ok(BIG_FILE_SIZE > 2 * 1024 * 1024);
    assert.equal(files.get('run.sh').mode, '100755');
    assert.deepEqual(files.get('link'), { mode: '120000', type: 'blob', size: 'README.md'.length });
    assert.equal(files.get('vendor/library').mode, '160000');
    assert.equal(files.get('vendor/library').type, 'commit');
  });

  test('has a merge, an annotated tag and a lightweight one', () => {
    assert.deepEqual(parents(dir, commits.merge), [commits.third, commits.feature2]);
    assert.equal(gitIn(dir, ['cat-file', '-t', 'refs/tags/v1']), 'tag');
    assert.equal(gitIn(dir, ['rev-parse', 'refs/tags/v1^{commit}']), commits.second);
    assert.equal(gitIn(dir, ['cat-file', '-t', 'refs/tags/v2']), 'commit');
    assert.equal(gitIn(dir, ['rev-parse', 'refs/tags/v2']), commits.last);
  });

  test('has an unmerged branch and one named like an option', () => {
    assert.equal(gitIn(dir, ['symbolic-ref', 'HEAD']), 'refs/heads/main');
    assert.deepEqual(gitIn(dir, ['for-each-ref', '--format=%(refname) %(objectname)', '--no-merged=refs/heads/main', 'refs/heads']).split('\n'), [
      `refs/heads/--upload-pack=pwned ${commits.option}`,
      `refs/heads/open/work ${commits.open2}`,
    ]);
    assert.equal(gitIn(dir, ['rev-parse', 'refs/heads/main']), commits.last);
  });

  test('names every commit it made', () => {
    assert.deepEqual(gitIn(dir, ['rev-list', '--all']).split('\n').sort(), Object.values(commits).sort());
  });
});

test('every run gives the same ids, also from the command line and in another time zone', (t) => {
  const dir = tempDir(t);
  const [one, two, three] = ['one', 'two', 'three'].map((name) => join(dir, name));
  assert.deepEqual(makeRepo(one), makeRepo(two));

  const run = runScript([three], { TZ: 'Asia/Tokyo', GIT_AUTHOR_NAME: 'Somebody Else', GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z' });
  assert.deepEqual([run.status, run.stdout, run.stderr], [0, `${three}\n`, '']);
  assertSound(three);
  assert.equal(refs(two), refs(one));
  assert.equal(refs(three), refs(one));

  const change = { subject: 'Zażółć', files: [['new file.txt', 'new\n']], remove: ['README.md'] };
  assert.equal(addCommit(one, change), addCommit(two, change));
});

test('it leaves alone a repository named by GIT_DIR, as in a git hook', (t) => {
  const dir = tempDir(t);
  const [bystander, target] = [join(dir, 'bystander'), join(dir, 'target')];
  makeLargeRepo(bystander, { files: 1, commits: 1 });
  const before = refs(bystander);
  const run = runScript([target], { GIT_DIR: join(bystander, '.git') });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(refs(bystander), before);
  assert.match(refs(target), /refs\/heads\/open\/work/);
});

test('a commit added to a branch changes only what it was asked to', (t) => {
  const dir = join(tempDir(t), 'repo');
  const { last, open2 } = makeRepo(dir);
  const added = addCommit(dir, { subject: 'Zażółć', files: [['żółć/new.txt', 'ąę\n']], remove: ['-rf'] });
  assert.equal(gitIn(dir, ['rev-parse', 'refs/heads/main']), added);
  assert.equal(gitIn(dir, ['rev-parse', 'refs/heads/open/work']), open2);
  assert.deepEqual(parents(dir, added), [last]);
  assert.equal(gitIn(dir, ['log', '-1', '--format=%s', added]), 'Zażółć');
  const expected = tree(dir, last);
  expected.delete('-rf');
  expected.set(bytes('żółć/new.txt'), { mode: '100644', type: 'blob', size: 5 });
  const byPath = ([a], [b]) => (a < b ? -1 : 1);
  assert.deepEqual([...tree(dir, added)].sort(byPath), [...expected].sort(byPath));
  assertSound(dir);
});

test('a plain repository has the requested size, as a function and from the command line', (t) => {
  const dir = tempDir(t);
  const [one, two] = [join(dir, 'one'), join(dir, 'two')];
  const newest = makeLargeRepo(one, { files: 30, commits: 20 });
  const run = runScript([two, '30', '20']);
  assert.deepEqual([run.status, run.stdout, run.stderr], [0, `${two}\n`, '']);
  assert.equal(refs(one), `refs/heads/main ${newest}`);
  assert.equal(refs(two), refs(one));
  assert.equal(tree(one, newest).size, 30);
  assert.equal(gitIn(one, ['rev-list', '--count', newest]), '20');
  assertSound(one);
});

test('the command refuses a directory that is not empty', (t) => {
  const dir = tempDir(t);
  makeLargeRepo(dir, { files: 1, commits: 1 });
  const before = refs(dir);
  const { status, stderr } = runScript([dir]);
  assert.equal(status, 1);
  assert.match(stderr, /^Not empty: /);
  assert.equal(refs(dir), before);
});

test('without a directory the command explains itself and makes nothing', (t) => {
  const cwd = tempDir(t);
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT], { cwd, encoding: 'utf8' });
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /^Usage: /);
  assert.equal(existsSync(join(cwd, '.git')), false);
});
