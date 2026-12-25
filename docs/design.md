# Design

## Parts

| Part                | Runs on   | Job                                                                   |
| ------------------- | --------- | --------------------------------------------------------------------- |
| `packages/protocol` | both ends | message schemas, pairing, handshake, encryption, file chunks          |
| `apps/web`          | Vercel    | installable phone app (static Vite and React) and the `/api/ws` relay |
| `apps/agent`        | laptop    | terminals, clipboard, files, power actions                            |

The phone opens a WebSocket to `/api/ws`.
The relay copies frames between that socket and Redis pub/sub.
The agent subscribes to Redis directly, so a Vercel function runs only while a phone is connected.

## Systems

Windows 11 with WSL2 is the supported laptop.
Linux and macOS are experimental, and macOS has never been run on real hardware.
The agent finds out what it runs on once at start: WSL when the Linux kernel release contains `microsoft`, then plain Linux or macOS from the platform.
Any other system stops with a clear message.
`apps/agent/src/system.ts` then picks the clipboard, power, downloads folder and shells for it, and every other part is the same everywhere.
WSLg sets `WAYLAND_DISPLAY` too, so the kernel check decides before the display is looked at.

| Part               | Windows with WSL                           | Linux                                                              | macOS                                                 |
| ------------------ | ------------------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------- |
| Clipboard          | PowerShell and Windows Forms               | `wl-copy` and `wl-paste` on Wayland, `xclip` on X11                | `pbcopy` and `pbpaste` in a UTF-8 locale              |
| Password text      | kept out of history and the cloud          | `wl-copy --sensitive` only if the installed one has it             | written like any text                                 |
| Clipboard history  | Windows Runtime                            | none                                                               | none                                                  |
| Downloads folder   | the Windows known folder                   | `xdg-user-dir DOWNLOAD`, else `~/Downloads`                        | `~/Downloads`                                         |
| Shell              | `zsh` and PowerShell                       | `$SHELL` if zsh or bash, else `/bin/bash`, `/bin/zsh`              | `$SHELL` if zsh or bash, else `/bin/zsh`, `/bin/bash` |
| Shut down, restart | `shutdown.exe`                             | `systemctl poweroff`, `systemctl reboot`                           | `osascript` telling System Events                     |
| Sleep, hibernate   | PowerShell, `shutdown.exe /h`              | `systemctl suspend`, `systemctl hibernate`                         | `pmset sleepnow`, no hibernate                        |
| Lock               | `rundll32.exe user32.dll,LockWorkStation`  | `loginctl lock-session` on the user's own graphical session        | `pmset displaysleepnow`                               |
| Battery            | `Win32_Battery` through PowerShell         | `/sys/class/power_supply/BAT*`                                     | `pmset -g batt`                                       |
| Uptime             | `LastBootUpTime` of Windows, not of WSL    | `/proc/uptime`                                                     | `sysctl -n kern.boottime`                             |
| Open a link        | `rundll32.exe url.dll,FileProtocolHandler` | `xdg-open`                                                         | `open`                                                |
| Screen and input   | a worker program, PowerShell as fallback   | X11: `import` and `xdotool`; wlroots Wayland: `grim` and `ydotool` | `screencapture`, `sips` and `osascript` (JXA)         |
| Open a path        | `explorer.exe`, `rundll32.exe`, `wslpath`  | `xdg-open`; places from `xdg-user-dir`                             | `open`; places under `~`                              |
| Starts at sign-in  | systemd user unit and a scheduled task     | systemd user unit after `graphical-session.target`                 | launchd LaunchAgent                                   |

Every command runs through one helper with a program and an argument list, never a shell string.
Clipboard text goes only through standard input, and is never logged.
`wl-copy` and `xclip` leave a process behind that holds the selection, so the helper has a `quiet` mode that ignores their output and returns when the program itself exits.
A systemd user service belongs to no login session, so `loginctl lock-session` alone has nothing to lock: the agent asks logind for the user's `Display` session and locks that one.
macOS has no public call that locks at once, so lock puts the display to sleep, which locks only when macOS is set to ask for the password immediately.
The phone is told this, and does not say the screen is locked.

The phone learns what the laptop can do through `sys.info`, described in [protocol.md](protocol.md).
A laptop that does not tell it behaves as before, and a phone that does not ask gets the same traffic as before.

## Trust

The relay and Redis see only ciphertext, device ids, sizes and times.
The agent alone decides who may run commands.

1. `copypasta pair` on the laptop shows a QR code holding a pairing id, the agent's public signing key, a 32-byte secret and a relay token. It expires after 5 minutes and works once. These sit in the URL fragment, which browsers do not send to the server. The installed app scans the code itself, or takes it pasted: on iPhone, a code opened by the camera app lands in Safari, whose storage the installed app cannot see.
2. The phone makes a non-extractable ECDSA P-256 device key and a passkey, then sends both public keys encrypted under a key derived from the secret and a fresh random salt, so a retry never reuses a key.
3. The laptop shows the phone's name and a 6-digit check code. The owner compares the code and approves. The agent pins both keys and returns a relay token for that device.

