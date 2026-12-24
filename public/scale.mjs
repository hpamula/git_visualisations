// How a file's size becomes its bar. Pure functions.

// The size of a file, in a comparison of the largest of its copies whose sizes are known; null when none is.
export function sizeOf(file) {
  const sizes = (file.copies ?? [file]).map(({ size }) => size).filter((size) => size !== null);
  return sizes.length ? Math.max(...sizes) : null;
}

// The bars of a file: [{ at, span, color, size }], with `rateOf` also [{ at, span, color, rate }]. `at` and
// `span` count slots, each as high as the bar of one file. In a comparison group 1 has the first slot and
// group 2 the second one, shared by the versions of the group; files that are the same take both with one
// bar. The bars of rates come below in the same way. `colors` are those of the compared sides.
export function barsOf(file, { color, colors, rateOf }) {
  const { copies, status } = file;
  if (!copies) {
    return [
      { at: 0, span: 1, color, size: file.size },
      ...(rateOf ? [{ at: 1, span: 1, color, rate: rateOf(file) }] : []),
    ];
  }
  const spread = (first, describe) => [1, 2].flatMap((group) => {
    const members = copies.filter((copy) => copy.group === group);
    return members.map((copy, index) => ({
      at: first + group - 1 + index / members.length, span: 1 / members.length, color: colors[copy.side], ...describe(copy),
    }));
  });
  return [
    ...(status === 'same' ? [{ at: 0, span: 2, color: 'muted', size: copies[0].size }] : spread(0, ({ size }) => ({ size }))),
    ...(rateOf ? spread(2, (copy) => ({ rate: rateOf(file, copy) })) : []),
  ];
}

// The orders of a list that comes sorted by directories. By size, the longest bar goes first, files without
// a known size go last, and equal ones stay in the order of directories. `rateOf` tells how often a file
// was changed.
export const orders = {
  directories: (files) => files,
  size: (files) => sortedBy(files, (file) => sizeOf(file) ?? -1),
  frequency: (files, rateOf) => sortedBy(files, rateOf),
};

function sortedBy(files, valueOf) {
  const values = new Map(files.map((file) => [file, valueOf(file)]));
  return files.toSorted((a, b) => values.get(b) - values.get(a));
}

// The largest size among the drawn files, which is 1 in both scales.
export function largest(files) {
  let max = null;
  for (const file of files) {
    const size = sizeOf(file);
    if (size !== null && (max === null || size > max)) max = size;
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
