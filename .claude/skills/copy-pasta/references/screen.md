# Screen, input and unlock

## Taking the picture

- WSL cannot see the Windows screen, so a small C# program on Windows takes it with GDI `CopyFromScreen`.
- Starting PowerShell for every shot costs 1 to 2 seconds, because it compiles the C# each time.
  Compile it once with .NET Framework `csc.exe`, keep it running, and talk to it in JSON lines over stdin and stdout.
- Set per-monitor DPI awareness (`SetProcessDpiAwarenessContext(-4)`), or pictures of scaled monitors are cropped.
- The combined desktop can start at negative coordinates when a monitor sits left of or above the main one.
- Call `OpenInputDesktop` first and answer "locked" when it is refused or not `Default`.
  Otherwise you send a black picture.
- Capture works only in the signed-in user's session, not from an ordinary service.
- Large output through WSL can be cut short: check the length and the JPEG start bytes.
- One picture is at most 1600 px wide and 700,000 bytes; quality drops step by step until it fits.
- It travels as `screen.part` messages without `re`, and the message with `re` comes last, because the phone's request ends at the first message carrying its id.

## Live view

- `linkSpeed()` in `live.ts` is the one setting for pace: about 10 pictures a second on a direct link, 2 to 3 through the relay, and only when something changed.
- Picture numbers restart at 1 when the view restarts, so do not use the number alone to decide what was already acknowledged.
- While locked, the All view shows other monitors black: Windows draws the lock screen on the main one.

## Clicking and typing

- `SendInput` needs the 40-byte x64 `INPUT` struct.
- Send positions as a share of the whole virtual desktop with `MOUSEEVENTF_VIRTUALDESK`.
- Clicks are placed on the last picture sent to that phone.
  A script or an AI client must take a fresh picture of the same monitor before each click.
- Send typed text as UTF-16 numbers, so no received text becomes script.
- Typed letters never arrived in Linux windows (WSLg, process `msrdc`), while Enter and other keys did.
  Weston's RDP backend ignores Unicode key events (`KEYEVENTF_UNICODE`).
  Press the real key there (`VkKeyScanEx` with that window's layout) in `worker-source.ts` and `native.ts`; `helper.ts` sends that text past the helper.
- Changing monitor must reset the pointer and zoom, or the next tap lands in the wrong place.
- Shift with a click needed its own message (`input.click`); it cannot be built from separate key and mouse messages.

## The SYSTEM helper

Windows keeps the lock screen, administrator prompts and elevated windows away from normal programs.
The helper is a Windows service that can reach them.

- A normal user cannot open a SYSTEM process to read its file path, so a check based on that made every call fail with `unavailable`.
  The client compares the pipe server's process id with the one the service manager reports.
- Any user can create a folder in `C:\ProgramData` and own it.
  Resetting only the access list leaves the attacker as owner: check the owner, and refuse links.
- Any user can create a pipe with the service's name in a gap between two connections.
  Create the first pipe with the first-instance flag, and the next one before serving the current one.
- DPAPI machine encryption can be undone by any local program that knows the extra bytes, so those bytes are random and readable by SYSTEM only.
- The compiled worker sits in a folder the user can write, so its SHA-256 is kept inside WSL and checked before every start.
- The helper cannot tell the phone app from another program running as the same user.
  That is accepted and written in `SECURITY.md`.

## Unlocking with the PIN

- The clock-and-picture lock screen runs on the normal desktop, so "not on the secure desktop" does not mean unlocked.
  The first version said "The laptop is unlocked" and typed nothing.
  Ask Windows whether the session is locked.
- In that Windows structure the lock flag is at byte 16, not 12, because of 8-byte padding.
- The order that works: press a key to clear the clock, wait for the PIN box, type the PIN.
- Refuse to type while an administrator prompt is showing.
- The PIN never crosses the network: the phone sends only "unlock".
- The phone asks for the lock state every 3 seconds while the Screen tab is open, and hides Unlock when the laptop is not locked.
