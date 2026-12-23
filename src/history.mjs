// Turns refs and the commit graph into the list of versions.

const HEADS = 'refs/heads/';
const REMOTES = 'refs/remotes/';
const ORIGIN = 'refs/remotes/origin/';
const TAGS = 'refs/tags/';

/** Walks parents from `start`, calling visit(commit); it goes past a commit only when visit returns true. */
function walk(start, bySha, visit) {
  const stack = [start];
  while (stack.length) {
    const commit = bySha.get(stack.pop());
    if (commit && visit(commit)) stack.push(...commit.parents);
  }
}

/** Relies on the order of the list: an ancestor always has a higher index. */
function isAncestor(sha, descendant, bySha) {
  const { index } = bySha.get(sha);
  const seen = new Set();
  let found = false;
  walk(descendant, bySha, (commit) => {
    if (commit.sha === sha) found = true;
    if (found || commit.index >= index || seen.has(commit.sha)) return false;
    seen.add(commit.sha);
    return true;
  });
  return found;
}

/**
 * Names shown for branch tips. Branches of `origin` go by their plain name. A local
 * branch of the same name is left out when it only lags behind (a clone never moves
 * it), and is marked when it has commits of its own.
 */
function branchTips(refs, bySha) {
  const branches = refs.filter((ref) => !ref.symref && bySha.has(ref.commit));
  const origin = new Map();
  for (const ref of branches) {
    if (ref.name.startsWith(ORIGIN)) origin.set(ref.name.slice(ORIGIN.length), ref.commit);
  }
  const tips = [...origin].map(([name, sha]) => ({ name, sha }));
  for (const ref of branches) {
    if (ref.name.startsWith(HEADS)) {
      const name = ref.name.slice(HEADS.length);
      if (!origin.has(name)) tips.push({ name, sha: ref.commit });
      else if (!isAncestor(ref.commit, origin.get(name), bySha)) {
        tips.push({ name: `${name} (local)`, sha: ref.commit });
      }
    } else if (ref.name.startsWith(REMOTES) && !ref.name.startsWith(ORIGIN)) {
      tips.push({ name: ref.name.slice(REMOTES.length), sha: ref.commit });
    }
  }
  return tips;
}

function defaultTip(refs, head, tips, commits, bySha) {
  const byRef = new Map(refs.map((ref) => [ref.name, ref]));
  const originHead = byRef.get(`${ORIGIN}HEAD`);
  if (originHead && bySha.has(originHead.commit)) {
    const name = originHead.symref.startsWith(ORIGIN) ? originHead.symref.slice(ORIGIN.length) : null;
    return { name, sha: originHead.commit };
  }
  if (head && bySha.has(head.commit)) {
    if (!head.symref) return { name: null, sha: head.commit };
    const name = head.symref.slice(HEADS.length);
    const local = tips.find((tip) => tip.name === `${name} (local)`);
    return local ?? tips.find((tip) => tip.name === name) ?? { name, sha: head.commit };
  }
  // HEAD names a branch that does not exist: the newest version is the best guess.
  const newest = commits[0]?.sha ?? null;
  return { name: tips.find((tip) => tip.sha === newest)?.name ?? null, sha: newest };
}

/**
 * @param {{sha, parents: string[], time, author, subject}[]} commits children before parents
 * @param {{name, commit, symref}[]} refs full ref names with the commit they lead to
 * @param {{commit, symref}|null} head the repository's own HEAD, when it is needed
 */
export function describeHistory(commits, refs, head) {
  const bySha = new Map(commits.map((commit, index) => [commit.sha, { ...commit, index }]));
  const tips = branchTips(refs, bySha);
  const main = defaultTip(refs, head, tips, commits, bySha);

  const tags = refs.filter((ref) => ref.name.startsWith(TAGS) && bySha.has(ref.commit))
    .map((ref) => ({ name: ref.name.slice(TAGS.length), sha: ref.commit }));
  const branchesAt = Map.groupBy(tips, (tip) => tip.sha);
  const tagsAt = Map.groupBy(tags, (tag) => tag.sha);
  const namesAt = (groups, sha) => (groups.get(sha) ?? []).map(({ name }) => name);

  // Each commit outside the default branch gets one branch. Oldest tips go first, so
  // that a branch started from another one is credited only with its own commits.
  const owner = new Map();
  const claim = (sha, name) => walk(sha, bySha, (commit) => {
    if (owner.has(commit.sha)) return false;
    owner.set(commit.sha, name);
    return true;
  });
  if (main.sha) claim(main.sha, null);
  const oldestFirst = [...tips].sort((a, b) => bySha.get(b.sha).index - bySha.get(a.sha).index);
  for (const { name, sha } of oldestFirst) claim(sha, name);

  return {
    defaultSha: main.sha,
    defaultBranch: main.name,
    versions: commits.map(({ sha, time, author, subject }) => ({
      sha,
      time,
      author,
      subject,
      tags: namesAt(tagsAt, sha),
      branches: namesAt(branchesAt, sha),
      branch: owner.get(sha) ?? null,
    })),
  };
}
