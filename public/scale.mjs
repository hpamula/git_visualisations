// How a file's size becomes the bar around its name. Pure functions.

// The parts of a file's bar, from the left edge: [{ role, from, to }] in bytes.
// null when a size is unknown and there is nothing to draw.
export function parts(file) {
  const { status } = file;
  if (!status) return file.size === null ? null : [{ role: 'accent', from: 0, to: file.size }];

  const { fromSize, toSize } = file;
  if (status !== 'added' && fromSize === null) return null;
  if (status !== 'removed' && toSize === null) return null;
  if (status === 'added') return [{ role: 'added', from: 0, to: toSize }];
  if (status === 'removed') return [{ role: 'removed', from: 0, to: fromSize }];
  if (status === 'same') return [{ role: 'muted', from: 0, to: toSize }];

  const common = { role: 'accent', from: 0, to: Math.min(fromSize, toSize) };
  if (fromSize === toSize) return [common];
  return [common, { role: toSize > fromSize ? 'added' : 'removed', from: common.to, to: Math.max(fromSize, toSize) }];
}

// The largest size among the drawn files; its bar takes the whole width in both scales.
export function largest(files) {
  let max = null;
  for (const file of files) {
    const last = parts(file)?.at(-1);
    if (last && (max === null || last.to > max)) max = last.to;
  }
  return max;
}

// The length of a bar as a fraction of the width of the view; `max` is the largest size shown.
export const scales = {
  logarithmic: (size, max) => (max > 0 ? Math.log2(size + 1) / Math.log2(max + 1) : 0),
  linear: (size, max) => (max > 0 ? size / max : 0),
};
