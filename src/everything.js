// forkguard scan: one command that checks everything and, with the person's yes, cleans what it finds.
//   1. this computer (hidden folders, processes, startup items, shell history, npm itself)
//   2. the projects on it
//   3. GitHub (every repo, and the private ones once logged in)
//   4. force-pushes on those repos
//   5. the AI agent skills on this computer
// It talks like a person: it asks for the GitHub name when it does not know it, offers the login when
// private repos matter, and only changes something after a yes.
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { scan } from './scan.js';
import { fix } from './fix.js';
import { hostCheck, INCIDENT_STEPS } from './host.js';
import { checkMine, checkRepos, checkUser } from './remote.js';
import { openFixPrs, planFixes } from './githubfix.js';
import { getToken, guessUsernames, loginHelp } from './auth.js';
import { api } from './pr.js';
import { checkPushes } from './pushes.js';
import { ghCommand } from './git.js';
import { scanSkills, standardSkillRoots, verdictOf, VERDICT_TEXT } from './skills/index.js';
import { c, printChanges } from './report.js';
import { SKIP_DIRS } from './rules.js';

const USUAL_FOLDERS = ['Developer', 'Projects', 'code', 'dev', 'src', 'repos', 'workspace', 'Sites', 'Documents', 'Desktop', 'GitHub', 'git'];
const hasHigh = (r) => (r.branches || []).some((b) => b.findings.some((f) => f.level === 'high'));
const high = (findings) => findings.filter((f) => f.level === 'high');

/** Folders that probably hold projects, from the usual names under the home folder. Only ones that exist. */
export function projectRoots(home = os.homedir(), cwd = process.cwd()) {
  const roots = USUAL_FOLDERS.map((d) => path.join(home, d)).filter((d) => existsSync(d));
  const inside = (dir) => roots.some((r) => dir === r || dir.startsWith(r + path.sep));
  if (!inside(cwd) && cwd !== home && !/^\/($|usr|bin|etc|var|tmp)/.test(cwd)) roots.push(cwd);
  return [...new Set(roots)];
}

/** Does this folder (or one inside it) hold a git repo or a project? Used to tell an empty folder from one with work in it. */
function hasProjects(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).some((e) => e.isDirectory() && !SKIP_DIRS.has(e.name) && (existsSync(path.join(dir, e.name, '.git')) || existsSync(path.join(dir, e.name, 'package.json'))))
      || existsSync(path.join(dir, '.git')) || existsSync(path.join(dir, 'package.json'));
  } catch {
    return false;
  }
}

function makeIo({ yes }) {
  const interactive = Boolean(process.stdin.isTTY) && !yes;
  const ask = async (q) => {
    if (!process.stdin.isTTY) return '';
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl.question(q)).trim();
    rl.close();
    return a;
  };
  const confirm = async (q) => {
    if (yes) return true;
    if (!process.stdin.isTTY) return false;
    return /^y/i.test(await ask(q));
  };
  return { interactive, ask, confirm };
}

const stepper = (total, json) => { let n = 0; return (title) => { if (!json) console.log(`\n${c.bold(`[${++n} of ${total}]`)} ${c.bold(title)}`); }; };

async function orgRepos(org, token) {
  const repos = [];
  for (let page = 1; ; page++) {
    const data = await api(`/orgs/${encodeURIComponent(org)}/repos?per_page=100&page=${page}&type=all`).catch(() => []);
    if (!Array.isArray(data)) break;
    repos.push(...data.filter((r) => !r.archived).map((r) => ({ name: r.full_name, archived: r.archived, fork: r.fork, defaultBranch: r.default_branch })));
    if (data.length < 100) break;
  }
  return repos;
}

