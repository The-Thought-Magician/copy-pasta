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
- A phone gets its TURN login from the laptop, inside the encrypted session, and only while it is unlocked, so a phone that was removed or is locked gets none.
  With the home TURN server the laptop makes the login itself, for 10 minutes, from its own `turn-secret`.
  The relay's `/api/ice` gives a phone's token the STUN servers only, because a relay token lives up to 90 days and the relay cannot know that a phone was removed. Only the laptop's own token gets the TURN login that the relay makes from `TURN_SECRET`; with a TURN server other than the home one, the laptop hands that login to the unlocked phone.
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
The notification only opens a dialog on the request, with the tapped button focused; the passkey prompt starts only when Approve is tapped in the dialog, after the command can be read.
A plain Approve over the session is refused, so a tap in the 15-minute unlocked window cannot approve a command the owner did not see and confirm.
Deny needs only an unlocked session, because it is safe.
An older laptop, which does not list `approve.verify`, still takes the plain answer from the app.
Any paired phone can answer with its own passkey.
The laptop posts only to a public `https` push address and refuses a subscription to a name without a dot, `.local` or `.internal`, or to a private, loopback or link-local address, so a paired phone cannot make the laptop call something on its own network.
Only a build run with `COPYPASTA_TEST_PUSH=1`, used by the tests, also accepts `http` on the loopback.
The activity log records `approval` with `approved` or `denied` and the terminal, never the request.
If nobody answers, `copypasta ask` prints nothing and Claude Code asks on the laptop.

Rules widen what runs without you.
A default rule (`approve-rules.json`, mode 0600) or a session rule makes `copypasta ask` answer allow at once, with no phone and no push, for Claude Code inside a copy-pasta terminal; elsewhere nothing changes.
Adding a default rule needs a passkey assertion made for that exact text, so a stolen unlocked session cannot add one; removing one needs only an unlocked session, because it only narrows.
A session rule needs its own passkey check, with a challenge label different from an Approve, and lives in memory: it ends with the terminal, with an agent restart, or on Revoke.
A tool alone, such as `Edit` or `Bash`, allows every use of it; prefer a prefix.
A Bash rule never matches a command with `;`, `&`, `|`, a backtick, `$(`, parentheses, `<`, `>` or a line break, and matches its prefix only at a word boundary, but a prefix such as `git` still lets `git` run its own options, so keep prefixes narrow.
A path prefix is compared with the real path (`..` and links followed), at a folder boundary; a file the rule covers can still be a link that you made yourself.
Anyone who can write `approve-rules.json` as your user can add a rule, as with any file in your account.
The log and the history of answers hold the tool, the terminal, who or which rule answered and the time, never the command or the path.
A program that can reach the control socket (`~/.config/copy-pasta/control.sock`, mode 0600, your user only) can send a push or open a question; that is already true of everything else the socket does.

## The Windows worker

On Windows the agent builds one small program from public source, with the compiler that comes with Windows, to speed up screen and input.
The file name carries a hash of the source, but that is only a cache key.
The agent writes the source and compiles it in a new private folder with a random name, and it records the SHA-256 of the program in `~/.config/copy-pasta` in WSL (mode 0600, not on the Windows drive).
Before every start it hashes the program again and compares.
A program that does not match is deleted and built once more, and if that fails too, the agent uses PowerShell as before.
A process that runs as the same Windows user can still interfere, for example by replacing the program in the instant between the check and the start; this is the same model as the helper below, and nothing here protects against code that already runs as you.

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

## The home TURN server (optional)

`copypasta turn install` puts a TURN server on the laptop as a Windows service and, with the router forwards you add by hand, makes it reachable from the Internet.
It exists to help the direct phone-to-laptop link, so installing it opens part of your home network to the Internet.
Install it only if you accept the following.

- What is exposed: 3478 UDP and TCP, 443 TCP (TURN over TLS) and the relay ports (UDP, 40000-40039 by default) on the laptop's Windows address, and the name that points at your home address.
  Anyone who finds them can send packets and open connections.
  A request without a valid login gets a refusal and no relay.
  The Windows firewall rules allow those ports to this one program, on Private and Public networks.
  Nothing in WSL is exposed, and WSL's networking is unchanged.
