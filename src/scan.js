import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BAD_PACKAGES, DROPPER_EXT, DROPPER_NAMES, MAX_SIZE, SKIP_DIRS, findHiddenTail, findMarker, finish, inspect, isEnvExample, isEnvFile, isInteresting } from './core.js';
import { isIgnored, realPath, repoRoot, rewrittenHead, toPosix, trackedFiles } from './git.js';

// The rules live in core.js, which has no Node-only imports. Re-exported so existing imports keep working.
export { MAX_SIZE, finish, inspect, isEnvFile, isInteresting };

// Folders in the home directory that hold browser caches, package stores and trash. Not code you will run, and huge.
const HOME_ONLY_SKIP = new Set(['Library', 'AppData', '.Trash', '.pnpm-store', '.npm', '.yarn', '.rustup', '.cargo', '.gradle', '.m2', '.nvm', '.volta']);
const HOME = os.homedir();

function* walk(root, dir = root) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || (HOME_ONLY_SKIP.has(e.name) && path.dirname(full) === HOME)) continue;
      yield* walk(root, full);
    } else if (e.isFile()) {
      yield { full, rel: toPosix(path.relative(root, full)), name: e.name, ext: path.extname(e.name).toLowerCase() };
    }
  }
}

function read(full) {
  try {
    if (statSync(full).size > MAX_SIZE) return null;
    return readFileSync(full);
  } catch {
    return null; // antivirus may lock or remove a file while we look at it
  }
}

/** Where npm's own entry file lives for the Node.js that is running forkguard. */
function npmCliCandidates() {
  const nodeDir = path.dirname(process.execPath);
  const list = [
    path.join(nodeDir, 'node_modules', 'npm', 'lib', 'cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'lib', 'cli.js'),
  ];
  if (process.env.APPDATA) list.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'npm', 'lib', 'cli.js'));
  for (const prefix of ['/usr/local/lib', '/opt/homebrew/lib', '/usr/lib']) list.push(path.join(prefix, 'node_modules', 'npm', 'lib', 'cli.js'));
  return [...new Set(list.map((p) => path.resolve(p)))].filter((p) => existsSync(p));
}

/**
 * The malware can also hide inside npm itself, so every npm command restarts it even after your
 * projects are clean. A healthy lib/cli.js is a few hundred bytes. forkguard never runs npm to find it.
 */
export function checkNpm() {
  const found = [];
  if (process.env.FORKGUARD_NO_NPM_CHECK === '1') return found; // for test runs and containers with no npm of their own
  for (const file of npmCliCandidates()) {
    const buf = read(file);
    if (!buf) continue;
    const text = buf.toString('utf8');
    if (buf.length > 20000 || findHiddenTail(text) || findMarker(text)) {
      found.push({
        level: 'high', file: `npm on this computer (${file})`, rule: 'npm-infected',
        message: `npm itself is infected (${Math.round(buf.length / 1024)} KB, a clean one is under 1 KB). Reinstall Node.js from nodejs.org before running npm again`,
        fix: null,
      });
    }
  }
  return found;
}


/**
 * Looks through a folder and returns every problem it finds.
 * Each finding: { level: 'high' | 'medium', file, rule, message, fix }
 * `fix` says what `forkguard fix` will do, or null when a person has to decide.
 */
