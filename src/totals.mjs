// How large whole versions are, counted from what each commit changed instead of from every file list.
import { linesOf } from './git.mjs';

const COMMIT = /^[0-9a-f]{40}$/;
const NO_BLOB = /^0+$/;
const SUBMODULE = '160000'; // has no content here
const BEFORE_PATH = 97; // characters: two modes and two ids

/**
 * What each commit changed. Commits without changes are left out.
 * @param {Buffer} output of `git diff-tree --stdin -r --root --raw --no-abbrev --no-renames`
 * @returns {Map<string, {bytes: number, unknown: [string, 1 | -1][]}>} commit -> how much larger it made the
 *   files, and the blobs that came (1) or went (-1) but are not in `bytes` yet: at first all of them
 */
export function readChanges(output) {
  const changes = new Map();
  let unknown;
  const add = (mode, oid, sign) => {
    if (mode !== SUBMODULE && !NO_BLOB.test(oid)) unknown.push([oid, sign]);
  };
  for (const line of linesOf(output, BEFORE_PATH)) {
    if (line.startsWith(':')) {
      const [oldMode, newMode, oldId, newId] = line.slice(1).split(' ');
      add(oldMode, oldId, -1);
      add(newMode, newId, 1);
    } else if (COMMIT.test(line)) changes.set(line, { bytes: 0, unknown: unknown = [] });
  }
  return changes;
}

/** Counts in the blobs whose size is known by now. */
export function settle(change, sizes) {
  if (!change.unknown.length) return;
  change.unknown = change.unknown.filter(([oid, sign]) => {
    const size = sizes.get(oid);
    if (size !== undefined) change.bytes += sign * size;
    return size === undefined;
  });
}

/**
 * @param {Map<string, string|undefined>} firstParents of all commits, children before parents
 * @param {Map<string, {bytes, unknown}>} changes of commits against their first parents
 * @returns {Map<string, number|null>} commit -> bytes, null when the size of some file is unknown
 */
export function totalSizes(firstParents, changes) {
  const totals = new Map();
  for (const [sha, parent] of [...firstParents].reverse()) {
    const before = totals.get(parent) ?? { bytes: 0, unknown: 0 };
    const change = changes.get(sha) ?? { bytes: 0, unknown: [] };
    totals.set(sha, {
      bytes: before.bytes + change.bytes,
      unknown: change.unknown.reduce((sum, [, sign]) => sum + sign, before.unknown),
    });
  }
  return new Map([...totals].map(([sha, { bytes, unknown }]) => [sha, unknown ? null : bytes]));
}