- Logins: the laptop makes a login that lasts 10 minutes for the unlocked phone it serves, from `turn-secret`, and the relay makes one for the laptop from `TURN_SECRET` (user name `<expiry>:<id>`, password the HMAC-SHA1 of the user name, as coturn's "TURN REST API").
  The server refuses an expired login, one without an id, and one that lies more than 48 hours ahead.
  Whoever holds `TURN_SECRET` can make logins, so it is kept like `RELAY_SECRET`: a 0600 file in `~/.config/copy-pasta`, a Vercel environment variable, and a file in `C:\ProgramData\copy-pasta-turn` that only SYSTEM, administrators and the service can read.
  It is never put on a command line: the installer hands it to the administrator window through a file in your Windows temp folder, checked against a hash, and deletes that file afterwards.
- The server cannot be used to reach your home network.
  A relay sends only to public IPv4 addresses.
  It refuses `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`, `fe80::/10` and `::1`, and also `192.0.0.0/24`, `198.18.0.0/15`, multicast, the reserved and broadcast range, NAT64, 6to4 and Teredo addresses, and every IPv6 address, because relaying is IPv4 only.
  An IPv4 address written in IPv6 form is checked as the IPv4 address.
  The refusal is made when a client asks for permission to a peer, and again on every packet in and out of the relay socket, so a bug in one place does not open the other.
- The laptop's own peer needs no exception.
  The laptop, in WSL behind Windows, is a TURN client: it logs in to the server and gets a relayed address, and clients are never filtered.
  The phone's packets go to that relayed address, which is the server's own public address on a relay port.
  The one exception is therefore that address, and only on a port where a relay of this server is open at that moment (not merely a port in the relay range, because another program's port can land there), so that one relay can send to another; any other port of your public address, which the router may forward to some other service, is refused.
  The same rule covers every address the server's name pointed to in the last 24 hours, not only the current one.
  After your home address changes, the old one stays "own" for a day, so it is never a plain public peer that a relay could use to reach a service the router forwards.
  The server does not ask a STUN service for the address its clients see; the name is the only source.
  The permission check sees only an address, not a port, so it admits the own addresses and the packet check does the port test.
  The default relay ports, 40000-40039, are below Windows' dynamic range (49152 and up), so another program's ephemeral port does not land among them.
  When both a phone and the laptop have a relay on the server, the packet between the two relays goes over loopback inside the laptop and is shown to the receiving relay under the public address; only a live relay port is treated this way, and every other loopback address stays refused.
  What still needs the router to send traffic from the laptop to its own public address back to the laptop ("hairpin" or "NAT loopback") is the laptop's own login through the public name.
  Without it the laptop cannot log in, the server helps nobody, and phones use the direct path or the relay; `copypasta turn test` shows it.
- Quotas: a login may hold 8 allocations, and relay at most 2 MiB a second; the whole server relays at most 6 MiB a second.
  A packet over the limit is dropped, as on any full link.
  There are as many relays as relay ports (40 by default), and at most 256 open TCP connections per listener.
  These are the program's defaults, and its command line, which only administrators can change, can set others.
- The service runs as LocalService with its own service id and a stripped privilege list, not as SYSTEM.
  Only that service id, SYSTEM and administrators may use `C:\ProgramData\copy-pasta-turn`, which is made with the same owner and link checks as the helper's data folder.
  The program in `C:\Program Files\copy-pasta-turn` is written only by an administrator, after a self-test, from a file checked against a hash.
  An administrator on the laptop can read the secret.
- Logs hold counts and ports only: allocations, logins refused, quota refusals, refused peers, dropped packets and bytes relayed, never an address of a phone, a peer or your home.
  The file is `turn.log` in the data folder, rotated at 1 MiB with three old files kept.
  The underlying TURN library's own logs, which contain addresses, are switched off.
- The server forwards UDP payloads and does not read them.
- The certificate name is public in certificate transparency logs, and Let's Encrypt connects to port 443 of your home address to check it.
- Dynamic DNS: `ddns-password` is a 0600 file.
  The agent moves the name only while the laptop's default gateway has the hardware address that `ddns set` recorded at home; elsewhere it leaves the name alone, so the name never points at a network that is not yours.
  A hardware address is not a secret, and someone who copies it could make the laptop believe it is home; the cost is that the name then points at their network, and phones fall back to the direct path or the relay.
  Namecheap's update address carries the password in the query string, over HTTPS, as Namecheap requires; the agent never logs the password or the address.
  The address service you use (`api.ipify.org` by default) sees your home address, as any web site does.
- It fails quietly: when it cannot start a port or a certificate, it logs that and carries on with the rest, and when the laptop is away or off, nothing answers and phones use the direct path or the relay.
- `copypasta turn uninstall` removes the service, the firewall rules, the program and its data, and the local files.
