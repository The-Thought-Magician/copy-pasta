# copy-pasta

Use your laptop from your phone: send text, passwords and files either way, open its terminals, run Claude Code in them, see and control its screen, and shut down, restart, sleep, hibernate or lock it.

Windows 11 with WSL2 is the supported laptop.
Linux and macOS are experimental: they are tested with fakes only, never on a real desktop.
macOS has never been run on real hardware.
Each person runs their own copy: your own Vercel project, Redis store and laptop.

The phone side is a web app you can add to the home screen.
The laptop side is a small program that runs in WSL on Windows, or directly on Linux or macOS.
Everything between them is encrypted end to end, so the server in the middle cannot read it.

## What it does

- **Clipboard:** text and passwords, both ways. Passwords are masked on screen and never logged.
- **Clipboard history:** the last 25 items copied on the laptop, if Windows clipboard history is on.
  Linux and macOS have no clipboard history to show.
- **Files:** up to 100 MB each, both ways. A transfer carries on after a dropped connection.
- **Terminals:** WSL (`zsh`) and PowerShell on Windows, your login shell (`zsh` or `bash`) on Linux and macOS.
  They keep running on the laptop when the phone disconnects.
  The Text button shows the last 500 lines as plain text you can select, with long lines whole, and Copy all copies them.
  In Select mode a tap on a line copies the whole line, even when it runs past the screen.
- **Claude Code:** runs in those terminals like any other program.
- **Laptop status:** the More tab shows the battery percent, whether it is charging and how long the laptop has been on, such as `34% · charging · up 2 d`. A desktop shows only the uptime.
- **Share menu:** on Android, share text, a link, a photo or a file to copy-pasta from any app and the app opens a "Send to laptop" sheet.
  Nothing is sent until you tap one button on that sheet.
  The share target needs the app on the home screen.
- **Saved commands:** a Commands button in a terminal keeps a list of commands you type often, on the phone, for each laptop.
  Tap one to type it into the terminal, with an option to press Enter too.
- **Several laptops:** one phone can pair with several laptops that use the same copy-pasta address.
  Pick the laptop from the name at the top, and add another under More, Add a laptop.
- **Open a link:** type or paste a web link on the phone and the laptop opens it in its default browser. Only `http` and `https` links are accepted.
- **Devices:** a Devices screen under More lists every paired phone with its name, whether it is online, unlocked or locked, and when it was last seen.
  One paired phone is the owner, the earliest by default.
  Only an unlocked owner can disconnect or remove another phone from the app.
- **Terminal owner:** the terminal list says which phone opened each terminal, such as `zsh 1 · opened by My Pixel`.
  Older terminals say `unknown`.
- **Activity:** the laptop keeps a log of what each phone did, with the time and the phone's name, never the contents.
  Any unlocked phone can read the newest 200 entries on the Devices screen, filtered by phone.
- **Screen (Windows):** see the whole desktop, all monitors, and use it like the person at the laptop. The picture fills the screen and the phone works as a trackpad: drag one finger to move the pointer, tap to click, tap twice to double click, tap with two fingers to right click, drag with two fingers to scroll, double-tap and hold to drag, and pinch to zoom. A switch in the ⋯ menu changes to touch mode, where a tap clicks where you touch and a long press right clicks; every gesture also has a button in the menu. The keyboard button opens the phone keyboard with a row for Esc, Tab, Ctrl, Alt, Shift, Win, arrows, Enter, Backspace and the F keys: tap a modifier for the next key, or twice to keep it on, including for the next click.
  Without the optional Windows helper, Windows does not allow input on the lock screen, on User Account Control prompts or on Ctrl+Alt+Del, and the phone says so.
  With the helper installed (see below), the screen and input also reach the lock screen, UAC prompts and administrator windows.
  An unlocked paired phone can now see the screen and control the mouse and keyboard, so lock the phone and revoke a lost one.
  With more than one monitor, buttons `1`, `2` and `All` pick what the tab shows; the phone remembers the choice for each laptop, and taps land on the monitor you picked.
  The Live button, on by default while the tab is open, shows the screen as it changes: a frame is sent only when something changed, about 2 or 3 a second through the relay and up to 10 a second on a direct link, and rougher when the phone falls behind. Refresh still takes one picture.
  The laptop starts one small worker program on the first screen or input request, so a picture takes a fraction of a second instead of one to two seconds, and ends it after five idle minutes. It is built once from source with the compiler that comes with Windows, into `%LOCALAPPDATA%\copy-pasta`.
  Linux and macOS list it only when the tools it needs are installed, and mark it experimental, never run on a real desktop: X11 with `xdotool` and ImageMagick, Wayland on wlroots compositors with `grim` and `ydotool`, and macOS with its own tools after you allow Screen Recording and Accessibility once.
  GNOME and KDE on Wayland block both for a plain program, so the phone hides the tab there, and `copypasta status` says why.
  See `docs/setup.md`.
- **Windows helper (optional, Windows only):** a small service that runs as SYSTEM, installed once with one UAC prompt by `copypasta helper install`.
  It lets an unlocked phone see and click UAC prompts, the lock screen and administrator windows, and adds an Unlock laptop button that types a PIN that you stored with `copypasta helper set-pin`.
  It also keeps the laptop awake on mains power.
  **Read this before you install it:** any program that runs as your Windows user can then ask the helper to click "Yes" on a UAC prompt or to unlock the screen, so UAC no longer protects you from programs you run, and an unlocked paired phone can do anything an administrator can. See `SECURITY.md` and `docs/setup.md`.
  An Admin PowerShell terminal is not part of it yet.
