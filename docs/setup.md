# Set up your own copy

Windows 11 with WSL2 is the supported laptop, with systemd turned on in WSL.
Linux and macOS are experimental: use the steps marked for them below.
macOS has never been run on real hardware.
Commands for Linux and macOS that nobody has run are marked untested.

Each person runs their own copy: your own Vercel project, your own Redis store and your own laptop.
Nothing is shared with anyone else.

## What you need

- A Windows 11 laptop with WSL2 and an Ubuntu distro with systemd on.
  Check with `wsl --version` in PowerShell, and in WSL that `/etc/wsl.conf` holds `[boot]` and `systemd=true`.
  After you change that file, run `wsl --shutdown` in PowerShell and open WSL again.
- Inside WSL: Node 24, pnpm, tmux, zsh, git, and the build tools that `node-pty` compiles with (`sudo apt install build-essential python3 tmux zsh git`).
- Linux (experimental) instead of Windows: a desktop session under systemd, Node 24, pnpm, git, tmux 3.2 or newer, zsh or bash, and the build tools that `node-pty` compiles with.
  The clipboard needs `wl-clipboard` on Wayland (`wl-copy` and `wl-paste`) or `xclip` on X11.
  Downloads go to the folder that `xdg-user-dir DOWNLOAD` names, or `~/Downloads`.
  Power uses `systemctl`, and lock uses `loginctl`, which come with systemd.
  On Debian or Ubuntu: `sudo apt install build-essential python3 git tmux zsh wl-clipboard xclip` (untested as one command).
  Optional, for the Screen tab and opening paths (experimental, untested): see "Screen, input and open path on Linux and macOS" below.
- macOS (experimental, never run on real hardware): Node 24, pnpm, git and tmux from Homebrew (`brew install node@24 pnpm git tmux`, untested).
  `node-pty` ships a prebuilt binary for macOS, so no compiler should be needed (untested).
- The Vercel CLI (`npm install -g vercel`) and a Vercel account.
- An Upstash Redis store, which you create through the Vercel Marketplace below.
- A phone with a current browser.
  The app also runs in a browser tab, but on iPhone pair from the home screen app: Safari and the installed app do not share storage.

## 1. Clone and install

```sh
git clone https://github.com/The-Thought-Magician/copy-pasta.git
cd copy-pasta
pnpm install --frozen-lockfile
mkdir -p ~/.local/bin
ln -s "$PWD/apps/agent/src/main.ts" ~/.local/bin/copypasta
copypasta help
```

`copypasta help` must print the usage text.
If the shell does not find `copypasta`, add `~/.local/bin` to your `PATH` and open a new shell.

## 2. Link a Vercel project

```sh
vercel login
vercel link
```

Answer the questions to create a new project.
This writes `.vercel/project.json` in the repository folder.

## 3. Create the Redis store

The terms of the Upstash integration must be accepted in the browser first: open the Vercel dashboard, Marketplace, Upstash, and accept them.
Then run:

```sh
vercel integration add upstash/upstash-kv --plan free --name copy-pasta-redis \
  -m primaryRegion=bom1 -m eviction=false -m prodPack=false -m autoUpgrade=false \
  -e production --no-claim --no-env-pull
```

`primaryRegion` is your choice.
Pick the Upstash region closest to you, and remember it for step 7.
The command adds `REDIS_URL` to the production environment of your project.

## 4. Choose the web address

The passkeys on your phone are tied to the address.
If you change the address later, you must pair the phone again.

- Free address: `https://<project name>.vercel.app`, using the project name from step 2.
  Check the exact address in the project's Domains tab in the Vercel dashboard.
- Custom domain: for example `https://paste.example.com`.
  Add it with `vercel domains add paste.example.com`, then create the DNS record that Vercel prints at your DNS provider.
  Check it with `vercel domains verify paste.example.com`.
  The certificate can take a few minutes after the DNS record exists.
  If the address still shows a certificate error after that, request it with `vercel certs issue paste.example.com`.

Use one of the addresses above, not the longer ones Vercel makes for each deployment: those can ask for a Vercel login.
If your address also shows a Vercel sign-in page, turn that protection off with `vercel project protection disable --sso`.

Write the address as an origin: `https://`, the host, and nothing after it.

## 5. Write the laptop config

