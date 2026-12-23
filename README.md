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
npm run test:server
```

The tests use made-up repositories from `test/support/make-repo.mjs`. It can also make
one to look at:

```sh
node test/support/make-repo.mjs /tmp/example
node bin/git-visualisations.mjs /tmp/example
```
