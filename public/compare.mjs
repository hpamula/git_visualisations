// Two groups of versions as one list of files: the sum of all their paths. Pure functions.
import { EXTENSION_COLORS } from './extensions.mjs';

const collator = new Intl.Collator('en');
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The order that the server gives to a list: in every directory its files first, then its subdirectories,
// each alphabetically.
function sortByPath(files) {
  return files
    .map((file) => ({ file, names: file.path.split('/') }))
    .sort((a, b) => {
      for (let i = 0; ; i++) {
        const aIsFile = i === a.names.length - 1;
        const bIsFile = i === b.names.length - 1;
        if (aIsFile !== bIsFile) return aIsFile ? -1 : 1;
        const order = collator.compare(a.names[i], b.names[i]) || byCodeUnit(a.names[i], b.names[i]);
        if (order || aIsFile) return order;
      }
    })
    .map(({ file }) => file);
}

function statusOf(copies) {
  if (copies.every(({ group }) => group === 1)) return 'removed';
  if (copies.every(({ group }) => group === 2)) return 'added';
  return copies.every(({ id }) => id === copies[0].id) ? 'same' : 'changed';
}

/**
 * Files are the same when git gives their contents the same id, which is a hash of them.
 * @param {{group: 1 | 2, files: {path, id, size}[]}[]} sides group 1 first
 * @returns {{path, status, copies: {side: number, group, id, size}[], twin: string | null}[]} `status` is
 *   'removed' for files only in group 1, 'added' for those only in group 2, 'same' or 'changed'. `twin` is
 *   another path with the same contents in the group where the file itself is missing.
 */
export function compareGroups(sides) {
  const byPath = new Map();
  const byContents = { 1: new Map(), 2: new Map() };
  sides.forEach(({ group, files }, side) => {
    for (const { path, id, size } of files) {
      if (!byPath.has(path)) byPath.set(path, []);
      byPath.get(path).push({ side, group, id, size });
      if (size !== 0 && !byContents[group].has(id)) byContents[group].set(id, path);
    }
  });
  return sortByPath([...byPath].map(([path, copies]) => {
    const status = statusOf(copies);
    const missingIn = { removed: 2, added: 1 }[status];
    const twin = copies.map(({ id }) => byContents[missingIn]?.get(id)).find(Boolean) ?? null;
    return { path, status, copies, twin };
  }));
}

/** A colour for every side: group 1 begins with that of removed files, group 2 with that of added ones. */
export function sideColors(sides) {
  let others = 0;
  return sides.map(({ group }, index) => {
    const isFirst = sides.findIndex((side) => side.group === group) === index;
    if (isFirst) return group === 1 ? 'removed' : 'added';
    return EXTENSION_COLORS[others++ % EXTENSION_COLORS.length];
  });
}