```sh
umask 077
vercel env pull .vercel/production.env --environment production
grep '^REDIS_URL=' .vercel/production.env | cut -d= -f2- | tr -d '"' > .vercel/redis-url
{ echo https://paste.example.com; cat .vercel/redis-url; } | copypasta init
rm .vercel/production.env .vercel/redis-url
umask 022
```

`umask 077` keeps the two temporary files readable by you alone.

Use your own address from step 4 in place of `https://paste.example.com`.
`copypasta init` also asks for both values if you run it without input: the Redis URL is not shown as you type.
It writes `~/.config/copy-pasta/config.json` with a new random relay secret, and refuses to overwrite an existing file.
It never prints the secret or the Redis URL.

## 6. Set the other production variables

```sh
copypasta relay-secret | vercel env add RELAY_SECRET production --sensitive
vercel env add APP_ORIGIN production
```

`copypasta relay-secret` prints only the secret, and only when its output is piped, never to a terminal.
`vercel env add APP_ORIGIN production` asks for the value: type the address from step 4.

If you used the wrong address, fix it with `vercel env update APP_ORIGIN production` and deploy again.

## 7. Build and deploy

```sh
export RELAY_REGION=bom1
export RELAY_MAX_DURATION=800
node apps/web/scripts/build.mjs
mkdir -p apps/web/.vercel
cp .vercel/project.json apps/web/.vercel/project.json
vercel deploy --prebuilt --prod --cwd apps/web
```

- `RELAY_REGION` is the region of the relay function and defaults to `bom1` (Mumbai).
  Set it to the Vercel region closest to the Redis region you chose in step 3, so each message makes a short trip.
- `RELAY_MAX_DURATION` is how many seconds a phone connection may last before it reconnects.
  It defaults to 800, which needs the Pro plan.
  On the free Hobby plan set it to `300`.

Open the address on the phone.
It should show the app's install page.

## 8. Run the agent on the laptop

Use the part for your system.
All three parts start the agent at sign-in and restart it if it fails.

### Windows with WSL

In WSL, from the repository folder:

```sh
mkdir -p ~/.config/systemd/user
sed -e "s|@NODE@|$(command -v node)|" -e "s|@REPO@|$PWD|" \
  apps/agent/install/copypasta.service > ~/.config/systemd/user/copypasta.service
systemctl --user daemon-reload
sudo loginctl enable-linger "$USER"
systemctl --user enable --now copypasta
systemctl --user status copypasta
```

`enable-linger` keeps your user services running when no terminal is open.
The agent refuses to start if a file in `~/.config/copy-pasta` can be read by group or others.
Logs go to the journal: `journalctl --user -u copypasta`.

### Linux (experimental)

The agent must run inside your desktop session, because the clipboard tools need `WAYLAND_DISPLAY` or `DISPLAY`.
The unit below starts after the desktop's `graphical-session.target`, which is when GNOME and KDE have put those variables into the user manager.
From the repository folder (untested as a whole; `systemd-analyze --user verify` accepted the unit):

```sh
mkdir -p ~/.config/systemd/user
sed -e "s|@NODE@|$(command -v node)|" -e "s|@REPO@|$PWD|" \
  apps/agent/install/copypasta-linux.service > ~/.config/systemd/user/copypasta.service
systemctl --user daemon-reload
systemctl --user enable --now copypasta
systemctl --user status copypasta
```

If your window manager does not start `graphical-session.target` (some i3 and sway setups), the unit never starts.
Then run `systemctl --user import-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY XDG_RUNTIME_DIR` from your session, change `WantedBy=graphical-session.target` in the unit to `WantedBy=default.target`, and run `systemctl --user reenable copypasta` (untested).
The agent stops when you sign out, and starts again at the next sign-in.
Logs go to the journal: `journalctl --user -u copypasta`.

The agent logs `clip.failed code=ENOENT` when `wl-copy`, `wl-paste` or `xclip` is missing, and `code=NO_DISPLAY` when the service has neither variable.
The phone then shows that the clipboard could not be read or written.

### macOS (experimental, never run on real hardware)

All of this is untested.
The agent must run in your login session (a LaunchAgent), because `pbcopy`, `pbpaste` and `osascript` need it.
From the repository folder:

```sh
mkdir -p ~/Library/LaunchAgents ~/Library/Logs
sed -e "s|@NODE@|$(command -v node)|" -e "s|@REPO@|$PWD|" -e "s|@HOME@|$HOME|g" \
  apps/agent/install/app.copypasta.agent.plist > ~/Library/LaunchAgents/app.copypasta.agent.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/app.copypasta.agent.plist
launchctl print "gui/$(id -u)/app.copypasta.agent"
```

