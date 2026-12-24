// The order of files by directories, the same for a version as the server tells it and for a comparison.

const collator = new Intl.Collator('en');
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * In every directory its files first, then its subdirectories, each alphabetically.
 * @param {{path: string, key?: string}[]} files `key` tells apart paths that only look the same; without it such
 *   files keep their order
 */
export function sortByPath(files) {
  return files
    .map((file) => ({ file, names: file.path.split('/'), keys: (file.key ?? file.path).split('/') }))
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