- **Notifications:** the phone gets a notification when Claude Code on the laptop needs you or finishes a reply, and when a long command that you marked ends, even with the app closed.
  You turn them on under More, per phone, and each kind can be on, quiet or off.
  The text is fixed, such as `Claude Code needs you on LAPTOP-NAME`, and never holds terminal or Claude text.
  Tapping it opens the app on that terminal.
- **Approve or Deny:** when Claude Code asks for permission, the notification has Approve and Deny.
  Tapping one opens the app, which asks for the passkey if it is locked and shows the whole request read from the laptop.
  Approve always asks for a fresh passkey check, even when the app is already unlocked; Deny does not.
  Nothing is approved by the notification alone, and a notification never sends a Deny either: the app opens a dialog on the request, and you tap.
- **Approvals page (More):** what waits, each Claude Code session by terminal (working, waiting, done), session rules with Revoke, default rules and the last 50 answers.
  A rule such as `Read` or `Bash: git status` lets Claude Code run that at once inside a copy-pasta terminal, and adding one asks for your passkey.
  "Allow Tool in terminal until it ends" does the same for one terminal.
  Rules widen what runs without you; see `SECURITY.md`.
- **Your own TURN server at home (optional, Windows only):** a small program on the laptop, `copypasta turn install`, that helps the direct link between phone and laptop get through strict networks while the laptop is at home.
  It needs router ports forwarded by hand and a Namecheap dynamic DNS name, and it fails quietly when it cannot be reached. See `SECURITY.md` and `docs/setup.md`.
- **Open a folder or file (Windows):** type a path, or tap Documents, Downloads, Desktop or the WSL home folder, and the laptop opens it in File Explorer or its default app.
- **Direct path:** after unlock the phone tries to open a direct WebRTC data channel to the laptop, for speed.
  It tries a direct link first, then your own TURN server if you set one up, and the relay always stays as the fallback.
  A dot and a word in the top bar say `Direct`, `TURN` or `Relay`.
  Everything on it is still encrypted end to end with the same session keys.
  On WSL2 it may need mirrored networking, see `docs/setup.md`.
- **Power:** shut down, restart, sleep, hibernate and lock, each confirmed first. It cannot turn the laptop on.
  The phone shows only what the laptop can do: macOS has no hibernate.
  Only lock has been tried on a real laptop so far.
  Save your work before you try the others.

## Claude Code from the phone

Claude Code must already be installed and signed in on the laptop.
Open a terminal from the phone and start it inside a project:

```sh
cd ~/code/my-project && claude
```

It keeps working when the phone locks or loses signal.
Open the app again and pick the same terminal to carry on.

There is no separate integration: the app shows the laptop's real terminal, so Claude Code has the same access as it has on the laptop.
Be careful with `--dangerously-skip-permissions`, above all in the home folder.

## Pair a phone

1. Open the web app on the phone and add it to the home screen.
2. Run `copypasta pair` on the laptop and scan the QR code from inside the app.
3. Check that both show the same 6-digit code, then approve on the laptop.
4. Unlock on the phone with its passkey. It locks again after 15 minutes without use.
5. To use a second laptop, run `copypasta pair` on it and choose More, Add a laptop on the phone. The laptop must use this same copy-pasta address.

## Laptop commands

| Command                            | What it does                             |
| ---------------------------------- | ---------------------------------------- |
| `copypasta init`                   | writes the laptop config                 |
| `copypasta relay-secret`           | prints the relay secret, to a pipe only  |
| `copypasta pair`                   | pairs a new phone                        |
| `copypasta devices`                | lists paired phones, marking the owner   |
| `copypasta revoke <id>`            | forgets a phone and ends its session     |
| `copypasta owner <id>`             | makes a phone the owner                  |
| `copypasta activity`               | prints the activity log, times in UTC    |
| `copypasta activity --device <id>` | the same for one phone                   |
| `copypasta send <file>`            | sends a file to the unlocked phone       |
| `copypasta send-text`              | sends standard input as text             |
| `copypasta send-text --secret`     | the same, marked as a password           |
| `copypasta status`                 | shows phones, unlock state and terminals |
| `copypasta notify <kind>`          | pushes `needs`, `done` or `command`      |
| `copypasta ask`                    | a Claude Code hook that asks the phone   |
| `copypasta hooks print`            | prints the Claude Code hooks to add      |
| `copypasta helper <action>`        | manages the optional Windows helper      |
| `copypasta turn <action>`          | manages the optional home TURN server    |

The owner rule only guards the app: a phone with a terminal can run `copypasta revoke` on the laptop too, so it is not a security boundary against a phone that has a shell.
If a paired phone is lost, run `copypasta revoke <id>`: an unlocked phone has full control of the laptop, including its screen, mouse and keyboard.

## Set up

Follow [docs/setup.md](docs/setup.md), step by step from nothing.

## Develop

Needs Node 24 and pnpm.

```sh
pnpm install
pnpm coverage   # unit tests; fails below 100%
pnpm typecheck
pnpm lint
pnpm test:e2e   # real app, relay, Redis and laptop program in headless Chrome
pnpm turn:test  # the home TURN server (Go): gofmt, vet, tests; skipped without Go
```

The design and trust model are in [docs/design.md](docs/design.md), and the message formats in [docs/protocol.md](docs/protocol.md).
A one-page overview with a diagram is in [docs/how-it-works.html](docs/how-it-works.html).

## Licence

MIT, see [LICENSE](LICENSE).
Report security problems as described in [SECURITY.md](SECURITY.md).