The plist puts `/opt/homebrew/bin` and `/usr/local/bin` on `PATH`, so the agent finds Homebrew's `tmux`.
It also sets `LANG`, because launchd does not and tmux would show accents and emoji as `_`.
Logs go to `~/Library/Logs/copy-pasta.log`.
The first shut down or restart from the phone makes macOS ask whether `node` may control System Events.
Answer it at the laptop once, or allow it in System Settings, Privacy and Security, Automation.

## 9. Keep WSL open after sign-in (Windows only)

WSL stops when nothing uses it.
This registers a Windows scheduled task that starts at sign-in and keeps the distro open without a visible window.
Run it once from WSL:

```sh
powershell.exe -NoProfile -ExecutionPolicy Bypass \
  -File "$(wslpath -w apps/agent/install/keep-wsl-open.ps1)" -Distro "$WSL_DISTRO_NAME"
```

It starts at your next sign-in.
To start it now, in PowerShell: `Start-ScheduledTask -TaskName 'copy-pasta keep WSL open'`.

## 10. Pair the phone

1. Open the address on the phone and add it to the home screen, then open it from there.
2. Run `copypasta pair` in WSL, or in a terminal on Linux or macOS. It shows a QR code.
3. Scan the code from inside the app.
4. Check that the phone and the laptop show the same 6-digit code, then answer `y` on the laptop.
5. Unlock on the phone with its passkey.

### Another laptop

One phone can pair with more than one laptop.
Run `copypasta pair` on the other laptop, then on the phone open More and choose Add a laptop.
The other laptop must use this same copy-pasta address and Redis: a laptop on a different deployment cannot be added.
Switch between laptops with the name at the top of the app.
Saved commands and the passkey are kept for each laptop.

### Share menu

On Android, the phone's share menu lists copy-pasta only when the app is on the home screen.
After an update, open the app once so the new service worker takes over; if the menu still does not list it, remove the app from the home screen and add it again, because Android reads the manifest when the app is installed.
A share that arrives before the new service worker is in control is not received.
Shared items are kept on the phone for at most 10 minutes and deleted when sent or cancelled.
At most 10 files and 100 MB together are kept.
A website cannot plant a share: a form posted from another site is refused.

## 11. Check that it works

- `copypasta status` lists the phone and its unlock state.
- On the phone, the Clipboard tab sends text, and `copypasta send-text` on the laptop sends text back.
- Open a terminal tab on the phone and run `echo hi`.
- In a terminal, the Commands button saves a command and types it for you.
- Under More on the phone, Devices and activity lists the phones and what they did.
  The same log is `copypasta activity`, with times in UTC, and `copypasta activity --device <id>` shows one phone.
- `copypasta devices` marks the owner, the phone paired first.
  Only the owner can disconnect or remove other phones from the app.
  `copypasta owner <id>` makes another phone the owner.
- Under More, turn notifications on, then run `copypasta notify done` on the laptop: the phone shows "Claude Code finished on LAPTOP-NAME" (see "Notifications and Claude Code hooks").
- On Linux and macOS the Power tab lists only what that system can do, and the Terminal tab has no PowerShell button.

## Notifications and Claude Code hooks (optional)

The laptop sends Web Push messages itself, so there is nothing to set up on Vercel.
On first start the agent makes a push key and keeps it in `~/.config/copy-pasta/vapid.json`; back it up like the other files there, and note that a new key means each phone turns notifications on again.

1. Update and restart the agent (see Update below), then open the app on the phone.
2. Under More, choose "Turn notifications on" and allow notifications when the phone asks.
   On an iPhone the app must be on the home screen first (iOS 16.4 or later).
   With several laptops, each one has its own switch, and turning one on or off does not change the others.
   Each kind can be set to sound, quiet or off: "Claude Code needs you", "Claude Code finished" and "A command finished".
3. Print the hooks and add them to `~/.claude/settings.json` yourself, merged with what is already there.
   Nothing in this project edits that file.

```sh
copypasta hooks print
```

It prints this:

