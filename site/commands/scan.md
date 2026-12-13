# forkguard scan

> One command for everything. It asks questions as it goes and changes nothing without a yes.

## Name

`forkguard scan` checks your computer, your projects, your GitHub repos and your AI agent skills in one run, then offers to clean what it found.

## Synopsis

```bash
forkguard scan\nforkguard scan --user your-name\nforkguard scan --yes\nforkguard scan --no-github --no-skills
```

- `--user name`: The GitHub account to check, so it does not have to ask.
- `--path folder`: Check this folder for projects instead of the usual ones.
- `--yes`: Answer yes to every question: clean the projects and open the pull requests. Use it only when you have read what it will do.
- `--no-computer`, `--no-github`, `--no-skills`: Skip that part.
- `--json`: Print the result as JSON.

## Description

It runs five checks, in this order, and says what it is doing:

1. **This computer.** Hidden folders the malware uses, running processes, startup items, shell history, the stolen-data staging folders, fake interview tools, and npm itself. See [forkguard host](https://forkguard.pages.dev/commands/host/).
2. **Your projects.** Every project in your usual folders (`Developer`, `Projects`, `code`, `dev`, `src`, `repos` and similar), or the folder you give with `--path`. If it finds none it asks where they are.
3. **GitHub.** If you are logged in, every repo you own, private ones included, on every branch, and your organizations if you say so. If you are not, it asks for your GitHub username and checks your public repos, then offers to log you in so the private ones are checked too (it runs `gh auth login` for you, or shows the steps).
4. **Force-pushes.** Whether a script has been pushing to your repos in the last seven days. See [forkguard pushes](https://forkguard.pages.dev/commands/pushes/).
5. **AI agent skills.** The skills your coding agents have installed. See [forkguard skills](https://forkguard.pages.dev/commands/skills/).

### What it does after it has checked

- It asks whether to **clean the projects** on your computer. If you say yes it restores your original files from git history where it can, makes `.gitignore` keep `.env` files out, and checks every project again to show it is clean.
- It asks whether to **open a pull request** for each infected GitHub repo. Nothing changes on GitHub until you merge it. Infected side branches are listed, because they get no pull request.
- It prints the **recovery steps**: revoke your tokens and sessions, rotate your keys, log in again, and check again an hour later. Cleaning files is not enough, because the malware steals logins.

With no terminal to answer in (a script or CI), it asks nothing and changes nothing unless you pass `--yes`. Exit code `0` means clean, `1` means something dangerous was found, `2` means forkguard could not run.

## Examples

```bash
forkguard scan
```

Check a friend's public repos as well as your own computer:

```bash
forkguard scan --user their-name
```

## Exit status

| Code | Meaning |
| --- | --- |
| `0` | Clean, or only MED findings. |
| `1` | Something HIGH was found. |
| `2` | forkguard itself could not run. |

The same codes work in scripts and CI. See [Exit codes](https://forkguard.pages.dev/reference/exit-codes/).

## See also

- [forkguard host](https://forkguard.pages.dev/commands/host/): only the computer
- [Cleaning an infected project](https://forkguard.pages.dev/guides/cleaning/): what to do next

## Where to next

- [Cleaning an infected project](https://forkguard.pages.dev/guides/cleaning/): What to do next, in order.
- [forkguard host](https://forkguard.pages.dev/commands/host/): Only the computer.
- [Every rule](https://forkguard.pages.dev/reference/rules/): What it catches.
