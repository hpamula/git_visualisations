// File lists: parsing, order and comparison. Paths are bytes; `key` keeps them
// losslessly (one character per byte), `path` is what people see.
import { splitNul } from './git.mjs';

const collator = new Intl.Collator('en');
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Parses `git ls-tree -r -z`. */
export function parseTree(buffer) {
  return splitNul(buffer).map((record) => {
    const tab = record.indexOf(9);
    const [mode, type, oid] = record.toString('latin1', 0, tab).split(' ');
    const name = record.subarray(tab + 1);
    return { mode, oid, isBlob: type === 'blob', key: name.toString('latin1'), path: name.toString('utf8') };
  });
}

/** In every directory its files first, then its subdirectories, each alphabetically. */
export function sortByPath(files) {
  return files
    .map((file) => ({ file, names: file.path.split('/'), keys: file.key.split('/') }))
    .sort((a, b) => {
      for (let i = 0; ; i++) {
        const aIsFile = i === a.names.length - 1;
        const bIsFile = i === b.names.length - 1;
        if (aIsFile !== bIsFile) return aIsFile ? -1 : 1;
        const order = collator.compare(a.names[i], b.names[i])
          || byCodeUnit(a.names[i], b.names[i])
          || byCodeUnit(a.keys[i], b.keys[i]);
        if (order || aIsFile) return order;
      }
    })
    .map(({ file }) => file);
}

/** Every file of both trees with its status. */
export function compareTrees(fromTree, toTree, sizeOf) {
  const before = new Map(fromTree.map((file) => [file.key, file]));
  const after = new Map(toTree.map((file) => [file.key, file]));
  const all = [...new Map([...before, ...after]).values()];
  return sortByPath(all).map(({ key, path }) => {
    const from = before.get(key);
    const to = after.get(key);
    let status = 'same';
    if (!from) status = 'added';
    else if (!to) status = 'removed';
    else if (from.oid !== to.oid || from.mode !== to.mode) status = 'changed';
    return { path, status, fromSize: from ? sizeOf(from) : null, toSize: to ? sizeOf(to) : null };
  });
}
