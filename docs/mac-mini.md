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
