// Which extensions are the most popular, over a few repositories together.
import { extensionOf } from '../public/extensions.mjs';

/** Map of extension -> its share among the files of one tree; submodules are not files. */
export function extensionShares(tree) {
  const files = tree.filter((file) => file.isBlob);
  const counts = new Map();
  for (const { path } of files) {
    const extension = extensionOf(path);
    if (extension !== null) counts.set(extension, (counts.get(extension) ?? 0) + 1);
  }
  return new Map([...counts].map(([extension, count]) => [extension, count / files.length]));
}

/** Extensions by the sum of their shares, so that every repository weighs the same; ties go alphabetically. */
export function mostPopular(sharesOfRepos, limit) {
  const sums = new Map();
  for (const shares of sharesOfRepos) {
    for (const [extension, share] of shares) sums.set(extension, (sums.get(extension) ?? 0) + share);
  }
  // Rounded, because 0.1 + 0.7 must tie with 0.8.
  const ranked = [...sums].map(([extension, sum]) => ({ extension, sum: Number(sum.toFixed(9)) }));
  ranked.sort((a, b) => b.sum - a.sum || (a.extension < b.extension ? -1 : 1));
  return ranked.slice(0, limit).map(({ extension }) => extension);
}