```json
{
  "hooks": {
    "Notification": [
      {
        "matcher": "permission_prompt",
        "hooks": [
          {
            "type": "command",
            "command": "copypasta notify needs --terminal \"$TMUX_PANE\""
          }
        ]
      },
      {
        "matcher": "idle_prompt",
        "hooks": [
          {
            "type": "command",
            "command": "copypasta notify needs --terminal \"$TMUX_PANE\""
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "copypasta notify done --terminal \"$TMUX_PANE\""
          }
        ]
      }
    ],
    "PermissionRequest": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "copypasta ask --terminal \"$TMUX_PANE\" --wait 120",
            "timeout": 150
          }
        ]
      }
    ]
  }
}
```

- `copypasta` must be on the `PATH` of the shell that runs Claude Code, and Claude Code must run in a terminal that you opened from the phone, so that `$TMUX_PANE` names its terminal.
  In any other terminal the notification still arrives, without a terminal name.
- The `Notification` hooks send "Claude Code needs you on LAPTOP-NAME" when Claude Code waits for a permission or for input.
  The `Stop` hook sends "Claude Code finished on LAPTOP-NAME" after each reply.
  Tapping the notification opens the app on that terminal.
- The `PermissionRequest` hook is the Approve and Deny buttons.
  It runs `copypasta ask`, which pushes the tool name, such as "Bash", and waits for an answer up to `--wait` seconds (120 here, and `timeout` is 30 seconds more).
  It prints the decision that Claude Code expects, or nothing when nobody answered, and then Claude Code asks on the laptop as usual.
  The tap on Approve or Deny opens the app, which asks for the passkey if it is locked and shows the whole request, read from the laptop; Deny is then sent; Approve asks for a fresh passkey check, even when the app is already unlocked, before anything is approved.
  Leave this hook out if you do not want it: the other two work alone.
- **Approval rules:** More, Approvals, lists what is waiting, the Claude sessions per terminal, the session rules (with Revoke), your default rules and the last 50 answers.
  A default rule is a tool, alone or with a prefix: `Read`, `Bash: git status`, `Edit: ~/code/app/`.
  A request that matches is allowed at once, but only for Claude Code inside a terminal opened by copy-pasta; adding a rule asks for your passkey.
  A Bash rule never matches a command with `;`, `&`, `|`, a backtick, `<`, `>`, parentheses or a line break.
  The rules are in `~/.config/copy-pasta/approve-rules.json`; the history is in `approve-history.json` next to it.
  The Approve sheet also offers "Allow Tool in terminal until it ends", which lasts until the terminal closes or the laptop program restarts.
- While the hook waits, the question may not be on the laptop's screen yet.
  If you often sit at the laptop, lower `--wait` and `timeout` in the hook.
  This was written from the Claude Code hooks documentation (`PermissionRequest` input and the `hookSpecificOutput` decision JSON), and the behaviour of the local prompt while the hook waits was not confirmed on a real laptop.
- Mark a long command like this, and the phone says "A command finished on LAPTOP-NAME":

```sh
long-command; copypasta notify command
```

- `copypasta notify <needs|done|command> [--terminal <terminal id or $TMUX_PANE>]` prints how many phones it reached.
  If the agent is not running it says so on standard error and still exits 0, so a hook does not show "hook failed" after every reply.
  A phone that turned that kind off, or has no notifications on, is not counted.

## Windows helper (optional)

Without it, the Screen tab cannot show or touch the lock screen, a User Account Control prompt or an elevated window, because Windows keeps those away from programs that run as you.
The helper is a small Windows service that can.
Read the warning in `SECURITY.md` first: with the helper installed, any program that runs as your Windows user can ask it to click "Yes" on a UAC prompt or to unlock the screen.

Run these in WSL.
Each one that changes Windows opens one UAC prompt, then an administrator PowerShell window that tells you what it did and waits for Enter.

```sh
copypasta helper install    # compile, install the service, stay awake on mains power
copypasta helper set-pin    # type the unlock PIN into the administrator window
copypasta helper status     # installed, running, PIN stored
copypasta helper clear-pin  # delete the stored PIN
copypasta helper uninstall  # remove everything and restore the power settings
```

