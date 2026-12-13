import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CHAIN_GREP, CHAIN_NEEDLES, CI_MARKERS, CODE_EXT, CONFIG_RE, DECODE_EXEC_GREP, EXEC_GREP, MARKERS, PHP_EXT, SHELL_EXT, SKIP_DIRS, WORKFLOW_EXT, isBareName } from './rules.js';
import { MAX_SIZE, finish, inspect, isEnvFile, isInteresting } from './scan.js';
import { ghCommand, git, run } from './git.js';
import { getToken, loginHelp } from './auth.js';
import { c, label } from './report.js';

const NO_HOOKS = ['-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`];
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

// Same fingerprints as the folder scan, as one git grep pattern so thousands of files are searched in one go.
// Built from rules.js at runtime, so this file never contains a whole fingerprint and never flags itself.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const GREP = `(?:${[...MARKERS, ...CI_MARKERS].map(escapeRe).join('|')}|${CHAIN_NEEDLES.map(escapeRe).join('|')}|^.{0,400}?[ \\t]{30,}\\S.{1500}|^.{0,400}?[ \\t]{40,}\\S.{150}|^.{0,400}?[ \\t]{100,}\\S.{30}|atob\\(\\s*process\\.env)`;

/** A GitHub link, a git URL, or owner/repo. Returns a clone URL and a short name, or null for a local folder. */
export function parseRemote(arg) {
  if (!arg || parseUser(arg)) return null; // a profile link is not a repo
  const gh = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?(?:[/#?].*)?$/i.exec(arg);
  if (gh) return { url: `https://github.com/${gh[1]}/${gh[2]}.git`, name: `${gh[1]}/${gh[2]}` };
  if (/^(https?|ssh|git):\/\//.test(arg) || /^git@[^:]+:/.test(arg)) {
    return { url: arg, name: arg.replace(/\.git$/, '').split(/[/:]/).slice(-2).join('/') };
  }
  if (/^[\w.-]+\/[\w.-]+$/.test(arg) && !existsSync(arg)) return { url: `https://github.com/${arg}.git`, name: arg };
  return null;
}

/** A GitHub profile link, or @name. Returns the user name, or null. A link to one repo is not a profile. */
export function parseUser(arg) {
  if (!arg) return null;
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/?(?:[?#].*)?$/i.exec(arg) || /^@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))$/.exec(arg);
  return m ? m[1] : null;
}

function cloneAsync(url, dir) {
  return new Promise((resolve) => {
    // Latest commit of every branch, no files written out. --no-checkout is what keeps it safe.
    const p = spawn('git', [...NO_HOOKS, 'clone', '--quiet', '--no-checkout', '--depth', '1', '--no-single-branch', url, dir], { env: ENV });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', () => resolve('git is not installed or not on PATH'));
    p.on('close', (code) => resolve(code === 0 ? null : err.trim().split('\n').pop() || `git clone failed (${code})`));
  });
}

/** Reads many blobs from git's database in one go. Nothing is written to disk. */
function readBlobs(dir, shas) {
  const out = new Map();
  if (!shas.length) return out;
  const res = spawnSync('git', [...NO_HOOKS, 'cat-file', '--batch'], { cwd: dir, input: shas.join('\n') + '\n', maxBuffer: 1024 * 1024 * 1024, env: ENV });
  const buf = res.stdout;
  let i = 0;
  while (i < buf.length) {
    const nl = buf.indexOf(10, i);
    if (nl === -1) break;
    const [sha, type, size] = buf.subarray(i, nl).toString().split(' ');
    if (type === 'missing' || !size) { i = nl + 1; continue; }
    const n = Number(size);
    out.set(sha, buf.subarray(nl + 1, nl + 1 + n));
    i = nl + 1 + n + 1;
  }
  return out;
}

function grepFiles(dir, ref, pattern, specs, fixed = false) {
  const res = spawnSync('git', [...NO_HOOKS, 'grep', '-l', fixed ? '-F' : '-P', '-e', pattern, ref, '--', ...specs], { cwd: dir, env: ENV, maxBuffer: 64 * 1024 * 1024 });
  if (res.status === 1) return new Set(); // no match
  if (res.status !== 0) return null; // this git cannot do it (no PCRE), fall back to reading files
  return new Set(res.stdout.toString().split('\n').filter(Boolean).map((l) => l.slice(ref.length + 1)));
}

const skipped = (p) => p.split('/').some((seg) => SKIP_DIRS.has(seg));

/** Runs every rule on one branch, straight from git's database. */
export function scanRef(dir, ref) {
  const findings = [];
  const add = (level, file, rule, message, fix = null) => findings.push({ level, file, rule, message, fix });
  const fontDirs = new Map();

  const entries = [];
  for (const rec of git(dir, ['ls-tree', '-r', '-z', '-l', ref], { raw: true }).toString().split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    const [, type, sha, size] = rec.slice(0, tab).trim().split(/\s+/);
    const rel = rec.slice(tab + 1);
    if (type !== 'blob' || skipped(rel) || Number(size) > MAX_SIZE) continue; // same size limit as the folder scan
    const name = path.posix.basename(rel);
    entries.push({ sha, rel, name, ext: path.posix.extname(name).toLowerCase(), size: Number(size) });
  }

  // Code files can number in the thousands, so let git find the suspicious ones first.
  const codeSpecs = [...CODE_EXT.map((e) => `*${e}`), ...SHELL_EXT.map((e) => `*${e}`), ...PHP_EXT.map((e) => `*${e}`), 'init', '*/init'];
  const hits = grepFiles(dir, ref, GREP, codeSpecs);
  const prelude = grepFiles(dir, ref, 'exports: {}', codeSpecs, true);
  const pyHits = grepFiles(dir, ref, CHAIN_GREP, ['*.py']);
  // A repo with a few thousand code files is read in full: no length, spacing or hiding place is assumed. Only a huge repo
  // is narrowed down first, by the fingerprints above and by files that both decode data and run code.
  const codeCount = entries.filter((e) => CODE_EXT.includes(e.ext) || e.name === 'init').length;
  const readAll = codeCount <= 3000;
  const decoders = readAll ? null : grepFiles(dir, ref, DECODE_EXEC_GREP.join('|'), codeSpecs);
  const runners = readAll ? null : grepFiles(dir, ref, EXEC_GREP.join('|'), codeSpecs);

  const want = entries.filter((f) => {
    if (isEnvFile(f.name)) return false;
    if (!isInteresting(f.name, f.ext)) return false;
    if (f.ext === '.py') return pyHits === null ? f.size <= 200000 : pyHits.has(f.rel);
    // The loader hides in a big file with no extension (init, service, ...). Small ones, like LICENSE or Makefile, are not it.
    if (f.ext === '' && isBareName(f.name) && f.name !== 'init') return f.size >= 5000;
    const isCode = CODE_EXT.includes(f.ext) || SHELL_EXT.includes(f.ext) || PHP_EXT.includes(f.ext) || f.name === 'init';
    if (isCode) return readAll || hits === null || hits.has(f.rel) || (CONFIG_RE.test(f.rel) && prelude?.has(f.rel)) || Boolean(decoders?.has(f.rel) && runners?.has(f.rel));
    if (WORKFLOW_EXT.includes(f.ext)) return f.rel.includes('.github/workflows/');
    if (f.name === 'README.md') return /fonts?$/i.test(path.posix.dirname(f.rel));
    return true;
  });
  const blobs = readBlobs(dir, [...new Set(want.map((f) => f.sha))]);
  for (const f of want) inspect(f, blobs.get(f.sha) ?? null, add, fontDirs);

  for (const f of entries) if (isEnvFile(f.name)) add('medium', f.rel, 'secret', 'Secret file is committed to the repo', 'untrack');

  if (findings.some((x) => x.level === 'high')) {
    const head = rewrittenHeadAt(dir, ref);
    if (head) add('medium', '(latest commit)', 'rewritten', `Commit ${head.hash} "${head.subject}" was rewritten: same time, different timezone (${head.authorTz} vs ${head.committerTz})`);
  }
  finish(findings, fontDirs, add);
  return { findings, checked: entries.length };
}

function rewrittenHeadAt(dir, ref) {
  const out = git(dir, ['log', '-1', '--format=%at|%ai|%ct|%ci|%cn|%h|%s', ref], { allowFail: true });
  if (!out) return null;
  const [at, ai, ct, ci, cn, hash, subject] = out.split('|');
  const tzA = ai.split(' ').pop();
  const tzC = ci.split(' ').pop();
  return at === ct && tzA !== tzC && cn !== 'GitHub' ? { hash, subject, authorTz: tzA, committerTz: tzC } : null;
}

/** Downloads a repo into a temporary folder, checks every branch, and deletes the download. */
export async function checkRemote(remote) {
  const dir = mkdtempSync(path.join(tmpdir(), 'forkguard-remote-'));
  try {
    const err = await cloneAsync(remote.url, path.join(dir, 'repo'));
    if (err) return { name: remote.name, url: remote.url, error: err };
    const repo = path.join(dir, 'repo');
    const refs = git(repo, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/remotes/origin'])
      .split('\n').filter(Boolean).map((l) => l.split(' ')).filter(([r]) => r !== 'origin/HEAD' && r !== 'origin');
    const byCommit = new Map();
    const branches = [];
    for (const [ref, sha] of refs) {
      if (!byCommit.has(sha)) byCommit.set(sha, scanRef(repo, ref));
      branches.push({ name: ref.replace(/^origin\//, ''), ...byCommit.get(sha) });
    }
    return { name: remote.name, url: remote.url.replace(/\.git$/, ''), branches };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function printRemote(result) {
  if (result.error) {
    console.log(`${c.red('forkguard')}  could not download ${result.name}: ${result.error}`);
    return;
  }
  const bad = result.branches.filter((b) => b.findings.length);
  const count = `${result.branches.length} branch${result.branches.length === 1 ? '' : 'es'}`;
  if (!bad.length) {
    console.log(`${c.green('forkguard')}  ${result.name} looks clean ${c.dim(`(${count} checked)`)}`);
    return;
  }
  console.log(`${c.bold('forkguard')}  ${result.name} ${c.dim(`(${count} checked)`)}\n`);
  for (const b of result.branches) {
    if (!b.findings.length) {
      console.log(`  ${c.green('clean')}  ${b.name}`);
      continue;
    }
    console.log(`  ${c.bold(b.name)}`);
    const width = Math.min(40, Math.max(...b.findings.map((f) => f.file.length)) + 2);
    for (const f of b.findings) {
      const file = f.file.length < width ? f.file.padEnd(width) : `${f.file}\n${' '.repeat(12 + width)}`;
      console.log(`    ${label(f.level)}  ${file}${f.message}`);
    }
  }
  const high = bad.some((b) => b.findings.some((f) => f.level === 'high'));
  console.log('');
  if (high) {
    console.log(`  ${c.red('Do not clone and run this repo yet.')} If it is yours, clean it with:`);
    console.log(`    git clone ${result.url}`);
    console.log(`    cd ${result.name.split('/').pop()}`);
    console.log('    forkguard pr');
  } else {
    console.log(`  ${c.yellow('Nothing that runs on its own, but worth a look.')}`);
  }
}

export async function listMine() {
  const gh = ghCommand();
  if (gh) {
    try {
      const out = run(gh, ['api', '--paginate', 'user/repos?affiliation=owner&per_page=100', '--jq', '.[] | [.full_name, .archived, .fork, .default_branch] | @tsv'], { maxBuffer: 16 * 1024 * 1024 });
      return out.split('\n').filter(Boolean).map((l) => { const [name, archived, fork, defaultBranch] = l.split('\t'); return { name, archived: archived === 'true', fork: fork === 'true', defaultBranch }; });
    } catch { /* fall through to token */ }
  }
  const token = getToken();
  if (!token) throw new Error(`You are not logged in to GitHub yet.\n\n${loginHelp()}`);
  const repos = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`https://api.github.com/user/repos?affiliation=owner&per_page=100&page=${page}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'forkguard' },
    });
    if (!res.ok) throw new Error(`GitHub said ${res.status} when listing your repos`);
    const data = await res.json();
    repos.push(...data.map((r) => ({ name: r.full_name, archived: r.archived, fork: r.fork, defaultBranch: r.default_branch })));
    if (data.length < 100) break;
  }
  return repos;
}

/** Checks a list of repos, a few at a time, printing one line each as they finish. */
export async function checkRepos(repos, { json, intro, quiet = false }) {
  if (!json) console.log(`${c.bold('forkguard')}  ${intro}\n`);
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < repos.length) {
      const r = repos[next++];
      const res = await checkRemote({ url: `https://github.com/${r.name}.git`, name: r.name });
      res.archived = r.archived;
      res.fork = r.fork;
      res.defaultBranch = r.defaultBranch;
      results.push(res);
      if (!json) {
        const findings = (res.branches || []).flatMap((b) => b.findings);
        const high = findings.some((f) => f.level === 'high');
        const [text, color] = res.error ? ['could not check', c.red] : high ? ['INFECTED', c.red] : findings.length ? ['worth a look', c.yellow] : ['clean', c.green];
        const note = [r.archived && 'archived', r.fork && 'fork'].filter(Boolean).join(', ');
        if (!quiet || text !== 'clean') console.log(`  ${color(text.padEnd(17))}${r.name}${note ? c.dim(`  (${note})`) : ''}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, repos.length) }, worker));
  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

/** Checks every repo you own on GitHub. */
export async function checkMine({ json = false, quiet = false } = {}) {
  const repos = await listMine();
  return checkRepos(repos, { json, quiet, intro: `checking all ${repos.length} repos you own on GitHub (public and private), every branch` });
}

/** The public repos of any GitHub user or organization. Only reads; needs no login. */
export async function listUser(user) {
  const token = getToken();
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'forkguard', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  const repos = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`https://api.github.com/users/${encodeURIComponent(user)}/repos?type=owner&per_page=100&page=${page}`, { headers });
    if (res.status === 404) throw new Error(`There is no GitHub user or organization called ${user}`);
    if (res.status === 403 || res.status === 429) throw new Error(`GitHub is limiting how often you can look things up without logging in. Wait a while, or log in to raise the limit:\n\n${loginHelp()}`);
    if (!res.ok) throw new Error(`GitHub said ${res.status} when listing ${user}'s repos`);
    const data = await res.json();
    repos.push(...data.map((r) => ({ name: r.full_name, archived: r.archived, fork: r.fork, defaultBranch: r.default_branch })));
    if (data.length < 100) break;
  }
  return repos;
}

/** Checks every public repo of someone else without cloning anything to your disk. */
export async function checkUser(user, { json = false, quiet = false } = {}) {
  const repos = await listUser(user);
  if (!repos.length) throw new Error(`${user} has no public repos to check`);
  return checkRepos(repos, { json, quiet, intro: `checking ${repos.length} public repos of ${user} on GitHub, every branch` });
}