/** Runs the whole check. Returns { report, code }. `opts`: yes, json, user, noGithub, noSkills, noComputer, path. */
export async function fullScan(opts = {}) {
  const io = makeIo(opts);
  const say = (...a) => { if (!opts.json) console.log(...a); };
  const report = { computer: null, projects: [], github: null, pushes: null, skills: null, cleaned: [], pullRequests: [] };
  const total = 1 + (opts.noComputer ? 0 : 1) + (opts.noGithub ? 0 : 1) + (opts.noSkills ? 0 : 1);
  const step = stepper(total, opts.json);

  say(`${c.bold('forkguard scan')}  one check for your computer, your projects, GitHub and your AI skills.\n  Nothing is changed unless you say yes.`);

  // ---------------------------------------------------------------- 1. this computer
  if (!opts.noComputer) {
    step('This computer');
    const host = hostCheck({ projects: [] });
    report.computer = { verdict: host.verdict, findings: host.findings, exposure: host.exposure.length };
    if (!opts.json) {
      const own = host.findings.filter((f) => f.area !== 'project');
      for (const f of own) say(`  ${f.level === 'high' ? c.red('HIGH') : c.yellow('MED ')}  ${f.message}${f.where ? c.dim(`\n        ${f.where}`) : ''}`);
      say(own.length ? '' : `  ${c.green('Nothing found')} in hidden folders, running processes, startup items, shell history or npm itself.`);
    }
  }

  // ---------------------------------------------------------------- 2. projects on this computer
  step('Your projects');
  let roots = opts.path ? [path.resolve(opts.path)] : projectRoots();
  roots = roots.filter(hasProjects);
  if (!roots.length && io.interactive) {
    const where = await io.ask('  I did not find a projects folder. Where are your projects? (a folder path, or Enter to skip) ');
    if (where && existsSync(path.resolve(where.replace(/^~(?=$|\/)/, os.homedir())))) roots = [path.resolve(where.replace(/^~(?=$|\/)/, os.homedir()))];
  }
  if (!roots.length) say('  No projects folder found. Run forkguard inside a project, or give a folder: forkguard scan --path ~/code');
  for (const root of roots) {
    const r = scan(root);
    const bad = high(r.findings);
    report.projects.push({ root, checked: r.checked, findings: r.findings });
    say(`  ${bad.length ? c.red('infected') : r.findings.length ? c.yellow('look') : c.green('clean')}  ${root.replace(os.homedir(), '~')} ${c.dim(`(${r.checked} files)`)}`);
    if (!opts.json) for (const f of r.findings) say(`      ${f.level === 'high' ? c.red('HIGH') : c.yellow('MED ')}  ${f.file}  ${c.dim(f.message)}`);
  }

  // ---------------------------------------------------------------- 3. GitHub
  if (!opts.noGithub) {
    step('GitHub');
    let token = getToken();
    let name = opts.user || null;
    let results = null;
    let loggedIn = Boolean(token);

    if (token) {
      const me = await api('/user').catch(() => null);
      name = me?.login || name;
      say(`  Logged in as ${c.bold(name || 'your account')}. Checking every repo you own, public and private, on every branch.\n`);
      results = await checkMine({ json: false, quiet: true });
      if (io.interactive || opts.yes) {
        const orgs = await api('/user/orgs').catch(() => []);
        if (Array.isArray(orgs) && orgs.length && (opts.yes || await io.confirm(`\n  You are in ${orgs.length} organization${orgs.length === 1 ? '' : 's'} (${orgs.map((o) => o.login).join(', ')}). Check those repos too? (y/N) `))) {
          for (const o of orgs) {
            const repos = await orgRepos(o.login, token);
            if (repos.length) results.push(...await checkRepos(repos, { json: false, quiet: true, intro: `checking ${repos.length} repos in ${o.login}` }));
          }
        }
      }
    } else {
      const guess = guessUsernames()[0];
      if (!name && io.interactive) {
        say(`  You are not logged in to GitHub, so I can check your ${c.bold('public')} repos now.`);
        name = (await io.ask(`  What is your GitHub username? ${guess ? `[${guess}] ` : '(as in github.com/username, or Enter to skip) '}`)) || guess || null;
      } else if (!name && opts.yes) name = guess || null;
      if (name) {
        say(`\n  Checking the public repos of ${c.bold(name)}, every branch.\n`);
        results = await checkUser(name, { json: false, quiet: true }).catch((err) => { say(`  ${c.red('Could not check:')} ${err.message}`); return null; });
        if (results && io.interactive) {
          const want = await io.confirm('\n  Private repos are not included. To check those too I need you logged in to GitHub, which takes about a minute. Log in now? (y/N) ');
          if (want) {
            const gh = ghCommand();
            if (gh) spawnSync(gh, ['auth', 'login', '-h', 'github.com', '-p', 'https', '-w'], { stdio: 'inherit' });
            else say(`\n${loginHelp()}\n`);
            token = getToken();
            if (token) {
              loggedIn = true;
              say(`\n  Logged in. Checking all your repos, private ones included.\n`);
              results = await checkMine({ json: false, quiet: true });
            } else say('  Still not logged in, so the private repos were not checked. Run forkguard scan again after you log in.');
          }
        }
      } else say('  Skipped: no GitHub name. Run forkguard scan --user your-username, or log in with gh auth login.');
    }

    if (results) {
      const infected = results.filter(hasHigh);
      const look = results.filter((r) => !hasHigh(r) && (r.error || (r.branches || []).some((b) => b.findings.length)));
      report.github = { user: name, loggedIn, checked: results.length, infected: infected.map((r) => ({ name: r.name, branches: r.branches.filter((b) => b.findings.some((f) => f.level === 'high')).map((b) => b.name) })), look: look.length };
      say(`\n  ${results.length} repos checked: ${c.green(`${results.length - infected.length - look.length} clean`)}, ${infected.length ? c.red(`${infected.length} infected`) : '0 infected'}${look.length ? `, ${look.length} worth a look` : ''}.`);
      for (const r of infected) say(`    ${c.red('infected')}  ${r.name}  ${c.dim(report.github.infected.find((i) => i.name === r.name).branches.join(', '))}`);
      report.githubResults = results;

      // ---- force-pushes (needs the login)
      if (loggedIn) {
        const pushes = await checkPushes({ days: 7, json: false, quiet: true, c }).catch(() => null);
        report.pushes = pushes ? { events: pushes.events.length, waves: pushes.waves } : null;
        if (pushes) say(pushes.waves ? `  ${c.red(`${pushes.waves} wave${pushes.waves === 1 ? '' : 's'} of force-pushes`)} in the last 7 days: a script was going through your repos. See: forkguard pushes` : `  Force-pushes in the last 7 days: ${pushes.events.length}, no sign of a script.`);
      }
    }
  }

  // ---------------------------------------------------------------- 4. AI agent skills
  if (!opts.noSkills) {
    step('AI agent skills');
    const roots2 = standardSkillRoots();
    const skills = roots2.length ? scanSkills(roots2, { label: (p) => p.replace(os.homedir(), '~') }) : [];
    const blocked = skills.filter((s) => verdictOf(s) === 'DO_NOT_INSTALL');
    const look = skills.filter((s) => verdictOf(s) === 'CAUTION');
    report.skills = { checked: skills.length, blocked: blocked.map((s) => s.name), look: look.length };
    say(skills.length ? `  ${skills.length} skill${skills.length === 1 ? '' : 's'} checked: ${c.green(`${skills.length - blocked.length - look.length} fine`)}, ${look.length} worth a look, ${blocked.length ? c.red(`${blocked.length} to avoid`) : '0 to avoid'}.` : '  No AI agent skills found on this computer.');
    for (const s of blocked) say(`    ${c.red(VERDICT_TEXT.DO_NOT_INSTALL)}  ${s.name}`);
    if (look.length && !blocked.length) say(c.dim('  The ones worth a look are mostly text in their documentation. Details: forkguard skills'));
  }

  // ---------------------------------------------------------------- what was found, and the clean-up
  const infectedProjects = report.projects.filter((p) => high(p.findings).length);
  const needsEnv = report.projects.some((p) => p.findings.some((f) => f.rule === 'env-not-ignored'));
  const hostBad = report.computer?.verdict === 'likely-infected';
  const infectedRepos = report.github?.infected || [];
  const anyProblem = infectedProjects.length || infectedRepos.length || hostBad || report.skills?.blocked.length;

  say(`\n${c.bold('Result')}`);
  if (!anyProblem && !needsEnv) {
    const parts = [report.computer && 'computer', 'projects', report.github && 'GitHub repos', report.skills && 'AI skills'].filter(Boolean);
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    say(`  ${c.green('Nothing found.')} Your ${list} look clean.`);
    say(c.dim('  "Nothing found" means nothing is there right now. Run this again after cloning something new, and turn on automatic checks with: forkguard setup'));
  } else {
    if (hostBad) say(`  ${c.red('This computer shows signs of the malware.')} See the list above.`);
    if (infectedProjects.length) say(`  ${c.red(`${infectedProjects.length} project folder${infectedProjects.length === 1 ? '' : 's'} infected.`)}`);
    if (infectedRepos.length) say(`  ${c.red(`${infectedRepos.length} GitHub repo${infectedRepos.length === 1 ? '' : 's'} infected.`)}`);
    if (report.skills?.blocked.length) say(`  ${c.red(`${report.skills.blocked.length} AI skill${report.skills.blocked.length === 1 ? '' : 's'} to avoid.`)}`);
  }

  // ---- clean the projects on this computer
  const fixable = infectedProjects.filter((p) => p.findings.some((f) => f.fix));
  if ((fixable.length || needsEnv) && !opts.json) {
    say('');
    if (await io.confirm(`  Clean ${fixable.length ? `the ${fixable.length} infected project folder${fixable.length === 1 ? '' : 's'}` : 'the projects'} on this computer now${needsEnv ? ' (and make .gitignore keep .env files out)' : ''}? Your original files are restored from git history where possible. (y/N) `)) {
      for (const p of report.projects.filter((x) => x.findings.some((f) => f.fix))) {
        const before = scan(p.root);
        const changes = fix(before);
        printChanges(changes);
        const after = scan(p.root);
        report.cleaned.push({ root: p.root, changes: changes.length, stillInfected: high(after.findings).length });
        say(high(after.findings).length ? `  ${c.red('Still flagged')} in ${p.root}: ${high(after.findings).length}. See forkguard ${p.root}` : `  ${c.green('Verified clean')}: ${p.root.replace(os.homedir(), '~')}`);
      }
    } else say(c.dim('  Okay, nothing was changed. You can clean later with: forkguard fix'));
  }

  // ---- open pull requests for GitHub repos
  if (infectedRepos.length && report.github?.loggedIn && !opts.json) {
    const { targets, sideBranches } = planFixes(report.githubResults);
    if (targets.length) {
      say(`\n  ${targets.length} infected repo${targets.length === 1 ? '' : 's'} can be fixed on GitHub. forkguard opens one pull request for each, and nothing changes until you merge it:`);
      for (const r of targets) say(`    ${r.name}`);
      if (await io.confirm('\n  Open those pull requests? (y/N) ')) {
        const opened = await openFixPrs(targets, getToken());
        report.pullRequests = opened.filter((o) => o.url).map((o) => o.url);
        say(`  ${report.pullRequests.length} pull request${report.pullRequests.length === 1 ? '' : 's'} opened.`);
        for (const u of report.pullRequests) say(`    ${u}`);
      } else say(c.dim('  Okay, nothing was opened. Later: forkguard --mine --fix'));
    }
    if (sideBranches.length) {
      say('  Also infected on side branches (no pull request for these, check them yourself):');
      for (const s of sideBranches) say(`    ${s.name}: ${s.branches.join(', ')}`);
    }
  } else if (infectedRepos.length && !report.github?.loggedIn && !opts.json) {
    say('\n  To fix GitHub repos forkguard has to log in. Run gh auth login, then forkguard scan again.');
  }

  // ---- recovery: what to do after an infection
  if ((anyProblem || report.cleaned.length) && !opts.json) {
    say(`\n${c.bold('What to do next')}  ${c.dim('cleaning files is not enough: the malware steals logins')}`);
    INCIDENT_STEPS.forEach((s, i) => say(`  ${i + 1}. ${s}`));
    say(c.dim('\n  An hour from now run forkguard scan again. If something came back, a login you did not revoke, or another computer, is still pushing it.'));
  }

  const remaining = report.cleaned.length ? report.cleaned.some((x) => x.stillInfected) : infectedProjects.length > 0;
  const code = (hostBad || remaining || infectedRepos.length || report.skills?.blocked.length) ? 1 : 0;
  if (opts.json) console.log(JSON.stringify({ ...report, githubResults: undefined }, null, 2));
  return { report, code };
}
