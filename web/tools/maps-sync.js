// Copies the map files of each game (formats mapper/1 and worldmap/1) from its GitHub repo
// into the game's docs submodule, at source/docs/<slug>/_maps/, and commits them: first in
// the submodule (only _maps/), then the new submodule pointer in maldorne.org. Nothing is
// pushed. A game takes part when source/docs/<slug>/_maps/config.json exists, giving
// { title, repo, path, ref }. Uses the gh CLI, so the repos may be private.
// Usage: npm run maps:sync [-- --no-commit]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docs = path.join(root, 'source', 'docs');
const FORMATS = ['mapper/1', 'worldmap/1'];
const CONFIG = 'config.json';
const BRANCH = 'master';
const MESSAGE = 'chore: update maps';
const commit = !process.argv.includes('--no-commit');

const gh = (args) =>
  execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const git = (cwd, args) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();

const log = (msg) => process.stdout.write(msg + '\n');

// stops before touching any file if the submodule cannot take a commit safely
const checkSubmodule = (dir) => {
  const branch = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== BRANCH) {
    // a fresh submodule checkout is detached at the recorded commit; move onto the branch
    // only when the branch is that same commit, so the site does not jump to other work
    if (git(dir, ['rev-parse', 'HEAD']) !== git(dir, ['rev-parse', BRANCH])) {
      throw new Error(`not on ${BRANCH}, and ${BRANCH} is not the commit maldorne.org records`);
    }
    git(dir, ['switch', '-q', BRANCH]);
  }
  if (git(dir, ['status', '--porcelain', '--', '_maps'])) {
    throw new Error('_maps/ has uncommitted changes; commit or discard them first');
  }
};

const commitGame = (slug, dir) => {
  git(dir, ['add', '--all', '--', '_maps']);
  if (!git(dir, ['diff', '--cached', '--name-only'])) return false;
  git(dir, ['commit', '-q', '-m', MESSAGE]);
  // `git commit <path>` records only the submodule pointer, whatever else is staged
  const repo = git(root, ['rev-parse', '--show-toplevel']);
  const rel = path.relative(repo, path.join(docs, slug));
  git(repo, ['commit', '-q', '-m', MESSAGE, '--', rel]);
  return true;
};

const games = fs.existsSync(docs)
  ? fs.readdirSync(docs).filter((slug) => fs.existsSync(path.join(docs, slug, '_maps', CONFIG)))
  : [];

let failed = false;

for (const slug of games) {
  const sub = path.join(docs, slug);
  const dir = path.join(sub, '_maps');
  const game = JSON.parse(fs.readFileSync(path.join(dir, CONFIG), 'utf8'));
  const added = [];
  const removed = [];
  const skipped = [];

  try {
    if (commit) checkSubmodule(sub);

    const listing = JSON.parse(gh([`repos/${game.repo}/contents/${game.path}?ref=${game.ref}`]));
    const files = listing.filter((f) => f.type === 'file' && f.name.endsWith('.json'));
    const wanted = new Set([CONFIG]);

    for (const file of files) {
      // the raw media type returns the file itself, whatever its size
      const text = gh([
        '-H',
        'Accept: application/vnd.github.raw+json',
        `repos/${game.repo}/contents/${file.path}?ref=${game.ref}`,
      ]);
      let data;
      try {
        data = JSON.parse(text);
      } catch (err) {
        skipped.push(`${file.name} (invalid JSON: ${err.message})`);
        continue;
      }
      if (!FORMATS.includes(data.format)) {
        skipped.push(`${file.name} (format ${data.format}, expected ${FORMATS.join(' or ')})`);
        continue;
      }
      fs.writeFileSync(path.join(dir, file.name), text);
      wanted.add(file.name);
      added.push(
        `${file.name} (${data.locations ? `${data.locations.length} locations` : `level ${data.z}`})`,
      );
    }

    // drop local files that no longer exist upstream
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith('.json') && !wanted.has(name)) {
        fs.unlinkSync(path.join(dir, name));
        removed.push(name);
      }
    }
  } catch (err) {
    failed = true;
    const text = String(err.stderr || err.message);
    const notFound = /404/.test(text);
    log(
      `${slug}: sync failed: ${notFound ? `${game.repo}/${game.path}@${game.ref} not found (not pushed yet, or no access)` : text.split('\n')[0]}`,
    );
    continue;
  }

  log(`${slug} (${game.repo}/${game.path}@${game.ref})`);
  added.forEach((a) => log(`  synced   ${a}`));
  removed.forEach((r) => log(`  removed  ${r}`));
  skipped.forEach((s) => log(`  skipped  ${s}`));

  if (!commit) continue;
  try {
    log(commitGame(slug, sub) ? `  committed in docs/${slug} and maldorne.org` : '  no changes');
  } catch (err) {
    failed = true;
    log(`${slug}: commit failed: ${String(err.stderr || err.message).split('\n')[0]}`);
  }
}

if (!games.length) log(`no game has source/docs/<slug>/_maps/${CONFIG}`);
process.exit(failed ? 1 : 0);
