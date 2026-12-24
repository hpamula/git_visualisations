// How large whole versions are, counted from what each commit changed instead of from every file list.

const COMMIT = /^[0-9a-f]{40}$/;
const NO_BLOB = /^0+$/;
const SUBMODULE = '160000'; // has no content here

/**
 * @param {Buffer} output of `git diff-tree --stdin -r --root --raw --no-abbrev --no-renames`,
 *   every commit compared with its first parent
 * @param {Map<string, string|undefined>} firstParents of all commits, children before parents
 * @param {Map<string, number>} sizes of blobs; one that is not there is unknown
 * @returns {Map<string, number|null>} commit -> bytes, null when the size of some file is unknown
 */
export function totalSizes(output, firstParents, sizes) {
  const differences = new Map();
  let difference;
  const count = (mode, oid, sign) => {
    if (mode === SUBMODULE || NO_BLOB.test(oid)) return;
    if (sizes.has(oid)) difference.bytes += sign * sizes.get(oid);
    else difference.unknown += sign;
  };
  for (const line of output.toString('latin1').split('\n')) {
    if (line.startsWith(':')) {
      const [oldMode, newMode, oldId, newId] = line.slice(1).split(' ');
      count(oldMode, oldId, -1);
      count(newMode, newId, 1);
    } else if (COMMIT.test(line)) differences.set(line, difference = { bytes: 0, unknown: 0 });
  }

  const totals = new Map();
  for (const [sha, parent] of [...firstParents].reverse()) {
    const { bytes, unknown } = totals.get(parent) ?? { bytes: 0, unknown: 0 };
    const own = differences.get(sha); // git says nothing about a commit without changes
    totals.set(sha, { bytes: bytes + (own?.bytes ?? 0), unknown: unknown + (own?.unknown ?? 0) });
  }
  return new Map([...totals].map(([sha, { bytes, unknown }]) => [sha, unknown ? null : bytes]));
}
