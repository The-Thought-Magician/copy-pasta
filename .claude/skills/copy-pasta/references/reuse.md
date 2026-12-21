# Lessons for other apps

Each line stands without copy-pasta; the linked page has the detail.
Screen Memory Tracker, a second app, reused the capture worker, the design and the Redis relay, and confirmed the lines marked (2).

## Design

- A phone web app with a passkey and a relay replaced a native app: nothing to publish in a store, and updates arrive on deploy.
- Let the laptop hold the long connection to Redis, and the serverless function exist only while a phone is connected. (2)
- When two halves update at different times, make messages strict and announce features by name.
- Show "laptop offline" plainly instead of waiting. (2)
- Ship the relay path first and add the direct path as a speed-up.

## Phone web apps

- Restyling an app like this one is not enough to make it installable.
  It also needs `manifest.webmanifest` and icons, linked from the page and allowed past the sign-in check. (2)
- Icons needed: 192 and 512 px, a 512 px maskable one with a margin, and a 180 px `apple-touch-icon`. (2)
- Right after a deploy, the edge can keep serving an earlier redirect for a new file for a short time; check each file again before looking for a bug. (2)
- Copy the look from `apps/web/src/styles.css`: tokens, grouped lists, top bar, tab bar, sheets. (2)
- Android keyboards, xterm.js and tmux: [terminal.md](terminal.md).
- Push, share target and layout sizes: [phone.md](phone.md).

## Windows from WSL

- Keep one compiled C# worker running instead of starting PowerShell for each action. (2)
- DPI awareness, the lock check and the length check are all needed for correct screenshots. (2)
- To skip unchanged screens, compare a small grey copy and count the changed pixels.
  An average over the whole screen hides one edited line. (2)
- One "keep WSL open" task is enough for every WSL service on the laptop. (2)
- A systemd user service starts with a short `PATH`; add `~/.local/bin` if it calls tools there. (2)
- A SYSTEM service talking over a pipe, and its three easy holes: [screen.md](screen.md).
- Starting everything after a restart with nobody there: [windows.md](windows.md).

## Vercel and Redis

- Bundle functions yourself when a workspace package ships raw TypeScript.
- A prebuilt deploy of a Next.js app in a pnpm workspace can miss linked packages; deploy from the repo root with the project's root directory set instead. (2)
- One Redis store can serve two apps with a key prefix, but they share its monthly limit. (2)
- DNS, certificates, rollbacks and dead Redis links: [relay.md](relay.md).

## Security

- Ask for a fresh passkey for each dangerous action, not only at sign-in.
- Show the full request before the button that approves it.
- Have someone who did not write the code review the security parts.
  Here that found the pairing key reuse, the pipe and folder holes, and the TURN login of a removed phone.
- To hand over a secret without a chat, let its owner type it into the program, or save it in a file only they can read.

## Tests

- Write one test that runs the real parts together early; it found what 1,389 unit tests missed.
- Test on the real system before saying a system script works.
- Say what was only tested against fakes.
