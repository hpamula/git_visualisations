// How much commits changed, read from the output of `git diff-tree --stdin`.

const COMMIT = /^[0-9a-f]{40}$/;
const NO_BLOB = /^0+$/;
const SUBMODULE = '160000';
const [NEWLINE, PLUS, MINUS, BACKSLASH] = Buffer.from('\n+-\\');

/** Parses `--raw --no-abbrev`: Map of commit -> ids of the blobs on both sides of its changes. */
export function parseChangedBlobs(output) {
  const blobs = new Map();
  let ids;
  for (const line of output.toString('latin1').split('\n')) {
    if (COMMIT.test(line)) blobs.set(line, ids = new Set());
    else if (line.startsWith(':')) {
      const [oldMode, newMode, oldId, newId] = line.slice(1).split(' ');
      if (oldMode !== SUBMODULE && !NO_BLOB.test(oldId)) ids.add(oldId);
      if (newMode !== SUBMODULE && !NO_BLOB.test(newId)) ids.add(newId);
    }
  }
  return blobs;
}

/**
 * Parses `-p -U0 --full-index`: Map of commit -> bytes of the lines it added and removed.
 * A binary file counts as a whole, before and after; `sizeOf` tells the size of a blob.
 */
export function parsePatches(output, sizeOf) {
  const changes = new Map();
  let change;
  let ids = [];
  let removedLines = 0; // still to come in this hunk
  let addedLines = 0;
  let side = 'added'; // of the last line
  for (let start = 0; start < output.length;) {
    const newline = output.indexOf(NEWLINE, start);
    const end = newline < 0 ? output.length : newline;
    if (removedLines && output[start] === MINUS) {
      side = 'removed';
      removedLines -= 1;
      change.removed += end - start; // the sign is not counted, but the end of the line is
    } else if (addedLines && output[start] === PLUS) {
      side = 'added';
      addedLines -= 1;
      change.added += end - start;
    } else if (output[start] === BACKSLASH) {
      change[side] -= 1; // "\ No newline at end of file"
    } else {
      const line = output.toString('latin1', start, end);
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      const index = /^index ([0-9a-f]{40})\.\.([0-9a-f]{40})/.exec(line);
      if (hunk) [removedLines, addedLines] = [Number(hunk[1] ?? 1), Number(hunk[2] ?? 1)];
      else if (index) ids = index.slice(1);
      else if (COMMIT.test(line)) changes.set(line, change = { added: 0, removed: 0 });
      else if (line.startsWith('Binary files ')) {
        change.removed += NO_BLOB.test(ids[0]) ? 0 : sizeOf(ids[0]);
        change.added += NO_BLOB.test(ids[1]) ? 0 : sizeOf(ids[1]);
      }
    }
    start = end + 1;
  }
  return changes;
}
