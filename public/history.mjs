// Which commits changed which files, and how often. Pure functions over the answer of the server.

const KEPT = 4; // versions whose counts() are remembered

/** `paths` and `commits` as in describeChanges() in src/changes.mjs. */
export function createHistory({ paths, commits }) {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const indexes = new Map(paths.map((path, index) => [path, index]));
  const touchedBy = paths.map(() => []); // shas
  for (const { sha, added, changed, removed } of commits) {
    for (const index of [...added, ...changed, ...removed]) touchedBy[index].push(sha);
  }
  const counted = new Map(); // sha -> its counts()

  function reachable(sha) {
    const seen = new Set();
    const waiting = [sha];
    while (waiting.length) {
      const next = waiting.pop();
      if (seen.has(next) || !bySha.has(next)) continue;
      seen.add(next);
      waiting.push(...bySha.get(next).parents);
    }
    return seen;
  }

  // Walks from every commit without parents to its children, so that at each commit it is known which
  // files are there. `since` is the number of commits passed when a file came; going back undoes a commit.
  function count(sha) {
    const history = [...reachable(sha)].map((reached) => bySha.get(reached));
    const children = Map.groupBy(history, ({ parents: [first] }) => (bySha.has(first) ? first : null));
    const files = new Map(); // index -> { changed, existed, since }
    let passed = 0;
    const come = (index) => {
      if (!files.has(index)) files.set(index, { changed: 0, existed: 0, since: null });
      files.get(index).since = passed;
    };
    const go = (index) => {
      const file = files.get(index);
      if (!file || file.since === null) return;
      file.existed += passed - file.since;
      file.since = null;
    };

    const steps = (children.get(null) ?? []).map((commit) => ({ commit, back: false }));
    while (steps.length) {
      const { commit, back } = steps.pop();
      if (back) {
        commit.added.forEach(go);
        commit.removed.forEach(come);
        continue;
      }
      commit.removed.forEach(go);
      commit.added.forEach(come);
      if (commit.parents.length < 2) { // a merge repeats what its commits did
        passed += 1;
        for (const index of commit.changed) if (files.has(index)) files.get(index).changed += 1;
      }
      steps.push({ commit, back: true });
      for (const child of children.get(commit.sha) ?? []) steps.push({ commit: child, back: false });
    }
    return files;
  }

  return {
    // New commits come before the history that tells about them.
    knows: (sha) => bySha.has(sha),

    // The files that a commit added, changed or removed; for a merge, all that it brought.
    pathsOf(sha) {
      const { added = [], changed = [], removed = [] } = bySha.get(sha) ?? {};
      return new Set([...added, ...changed, ...removed].map((index) => paths[index]));
    },

    // The commits that touched any of these files.
    commitsOf(files) {
      const shas = new Set();
      for (const path of files) for (const sha of touchedBy[indexes.get(path)] ?? []) shas.add(sha);
      return shas;
    },

    // In how many commits up to this version a file existed, and in how many of those it was changed.
    // Its first commit is not a change; merges are not counted.
    counts(sha, path) {
      if (!counted.has(sha)) {
        if (counted.size === KEPT) counted.delete(counted.keys().next().value);
        counted.set(sha, count(sha));
      }
      const { changed, existed } = counted.get(sha).get(indexes.get(path)) ?? { changed: 0, existed: 0 };
      return { changed, existed };
    },
  };
}
