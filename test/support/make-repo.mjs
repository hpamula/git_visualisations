#!/usr/bin/env node
// Builds made-up repositories for tests and for trying the tool out.
//
//   node test/support/make-repo.mjs <new directory>                 every odd case
//   node test/support/make-repo.mjs <new directory> 3000 2000       files, commits
//
// The history is written with `git fast-import`, so it is quick, has names that a file
// system could refuse, and gives the same commit ids every time. No files are checked out.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const START = 1_700_000_000;
const REGULAR = '100644';
const EXECUTABLE = '100755';
const SYMLINK = '120000';
export const SUBMODULE = '160000';

/** Path given as bytes where the name is not valid UTF-8. */
const NOT_UTF8 = Buffer.concat([Buffer.from('names/caf'), Buffer.from([0xe9]), Buffer.from('.txt')]);
const NOT_UTF8_TWIN = Buffer.concat([Buffer.from('names/caf'), Buffer.from([0xe8]), Buffer.from('.txt')]);

export const BIG_FILE_SIZE = 3 * 1024 * 1024 + 17;

/** Files of the first commit on main: [path, content, mode]. */
export const ODD_FILES = [
  ['README.md', '# Example\n'],
  ['empty.txt', ''],
  ['big.bin', Buffer.alloc(BIG_FILE_SIZE, 'made-up content ')],
  ['run.sh', '#!/bin/sh\n', EXECUTABLE],
  ['link', 'README.md', SYMLINK],
  ['vendor/library', '1234567890123456789012345678901234567890', SUBMODULE],
  ...Array.from({ length: 9 }, (_, i) => {
    const directories = Array.from({ length: i + 1 }, (__, level) => `level${level + 1}`);
    return [`${directories.join('/')}/depth${i + 1}.txt`, `${i + 1}\n`.repeat(i + 1)];
  }),
  ['names/with space.txt', 'space\n'],
  ['names/ leading and trailing ', 'spaces\n'],
  ['names/zażółć gęślą jaźń.txt', 'diacritics\n'],
  ['names/<img src=x onerror=alert(1)>.html', 'markup\n'],
  ['names/two\nlines.txt', 'newline\n'],
  ['names/tab\tand "quotes" \\.txt', 'quoting\n'],
  ['-rf', 'dash\n'],
  ['--output=pwned', 'option\n'],
  [':(exclude)*', 'pathspec\n'],
  [NOT_UTF8, 'latin-1\n'],
  [NOT_UTF8_TWIN, 'latin-1 too\n'],
];

/** C-style quoting with every byte in octal, which fast-import accepts for any path. */
const quote = (path) => `"${[...Buffer.from(path)].map((byte) => `\\${byte.toString(8).padStart(3, '0')}`).join('')}"`;

/** The part of a fast-import commit that changes files; a submodule has its commit id as content. */
function fileChanges(files, remove) {
  return [
    ...remove.map((path) => `D ${quote(path)}\n`),
    ...files.flatMap(([path, content, mode = REGULAR]) => (mode === SUBMODULE
      ? [`M ${mode} ${content} ${quote(path)}\n`]
      : [`M ${mode} inline ${quote(path)}\ndata ${Buffer.byteLength(content)}\n`, content, '\n'])),
  ];
}

class Stream {
  #parts = [];
  #marks = new Map();
  #time = START;