Each connection runs a signed ephemeral ECDH exchange (P-256).
Both ends sign the transcript: protocol version, roles, device id, both ephemeral keys and both nonces.
HKDF-SHA-256 turns the shared secret into one AES-256-GCM key per direction.
Nonces are counters, and a repeated, skipped or altered frame ends the session.

The agent then requires a passkey assertion with user verification whose challenge is bound to the transcript.
It checks the assertion itself, so a compromised relay cannot skip it.
An unlock lasts until 15 minutes pass without a user action, or 12 hours at most.
Reconnects inside that window need only the device key.

Relay tokens are HMACs made with `RELAY_SECRET`.
The relay checks the token before accepting the WebSocket, and checks the `Origin` header.
Tokens travel in the subprotocol header, never in the URL.

The relay serves the app's JavaScript, so someone who controls the Vercel project or the domain could ship code that misuses a paired phone.
End-to-end encryption in a web app cannot prevent that.

The message formats are in [protocol.md](protocol.md).

## Features

- Text and passwords: sent either way; a password is masked on screen and never logged.
- Clipboard history: on Windows, the phone shows the clipboard history (what Win+V shows) only when the button is tapped: the newest 25 items, each with the time and a visible preview of up to 200 characters, and the whole text of one item on a tap. Pictures and other items are listed as "Image" or "Not text" and cannot be opened. The laptop reads it through the Windows Runtime from PowerShell, with one 10 second time budget for all waits, inside the 20 second limit that every clipboard call has. Like the clipboard value, it goes only to an unlocked phone, is dropped if the phone locks first, and is never logged, not even a preview or a count. The phone keeps it in memory only and drops it on lock, disconnect or leaving the tab.
  Linux and macOS have no standard clipboard history, so there the list is always `unsupported`.
- Files: up to 100 MB, sent in encrypted chunks with a SHA-256 check and resumed after a reconnect. They land in the Downloads folder of the system under a safe, unused name.
- Terminals: `zsh` and PowerShell on Windows, one login shell on Linux and macOS, each in its own tmux session on a separate tmux socket, so a dropped connection does not end them. A swipe scrolls tmux's own history, and the next key typed returns to the prompt.
- Terminal text: the phone's Select and Copy work on the rows xterm draws, and under tmux those rows are cut at the screen width, carry tmux's position marker while scrolled, and lack what has scrolled away.
  The laptop still has the text, so the phone asks for it.
  The Text button shows the newest 500 lines as plain page text, wrapped lines joined, so a long line is whole and the phone's own selection handles work; Copy all copies it.
  In Select mode a tap with no drag on a row copies the whole line that covers the row.
  The laptop runs `tmux capture-pane` on the session's pane, passing only the validated session id in an argument list.
  For a tapped row it reads the scroll position, the pane joined (`-J`) and the pane row by row (`-N`) in one tmux call, because tmux gives no per-row wrap flag: a joined line is the rows whose text laid end to end gives it, so matching them gives the row's line without a guess about widths or wide characters.
  This was chosen over sending the joined pane and the scroll position to the phone, which would put the matching on the phone and send the whole screen for every tap.
  The text goes only to an unlocked phone, is dropped if the phone locks first, and is never logged.
  The phone holds it in memory only and drops it on Back, lock, disconnect or leaving the tab.
  A laptop that does not list the feature `term.text` is never asked, and the phone then shows no Text button and a tap in Select mode does as before.
- Phone layout: one top bar, one scrolling area and a tab bar at the bottom. The page itself never scrolls.
  The top bar holds the laptop name with its switcher, a dot and a word for how the phone reaches the laptop (`Direct`, `TURN`, `Relay`, `Connecting`, `Offline`, `Locked`), and Lock.
  The tabs are Clipboard, Files, Terminal, Screen (when the laptop lists it) and More.
  More holds status, Devices and activity, notifications, Power and the laptops (Add a laptop, Forget this laptop).
  While the phone is not connected there are no tabs, and the message is followed by the laptops section, so a laptop can still be forgotten.
  The tab bar sits in the same column as the rest, not fixed to the window, so the viewport sizing that keeps the terminal above the keyboard also moves the bar.
  It hides while the keyboard is up over a text field, and the terminal fits again when its box changes.
- Power: shut down, restart, sleep, hibernate, lock. The phone confirms first, and the agent accepts only these five names.
  An action the system cannot do, such as hibernate on macOS, is not offered, and is refused with the error `unsupported` if an older phone asks.
- Laptop status: the More tab of the phone shows the battery percent, whether it charges and how long Windows has run, such as `34% · charging · up 2 d`.
  It is read only. The phone asks when it connects and then every 60 seconds while the app is open and visible, and never while it is hidden or locked. These requests do not extend the unlock.
  A desktop without a battery shows only the uptime. Charging means that Windows reports mains power or a charging state while the battery is below 100%.
  Linux and macOS are experimental and tested with fakes only.
