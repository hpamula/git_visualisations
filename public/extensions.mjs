// What counts as a file's extension, and its colour. The server ranks extensions by the same rule.

// The colours of the most popular extensions, from the first; all other files are muted.
export const EXTENSION_COLORS = ['accent', 'ext2', 'ext3', 'ext4', 'ext5'];

// Lower case, without the dot; null for "name", ".name" and "name.".
export function extensionOf(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : null;
}

export const colorOf = (path, extensions) => EXTENSION_COLORS[extensions.indexOf(extensionOf(path))] ?? 'muted';
