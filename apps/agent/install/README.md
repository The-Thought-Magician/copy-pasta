# Installing the agent

Nothing here runs by itself.
You copy and enable each file by hand.

## 1. Config

Create `~/.config/copy-pasta/config.json` with mode 0600:

```json
{
  "redisUrl": "rediss://...",
  "relaySecret": "at least 32 bytes",
  "origin": "https://your-web-app.example"
}
```

The agent refuses to start if a file in that folder is readable by group or others.

## 2. systemd user service (inside WSL)

```sh
mkdir -p ~/.config/systemd/user
sed -e "s|@NODE@|$(command -v node)|" -e "s|@REPO@|$HOME/path/to/copy-pasta|" \
  apps/agent/install/copypasta.service > ~/.config/systemd/user/copypasta.service
systemctl --user daemon-reload
loginctl enable-linger "$USER"
systemctl --user enable --now copypasta
```

Logs go to the journal: `journalctl --user -u copypasta`.

## 3. Keep WSL open (Windows)

From a normal PowerShell on Windows:

```powershell
.\keep-wsl-open.ps1 -Distro Ubuntu
```

This registers a sign-in task that runs `wsl.exe -d <distro> --exec sleep infinity` in a headless console, so no window shows, and restarts it on failure.

## 4. Pair a phone

```sh
node apps/agent/src/main.ts pair
```