- `install` compiles `apps/agent/helper/CopyPastaHelper.cs` with the .NET Framework compiler in `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\`, copies the exe to `C:\Program Files\copy-pasta\`, and creates the auto-start service `copypasta-helper`.
  It also sets the laptop to never sleep or hibernate while plugged in (`powercfg /change standby-timeout-ac 0` and `hibernate-timeout-ac 0`) after saving the old values. Battery settings stay as they are.
- `set-pin` stores the PIN of your Windows account, encrypted, in `C:\ProgramData\copy-pasta\pin.dat`. The PIN is typed only in the administrator window.
  The phone then shows an Unlock laptop button on the Screen tab, for the first phone you paired.
  The unlock works with a PIN sign-in; a password or a fingerprint-only account cannot use it.
- `uninstall` stops and removes the service, deletes its files and the PIN, and puts the old power settings back.
- Update the helper after a `git pull` by running `copypasta helper install` again. A PIN stored by an older version must be stored again with `set-pin`.

The agent needs no restart: it looks again each time a phone connects.

## Optional: faster screen with the direct path

After unlock the phone tries to connect straight to the laptop with WebRTC, then through your own TURN server if you have one, and falls back to the relay when neither works.
Nothing has to be set up for the direct try: the laptop program installs `node-datachannel` with `pnpm install`, and the phone asks the relay for a public STUN server (`stun:stun.l.google.com:19302`).
To use a different STUN server, set `ICE_STUN` on Vercel to a comma separated list such as `stun:stun.example.com:3478`, or to `none`.
The dot and word in the top bar show `Direct`, `TURN` or `Relay`.

### WSL2 and the direct path

WSL2 in its default NAT mode sits behind a NAT that Windows runs, so the phone cannot reach the address that the laptop program sees, and a direct link on the same network will usually fail.
Windows 11 22H2 and later can use mirrored networking: add this to `%UserProfile%\.wslconfig`, then run `wsl --shutdown` and start WSL again.

```ini
[wsl2]
networkingMode=mirrored
```

Mirrored mode changes how WSL shares the network with Windows, so read Microsoft's page on it first.
Without it, the TURN server (below) or the relay carries the session, and nothing breaks.

## Optional: your own TURN server

A TURN server relays the encrypted bytes when a direct link is not possible, for example when the phone is on mobile data.
It is faster than the relay because it is not a Vercel function plus Redis, but it sees both IP addresses and the timing (see `SECURITY.md`).
You run it yourself, on any machine with a public address, with `coturn`.
This section is generic; replace `turn.example.com` with your host.

1. Install coturn (`sudo apt install coturn`) and choose a long random secret, for example `openssl rand -base64 32`.
2. In `/etc/turnserver.conf`:

   ```ini
   listening-port=3478
   tls-listening-port=5349
   realm=turn.example.com
   server-name=turn.example.com
   fingerprint
   use-auth-secret
   static-auth-secret=<the secret>
   cert=/etc/letsencrypt/live/turn.example.com/fullchain.pem
   pkey=/etc/letsencrypt/live/turn.example.com/privkey.pem
   min-port=49152
   max-port=49999
   no-multicast-peers
   denied-peer-ip=10.0.0.0-10.255.255.255
   denied-peer-ip=172.16.0.0-172.31.255.255
   denied-peer-ip=192.168.0.0-192.168.255.255
   denied-peer-ip=127.0.0.0-127.255.255.255
   no-cli
   ```

   `use-auth-secret` turns on coturn's time limited logins (the "TURN REST API").
   The `denied-peer-ip` lines stop the server from being used to reach machines on its own network.
3. Open the firewall: 3478 UDP and TCP, 5349 TCP (TLS), and the relay range 49152 to 49999 UDP.
4. Give Vercel the address and the secret, then deploy again:

   ```sh
   vercel env add TURN_URLS production
   vercel env add TURN_SECRET production --sensitive
   ```

   `TURN_URLS` is a comma separated list, for example `turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp`.
   `TURN_SECRET` is the same value as `static-auth-secret`, at least 16 characters.
5. If either variable is missing, the relay hands out no TURN server and everything works as before.

The relay makes a login of the form `<expiry>:<id>` with the password `base64(HMAC-SHA1(secret, login))`, valid for about 10 minutes, and stores nothing.
The relay gives it only to the laptop, which passes it on to a phone that is unlocked. The relay never gives a TURN login to a phone's own token, because it cannot know that a phone was removed.

Cost is whatever your host charges for the machine and for the bytes that pass through it.
Only the phone and laptop traffic of the sessions that cannot connect directly goes through it.

## Optional: your own TURN server at home

The direct link between a phone and the laptop needs a TURN server when the two cannot reach each other straight away.
This runs one on the laptop, as a small Windows program (not inside WSL, and WSL's networking stays as it is).
Use it only if the laptop is on your home network and you can forward ports on the router by hand.
It is optional and fails quietly: when the laptop is away from home, off, or the ports are not forwarded, phones use the direct path or the relay and nothing breaks.
Read "The home TURN server" in `SECURITY.md` first.

Run the `copypasta` commands in WSL.
You also need a domain at Namecheap, and a router that can forward ports.
`example.com` and `turn.example.com` below stand for yours.

1. Build the program.
   `pnpm turn:build` writes `apps/turn/dist/copypasta-turn.exe`.
   It needs no Go beforehand: `apps/turn/toolchain.sh` downloads the pinned Go version into `~/.cache/copy-pasta/go`, checks the download against a hash, and cross-compiles for Windows.
   The same source gives the same file.
2. Give the server a name that follows your home address.
   In Namecheap, open the domain, then Advanced DNS, switch Dynamic DNS on and copy the password it shows.
   Add an `A + Dynamic DNS Record` for the host `turn` with any address as its value, such as `192.0.2.1`; the agent replaces it.
3. Install it. This asks for one UAC prompt.

   ```sh
   copypasta turn install --name turn.example.com
   ```

   The name is split at its first dot: `turn` is the host and `example.com` the domain.
   For a host with a dot, such as `a.b.example.com`, add `--domain example.com`.
   `--relay-ports 40000-40039` is the default: the UDP ports for relayed traffic, at most 1000, from 1024 up and not 3478.
   Fewer ports mean fewer to forward and fewer people at once; 40 ports suit one person.
   The default lies below Windows' dynamic port range (49152 and up), where other programs take their temporary ports.
   Check that Windows has not reserved ports in your range (Hyper-V and WSL sometimes do): run `netsh int ipv4 show excludedportrange protocol=udp` in Windows, and if a listed range overlaps yours, pick another with `--relay-ports`.
4. Let the agent keep the name current.

   ```sh
   copypasta turn ddns set      # run this at home: asks for the Namecheap Dynamic DNS password, hidden
   systemctl --user restart copypasta
   ```

   The agent then asks a public address service (`https://api.ipify.org`; `--ip-service <https url>` chooses another) every 5 minutes and calls Namecheap only when the address changed.
   The password is kept in `~/.config/copy-pasta/ddns-password`, readable only by you.
   `ddns set` also records which router you are connected to (its hardware address) as your home network.
   The agent moves the name only while the laptop is on that router, so a café's address never replaces your home one; away from home it leaves the name alone and logs one line.
   Run `ddns set` again at home if you replace the router.
