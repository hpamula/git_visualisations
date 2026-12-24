// Which files every commit added, changed and removed.
import { linesOf } from './git.mjs';

const COMMIT = /^[0-9a-f]{40}$/;
const KINDS = { A: 'added', D: 'removed' }; // everything else is a change of a file that stays

/**
 * @param {Buffer} output of `git diff-tree --stdin -r --root --name-status -z --no-renames`
 * @param {Map<string, number>} numbers of all files seen so far, by their paths with one character per byte;
 *   those of new files are added
 * @returns {Map<string, {added: number[], changed: number[], removed: number[]}>} commit -> numbers of files;
 *   commits without changes are left out
 */
export function readFileChanges(output, numbers) {
  const changes = new Map();
  let change;
  let kind = null; // known when the next field is a path
  for (const field of linesOf(output, Infinity, 0)) {
    if (kind) {
      if (!numbers.has(field)) numbers.set(field, numbers.size);
      change[kind].push(numbers.get(field));
      kind = null;
    } else if (COMMIT.test(field)) changes.set(field, change = { added: [], changed: [], removed: [] });
    else kind = KINDS[field] ?? 'changed';
  }
  return changes;
}

/**
 * @param {Map<string, string[]>} parents of all commits
 * @param {Map<string, {added, changed, removed}>} changes of the same commits
 * @param {Map<string, number>} numbers see readFileChanges()
 * @returns {{paths: string[], commits: {sha, parents, added: number[], changed: number[], removed: number[]}[]}}
 *   with indexes into `paths`. Two files whose names look alike there keep an index each, and a file may be
 *   left that none of the commits has.
 */
export function describeChanges(parents, changes, numbers) {
  return {
    paths: [...numbers.keys()].map((path) => Buffer.from(path, 'latin1').toString('utf8')),
    commits: [...parents].map(([sha, list]) => {
      const { added, changed, removed } = changes.get(sha);
      return { sha, parents: list, added, changed, removed };
    }),
  };
}
