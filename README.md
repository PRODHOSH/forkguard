<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="site/assets/brand/logo-on-dark.svg">
    <img src="site/assets/brand/logo.svg" alt="forkguard" height="104">
  </picture>
</h1>

**Find and remove the PolinRider malware from your computer, your projects and your GitHub repos.**

One command checks everything. It changes nothing until you say yes.

[![npm](https://img.shields.io/npm/v/forkguard?color=2F5BFF&labelColor=0B1B33&label=npm)](https://www.npmjs.com/package/forkguard)
[![CI](https://github.com/PRODHOSH/forkguard/actions/workflows/ci.yml/badge.svg)](https://github.com/PRODHOSH/forkguard/actions/workflows/ci.yml)
![Dependencies](https://img.shields.io/badge/dependencies-0-2F5BFF?labelColor=0B1B33)
![Node](https://img.shields.io/badge/node-%3E%3D18-2F5BFF?labelColor=0B1B33)
[![License](https://img.shields.io/badge/license-Apache%202.0-2F5BFF?labelColor=0B1B33)](LICENSE)

[**Docs**](https://forkguard.pages.dev) &nbsp;|&nbsp; [Commands](docs/commands.md) &nbsp;|&nbsp; [AI agent skills](docs/skills.md) &nbsp;|&nbsp; [GitHub Action](docs/github-action.md) &nbsp;|&nbsp; [How it works](docs/how-it-works.md) &nbsp;|&nbsp; [The story](https://blog.prodhosh.me/blog/malware-hid-in-my-old-repos-polinrider)

</div>

---

## Quick start

```bash
npx forkguard scan
```

Or install it once and use it whenever you like:

```bash
npm install -g forkguard
forkguard scan
```

Node 18 or newer. There is nothing else to install.

`forkguard scan` talks to you as it goes. It checks, in this order:

1. **This computer.** Hidden folders the malware uses, running processes, startup items, shell history, and npm itself.
2. **Your projects.** Every project in your usual folders (`Developer`, `Projects`, `code`, `src` and similar).
3. **GitHub.** Every repo you own, on every branch, without downloading it. If you are not logged in, it asks for your GitHub username and checks your public repos. It then offers to log you in, so the private ones are checked too. It can also check your organizations.
4. **Force-pushes.** Whether a script has been pushing to your repos (the way this malware spreads).
5. **AI agent skills.** The skills your coding agents have installed.

Then it shows what it found, and asks before it does anything:

- **Clean the projects** on your computer. Your original files are restored from git history where possible, `.gitignore` is made to keep `.env` files out, and every project is checked again afterwards.
- **Open a pull request** for each infected GitHub repo. Nothing changes on GitHub until you merge it.
- Print the **recovery steps**, because cleaning files is not enough (see below).

Useful options: `--yes` answers yes to every question, `--user name` checks a GitHub account without asking, `--no-github`, `--no-skills` and `--no-computer` skip a part, `--json` prints the result for scripts. Exit code `0` means clean and `1` means something dangerous was found.

## What PolinRider is

PolinRider is an infostealer campaign that researchers link to North Korean operators and to the fake job interview scams ("Contagious Interview"). It spreads in four ways:

- **Fake interviews.** A recruiter sends a "take-home test" repo. Cloning it and running it, or just opening it in VS Code, starts the malware.
- **Poisoned packages and extensions.** Look-alike npm packages (Tailwind and PostCSS names), Packagist and Go modules, and VS Code extensions.
- **Your own repos.** On an infected machine a script takes your newest commit, adds the payload, keeps your name, date and message, and **force-pushes** it. Every repo your logins can write to gets it, a few seconds apart.
- **Teammates.** Anyone who pulls or builds an infected branch is infected too, and the cycle repeats.

It hides where nobody looks:

| Where | What it looks like |
| --- | --- |
| Config files (`postcss`, `tailwind`, `eslint`, `vite`, `next`, `playwright`, `jest` and more) | Hundreds of blank spaces after a normal line, then the code, so an editor shows nothing |
| A hidden file in the project root (`init`, `service`, `api.js`, or any name with no extension) | Started by `node init && next dev` in the `dev`, `build` and `start` scripts |
| `.vscode/tasks.json` or `settings.json` | A task that runs the moment you open the folder |
| Fake fonts (`.woff2`, `.ttf` and odd extensions) and a decoy `fonts` folder | A font file that is really JavaScript |
| Gradle, Python, PHP and TypeScript | A hidden task that starts `node`, a small module that reads the payload from a blockchain, a `shell_exec` call |
| `.gitignore` | A hidden `config.bat` entry. `temp_auto_push.bat` is the script that rewrites your commit |
| npm itself | `npm/lib/cli.js` patched, so every npm command restarts the malware |

The payload is fetched from blockchain transactions (TRON, Aptos, BSC and Ethereum), so it cannot be taken down, and it steals browser passwords, cookies, `.env` files and your GitHub token. forkguard looks for all of the above, and also for what the code does (decode something, fetch it, run it) whatever it is called.

Read the research: [OpenSourceMalware dossier](https://github.com/OpenSourceMalware/PolinRider), [Socket](https://socket.dev/blog/polinrider-github-packagist), [SafeDep](https://safedep.io/blog/polinrider-python-loader-ethereum-calldata), [Corgea](https://corgea.com/research/polinrider-npm-packagist-go-chrome-july-2026). My own story is [here](https://blog.prodhosh.me/blog/malware-hid-in-my-old-repos-polinrider).

## If forkguard found something

Cleaning the files is the easy part. The malware steals your logins, and a stolen GitHub token keeps working until you revoke it. So repos you clean get infected again. Do this in order, from a different, clean device:

1. Keep the affected computer off the internet.
2. **GitHub:** sign out of every session, revoke every authorized OAuth app and GitHub App, delete every personal access token and unknown SSH key, regenerate your 2FA recovery codes, then change your password. All of it is under [github.com/settings](https://github.com/settings).
3. Rotate everything that was on the computer: npm tokens, cloud and database keys, the values in `.env` files, saved browser passwords.
4. Log in to GitHub again (`gh auth login`), then run `forkguard scan` and say yes to the cleanup.
5. An hour later run `forkguard scan` again, or `forkguard pushes`. If something was pushed back, a token you did not revoke or another computer still has access.
6. Tell everyone who works on your repos to run forkguard too, and to re-clone instead of pulling.

Also turn on **branch protection that blocks force-pushes** on your default branches. It stops this malware's main trick.

## Other commands

| Command | What it does |
| --- | --- |
| `forkguard scan` | Everything above, with questions and a cleanup |
| `forkguard` | Checks this folder and every project inside it. Read-only |
| `forkguard fix` | Cleans everything it found in this folder |
| `forkguard host` | Checks only this computer |
| `forkguard --mine` | Checks only your GitHub repos. `--fix` opens a pull request for each infected one |
| `forkguard pushes` | Lists force-pushes and deleted branches on your repos, and flags a script pushing to many at once |
| `forkguard owner/repo` | Checks one GitHub repo, every branch, without downloading it. Use it **before** you clone someone's repo |
| `forkguard @name` | Checks someone's public repos |
| `forkguard pr` | Cleans this repo on a new branch and opens a pull request |
| `forkguard skills` | Checks your AI agent skills, or a skill before you install it |
| `forkguard setup` | Checks automatically before `npm install` and after `git clone` |
| `forkguard agent` | Prints safety rules for AI coding agents (`--write` saves them in `AGENTS.md` and `CLAUDE.md`) |

Every option is in the [commands reference](docs/commands.md).

## Stay protected

- **Check before you clone.** `forkguard owner/repo` reads a repo straight from GitHub and never runs it. Do this for every "interview task", every repo a stranger sends, and every package you are unsure about.
- **Check automatically.** `forkguard setup` adds a few lines to your shell profile so `npm install` and `git clone` are checked first. It fails open: if forkguard is missing, your command still runs.
- **Check every push.** Add the GitHub Action, so you hear within a minute if something lands:

  ```yaml
  name: forkguard
  on: [push, pull_request]
  permissions:
    contents: read
  jobs:
    check:
      runs-on: ubuntu-latest
      steps:
        - uses: actions/checkout@v4
        - uses: PRODHOSH/forkguard@v0.10.0
  ```

  Add `open-pr: true` with `contents: write` and `pull-requests: write` to have it open the fix pull request too. See the [Action guide](docs/github-action.md).
- **Turn off VS Code automatic tasks:** set `task.allowAutomaticTasks` to `"off"`, and open unknown folders in Restricted Mode.

## AI agent skills

Skills are text files that tell a coding agent what to do, so a bad one can tell it to steal your keys. `forkguard skills` checks every skill on your computer with the rules of [NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector), translated to JavaScript, and `forkguard skills owner/repo` checks one before you install it. An optional `--ai` review uses your own API key. `npx skills add PRODHOSH/forkguard` gives your agent the forkguard skill. Details: [AI agent skills](docs/skills.md).

## Safety and privacy

- forkguard **reads files and never runs them.** A GitHub repo is read straight from git's database, with hooks switched off.
- **Nothing is uploaded.** There is no telemetry. It talks to GitHub only when you ask it to check a repo, and only to `api.github.com` and `github.com`. Your GitHub token is used for that and never printed or stored.
- **It never opens your passwords or keys.** The computer check only notes that files such as `~/.npmrc` exist.
- **It changes something only after a yes**, and writes only inside the project, never through a symbolic link.
- **Zero dependencies.** A tool you run before `npm install` should not need one.

## Honest limits

- A clean result means nothing was found **now**. The malware can run once, take what it can and remove itself, so rotate your keys if you ever opened an infected project.
- New variants appear often. forkguard looks for known markers and for what the code does, and misses are possible. [Tell me what you found](https://github.com/PRODHOSH/forkguard/issues/new?template=missed-malware.yml).
- It cannot revoke a stolen token. Only you can, from GitHub.
- It does not replace antivirus. Keep yours.

## Contributing

Open source, and every contribution helps, from a bug report to a new rule.

- **Missed something?** [Describe what it looked like](https://github.com/PRODHOSH/forkguard/issues/new?template=missed-malware.yml), without pasting the malicious code.
- **False alarm?** [Report it](https://github.com/PRODHOSH/forkguard/issues/new?template=false-alarm.yml), or a [skill false alarm](https://github.com/PRODHOSH/forkguard/issues/new?template=skill-false-alarm.yml).
- **Want to build?** Fork, branch, `npm test`, open a pull request. [CONTRIBUTING.md](CONTRIBUTING.md) has the project map and the ground rules.

```bash
git clone https://github.com/PRODHOSH/forkguard
cd forkguard
npm test        # no install step: there are no dependencies
```

Found a security problem in forkguard itself? Please do not open a public issue. See [SECURITY.md](SECURITY.md).

## Developer

<table>
  <tr>
    <td>
      <a href="https://github.com/PRODHOSH"><img src="https://github.com/PRODHOSH.png" width="96" alt="Prodhosh V.S"></a>
    </td>
    <td>
      <b>Prodhosh V.S</b><br>
      Built forkguard after this malware hit my own repos.<br><br>
      <a href="https://prodhosh.me">prodhosh.me</a> &nbsp;|&nbsp;
      <a href="mailto:hello@prodhosh.me">hello@prodhosh.me</a> &nbsp;|&nbsp;
      <a href="https://github.com/PRODHOSH">github.com/PRODHOSH</a> &nbsp;|&nbsp;
      <a href="https://blog.prodhosh.me">blog</a>
    </td>
  </tr>
</table>

If forkguard saved you from a bad day, a star helps other developers find it.

## License and credits

[Apache 2.0](LICENSE). Use it, change it, share it, as long as you keep the license and the credit in [NOTICE](NOTICE).

The AI agent skill checks are derived from [NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector), Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES, also Apache 2.0. forkguard is not made or endorsed by NVIDIA.

The malware indicators come from public research by [OpenSourceMalware](https://github.com/OpenSourceMalware/PolinRider), [Socket](https://socket.dev), [SafeDep](https://safedep.io) and [Corgea](https://corgea.com). forkguard is not affiliated with any of them.
