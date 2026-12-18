# Security

Report a problem privately through GitHub security advisories: open the Security tab of this repository and choose "Report a vulnerability".
Please do not open a public issue for it.

In scope: the code in this repository, such as pairing, the handshake and encryption, the relay, and the laptop program's handling of commands, files and the clipboard.
Out of scope: your own Vercel, Upstash or Windows setup, and anyone who already has an unlocked paired phone, which has full control of the laptop by design.

Owner device: exactly one paired phone is the owner, the earliest paired unless `copypasta owner <id>` says otherwise.
Only an unlocked owner can disconnect or remove another phone from the app, and the laptop refuses anyone else with the error `forbidden`.
This is a guard inside the app, not a security boundary: a phone with a terminal can run `copypasta revoke` on the laptop, and an unlocked phone has full control by design.

Activity log: the laptop keeps the newest 1000 actions in `~/.config/copy-pasta/activity.jsonl`, readable by its owner only.
It holds the time, the phone and what it did, never typed text, clipboard text, file contents, file names, links beyond the host, or screen data.
An unlocked paired phone can run terminals, read and write the clipboard, send and receive files, power the laptop off, and, on Windows, see the whole screen and use the mouse and keyboard like the person at the laptop.
Before the unlock it can do none of this, and the laptop sends no screen picture or other laptop content to a locked phone.
Windows does not let injected input reach the lock screen, User Account Control prompts or Ctrl+Alt+Del, and the program does not try to get around that, unless you install the optional Windows helper described below.
If a paired phone is lost, run `copypasta revoke <id>`.

## The direct path

After unlock the phone can open a WebRTC data channel to the laptop.
It carries the same encrypted frames as the relay, under the same session keys and counters, so the channel's own encryption (DTLS) is an extra layer and not what protects you.
Each end also sends the fingerprint of its DTLS certificate inside the encrypted session, and the other end refuses the channel unless it matches what it saw, so a channel set up by someone else is not used.
Nothing is offered before the unlock, the laptop never starts a direct path, and a locked phone gets no laptop content over it.

What others can see:

- Anyone on the path (and the STUN server) sees the IP addresses of both ends, the time and the size of the packets, and nothing else: the frames are ciphertext.
  The public STUN server is `stun.l.google.com` by default; set `ICE_STUN` to use another, or `none`.
- Your own TURN server, if you set one up, sees the same: both IP addresses, timing, sizes and encrypted bytes, and the device id, which is part of the login name and ends up in the server's logs.
  It cannot read or change them, because it never has a session key.
- The TURN login is made by the relay with `TURN_SECRET`, lasts about 10 minutes, and goes only to a paired device that holds a valid relay token (the phone, and the laptop on its behalf).
  The relay does not know whether a phone is unlocked, so a locked phone can also get a login. It still cannot read anything, because it has no session key.
  The relay never stores it. Anyone who holds `TURN_SECRET` can use your TURN server, so keep it as secret as `RELAY_SECRET`.

## Notifications and approvals

The laptop sends a push straight to the push service of the phone (Google, Mozilla or Apple), signed with its own VAPID key.
The key is made on the laptop, kept in `~/.config/copy-pasta/vapid.json` with mode 0600, and never goes into the repository or onto Vercel.
The subscriptions are in `~/.config/copy-pasta/push.json`, also 0600.
A subscription is a bearer address: whoever holds it and the key can push to that phone, so both stay on the laptop, and a stolen laptop file is a reason to run `copypasta revoke` and turn notifications off.

What passes through the push service is the endpoint, the size and time of each push, the laptop's VAPID public key, and a body encrypted for the phone's key (RFC 8291) that holds only: the kind (needs, done, command), the laptop name, the terminal name such as `zsh 2`, the terminal id (a random 22-character id), a flag that says whether the phone chose a quiet one, and for a permission question the tool name such as `Bash` and a question id.
It never holds terminal text, Claude text, a command or a file path.
Even though the body is encrypted, the project treats it as readable by the push service and keeps it to those fixed words.
The service worker of the app builds the visible text from fixed strings.

Approve and Deny on a notification only open the app; they approve nothing.
A locked phone must pass the passkey unlock first, and the whole request is shown only then, read from the laptop.
Approve needs a fresh passkey check every time, even in an unlocked session: the laptop makes a single-use nonce for that question, valid for 60 seconds, the phone signs a challenge made from the question id and the nonce with user verification, and the laptop verifies it the way it verifies an unlock.
A plain Approve over the session is refused, so a tap in the 15-minute unlocked window cannot approve a command the owner did not see and confirm.
Deny needs only an unlocked session, because it is safe.
An older laptop, which does not list `approve.verify`, still takes the plain answer from the app.
Any paired phone can answer with its own passkey.
The activity log records `approval` with `approved` or `denied` and the terminal, never the request.
If nobody answers, `copypasta ask` prints nothing and Claude Code asks on the laptop.
A program that can reach the control socket (`~/.config/copy-pasta/control.sock`, mode 0600, your user only) can send a push or open a question; that is already true of everything else the socket does.

## The Windows helper (optional)

`copypasta helper install` puts a small service on Windows that runs as LocalSystem.
It exists to get past exactly the protections above, so installing it removes them.
Install it only if you accept the following.

- With the helper installed, any program that runs as your Windows user can ask it to click "Yes" on a User Account Control prompt, or to unlock the screen.
  Its named pipe is open to SYSTEM and to the user who installed it, and a program running as that user is that user.
  UAC therefore no longer protects you from programs you run.
- A paired, unlocked phone can see and control the secure desktop and administrator windows, so it can do anything an administrator can.
- The unlock PIN is stored encrypted with DPAPI in the machine scope, with a random extra secret kept in a second file, `pin.ent`.
  Both files can be read only by SYSTEM, in a folder that only SYSTEM and administrators can enter, so a copy of `pin.dat` alone does not give the PIN.
  An administrator can still take ownership of the files and decrypt the PIN, so anyone who is an administrator on this computer can recover it.
- The data folder `C:\ProgramData\copy-pasta` could have been made first by a standard user, who would then own it.
  The install and set-pin scripts and the service therefore remove a link in its place, refuse a folder that SYSTEM or the administrators do not own, and then lock its permissions.
  They never read or write through a link, they write the PIN files as new files with their permissions set at creation, and uninstall removes links without following them.
- The helper's pipe is created with the "first instance" flag, so the service fails to start if the name is already taken, and an instance is always waiting, so nobody can take the name in between.
  The user who installed it may read and write the pipe but may not create instances of it.
  The client connects with the "identification" level and checks that the process on the other end runs the installed helper exe (which only administrators can write) before it sends anything.
  If it cannot confirm that, it reports the helper as missing and the app uses its normal PowerShell path.
  A standard user normally cannot open the token of a SYSTEM process, so that check rests on the exe path; if the token can be read it must be SYSTEM's.
- Limiting the unlock to the owner device is a guard in the app, not a boundary.
  A device that has a terminal can run the helper's client from it, and so can any program of yours.
- The PIN is never sent to the phone, the relay or WSL, never put on a command line, and never logged.
  The phone sends only "unlock", and the helper types the PIN on the lock screen itself, and only when it sees the lock screen, never over a UAC prompt.
- The service checks every request against a fixed list, but it trusts every caller that can open the pipe.
- `copypasta helper uninstall` removes the service, its files and the PIN, and puts the sleep and hibernate settings back as they were.
