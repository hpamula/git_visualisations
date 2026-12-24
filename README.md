# git-visualisations

A small local web tool that shows the versions of a git repository, the files of any
version with their sizes and how often they change, and what differs between two versions or
between two groups of repositories. It reads clones you already have, runs on your own
machine and has no runtime dependencies.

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

**Versions** are on the left: every commit of every branch and tag, newest first. Each is a
bar that shows the size of the whole repository in that version; the largest one takes the
full width. Click a version to see its files; the ones that it changed are picked. Click the
squares before another one, or click it with Shift, to compare the two.

**Files** are in the middle, one thin bar each, indented by depth. The length shows the size,
on a base-2 logarithmic or a linear scale ("skala"). All bars share one unit, chosen so that
the one reaching furthest ends at the right edge; lengths can be compared at any depth. The
colour is the type, that is the extension: the five most popular ones have their own colours,
the same in every version, and all others are grey.

**Pointing** at a bar, or moving to it with the arrow keys, shows its full name and its size in
the header. It also works from one list to the other: point at a version to see which files it
changed, or at a file to see which versions changed it. Point at a type in the header to see all
files of it.

**Picking**: a click on a file adds it to the picked ones, a click on a type adds all files of it,
and a click on a version, which also shows it, adds those that it changed. The same click with
Ctrl, or Command, only takes them away again. Versions that changed any picked file turn white. The
names and sizes of all picked files are in one field below the list, ready to copy, and a click on
a line of it shows the file in the list. Files stay picked in every version of the repository.
"wyczyść" puts all of them back, and so does opening another repository. While "blokada" is on,
nothing changes which files are picked; a reload of the page switches it off.

Two squares before every row show this; pointing changes nothing else in the lists:

| square | lit | otherwise |
|---|---|---|
| first | the file is picked, the version is shown | a grey dot |
| second | the row is pointed at, or has to do with what is pointed at: a row of the other list or a type | nothing |

Marks over the scrollbar show where such rows are, also far out of sight: in its left half those
that have to do with picked files, in the right half with what is pointed at.

**Descriptions** ("opisy") put the name of every file inside a frame as long as its bar, and the
subject, the date and the tags of every version above its bar. Without them there are only bars.

**The order** of files ("kolejność") is one of:

- "foldery": by directories, in each its files first;
- "największe": from the largest one, in a comparison by the larger of the copies;
- "często zmieniane": from the one that changes most often. Every file gets a second bar for
  that, below the first one and always on a linear scale; in a comparison every copy gets one. The
  percentage says in how many of the commits during which the file existed it was changed. All
  commits that lead to the shown version count, except merges; the commit that adds a file is not
  a change of it. The list waits for the history of all repositories on the screen. When it cannot
  be read, files stay in the order of directories and the header says so.

**Colours of what can be clicked** are the same everywhere. Blue does something. Pink can be
clicked, too, but would change nothing: the chosen option, the open repository, a file that is
picked already, a type or the shown version when all their files are. While Ctrl or Command is
held down, files, types and versions tell what a click with it would do: blue ones take files away,
pink ones have none to take. There is a light and a dark theme, and every colour can be changed
("kolory").

Descriptions, the scale, the order, the height of bars, the theme and the colours are remembered
in the browser.

### Comparing

Two versions are compared after a click on the squares before the second one or a click on it with
Shift, or with keys: Space, or Shift and arrows. None of these picks files.

A comparison has a bar for every copy of a file: above, in red, the one from the older version or
from group 1, below, in green, the one from the newer version or from group 2. A file that is the
same on both sides has one grey bar, exactly twice as high. "różnice" hides such files,
"wszystkie" shows them. Files are the same when git has the same id for their contents. When a
file is missing on one side, but another one there has the same contents, its name is next to the
sizes ("taka sama treść").

Two **groups of repositories** are compared in the same way, as if each group was one repository.
Put repositories into them with the buttons 1 and 2 next to their names; pressing a button again
takes the repository out. Copies of a file in several repositories of one group lie one below the
other, and every repository has its own colour, up to seven of them. Each takes part with its
newest version, or with the one chosen in its list; the header then names that version. A click on
the name of a repository in a group opens its list, one outside the groups ends the comparison.

The address says which versions are on the screen, so it can be kept and opened again:

```
#repo=orchard&v=<sha>                     a version; without v the newest one
#repo=orchard&v=latest,<sha>              two versions compared
#repo=orchard&g1=orchard&g2=meadow,thicket@<sha>
                                          groups; without @<sha> the newest version
```

### Keys

Everything can be done without a mouse. Tab goes from one button, list or field to the next, and
while it is used, a blue frame shows where the focus is. Around a list the frame is one for all of
it; the second square shows the place in it. The button "skróty" lists the keys; arrows scroll that
list, too, when it does not fit in the window.

| key | what it does |
|---|---|
| ↑ ↓, Home, End | go through the list that has the focus; in files also PgUp and PgDn |
| ↑ ↓ in the field with picked files | show one of them after another in the list |
| Enter | picks the file or the type; shows the version and picks the files that it changed |
| Space | the same for files and types; adds the version to the comparison or takes it out, and while groups are compared only shows it |
| Shift with the keys that go through a list | picks all files on the way, and those left again on the way back are as they were; compares the first version with the one that is reached |
| Ctrl or Command with a key that picks files | takes them away instead; on a version only with Enter |
| Esc | puts all picked files back, unless they are locked |
| + − 0 | higher bars, lower bars, the default height; without descriptions |
| B | hides the left panel or brings it back |
| Tab, Shift + Tab | go to the next button, list or field, and to the previous one |

### Extensions

The most popular ones depend on what is on the screen: the open repository, or all repositories of
both groups together. The popularity of an extension is the sum of its shares among the files of
each of them, in the newest version of the default branch, so a large repository weighs as much as
a small one. It is read once for the same repositories, so colours keep their meaning until the
page is reloaded.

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
be any free one. Long answers are compressed, so the tunnel need not do it:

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
