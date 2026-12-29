# Dawnshift on the Mac mini

## Before the first install

- With Homebrew: `brew install git gh jq just node@24 pnpm`. The services look for programs in
  `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin` and `/bin`, and in no other folder.
- Docker Desktop, open, with "Start Docker Desktop when you sign in to your computer" turned on.
- Tailscale, connected, with its command line, and with HTTPS certificates turned on under DNS in the
  admin console.
- `gh auth login`, with an account that may push to the project.
- A copy of this repository outside Documents, Desktop and Downloads. macOS keeps services out of those
  unless you allow it.

## Install

At the Mac's own screen, not over ssh:

```bash
just install-service --dry-run   # prints what it would do, and does nothing
just install-service
```

It asks for a Claude token, which `claude setup-token` makes. After that, in a new terminal:

```bash
dawnshift doctor   # looks for what is missing, and says how to fix it
dawnshift pair     # lets your phone in
```

Running `just install-service` again is safe. It keeps the token, `projects.json` and the clone, builds the
rest again, and restarts both services, so better not during a run.

## Update

```bash
just update
```

It builds the newest version of the default branch in a folder of its own, in `~/.dawnshift/versions`,
while Dawnshift goes on. Then it stops both services for a moment, copies the database and starts the new
version. A run that is open carries on afterwards.

The new version has a minute to show that both services work. Until then it takes no commands, does no
work and sends no alerts. If it does not work, the version before and its database are put back by
themselves. An answer that you gave in that minute is then lost, so the question shows again, and a device
that you paired has to be paired again. A Stop, a Start that you withdrew, an answer that you undid and a
device that you removed stay as you left them.

- Do not run `git pull` before it. As long as the services run from your own copy, which they do until the
  first update, that changes the version that a bad update goes back to. `just update` then refuses, and
  says what to do. It also refuses to undo an update that was cut off until your copy is as it was.
- Run it in the same copy of the repository as before. The services do not use that copy after the first
  update, and it is not changed. `just install-service` there installs the version that runs again.
- After an update, use `dawnshift doctor` and not `just doctor`, which would look with the old copy.
- If the update itself is cut off, such as by a power cut, run `just update` again: it first goes back to
  the version before. `dawnshift doctor` says when that is needed.

## The two services

| | Label | Log |
|---|---|---|
| the app | `dawnshift.app` | `~/.dawnshift/logs/app.log` |
| the runner | `dawnshift.runner` | `~/.dawnshift/logs/runner.log` |

launchd starts them when you log in, and again when they end. To restart one of them:

```bash
launchctl kickstart -k gui/$(id -u)/dawnshift.app
```

A log over 5 MB is moved to the same name with `.1` at the end, in place of the one before.

## A new Claude token

```bash
rm ~/.dawnshift/claude-token
just install-service
```

## Remove it

```bash
for name in app runner; do
  launchctl bootout gui/$(id -u)/dawnshift.$name
  rm ~/Library/LaunchAgents/dawnshift.$name.plist
done
tailscale serve --https=443 off
rm ~/.local/bin/dawnshift
```

What Dawnshift knows stays in `~/.dawnshift`, with the token.