- Open a link: a field in the Clipboard tab sends one link and the laptop opens it in its default browser at once.
  Both ends accept only `http` and `https` links of at most 2048 characters without a user name or password, checked with the WHATWG URL parser, and open the serialized form.
  The program is started with the link as one argument and never through a shell: `cmd /c start` is avoided because it would read `&` as a second command.
  The log says only that a link was opened and its host, never the link.
- Several laptops: the phone keeps a list of laptops in its IndexedDB, under the key `laptops` of the same database as before, and the key `selected` for the one in use.
  Each entry holds its own agent key, device id, device key, token, passkey id and, once known, the name the laptop reports.
  The old single record under `credentials` moves into the list on the first load, in one transaction that also deletes it, so an interrupted move leaves the old record where it was.
  A web app rolled back to a version before this one would find no pairing and ask to pair again.
  Pairing a laptop that is already in the list replaces its entry and keeps its saved commands.
  The relay is the web app's own origin, and one deployment serves one Redis, so a laptop on another copy-pasta deployment cannot be added; the phone refuses a pairing link made for another address and says so.
  A switch stops the connection to the laptop in use and starts one to the other.
  The passkey of each laptop is its own, with a random user id, and unlocking names that one credential id, so the browser offers no other.
  `excludeCredentials` is not used when pairing, because on one device it would stop a second laptop from getting a passkey.
- Saved commands: the phone keeps up to 50 commands of up to 1000 characters for each laptop, under `commands:<laptop id>`, and checks the list again when it reads it.
  Tapping one pastes the text into the terminal as xterm.js does for Paste, so bracketed paste is used when the shell asks for it, and then sends Enter as its own key if the command has that option.
  A laptop that lists `term.typed` is told the length of what was typed, so the activity log shows `text.typed` with the number of characters and nothing else.
- Share menu: the web app manifest has a `share_target` that posts text, a link and files to `/share`.
  The service worker answers that request itself: it keeps the item in its own small IndexedDB database (`copy-pasta-share`), never the network, and redirects to the app.
  The app reads the item when it starts, shows the sheet, and asks for one tap: copy to the laptop clipboard, open as a link, or send the files with the normal file transfer to Downloads.
  If the phone is locked it asks for the passkey first and sends once unlocked, and a cancelled unlock sends nothing.
  The item is deleted when it is sent, when the sheet is cancelled, and after 10 minutes.
  What a share sends uses the existing messages, so the activity log shows `clip.written`, `link.opened` or `file.received` as for any other send.
  A share that arrives while no laptop is paired is dropped and the app says so.
  Any web page can submit a form to `/share`, so the service worker refuses a request whose `Sec-Fetch-Site` is `cross-site` or `same-site`.
  A share from the phone's share menu is a navigation with no web page behind it, which the browser marks `none`; that reading of Fetch Metadata is from its specification and is not verified on every phone, so a phone that marks it otherwise gets no share.
  At most 10 files and 100 MB together are kept, the same limit as a file send, and the sheet says how many were left out.
  A new share replaces an unsent one, and the sheet then says "This replaced an earlier share that was not sent."
  The sheet always says "Shared from another app", because the browser does not tell which app it was.
  The Content-Security-Policy is unchanged: `form-action` only covers forms in the page, not a share from the system.
- Devices: the Devices screen lists every paired phone with its name, whether it is online, unlocked or locked, and when it was last seen.
  The list comes from the device store (`devices.json`) and the live sessions in the agent.
  The phone shows only the first 8 characters of an id.
  The last seen time is the newest `connected` or `disconnected` entry of the activity log, so a phone with none in the kept 1000 entries shows no time.
- Terminal owner: the laptop records the id of the phone that opened a terminal as the tmux session option `@cp_owner`, next to `@cp_shell`, so it survives a restart of the agent.
  The phone asks for the names once the list of terminals changes, and a terminal without the option, such as one opened before this feature, shows `opened by unknown`.
  The existing `state` and `term.*` messages are not changed.
- Owner device: exactly one paired phone is the owner.
  The agent keeps its choice in `owner.json` (mode 0600).
  While that phone is paired it is the owner, and otherwise the phone paired first is, so removing the owner moves the role to the earliest of the rest.
  `copypasta owner <id>` changes it, and `copypasta devices` marks it.
  Only an unlocked owner can use Disconnect, which ends the live session of another phone and locks it so that it must unlock again, and Remove, which is the same as `copypasta revoke`.
  The laptop checks this on every request and answers anyone else with the error `forbidden`; the owner cannot disconnect or remove itself from the phone.
  This is a guard in the app and not a security boundary: a phone that has a terminal can run `copypasta revoke` on the laptop.
