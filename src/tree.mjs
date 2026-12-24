// Lists of files as git gives them. Paths are bytes; `key` keeps them
// losslessly (one character per byte), `path` is what people see.
import { splitNul } from './git.mjs';

/** Parses `git ls-tree -r -z`. */
export function parseTree(buffer) {
  return splitNul(buffer).map((record) => {
    const tab = record.indexOf(9);
    const [, type, oid] = record.toString('latin1', 0, tab).split(' ');
    const name = record.subarray(tab + 1);
    return { oid, isBlob: type === 'blob', key: name.toString('latin1'), path: name.toString('utf8') };
  });
}