5. Give the laptop a fixed address on your network, so that the forwards keep working.
   Run `ipconfig` in Windows and note the IPv4 address of the Wi-Fi or Ethernet adapter (not the WSL one).
   In the router, make a DHCP reservation for that adapter's MAC address, and in Windows turn off "Random hardware addresses" for this network.
6. Forward these ports on the router to that address:

   | Port        | Protocol    | What for                                          |
   | ----------- | ----------- | ------------------------------------------------- |
   | 3478        | UDP and TCP | TURN                                              |
   | 443         | TCP         | TURN over TLS, which gets through strict networks |
   | 40000-40039 | UDP         | relayed traffic (your `--relay-ports`)            |

   The install opens the same ports in the Windows firewall, for this program only, on Private and Public networks.
   Windows files a home network as Public more often than you would think, and a rule for Private alone would then do nothing.
   Domain networks are left out.
7. Tell the relay.

   ```sh
   copypasta turn secret    # prints nothing secret, only the commands below with your name filled in
   copypasta turn secret --print-for-vercel | vercel env add TURN_SECRET production --sensitive
   echo 'turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp,turns:turn.example.com:443?transport=tcp' | vercel env add TURN_URLS production
   ```

   Then deploy again.
   The laptop uses the secret in `turn-secret` to make a login that lasts 10 minutes for each unlocked phone (the "TURN REST API" scheme that coturn also uses), and sends it to the phone inside the encrypted session with the server addresses, so Vercel needs no TURN variables for phones. The relay's copy only makes the laptop's own login.
   Treat `TURN_SECRET` like `RELAY_SECRET`: whoever has it can make logins for the server.