- Activity log: the laptop appends one JSON line per action to `activity.jsonl` in `~/.config/copy-pasta` (mode 0600), keeps the newest 1000 and rewrites the file with them after 100 more lines.
  Each line has the time, the phone's id and name, an action name and a short detail.
  It records paired, unlocked, locked, connected, disconnected, terminal opened and closed, file sent and received (the size only), clipboard read and written, clipboard history read, a link opened (the host only), power actions (the action name), and a phone disconnected or removed by the owner.
  It never records a status read, which repeats every minute, and never records contents: no typed text, clipboard text, file contents or names, links beyond the host, or screen data.
  A power action is written before the laptop runs it.
  The names of all actions are in one list in `packages/protocol/src/devices.ts`, so a new feature adds one name and one line where it happens.
  The screen, input and open-path features write `screen.viewed`, `click.sent` (detail: the kind, such as `right` or `scroll`), `keys.sent`, `text.typed` (detail: the number of characters only) and `path.opened` (detail: the place name for a place, nothing for a path), and only after the action worked.
  `notification` (detail: `on` or `off` when a phone changes its setting; a push is not logged, because every reply of Claude Code would fill the log) and `approval` (detail: `approved` or `denied` and the terminal name, never the request) are written by the notifications and approvals feature.
  Any unlocked phone can read the newest 200 entries, and `copypasta activity` prints them with their times in UTC; the phone shows them in its own time zone.
- Screen: on Windows, a tab shows the whole virtual desktop, all monitors, as a JPEG. The laptop captures it with a PowerShell script on standard input (`System.Drawing` `CopyFromScreen`, after `SetProcessDPIAware`), scales it to at most 1600 pixels wide, and encodes it at quality 70, then 55 and 40 if it is over 700 KB, so that it fits what the program helper keeps of the output (1 MiB).
  The script first checks that a person could see the desktop (`OpenInputDesktop` and the name of that desktop). On the lock screen or a Windows security prompt, or with no interactive desktop, it says so in plain words and sends no picture.
  The picture never touches the disk of the laptop and is never logged. The phone keeps it as a blob in memory and drops it on lock, disconnect or leaving the tab.
  A frame is limited to about 300 KB, so the picture goes in `screen.part` messages of at most 160 KiB, then a `screen.image` that gives the size of the picture and where the desktop sits.
  It does not reuse the file chunks: those need an offer, a hash, acknowledgements and storage, the phone's file code would list the picture as a transfer, and nothing here must survive a reconnect.
  The parts carry no `re`, so the phone's request waits for the last message and every part has arrived by then.
- Input: with the picture on the phone, a tap, a double tap, a right click, a drag or a swipe becomes one request in pixels of the picture. The laptop maps the pixel to the whole virtual desktop (0 to 65535, as `SendInput` wants with `MOUSEEVENTF_VIRTUALDESK`), using the size of the last picture it sent to that device, so a phone that never took a picture cannot click.
  Text is typed with `KEYEVENTF_UNICODE`, one UTF-16 unit at a time, never `SendKeys`, which reads `+ ^ % ~ { }` as commands. Keys come from a fixed list and are sent with the modifiers held around them.
  Linux windows on Windows (WSLg, drawn by `msrdc`) never get those Unicode events, because Weston's RDP backend ignores them. When such a window is in front, each character that has a plain or Shift key in that window's keyboard layout is pressed as that real key; the rest (other scripts, emoji, AltGr and dead keys) stay Unicode and do not arrive there.
  The C# for `SendInput` is compiled by PowerShell with `Add-Type`. The script receives only numbers from the request, so no received text can become a command.
  Windows does not let injected input reach the secure desktop (lock screen, UAC, Ctrl+Alt+Del), and it ignores input aimed at a window that runs as administrator while the program does not. The agent reports the first case in plain words and does not try to get around either.
  Scripts run one at a time, because two would fight over the pointer.
