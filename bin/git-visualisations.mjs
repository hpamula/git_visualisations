#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { defaultStateDir, loadPassword } from '../src/auth.mjs';
import { parseCommandLine, USAGE, UsageError } from '../src/config.mjs';
import { stopAll } from '../src/git.mjs';
import { openRepository } from '../src/repository.mjs';
import { createServer } from '../src/server.mjs';

const log = (line) => console.error(`${new Date().toISOString()} ${line}`);

async function main() {
  const options = parseCommandLine(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const { password, file } = loadPassword(options.stateDir ?? defaultStateDir());
  if (options.printPassword) {
    console.log(password);
    return;
  }

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      stopAll();
      process.exit(0);
    });
  }

  const repos = await Promise.all(options.repos.map(async ({ id, name, path }) => (
    { id, name, repository: await openRepository(path, { log }) }
  )));
  const publicDir = fileURLToPath(new URL('../public', import.meta.url));
  const server = createServer({ repos, password, publicDir, log });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', resolve);
  });
  console.log(`Listening on http://127.0.0.1:${server.address().port}/`);
  console.log(`The password is in ${file} (or run with --print-password)`);

}

main().catch((error) => {
  console.error(error instanceof UsageError ? `${error.message}\n\n${USAGE}` : error.message);
  process.exitCode = 1;
});