8. Check it.

   ```sh
   copypasta turn status    # installed, service running, firewall rules, what is set
   copypasta turn test      # a real TURN login and allocation against the public name
   ```

   `test` runs on the laptop, against the public name, over UDP, TCP and TLS, and prints one line per step.
   `dns` means the name does not resolve yet, so check the Namecheap record and wait a minute.
   `connect` means the port does not reach the program: check the router forward and the firewall rules.
   For `tls`, the first certificate comes from Let's Encrypt a minute or so after port 443 is reachable.
   `login` means the secret differs from the one the server holds, and `allocate` means the server hands out an address other than the name's.
   `relay` and `filter` check that a public peer is accepted and a private one refused.
   A step can also fail only because your router does not send traffic that comes from the laptop, to its own public address, back to the laptop ("NAT loopback").
   In that case `test` fails here while phones outside still work; check from outside with a port checker site for TCP 3478 and TCP 443.

The certificate for the name comes from Let's Encrypt through the TLS-ALPN-01 challenge on port 443, inside the same program, and is renewed on its own.
By running the server you accept the Let's Encrypt subscriber agreement.
Without a certificate, TLS fails and UDP and TCP on 3478 keep working.
Certificate names are public (certificate transparency logs), so the name you choose becomes public.

Where things are:

| What                                | Where                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| program                             | `C:\Program Files\copy-pasta-turn\`                                             |
| service                             | `copypasta-turn`, automatic start, runs as LocalService                         |
| secret, certificate cache, log      | `C:\ProgramData\copy-pasta-turn\` (SYSTEM, administrators and the service only) |
| settings, secret copy, DNS password | `~/.config/copy-pasta/turn.json`, `turn-secret`, `ddns-password`                |

Update it after a `git pull` with `pnpm turn:build`, then `copypasta turn install --name turn.example.com` again.
`copypasta turn uninstall` removes the service, the firewall rules, the program, its data folder and the three files in `~/.config/copy-pasta`; remove the router forwards and the Vercel variables yourself.
`pnpm turn:test` runs `gofmt`, `go vet` (for Linux and Windows) and `go test` on the server if Go is installed.

## Update

```sh
git pull
pnpm install --frozen-lockfile
systemctl --user restart copypasta
node apps/web/scripts/build.mjs
vercel deploy --prebuilt --prod --cwd apps/web
```

Use the same `RELAY_REGION` and `RELAY_MAX_DURATION` as before.
On macOS, restart the agent with `launchctl kickstart -k "gui/$(id -u)/app.copypasta.agent"` instead of `systemctl` (untested).

## Remove everything

On the laptop, in WSL or on Linux:

```sh
systemctl --user disable --now copypasta
rm ~/.config/systemd/user/copypasta.service ~/.local/bin/copypasta
rm -r ~/.config/copy-pasta
tmux -L copypasta kill-server
```

If you installed the Windows helper, run `copypasta helper uninstall` first.
If you installed the home TURN server, run `copypasta turn uninstall` first.

In PowerShell on Windows:

```powershell
Unregister-ScheduledTask -TaskName 'copy-pasta keep WSL open' -Confirm:$false
```

On macOS, instead of the `systemctl` lines (untested):

```sh
launchctl bootout "gui/$(id -u)/app.copypasta.agent"
rm ~/Library/LaunchAgents/app.copypasta.agent.plist ~/.local/bin/copypasta
rm -r ~/.config/copy-pasta
tmux -L copypasta kill-server
```

On Vercel:

```sh
vercel domains remove paste.example.com
vercel integration resource remove copy-pasta-redis
vercel project remove <project name>
```

Skip the first command if you used the free address.

## Troubleshooting

| What you see                                   | What to check                                                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The phone shows a Vercel sign-in page          | Use the address from step 4, or run `vercel project protection disable --sso`.                                            |
| Certificate error on a custom domain           | Wait a few minutes after the DNS record, then run `vercel certs issue <domain>`.                                          |
| `copypasta pair` says the agent is not running | `systemctl --user status copypasta` and `journalctl --user -u copypasta`.                                                 |
| The agent stops with "readable by group"       | `chmod 700 ~/.config/copy-pasta && chmod 600 ~/.config/copy-pasta/*`.                                                     |
| The badge says Relay on the same Wi-Fi         | WSL2 in NAT mode hides the laptop. See "WSL2 and the direct path" above.                                                  |
| The phone cannot reach the laptop              | `REDIS_URL`, `RELAY_SECRET` and `APP_ORIGIN` on Vercel must match the laptop config, then deploy again.                   |
| The phone says the pairing code is not valid   | The code lasts 5 minutes and works once: run `copypasta pair` again.                                                      |
| It worked, then stopped after you signed out   | Check step 9 and that linger is on: `loginctl show-user "$USER" -p Linger`.                                               |
| The app asks you to pair again                 | The address changed, so the passkey no longer fits. Pair again.                                                           |
| `pnpm install` fails on `node-pty`             | Install `build-essential` and `python3`, then run it again.                                                               |
| Linux: the clipboard does not work             | Install `wl-clipboard` (Wayland) or `xclip` (X11), and check `systemctl --user show-environment`.                         |
| Linux: lock does nothing                       | `loginctl show-user "$USER" --property=Display --value` must print a session id.                                          |
| macOS: shut down and restart do nothing        | Allow the Automation prompt for `node`, as described in step 8.                                                           |
| macOS: lock only turns the screen off          | Set System Settings, Lock Screen, "Require password after screen saver begins or display is turned off" to "Immediately". |

## Screen, input and open path on Linux and macOS (experimental, untested)

The phone shows the Screen tab, and the Open path field, only for a feature that the agent lists.
The agent lists a feature only when the tools it needs are on its `PATH`, and it looks again each time a phone connects.
`copypasta status` prints why a feature is off.
Nothing here has been run on a real desktop: the code is tested with fake programs only.
An unlocked paired phone that sees the screen and controls the mouse and keyboard can do what you can do there, so lock the phone and revoke a lost one.

| System                         | Needs                                                         | Install on Debian or Ubuntu, or with Homebrew |
| ------------------------------ | ------------------------------------------------------------- | --------------------------------------------- |
| Linux, X11                     | `xdotool` and ImageMagick's `import`                          | `sudo apt install xdotool imagemagick`        |
| Linux, Wayland with wlroots    | `grim`; with `ydotool` and its daemon `ydotoold`, also input  | `sudo apt install grim ydotool`               |
| Linux, GNOME or KDE on Wayland | nothing works: both are blocked for a plain program           | use an X11 session instead                    |
| Linux, open path               | `xdg-open` and a graphical session; places use `xdg-user-dir` | `sudo apt install xdg-utils`                  |
| macOS                          | `screencapture`, `sips`, `osascript` and `open`, all built in | nothing to install                            |

Linux details:

- X11 means `DISPLAY` is set and `WAYLAND_DISPLAY` is not. The service needs both variables that your session has: see the `import-environment` line above.
- On Wayland, `ydotoold` must be running as your user, and its socket must be at `$YDOTOOL_SOCKET`, `$XDG_RUNTIME_DIR/.ydotool_socket` or `/tmp/.ydotool_socket`. `ydotool` types for a US keyboard layout only. Absolute pointer moves are known to be unreliable with it, so treat Wayland input as a best effort.
- GNOME and KDE on Wayland refuse screenshots and fake input from a plain program unless a desktop portal asks you each time. This build does not use portals, so those sessions list neither feature.
- The lock screen is detected with `loginctl show-session` (`LockedHint`). When logind cannot say, the picture is sent as it is.

macOS details:

- The first picture asks for Screen Recording permission, and the first click or key asks for Accessibility permission, each for the program that runs the agent (for a LaunchAgent that is `node`). Answer at the laptop, or allow it in System Settings, Privacy and Security. Without Screen Recording the picture shows only the wallpaper, and without Accessibility the clicks and keys are ignored; the agent cannot tell.
- The picture is the main display only. It goes through a private temporary file that is deleted at once.
- The lock screen is detected with `CGSSessionScreenIsLocked`. The phone then shows that the laptop is locked.

| Problem                                         | Fix                                                                                 |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- |
| The Screen tab is missing                       | Run `copypasta status` and read the reason, then install the tool it names.         |
| Linux: the picture is black or the click misses | Check that the session is X11, and that the service has `DISPLAY` and `XAUTHORITY`. |
| macOS: the picture is only the wallpaper        | Allow Screen Recording for `node`.                                                  |
| macOS: clicks and keys do nothing               | Allow Accessibility for `node`.                                                     |

## What it may cost

You pay Vercel and Upstash directly.
The relay function runs only while a phone is connected, and it bills the time it runs.
The Vercel Hobby plan and the Upstash free plan are free within their limits, and both have monthly usage caps.
Read their current pricing pages before you rely on that.
A custom domain costs what your registrar charges.
