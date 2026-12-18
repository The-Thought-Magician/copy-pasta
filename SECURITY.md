# Security

Report a problem privately through GitHub security advisories: open the Security tab of this repository and choose "Report a vulnerability".
Please do not open a public issue for it.

In scope: the code in this repository, such as pairing, the handshake and encryption, the relay, and the laptop program's handling of commands, files and the clipboard.
Out of scope: your own Vercel, Upstash or Windows setup, and anyone who already has an unlocked paired phone, which has full control of the laptop by design.

An unlocked paired phone can run terminals, read and write the clipboard, send and receive files, power the laptop off, and, on Windows, see the whole screen and use the mouse and keyboard like the person at the laptop.
Before the unlock it can do none of this, and the laptop sends no screen picture or other laptop content to a locked phone.
Windows does not let injected input reach the lock screen, User Account Control prompts or Ctrl+Alt+Del, and the program does not try to get around that.
If a paired phone is lost, run `copypasta revoke <id>`.