- Fast path (the Windows worker): without the helper service, every capture or input used to start `powershell.exe` and compile that C# again, one to two seconds each. The agent now starts one worker on the first screen or input request and keeps it.
  The worker is a small program (`apps/agent/src/worker-source.ts`, C# 5) that the agent builds once with the `csc.exe` that comes with Windows into `%LOCALAPPDATA%\copy-pasta\worker-<hash>.exe`; nothing goes into the repository. The name carries a hash of the source, so a changed source is built again and an unchanged one is reused. A new build must pass `--self-test`, which checks the request rules and a hash and does no capture and no input, before it is kept. The name is only a cache key: the source is written and compiled in a new folder with a random name, the SHA-256 of the program is kept in `~/.config/copy-pasta/worker.sha256` (mode 0600, in WSL), and the program is hashed again before every start. A mismatch deletes it and builds it once more; if that fails too, PowerShell is used. A program that runs as the same Windows user can still interfere, as with the helper; see `SECURITY.md`.
  The agent talks to it through a child process: one JSON request per line on standard input, one JSON reply per line on standard output, one request at a time (`worker.ts`). The worker ends when its input closes, which happens when the agent stops or dies, and the agent closes it after five minutes without a request. The next request starts it again. A worker that does not answer in time is killed.
  If the program cannot be built or started (no compiler, a failed self-test), the agent remembers that for five minutes and uses the PowerShell scripts as before. With the helper service installed, a whole-desktop picture and the input (except text for a Linux window) still go through the service, which reaches the lock screen and UAC prompts; a single monitor, the monitor list and the live view use the worker first and turn to the helper's whole-desktop picture only when the worker sees only a lock screen.
  The numbers below are what the design aims at and have not been measured on a real laptop: a capture of 0.1 to 0.3 seconds and a click of about 0.05 seconds, against 1 to 2 seconds before. Tests use a fake child that speaks the line protocol.
- Monitors: the worker lists the monitors (`EnumDisplayMonitors`, with each one's DPI) and numbers them with the main monitor first, then left to right. It runs per-monitor DPI aware, so the rectangles, the capture and `SendInput` all count real pixels. A picture of one monitor remembers which part of the virtual desktop it shows, and a tap is placed on that part first and then on the whole desktop, as `SendInput` wants. That area never goes to the phone.
  The phone remembers the choice per laptop in its own storage, keyed by the laptop's stored id, and an index that is no longer there means All.
- Live view: while the Screen tab and the page are on screen, the phone asks for frames (`live.start`). The laptop looks at the screen at most every 100 ms over a fast link and every 400 ms over the relay (the session counts a direct link and a TURN link as fast, and `linkSpeed` in `apps/agent/src/live.ts` is the one place that says so), hashes a small copy of it, and encodes and sends a frame only when the hash changed. It never has more frames waiting for the phone's `live.ack` than the link allows (2 fast, 1 slow). When the phone shows a frame late, the next ones get rougher and smaller, in four steps, and they get better again after five good ones.
  The phone acknowledges a frame once it has drawn it. Taps are placed on the picture of the last acknowledged frame, because the size of a frame can change and a tap belongs to the frame the person saw. The live view ends when the phone says so, locks, goes away, when the unlock runs out, when the laptop cannot see the desktop, or after two minutes without an acknowledgement. Frames are guarded like screen pictures. How fast the link is has one answer, `linkSpeed()` in `live.ts`, which is "slow" until a direct link to the phone says otherwise.
  The activity log gets one `screen.viewed` entry for a live view, written when it ends, with `live 42 s` as the detail; the entry's time is the end, so the start is the time minus the duration. Moving to another monitor does not start a new entry.
- Screen, input and open path on Linux and macOS (experimental, tested with fakes only, never on a real desktop): the same three features and the same limits, listed in `features.info` only when the tools are on the agent's `PATH`. The agent checks once at start and again on `features.get`; `copypasta status` prints the reason when a feature is off.
  X11 (`DISPLAY` set, `WAYLAND_DISPLAY` not): `xdotool getdisplaygeometry` gives the size, and `import -window root -resize WxH! -quality Q jpeg:-` gives a JPEG of at most 1600 pixels and 700 KB, at quality 70, 55 and 40. The program helper reads that output byte for byte (`binary`), so no file is written. Input is one `xdotool` call per action (`mousemove`, `click`, `mousedown`, `mouseup`, `sleep`, `type -- <text>`, `key -- <names>`).
  Wayland on a wlroots compositor: `grim -s 1 -t jpeg -q Q -` for the picture (a second, scaled one when the desktop is wider than 1600 points; the size is read from the JPEG header) and `ydotool` for input, only when its daemon socket exists (`YDOTOOL_SOCKET`, `$XDG_RUNTIME_DIR/.ydotool_socket` or `/tmp/.ydotool_socket`). Without `ydotool` the screen is view only. On GNOME and KDE neither works without a portal, and this build does not use portals, so nothing is listed there.
  macOS: `screencapture -x -m -t jpg` into a private temporary folder that is removed at once, `sips` to scale and compress it, and `osascript -l JavaScript` with fixed scripts for the pointer (CoreGraphics events), text and keys (System Events). Every number and text goes to the script as an argument with one leading character that the script cuts off, so it cannot pass for an option and never becomes script text.
  A locked screen is reported as `desktop_locked` when it can be told: `loginctl show-session` `LockedHint` on Linux, `CGSSessionScreenIsLocked` on macOS. Otherwise the picture is sent as it is.
  Like on Windows, the picture is never logged, and the activity log gets the same entries. Each tool runs through `run` with an argument list, one job at a time.
- Open a path: a field and four quick buttons (Documents, Downloads, Desktop and the WSL home folder). A drive path or a Linux path is checked to exist, converted with `wslpath`, and given as one argument to `explorer.exe` for a folder or `rundll32.exe url.dll,FileProtocolHandler` for a file, never through `cmd /c start`.
  A file is opened by its default program, which runs it if it is a program. A paired phone can already start any program from a terminal, so this adds no access. Network paths (`\\host`) are refused.
  The log says only that a path was opened.
- Windows helper (optional): a small service that runs as LocalSystem, built on the laptop from `apps/agent/helper/CopyPastaHelper.cs` with the .NET Framework compiler that comes with Windows (`csc.exe`); nothing prebuilt ships.
  `copypasta helper install` starts one administrator PowerShell window with `Start-Process -Verb RunAs`, so there is one UAC prompt. The script goes in as `-EncodedCommand`, and the source is staged in the user's temp folder but checked against a SHA-256 that the unelevated side computed, so a program of the user cannot swap it between the prompt and the administrator.
  The window compiles to `C:\Program Files\copy-pasta\`, runs the exe's `--self-test`, creates an auto-start service, and saves the old AC sleep and hibernate timeouts to `power.json` (kept if it already exists) before it sets both to 0 with `powercfg /change`. Battery settings are not touched. `uninstall` restores them from that file.
  The agent reaches the service through the named pipe `\\.\pipe\copypasta-helper` (ACL: SYSTEM, and the installing user's SID with read and write but not the right to create instances; the first instance is made with the first-instance flag and one instance always waits; the client checks that the server runs the installed exe before it sends), by running the exe in client mode from WSL: JSON on standard input, JSON on standard output.
  The service checks every request against a fixed list (operations, numbers within bounds, key codes from the fixed list, text length), as the agent does, and it never runs a shell command made from a request.
  For each job it starts the same exe as a short-lived worker in the active console session (`WTSGetActiveConsoleSessionId`) with a duplicate of its own SYSTEM token whose session id is set, on `winsta0\default`. The worker then attaches itself to the current input desktop (`OpenInputDesktop`, `SetThreadDesktop`), so it follows Default, the lock screen and the UAC prompt on the Winlogon desktop, and it captures or sends input there. The request and the answer pass through files in `C:\ProgramData\copy-pasta\jobs`, a folder that only SYSTEM and administrators can enter, and are deleted when the job ends. One job runs at a time.
  Screen and input go through the helper when it answers, so they also work on the secure desktop and on elevated windows, which a process of the user cannot reach because of UIPI and desktop isolation. The one exception is typed text while a Linux window is in front: the agent asks the worker (`front`, read only) and then types through the worker, because the helper only types Unicode events. If the helper is missing or its service is stopped, the PowerShell scripts above run as before.
  Unlock: the worker types only when the input desktop is Winlogon, LogonUI.exe runs and consent.exe does not (a UAC prompt is never typed into). It nudges the mouse, presses Space and Backspace to dismiss the curtain, types the PIN with `SendInput` (digits as key presses, other characters as Unicode units) and Enter, and then waits up to 7 seconds for the input desktop to be Default. The PIN is decrypted inside the worker, held only in that process, cleared after use, and never written, logged or sent.
  `copypasta helper set-pin` opens an administrator window that asks for the PIN hidden and encrypts it with DPAPI in the machine scope, with a random extra secret from the same window, into `pin.dat` and `pin.ent` in `C:\ProgramData\copy-pasta`. Both are new files, with their SYSTEM-only ACL set at creation. The folder allows only SYSTEM and administrators, is refused if anyone else owns it, and no code reads or writes it through a link. The PIN never passes through WSL, the agent, the phone or a command line. `clear-pin` deletes the file.
  Who may unlock: the agent allows `desk.unlock` only for the owner device (see "Owner device"), and the activity log records `laptop.unlocked` with the device that asked and nothing about the PIN. The app refuses others with `forbidden`. This is a guard in the app, not a boundary against a device that has a terminal, because a terminal can run the helper's client itself.
  An elevated "Admin PowerShell" terminal was not built: the shell names are fixed in `sys.info`, `state` and `term.open`, which are strict, so a third shell would end the session of every phone already installed, and an interactive elevated console started by a service in the user's session needs a pseudo-console that tmux on WSL cannot attach to. It is left for a later change with its own compatibility plan.
- Direct path: after unlock the phone offers a WebRTC data channel to the laptop. It carries the same sealed frames as the relay, so the session keys and counters are the same and DTLS is only an extra layer.
  The laptop uses `node-datachannel` (libdatachannel with prebuilt binaries), which installed and ran on WSL2 here, so the pure TypeScript `werift` was not needed.
  If it cannot be loaded the laptop does not list the feature and works over the relay as before.
  The offer, the answer and the ICE candidates travel as encrypted messages over the relay session, only after unlock, and only when the laptop lists `direct`. The laptop never starts it.
  Each end also sends the fingerprint of its DTLS certificate inside the session, and the other end refuses a channel whose certificate does not match.
  ICE tries a direct pair, then your own TURN server (coturn or the home TURN server, with time limited logins: the laptop makes the phone's login itself, only while the phone is unlocked, so a removed phone gets none), and the relay session stays up and takes over when the channel ends.
  The two paths are merged by counter on the receiving side, and what went over the data channel is kept for a while so that it can be sent again over the relay, so a switch in either direction loses and reorders nothing.
  The phone starts it after unlock and shows `Direct`, `TURN` or `Relay`; `isFastPath()` tells the rest of the app.
  The code is in `packages/protocol/src/paths.ts` and `direct-link.ts` (shared by both ends), `apps/agent/src/direct.ts` and `rtc.ts`, `apps/web/src/net/direct.ts` and `rtc.ts`, and `apps/web/src/relay/ice.ts`.
  Details are in `docs/protocol.md`, "Direct path".
- Push with several laptops: a browser keeps one push subscription per service worker scope, and each laptop has its own push key.
  So each laptop gets a scope of its own, `/l/<tag>/`, with the same `sw.js`; no page lives there and the scope only holds the subscription.
  Turning notifications on for one laptop never ends them for another.
  A subscription made before this change sits in the root scope and keeps working until the phone turns notifications on or off for that laptop again; it is then left behind unused.
- Notifications (feature `notify`): the laptop sends Web Push messages itself, straight to the push service of each phone (Google, Mozilla or Apple), so the relay and Redis are not involved and Vercel never holds a push key.
  The laptop makes one VAPID key pair (P-256) on first start and keeps it in `~/.config/copy-pasta/vapid.json` (mode 0600).
  The phone asks for the public key with `push.get` after unlock, subscribes in its browser with it, and sends the subscription over the encrypted session; the laptop keeps it per device in `push.json` (mode 0600), with the choice for each kind: sound, quiet or off.
  A subscription is dropped when the device is removed, when the phone turns notifications off, or when the push service answers 404 or 410.
  Delivery, encryption (RFC 8291, `aes128gcm`) and the VAPID signature (RFC 8292) are written with `node:crypto` in `apps/agent/src/webpush.ts`, about 100 lines, and not with the `web-push` package: it would add a runtime dependency tree to a program that holds the keys, and the RFCs are short.
  The output was checked against the `http_ece` decrypter, and the unit tests decrypt it with a receiver written from the RFC.
  The push body is encrypted for the phone, so the push service sees the endpoint, the sizes, the times and the laptop's VAPID key, not the text.
  The text is still kept to fixed words: a kind, the laptop name, the terminal name such as `zsh 2`, and for a permission question the tool name.
  The service worker turns it into `Claude Code needs you on LAPTOP-NAME`, `Claude Code finished on LAPTOP-NAME` or `A command finished on LAPTOP-NAME`.
  Terminal and Claude text, commands and file paths never enter a push.
- Triggers: `copypasta notify <needs|done|command> [--terminal <terminal id or $TMUX_PANE>]` asks the running agent over the control socket, and the agent pushes to every phone that has that kind on.
  A tmux pane (`%3`) is looked up on the copy-pasta tmux socket only when `$TMUX` names that socket, so a pane of the user's own tmux names no terminal.
  Claude Code hooks call it: `Notification` for `permission_prompt` and `idle_prompt` send `needs`, and `Stop` sends `done`.
  `copypasta hooks print` prints these hooks for `~/.claude/settings.json`; nothing writes that file.
  A long command is marked by `long-command; copypasta notify command`.
- Approvals (feature `approve`): the `PermissionRequest` hook of Claude Code runs `copypasta ask`, which sends the tool name and the request to the agent and waits.
  The agent pushes a `needs` notification with Approve and Deny and shows the question to every unlocked phone that has the app open (`ask.get`, then `ask.new` and `ask.gone`).
  Approve and Deny in the notification only open the app on `/?ask=<id>&answer=allow` (or `deny`): after the unlock, the app shows a dialog on that request with Approve (or Deny) focused, and sends or asks for nothing until the owner taps there.
  With several laptops on one phone, each push carries the laptop's tag, the first 8 hex digits of the SHA-256 of its public key, which the phone already stores; the tap opens that laptop first.
  The tag is public and the push stays readable only by the phone, so it adds nothing an eavesdropper could use; an old phone ignores the field.
  A locked phone asks for the passkey first and the app shows the whole request.
  Deny is `ask.answer` over the unlocked session.
  Approve needs a fresh passkey check every time, even when unlocked: the app asks `ask.begin`, the laptop makes a single-use nonce for that question, the passkey signs a challenge made from the question id and the nonce, and the laptop verifies it as it does an unlock (user verification required, counter moved on) before it approves.
  A plain `ask.answer` with `allow` is refused (`passkey_required`).
  The whole request (for a command, the command) is read from the laptop after unlock and is never in the push.
  Any paired phone may answer with its own passkey; the owner rule is only for removing devices and unlock.
  `copypasta ask` prints the allow or deny decision as the hook JSON; when nobody answers within `--wait` seconds (default 120), or anything fails, it prints nothing and exits 0, so Claude Code asks on the laptop as it always did.
  The log records `approval` with `approved` or `denied` and the terminal, and never the tool input.
- Approval rules (features `approve.rules`, `approve.sessions`, `approve.history`, `approve.session`, `approve.where`): `copypasta ask` first asks the agent whether a rule allows the call.
  Rules apply only to a hook inside a copy-pasta terminal, found by `$TMUX_PANE` on the `copypasta` tmux socket; elsewhere the hook behaves as before.
  A session rule (`Allow <Tool> in <terminal> until it ends`, made with a passkey) is kept in memory, scoped to the tmux terminal and to the Claude Code session id when the hook gives one, and ends with the terminal, with an agent restart, or on Revoke.
  Default rules are in `~/.config/copy-pasta/approve-rules.json` (mode 0600).
  Adding one needs a fresh passkey assertion over the rule text; removing one needs only an unlocked session.
  A match is logged as `approve.by_rule` or `approve.by_session_rule` with the tool and the terminal only, and goes to the history (`approve-history.json`, last 50: tool, terminal, allow or deny, who or which rule, time).
  The agent also keeps the state of each Claude Code session per terminal (`working`, `waiting`, `done`) from the `Notification`, `Stop` and `PermissionRequest` hooks and drops it when the terminal ends; the Approvals page in More lists all of this.
- Features: the phone learns what the laptop can do from a hint and a list (see "Features" in `docs/protocol.md`), so a feature the laptop lacks is hidden, not broken, and any mix of old and new phone and laptop keeps working.

## Home TURN server

An optional TURN server for the direct phone-to-laptop link, in `apps/turn` (Go, pion/turn v4), built for Windows with `pnpm turn:build` and run as the service `copypasta-turn` under LocalService.
It is a separate program from the agent and shares nothing with it but a secret: the relay (Vercel) holds `TURN_URLS` and `TURN_SECRET` and makes logins from them, the laptop keeps the same secret in `~/.config/copy-pasta/turn-secret`, and the service reads it from its protected data folder.

- Logins are the TURN REST scheme: user name `<unix expiry>:<id>`, password `base64(HMAC-SHA1(secret, user name))`. `creds.go` checks the shape and the expiry (at most 48 hours ahead); the id keys the quotas.
- Listeners: UDP and TCP 3478, and TLS on TCP 443 whose certificate comes from Let's Encrypt (`autocert`, TLS-ALPN-01, cached in the data folder). A connection that negotiated `acme-tls/1` is closed once the handshake is done and never reaches TURN. A listener that cannot open is logged and skipped.
- Relays: a fixed UDP port range, IPv4 only, advertised under the server's public address. That address is the IPv4 address of the server's own name, looked up again every 2 minutes, so it follows the dynamic DNS record.
- Peer filter (`filter.go`): a public IPv4 address is allowed, any other is refused (private, loopback, link-local, CGNAT, multicast, reserved, and every IPv6 address). The server's own public address, and any address its name pointed to in the last 24 hours, is allowed only on a port where one of its relays is open now. The check runs at permission time (address only) and on every packet (address and port) in a wrapper around the relay socket, which also holds the per-login and total bandwidth buckets (`relay.go`, `limits.go`). Between two relays of this server a packet goes over loopback and arrives under the public address (`relay.go`), so it does not depend on the router's NAT loopback.
- The laptop's peer in WSL is a TURN client behind Windows and is never filtered; only peers are. See `SECURITY.md`.
- The agent keeps the name current (`ddns.ts`): every 5 minutes it asks an address service for the public IPv4 address, and when that differs from the last stored one and the laptop's default gateway has the hardware address recorded by `ddns set` at home (`gateway.ts`, one PowerShell call), it calls Namecheap's dynamic DNS. Away from home it does nothing. In steady state the cost is one HTTPS GET.
- `copypasta turn install` follows `copypasta helper install`: the built program and the secret are staged in the Windows temp folder, one UAC prompt starts an administrator window with a fixed `-EncodedCommand` script that checks both against hashes, self-tests the new program, makes the service and the locked data folder, and adds four inbound firewall rules for the program.
- `copypasta turn test` runs the program's own client mode on Windows against the public name, over UDP, TCP and TLS, and says which step failed.
- Go tests (`pnpm turn:test`) cover the filter, the logins, the quotas, the TLS listener and whole allocations on 127.0.0.1. The 100% gate is for the TypeScript code only.

## Starting at sign-in

On Windows, a sign-in task holds WSL open and the agent runs as a systemd service.
Starting before sign-in is unproven and needs a real restart to test.
On Linux, a systemd user unit starts after `graphical-session.target`, so the display variables are there.
On macOS, a LaunchAgent starts it in the login session, with Homebrew on `PATH`.
The control socket path must stay under 103 bytes, the macOS limit, so a very long home folder name stops the agent with a clear message.
tmux keeps its own socket under `/tmp`, which is short on both systems.

## Tests

Tests are written first.
Vitest fails the build below 100% lines, branches, functions and statements of our own code.
Tests use fake power commands, and fake programs in a temporary folder where real process behaviour matters, such as the clipboard holder.
`pnpm test:e2e` runs the real app, relay, Redis and agent together in headless Chrome, with a virtual passkey.
Its first run uses real WSL and PowerShell terminals; its second uses a fake Windows for the clipboard, files, power, the screen, input and opening paths, and moves the phone to a direct data channel to the agent on localhost, then closes the channel and checks that the session carries on over the relay. The fake screen is a drawn picture, and no input is ever sent to a real desktop.
The Linux and macOS screen, input and open-path code has unit tests with a fake `run` only: they check the exact argument lists, the scaling and size steps, and the paths for a missing tool.
It needs Chrome, `redis-server`, tmux and 3 GB of free memory, and is not part of `pnpm test`.
