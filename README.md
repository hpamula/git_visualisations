# git-visualisations

A small local web tool that shows the versions of a git repository, the files of any
version with their sizes, and what differs between two versions. It reads clones you
already have, runs on your own machine and has no runtime dependencies.

## Run

Needs Node 22 or newer and git 2.43 or newer.

```sh
node bin/git-visualisations.mjs /path/to/clone /path/to/another
```

Open <http://localhost:4777/> and enter the password. It is created on the first start;
to see it:

```sh
node bin/git-visualisations.mjs --print-password
```

## What you see

The interface is in Polish; all its texts are in `public/strings.mjs`.

- On the left every version (commit) of every branch and tag, newest first. Each is a bar
  that shows the size of the whole repository in that version; the largest version takes the
  full width. Point at a bar, or move with the arrow keys, to see its subject, date, tags and
  size in the header. Click a version to see its files; click the dot on the left of another
  one, or click it with Ctrl or Shift, to compare the two.
- In the middle one thin bar per file, in the order of directories and indented by depth.
  Its length shows the size, on a base-2 logarithmic or a linear scale. All bars shown share
  one unit, chosen so that the one reaching furthest ends at the right edge; lengths can be
  compared at any depth.
- Files can also be listed from the largest one ("największe"). Only the order changes: every
  bar keeps its indent and its length. In a comparison the larger of the two sizes counts.
- Point at a bar, or move with the arrow keys, to see the full name and the size in the header.
  Above it is the size of the whole repository, in a comparison in both versions.
- Click a file, or press Enter or Space on a bar, to pick it: the names and sizes of all picked
  files are in one field below the list, ready to copy. Esc puts them all back.
- The colour is the file's extension. The five most popular ones have their own colours, the
  same in every repository and version; the legend is in the header.
- In a comparison a bar has a common part and a part that was added or removed. Files without
  changes are hidden, or shown as thinner bars.
- The other view, "nazwy", has the name of every file inside a frame as long as the file is
  large. The largest file shown takes the full width. Versions are then listed by subject,
  each with a thin bar below. The view and the scale are the same for files and versions; both
  are remembered in the browser, and so is the order of files.
- A light and a dark theme share one small palette, and every colour can be changed.
- The button "skróty" lists all keyboard shortcuts.

The popularity of an extension is the sum of its shares among the files of each configured
repository, in the newest version of the default branch, so a large repository weighs as much
as a small one. It is read once, when the page is opened.

## Configure

```sh
node bin/git-visualisations.mjs --config config.json
```

`config.json` (see `config.example.json`; it is ignored by git):

```json
{
  "port": 4777,
  "repos": [{ "name": "demo", "path": "/abs/path/to/clone" }]
}
```

| option | meaning |
|---|---|
| `--port <number>` | port to listen on, before the one in the file; 0 picks a free one |
| `--state-dir <dir>` | where the password is kept; by default `$XDG_STATE_HOME/git-visualisations` or `~/.local/state/git-visualisations` |
| `--print-password` | print the password and exit |

A clone without file contents is enough and saves space. Contents needed to know the
sizes are fetched when a version is opened, all in one request:

```sh
git clone --filter=blob:none --no-checkout <url>
```

The sizes of whole versions are counted only from what the clone already has; nothing is
fetched for them. In a clone without file contents a version therefore has no bar until all
its files are there, usually because it was opened. A note below the list says how many
versions have no known size, and the header how many files. A full clone has all the sizes
from the start.

Clones without directory listings (`--filter=tree:0`) are not supported.

Refreshing fetches from the remote called `origin`. It updates remote-tracking branches
and tags, never local branches or the working tree. A tag moved on the remote moves in the
clone too; a tag deleted there stays in the clone.

## Use it from another computer

The server listens on 127.0.0.1 only. Reach it through an SSH tunnel; the local port can
be any free one:

```sh
ssh -N -L 4777:127.0.0.1:4777 user@server
```

Then open <http://localhost:4777/> on your computer.

## Security

- The password is random and kept in a file only you can read. It is never logged or put
  in an address. After login a signed cookie is valid for 30 days, also across restarts.
  To change the password and end all sessions, delete the file and restart.
- Requests with a foreign `Host` or `Origin`, or coming from another site, are refused.
- File names, branch names and commit messages are treated as untrusted. The git
  configuration of the clone is not: git obeys it when fetching, so add only clones you
  made yourself.

## Test

```sh
npm install
npm test
```

The interface is tested in Chromium; if Playwright does not find it, run
`npx playwright install chromium` once. `npm run test:server` needs nothing but Node and git.

The tests use made-up repositories from `test/support/make-repo.mjs`. It can also make
one to look at:

```sh
node test/support/make-repo.mjs /tmp/example
node bin/git-visualisations.mjs /tmp/example
```
