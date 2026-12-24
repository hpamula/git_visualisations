// Which files every commit added, changed and removed.
import { splitNul } from './git.mjs';

const COMMIT = /^[0-9a-f]{40}$/;
const KINDS = { A: 'added', D: 'removed' }; // everything else is a change of a file that stays

/**
 * @param {Buffer} output of `git diff-tree --stdin -r --root --name-status -z --no-renames`,
 *   every commit compared with its first parent
 * @param {Map<string, string[]>} parents of all commits, children before parents
 * @returns {{paths: string[], commits: {sha, parents, added: number[], changed: number[], removed: number[]}[]}}
 *   with indexes into `paths`
 */
export function readFileHistory(output, parents) {
  const commits = new Map([...parents].map(([sha, list]) => [sha, { sha, parents: list, added: [], changed: [], removed: [] }]));
  const indexes = new Map();
  let commit;
  const fields = splitNul(output);
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i].toString('latin1');
    if (COMMIT.test(field)) commit = commits.get(field);
    else {
      const path = fields[++i].toString('utf8');
      if (!indexes.has(path)) indexes.set(path, indexes.size);
      commit[KINDS[field] ?? 'changed'].push(indexes.get(path));
    }
  }
  return { paths: [...indexes.keys()], commits: [...commits.values()] };
}
