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

| Part               | Windows with WSL                           | Linux                                                       | macOS                                                 |
| ------------------ | ------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------------- |
| Clipboard          | PowerShell and Windows Forms               | `wl-copy` and `wl-paste` on Wayland, `xclip` on X11         | `pbcopy` and `pbpaste` in a UTF-8 locale              |
| Password text      | kept out of history and the cloud          | `wl-copy --sensitive` only if the installed one has it      | written like any text                                 |
| Clipboard history  | Windows Runtime                            | none                                                        | none                                                  |
| Downloads folder   | the Windows known folder                   | `xdg-user-dir DOWNLOAD`, else `~/Downloads`                 | `~/Downloads`                                         |
| Shell              | `zsh` and PowerShell                       | `$SHELL` if zsh or bash, else `/bin/bash`, `/bin/zsh`       | `$SHELL` if zsh or bash, else `/bin/zsh`, `/bin/bash` |
| Shut down, restart | `shutdown.exe`                             | `systemctl poweroff`, `systemctl reboot`                    | `osascript` telling System Events                     |
| Sleep, hibernate   | PowerShell, `shutdown.exe /h`              | `systemctl suspend`, `systemctl hibernate`                  | `pmset sleepnow`, no hibernate                        |
| Lock               | `rundll32.exe user32.dll,LockWorkStation`  | `loginctl lock-session` on the user's own graphical session | `pmset displaysleepnow`                               |
| Battery            | `Win32_Battery` through PowerShell         | `/sys/class/power_supply/BAT*`                              | `pmset -g batt`                                       |
| Uptime             | `LastBootUpTime` of Windows, not of WSL    | `/proc/uptime`                                              | `sysctl -n kern.boottime`                             |
| Open a link        | `rundll32.exe url.dll,FileProtocolHandler` | `xdg-open`                                                  | `open`                                                |
| Screen and input   | a worker program, PowerShell as fallback   | not offered                                                 | not offered                                           |
| Open a path        | `explorer.exe`, `rundll32.exe`, `wslpath`  | not offered                                                 | not offered                                           |
| Starts at sign-in  | systemd user unit and a scheduled task     | systemd user unit after `graphical-session.target`          | launchd LaunchAgent                                   |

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
- Power: shut down, restart, sleep, hibernate, lock. The phone confirms first, and the agent accepts only these five names.
  An action the system cannot do, such as hibernate on macOS, is not offered, and is refused with the error `unsupported` if an older phone asks.
- Laptop status: the top bar of the phone shows the battery percent, whether it charges and how long Windows has run, such as `34% · charging · up 2 d`.
  It is read only. The phone asks when it connects and then every 60 seconds while the app is open and visible, and never while it is hidden or locked. These requests do not extend the unlock.
  A desktop without a battery shows only the uptime. Charging means that Windows reports mains power or a charging state while the battery is below 100%.
  Linux and macOS are experimental and tested with fakes only.
- Open a link: a field in the Clipboard tab sends one link and the laptop opens it in its default browser at once.
  Both ends accept only `http` and `https` links of at most 2048 characters without a user name or password, checked with the WHATWG URL parser, and open the serialized form.
  The program is started with the link as one argument and never through a shell: `cmd /c start` is avoided because it would read `&` as a second command.
  The log says only that a link was opened and its host, never the link.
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
  `notification` and `approval` are reserved for features not built yet.
  Any unlocked phone can read the newest 200 entries, and `copypasta activity` prints them with their times in UTC; the phone shows them in its own time zone.
- Screen: on Windows, a tab shows the whole virtual desktop, all monitors, as a JPEG. The laptop captures it with a PowerShell script on standard input (`System.Drawing` `CopyFromScreen`, after `SetProcessDPIAware`), scales it to at most 1600 pixels wide, and encodes it at quality 70, then 55 and 40 if it is over 700 KB, so that it fits what the program helper keeps of the output (1 MiB).
  The script first checks that a person could see the desktop (`OpenInputDesktop` and the name of that desktop). On the lock screen or a Windows security prompt, or with no interactive desktop, it says so in plain words and sends no picture.
  The picture never touches the disk of the laptop and is never logged. The phone keeps it as a blob in memory and drops it on lock, disconnect or leaving the tab.
  A frame is limited to about 300 KB, so the picture goes in `screen.part` messages of at most 160 KiB, then a `screen.image` that gives the size of the picture and where the desktop sits.
  It does not reuse the file chunks: those need an offer, a hash, acknowledgements and storage, the phone's file code would list the picture as a transfer, and nothing here must survive a reconnect.
  The parts carry no `re`, so the phone's request waits for the last message and every part has arrived by then.
