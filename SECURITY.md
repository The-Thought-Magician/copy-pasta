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

## The Windows helper (optional)

`copypasta helper install` puts a small service on Windows that runs as LocalSystem.
It exists to get past exactly the protections above, so installing it removes them.
Install it only if you accept the following.

- With the helper installed, any program that runs as your Windows user can ask it to click "Yes" on a User Account Control prompt, or to unlock the screen.
  Its named pipe is open to SYSTEM and to the user who installed it, and a program running as that user is that user.
  UAC therefore no longer protects you from programs you run.
- A paired, unlocked phone can see and control the secure desktop and administrator windows, so it can do anything an administrator can.
- The unlock PIN is stored encrypted with DPAPI in the machine scope, in a file that only SYSTEM can read, in a folder that only SYSTEM and administrators can enter.
  An administrator can still take the file and decrypt it, so anyone who is an administrator on this computer can recover the PIN.
- Limiting the unlock to the owner device is a guard in the app, not a boundary.
  A device that has a terminal can run the helper's client from it, and so can any program of yours.
- The PIN is never sent to the phone, the relay or WSL, never put on a command line, and never logged.
  The phone sends only "unlock", and the helper types the PIN on the lock screen itself, and only when it sees the lock screen, never over a UAC prompt.
- The service checks every request against a fixed list, but it trusts every caller that can open the pipe.
- `copypasta helper uninstall` removes the service, its files and the PIN, and puts the sleep and hibernate settings back as they were.
