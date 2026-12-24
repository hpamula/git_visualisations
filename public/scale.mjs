// How a file's size becomes its bar. Pure functions.

// The parts of a file's bar, from its start: [{ role, from, to }] in bytes. `color` is the role of
// what did not change. null when a size is unknown and there is nothing to draw.
export function parts(file, color) {
  const { status } = file;
  if (!status) return file.size === null ? null : [{ role: color, from: 0, to: file.size }];

  const { fromSize, toSize } = file;
  if (status !== 'added' && fromSize === null) return null;
  if (status !== 'removed' && toSize === null) return null;
  if (status === 'added') return [{ role: 'added', from: 0, to: toSize }];
  if (status === 'removed') return [{ role: 'removed', from: 0, to: fromSize }];
  if (status === 'same') return [{ role: color, from: 0, to: toSize }];

  const common = { role: color, from: 0, to: Math.min(fromSize, toSize) };
  if (fromSize === toSize) return [common];
  return [common, { role: toSize > fromSize ? 'added' : 'removed', from: common.to, to: Math.max(fromSize, toSize) }];
}

// The orders of a list that comes sorted by directories. `rateOf` tells how often a file was changed. By size, the longest bar goes first, files without
// a known size go last, and equal ones stay in the order of directories.
export const orders = {
  directories: (files) => files,
  size: (files) => {
    const sizes = new Map(files.map((file) => [file, parts(file)?.at(-1).to ?? -1]));
    return files.toSorted((a, b) => sizes.get(b) - sizes.get(a));
  },
  frequency: (files, rateOf) => files.toSorted((a, b) => rateOf(b) - rateOf(a)),
};

// The largest size among the drawn files, which is 1 in both scales.
export function largest(files) {
  let max = null;
  for (const file of files) {
    const last = parts(file)?.at(-1);
    if (last && (max === null || last.to > max)) max = last.to;
  }
  return max;
}

// The value of a size, from 0 to 1; `max` is the largest size shown.
export const scales = {
  logarithmic: (size, max) => (max > 0 ? Math.log2(size + 1) / Math.log2(max + 1) : 0),
  linear: (size, max) => (max > 0 ? size / max : 0),
};

// Bars with an indent share one unit: the most px per 1 of value with which every bar still ends within
// `width`. So lengths stay comparable at every depth, and the bar that reaches furthest ends at the edge.
export function unit(bars, width) {
  let most = Infinity;
  for (const { indent, value } of bars) if (value > 0) most = Math.min(most, (width - indent) / value);
  return most === Infinity ? 0 : Math.max(0, most);
}