- Input: with the picture on the phone, a tap, a double tap, a right click, a drag or a swipe becomes one request in pixels of the picture. The laptop maps the pixel to the whole virtual desktop (0 to 65535, as `SendInput` wants with `MOUSEEVENTF_VIRTUALDESK`), using the size of the last picture it sent to that device, so a phone that never took a picture cannot click.
  Text is typed with `KEYEVENTF_UNICODE`, one UTF-16 unit at a time, never `SendKeys`, which reads `+ ^ % ~ { }` as commands. Keys come from a fixed list and are sent with the modifiers held around them.
  The C# for `SendInput` is compiled by PowerShell with `Add-Type`. The script receives only numbers from the request, so no received text can become a command.
  Windows does not let injected input reach the secure desktop (lock screen, UAC, Ctrl+Alt+Del), and it ignores input aimed at a window that runs as administrator while the program does not. The agent reports the first case in plain words and does not try to get around either.
  Scripts run one at a time, because two would fight over the pointer.
- Fast path (the Windows worker): without the helper service, every capture or input used to start `powershell.exe` and compile that C# again, one to two seconds each. The agent now starts one worker on the first screen or input request and keeps it.
  The worker is a small program (`apps/agent/src/worker-source.ts`, C# 5) that the agent builds once with the `csc.exe` that comes with Windows into `%LOCALAPPDATA%\copy-pasta\worker-<hash>.exe`; nothing goes into the repository. The name carries a hash of the source, so a changed source is built again and an unchanged one is reused. A new build must pass `--self-test`, which checks the request rules and a hash and does no capture and no input, before it is kept. The folder belongs to the user, so a program that runs as the user could replace the file; such a program can already click and read the screen itself, so this adds no access.
  The agent talks to it through a child process: one JSON request per line on standard input, one JSON reply per line on standard output, one request at a time (`worker.ts`). The worker ends when its input closes, which happens when the agent stops or dies, and the agent closes it after five minutes without a request. The next request starts it again. A worker that does not answer in time is killed.
  If the program cannot be built or started (no compiler, a failed self-test), the agent remembers that for five minutes and uses the PowerShell scripts as before. With the helper service installed, a whole-desktop picture and the input still go through the service, which reaches the lock screen and UAC prompts; a single monitor, the monitor list and the live view use the worker first and turn to the helper's whole-desktop picture only when the worker sees only a lock screen.
  The numbers below are what the design aims at and have not been measured on a real laptop: a capture of 0.1 to 0.3 seconds and a click of about 0.05 seconds, against 1 to 2 seconds before. Tests use a fake child that speaks the line protocol.
- Monitors: the worker lists the monitors (`EnumDisplayMonitors`, with each one's DPI) and numbers them with the main monitor first, then left to right. It runs per-monitor DPI aware, so the rectangles, the capture and `SendInput` all count real pixels. A picture of one monitor remembers which part of the virtual desktop it shows, and a tap is placed on that part first and then on the whole desktop, as `SendInput` wants. That area never goes to the phone.
  The phone remembers the choice per laptop in its own storage, keyed by the laptop's name, and an index that is no longer there means All.
- Live view: while the Screen tab and the page are on screen, the phone asks for frames (`live.start`). The laptop looks at the screen at most every 100 ms over a fast link and every 400 ms over the relay, hashes a small copy of it, and encodes and sends a frame only when the hash changed. It never has more frames waiting for the phone's `live.ack` than the link allows (2 fast, 1 slow). When the phone shows a frame late, the next ones get rougher and smaller, in four steps, and they get better again after five good ones.
  The phone acknowledges a frame once it has drawn it. Taps are placed on the picture of the last acknowledged frame, because the size of a frame can change and a tap belongs to the frame the person saw. The live view ends when the phone says so, locks, goes away, when the unlock runs out, when the laptop cannot see the desktop, or after two minutes without an acknowledgement. Frames are guarded like screen pictures. How fast the link is has one answer, `linkSpeed()` in `live.ts`, which is "slow" until a direct link to the phone says otherwise.
  The activity log gets one `screen.viewed` entry for a live view, written when it ends, with `live 42 s` as the detail; the entry's time is the end, so the start is the time minus the duration. Moving to another monitor does not start a new entry.
- Open a path: a field and four quick buttons (Documents, Downloads, Desktop and the WSL home folder). A drive path or a Linux path is checked to exist, converted with `wslpath`, and given as one argument to `explorer.exe` for a folder or `rundll32.exe url.dll,FileProtocolHandler` for a file, never through `cmd /c start`.
  A file is opened by its default program, which runs it if it is a program. A paired phone can already start any program from a terminal, so this adds no access. Network paths (`\\host`) are refused.
  The log says only that a path was opened.
- Windows helper (optional): a small service that runs as LocalSystem, built on the laptop from `apps/agent/helper/CopyPastaHelper.cs` with the .NET Framework compiler that comes with Windows (`csc.exe`); nothing prebuilt ships.
  `copypasta helper install` starts one administrator PowerShell window with `Start-Process -Verb RunAs`, so there is one UAC prompt. The script goes in as `-EncodedCommand`, and the source is staged in the user's temp folder but checked against a SHA-256 that the unelevated side computed, so a program of the user cannot swap it between the prompt and the administrator.
  The window compiles to `C:\Program Files\copy-pasta\`, runs the exe's `--self-test`, creates an auto-start service, and saves the old AC sleep and hibernate timeouts to `power.json` (kept if it already exists) before it sets both to 0 with `powercfg /change`. Battery settings are not touched. `uninstall` restores them from that file.
  The agent reaches the service through the named pipe `\\.\pipe\copypasta-helper` (ACL: SYSTEM and the installing user's SID only), by running the exe in client mode from WSL: JSON on standard input, JSON on standard output.
  The service checks every request against a fixed list (operations, numbers within bounds, key codes from the fixed list, text length), as the agent does, and it never runs a shell command made from a request.
  For each job it starts the same exe as a short-lived worker in the active console session (`WTSGetActiveConsoleSessionId`) with a duplicate of its own SYSTEM token whose session id is set, on `winsta0\default`. The worker then attaches itself to the current input desktop (`OpenInputDesktop`, `SetThreadDesktop`), so it follows Default, the lock screen and the UAC prompt on the Winlogon desktop, and it captures or sends input there. The request and the answer pass through files in `C:\ProgramData\copy-pasta\jobs`, a folder that only SYSTEM and administrators can enter, and are deleted when the job ends. One job runs at a time.
  Screen and input go through the helper when it answers, so they also work on the secure desktop and on elevated windows, which a process of the user cannot reach because of UIPI and desktop isolation. If the helper is missing or its service is stopped, the PowerShell scripts above run as before.
  Unlock: the worker types only when the input desktop is Winlogon, LogonUI.exe runs and consent.exe does not (a UAC prompt is never typed into). It nudges the mouse, presses Space and Backspace to dismiss the curtain, types the PIN with `SendInput` (digits as key presses, other characters as Unicode units) and Enter, and then waits up to 7 seconds for the input desktop to be Default. The PIN is decrypted inside the worker, held only in that process, cleared after use, and never written, logged or sent.
  `copypasta helper set-pin` opens an administrator window that asks for the PIN hidden and encrypts it with DPAPI in the machine scope, with a fixed extra secret, into `C:\ProgramData\copy-pasta\pin.dat`. The folder allows only SYSTEM and administrators and the file only SYSTEM. The PIN never passes through WSL, the agent, the phone or a command line. `clear-pin` deletes the file.
  Who may unlock: the agent allows `desk.unlock` only for the owner device (see "Owner device"), and the activity log records `laptop.unlocked` with the device that asked and nothing about the PIN. The app refuses others with `forbidden`. This is a guard in the app, not a boundary against a device that has a terminal, because a terminal can run the helper's client itself.
  An elevated "Admin PowerShell" terminal was not built: the shell names are fixed in `sys.info`, `state` and `term.open`, which are strict, so a third shell would end the session of every phone already installed, and an interactive elevated console started by a service in the user's session needs a pseudo-console that tmux on WSL cannot attach to. It is left for a later change with its own compatibility plan.
- Features: the phone learns what the laptop can do from a hint and a list (see "Features" in `docs/protocol.md`), so a feature the laptop lacks is hidden, not broken, and any mix of old and new phone and laptop keeps working.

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
Its first run uses real WSL and PowerShell terminals; its second uses a fake Windows for the clipboard, files, power, the screen, input and opening paths. The fake screen is a drawn picture, and no input is ever sent to a real desktop.
It needs Chrome, `redis-server`, tmux and 3 GB of free memory, and is not part of `pnpm test`.
