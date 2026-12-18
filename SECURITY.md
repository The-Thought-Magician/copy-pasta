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
Windows does not let injected input reach the lock screen, User Account Control prompts or Ctrl+Alt+Del, and the program does not try to get around that.
If a paired phone is lost, run `copypasta revoke <id>`.
