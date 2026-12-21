---

name: copy-pasta
description: Lessons from building copy-pasta, the phone web app that controls a laptop (clipboard, files, terminals, screen, power) through an encrypted Vercel relay. Use when changing, testing, deploying or debugging this repo, when setting up its Windows and WSL side (WSL kept open, automatic sign-in, unlock helper, PIN), or when building another app with the same parts, such as phone web app install, passkeys, web push, xterm on Android, Windows screen capture from WSL, WebRTC with a relay fallback, or a Vercel and Redis relay.
---

# copy-pasta

`docs/` says how the app works.
This skill says what went wrong while building it, why, and what to do instead.
When the two disagree, trust the code, then fix whichever text is wrong.

## Read only what the task needs

| Task                                                          | File                                             |
| ------------------------------------------------------------- | ------------------------------------------------ |
| Add or change a feature, a message, a tab or a Windows action | [references/change.md](references/change.md)     |
| Set up the Windows laptop, or it is offline after a restart   | [references/windows.md](references/windows.md)   |
| Screenshots, live view, clicks, unlock, the SYSTEM helper     | [references/screen.md](references/screen.md)     |
| Terminal, phone keyboard, clipboard, files                    | [references/terminal.md](references/terminal.md) |
| Phone layout, install, share menu, notifications, approvals   | [references/phone.md](references/phone.md)       |
| Vercel, Redis, DNS, pairing, passkeys, direct link, TURN      | [references/relay.md](references/relay.md)       |
| Tests, browser test, merging, releasing, demo recording       | [references/testing.md](references/testing.md)   |
| Find the commit that fixed a known bug                        | [references/traps.md](references/traps.md)       |
| Building a different app with some of these parts             | [references/reuse.md](references/reuse.md)       |

## Rules that break things when ignored

1. Never add a field to an existing message.
   Schemas are strict, so an older phone or laptop ends the session on an unknown field or type.
   Add a new message type behind a feature name instead.
2. The phone app updates on merge; the laptop program updates later, by hand.
   New phone with old laptop and old phone with new laptop must both work.
3. An agent message that carries laptop content goes in `GUARDED`, and a read the phone repeats by itself goes in `PASSIVE` (`apps/agent/src/session.ts`).
   Miss the first and content can leave after the phone locks; miss the second and the unlock never runs out.
4. Never build a shell command or script text from received data.
   Use `run(file, args)` and send text through stdin.
5. Never log or push content: no typed text, clipboard, file names, paths, commands, screens or PIN.
6. Tests never lock, sleep or restart the real laptop, and never touch its clipboard, Downloads folder or screen.
7. This repo is public.
   Use `paste.example.com`, `LAPTOP-EXAMPLE` and `/home/me`; never write a secret, a real address or a person's name.
   Never ask for a PIN or password in chat: its owner types it into the program that needs it.
8. Fakes prove the logic, not Windows.
   Say in the report what ran only against fakes, and run every changed PowerShell or C# script once on real Windows before calling it done.

## What is proven, and what is not

Used for real on Windows 11 with WSL2 and an Android phone: pairing, passkey unlock, terminals, reading the clipboard history on Windows, the Screen tab, Lock, Restart, the relay, and the direct link on some networks.

Not confirmed on real hardware: Sleep, Hibernate and Shut down from the phone, everything on Linux desktops and macOS, iPhone, a share from the Android menu, and the home TURN server carrying traffic.

## Keeping this skill right

Add a lesson in the same pull request as the fix that taught it.
Write the symptom, the cause and what works, with the file name.
Delete a lesson once the code makes the mistake impossible.