export function scan(target) {
  if (!existsSync(target)) throw new Error(`No such folder: ${target}`);
  const root = realPath(path.resolve(target));
  const findings = [];
  const add = (level, file, rule, message, fix = null) => findings.push({ level, file, rule, message, fix });
  let checked = 0;
  const fontDirs = new Map(); // fonts folder -> { fake: bool, decoy: bool }
  const envExampleDirs = new Set();
  // A folder can hold many projects, each its own git repo. Every git question is asked of the repo the file is in.
  const dirRepo = new Map();
  const repos = new Map();
  const repoAt = (dir) => {
    if (!dirRepo.has(dir)) dirRepo.set(dir, repoRoot(dir));
    const gr = dirRepo.get(dir);
    if (!gr) return null;
    if (!repos.has(gr)) repos.set(gr, { gitRoot: gr, tracked: new Set(trackedFiles(gr)) });
    return repos.get(gr);
  };
  const gitRoot = repoAt(root)?.gitRoot || null;
  const reportedSecret = new Set();

  for (const f of walk(root)) {
    if (isEnvExample(f.name)) envExampleDirs.add(path.dirname(f.full));
    if (isEnvFile(f.name)) {
      checked++;
      // A .env that git would happily commit. The malware has been seen taking .env out of .gitignore.
      const info = repoAt(path.dirname(f.full));
      if (info) {
        const repoRel = toPosix(path.relative(info.gitRoot, f.full));
        if (info.tracked.has(repoRel)) {
          reportedSecret.add(f.rel);
          add('medium', f.rel, 'secret', 'Secret file is committed to the repo', 'untrack');
        } else if (!isIgnored(info.gitRoot, repoRel)) {
          add('medium', f.rel, 'env-not-ignored', 'Secret file is not in .gitignore, so it could get committed', 'ignore-env');
        }
      }
      continue;
    }
    if (!isInteresting(f.name, f.ext)) continue;
    checked++;
    const needsBytes = !DROPPER_NAMES.has(f.name.toLowerCase()) && !DROPPER_EXT.includes(f.ext);
    inspect(f, needsBytes ? read(f.full) : null, add, fontDirs);

    // A bad package that is already installed has probably run its install step.
    if (f.name === 'package.json') {
      for (const bad of BAD_PACKAGES) {
        const installed = path.join(path.dirname(f.full), 'node_modules', bad);
        if (existsSync(installed)) {
          add('high', toPosix(path.relative(root, installed)), 'bad-package-installed',
            `${bad} is installed here, so its install step may already have run. Delete node_modules, drop it from package.json and treat this computer as exposed`);
        }
      }
    }
  }

  // A project that ships .env.example expects real .env files, so its .gitignore has to ignore them even when none
  // exist on this computer yet. The malware and careless edits have both removed that line.
  for (const dir of envExampleDirs) {
    const info = repoAt(dir);
    if (!info) continue;
    const inRepo = (name) => toPosix(path.relative(info.gitRoot, path.join(dir, name)));
    const rel = toPosix(path.relative(root, dir));
    const label = rel ? `${rel}/.gitignore` : '.gitignore';
    if (findings.some((f) => f.rule === 'env-not-ignored' && (rel ? f.file.startsWith(`${rel}/`) : !f.file.includes('/')))) continue;
    if (!isIgnored(info.gitRoot, inRepo('.env')) && !isIgnored(info.gitRoot, inRepo('.env.local'))) {
      add('medium', label, 'env-not-ignored',
        'This project has an .env.example but .gitignore does not ignore .env files, so a real one could get committed', 'ignore-env');
    }
  }
  // Committed .env files, including ones deleted from the disk but still in git.
  for (const info of repos.values()) {
    for (const file of info.tracked) {
      const rel = toPosix(path.relative(root, path.join(info.gitRoot, file)));
      if (rel.startsWith('..') || reportedSecret.has(rel)) continue;
      if (isEnvFile(path.posix.basename(file))) { reportedSecret.add(rel); add('medium', rel, 'secret', 'Secret file is committed to the repo', 'untrack'); }
    }
  }
  // A rewritten latest commit, for every repo that has something dangerous in it.
  const seenRepos = new Set();
  for (const f of findings.filter((x) => x.level === 'high')) {
    const info = repoAt(path.dirname(path.join(root, f.file)));
    if (!info || seenRepos.has(info.gitRoot)) continue;
    seenRepos.add(info.gitRoot);
    const head = rewrittenHead(info.gitRoot);
    if (head) {
      const relRepo = toPosix(path.relative(root, info.gitRoot));
      add('medium', relRepo ? `${relRepo}/(latest commit)` : '(latest commit)', 'rewritten',
        `Commit ${head.hash} "${head.subject}" was rewritten: same time, different timezone (${head.authorTz} vs ${head.committerTz})`);
    }
  }

  findings.push(...checkNpm());
  finish(findings, fontDirs, add);
  return { root, findings, checked, gitRoot };
}