  #add(...parts) {
    for (const part of parts) this.#parts.push(Buffer.from(part));
  }

  #data(content) {
    const bytes = Buffer.from(content);
    this.#add(`data ${bytes.length}\n`, bytes, '\n');
  }

  /** @param {{name?, ref, subject, parents?: string[], files?: any[], remove?: any[], author?}} commit */
  commit({ name, ref, subject, parents = [], files = [], remove = [], author = 'Ada Example' }) {
    const mark = this.#marks.size + 1;
    this.#marks.set(name ?? `#${mark}`, mark);
    this.#time += 60;
    // Without a parent the branch must be cleared, or fast-import would continue it.
    if (!parents.length) this.#add(`reset ${ref}\n`);
    this.#add(`commit ${ref}\nmark :${mark}\ncommitter ${author} <someone@example.com> ${this.#time} +0000\n`);
    this.#data(subject);
    parents.forEach((parent, i) => this.#add(`${i ? 'merge' : 'from'} ${this.#ref(parent)}\n`));
    this.#add(...fileChanges(files, remove), '\n');
  }

  #ref(name) {
    return `:${this.#marks.get(name)}`;
  }

  branch(ref, name) {
    this.#add(`reset ${ref}\nfrom ${this.#ref(name)}\n\n`);
  }

  tag(tag, name) {
    this.#add(`tag ${tag}\nfrom ${this.#ref(name)}\ntagger Ada Example <someone@example.com> ${this.#time} +0000\n`);
    this.#data(`Release ${tag}`);
  }

  /** Writes everything to the repository and returns {name: sha} for the named commits. */
  importInto(dir) {
    const marksFile = join(dir, '.git', 'made-up-marks');
    gitIn(dir, ['fast-import', '--quiet', '--force', `--export-marks=${marksFile}`], Buffer.concat(this.#parts));
    const shas = new Map(readFileSync(marksFile, 'utf8').trim().split('\n').map((line) => line.slice(1).split(' ')));
    unlinkSync(marksFile);
    return Object.fromEntries([...this.#marks].filter(([name]) => !name.startsWith('#')).map(([name, mark]) => [name, shas.get(String(mark))]));
  }
}

// A git hook sets GIT_DIR and the like, which would lead to the wrong repository.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));

/** Runs git in a repository without the user's own configuration. */
export function gitIn(dir, args, input) {
  return execFileSync('git', args, {
    cwd: dir,
    input,
    encoding: 'utf8',
    env: { ...cleanEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

function init(dir) {
  mkdirSync(dir, { recursive: true });
  gitIn(dir, ['init', '--quiet', '--initial-branch=main']);
  // Lets tests clone it over file:// with --filter=blob:none.
  gitIn(dir, ['config', 'uploadpack.allowFilter', 'true']);
  gitIn(dir, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
}

/** Adds one commit on top of a branch and returns its id. */
export function addCommit(dir, { ref = 'refs/heads/main', subject = 'Another change', files = [], remove = [], time = START + 1_000_000 }) {
  const parent = gitIn(dir, ['rev-parse', '--verify', ref]);
  const header = `commit ${ref}\ncommitter Ada Example <someone@example.com> ${time} +0000\n`
    + `data ${Buffer.byteLength(subject)}\n${subject}\nfrom ${parent}\n`;
  gitIn(dir, ['fast-import', '--quiet'], Buffer.concat([header, ...fileChanges(files, remove)].map((part) => Buffer.from(part))));
  return gitIn(dir, ['rev-parse', '--verify', ref]);
}

/**
 * A small repository with every odd case. Returns the ids of its commits:
 *
 *   first - second - third - merge - last   main; v1 (annotated) at second, v2 at last
 *              \              /
 *               feature1 - feature2         merged and deleted
 *                    \
 *                     open1 - open2         open/work, not merged
 *                       \
 *                        option             --upload-pack=pwned
 */
export function makeRepo(dir) {
  init(dir);
  const main = 'refs/heads/main';
  const stream = new Stream();
  stream.commit({ name: 'first', ref: main, subject: 'Add odd files', files: ODD_FILES });
  stream.commit({
    name: 'second',
    ref: main,
    subject: 'Change, add and remove files',
    parents: ['first'],
    author: 'Zoë Przykładowa',
    files: [
      ['README.md', '# Example\n\nLonger now.\n'], // grows
      ['level1/depth1.txt', '9\n'], // same size, other content
      ['src/app.mjs', 'console.log("hello");\n'],
      ['src/Zebra.mjs', 'z\n'],
      ['src/apple/seed.mjs', 'seed\n'],
      ['run.sh', '#!/bin/sh\n', REGULAR], // mode only
    ],
    remove: ['level1/level2/depth2.txt'],
  });
  stream.commit({ name: 'feature1', ref: 'refs/heads/feature', subject: 'Start a feature', parents: ['second'], files: [['feature/a.txt', 'a\n']] });
  stream.commit({ name: 'third', ref: main, subject: '<b>Markup</b> & "quotes"', parents: ['second'], files: [['src/app.mjs', '//\n']] });
  stream.commit({ name: 'open1', ref: 'refs/heads/open/work', subject: 'Unmerged work', parents: ['feature1'], files: [['open/one.txt', '1\n']] });
  stream.commit({ name: 'feature2', ref: 'refs/heads/feature', subject: 'Finish the feature', parents: ['feature1'], files: [['feature/b.txt', 'b\n']] });
  stream.commit({ name: 'option', ref: 'refs/heads/--upload-pack=pwned', subject: 'Branch named like an option', parents: ['open1'], files: [['option.txt', 'o\n']] });
  stream.commit({ name: 'open2', ref: 'refs/heads/open/work', subject: 'More unmerged work', parents: ['open1'], files: [['open/two.txt', '2\n']] });
  stream.commit({ name: 'merge', ref: main, subject: 'Merge feature', parents: ['third', 'feature2'], files: [['feature/a.txt', 'a\n'], ['feature/b.txt', 'b\n']] });
  stream.commit({ name: 'last', ref: main, subject: 'Last change', parents: ['merge'], files: [['CHANGES.md', 'v2\n']] });
  stream.tag('v1', 'second');
  stream.branch('refs/tags/v2', 'last');
  const commits = stream.importInto(dir);
  gitIn(dir, ['update-ref', '-d', 'refs/heads/feature']);
  return commits;
}

/** A repository with the given commits, each as for Stream.commit(). Returns the ids of the named ones. */
export function makeHistory(dir, commits) {
  init(dir);
  const stream = new Stream();
  for (const commit of commits) stream.commit({ ref: 'refs/heads/main', subject: commit.name, ...commit });
  return stream.importInto(dir);
}

/** A plain repository of the given size. Returns the id of its newest commit. */
export function makeLargeRepo(dir, { files = 3000, commits = 2000 } = {}) {
  init(dir);
  const pathOf = (i) => {
    const directories = Array.from({ length: i % 7 }, (_, level) => `dir${(i >> level) % 5}`);
    return [...directories, `file${i}.txt`].join('/');
  };
  const stream = new Stream();
  const all = Array.from({ length: files }, (_, i) => [pathOf(i), `file ${i}\n`.repeat(1 + ((i * 37) % 900))]);
  stream.commit({ name: '0', ref: 'refs/heads/main', subject: 'Add all files', files: all });
  for (let i = 1; i < commits; i++) {
    stream.commit({
      name: String(i),
      ref: 'refs/heads/main',
      subject: `Change number ${i}`,
      parents: [String(i - 1)],
      files: [[pathOf((i * 13) % files), `change ${i}\n`.repeat(1 + (i % 50))]],
    });
  }
  return stream.importInto(dir)[String(commits - 1)];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, files, commits] = process.argv.slice(2);
  if (!dir) {
    console.error('Usage: make-repo.mjs <new directory> [<files> <commits>]');
    process.exit(1);
  }
  if (existsSync(dir) && readdirSync(dir).length) {
    console.error(`Not empty: ${resolve(dir)}`);
    process.exit(1);
  }
  if (files) makeLargeRepo(resolve(dir), { files: Number(files), commits: Number(commits ?? 2000) });
  else makeRepo(resolve(dir));
  console.log(resolve(dir));
}
