# Design

## Parts

| Part                | Runs on        | Job                                                                   |
| ------------------- | -------------- | --------------------------------------------------------------------- |
| `packages/protocol` | both ends      | message schemas, pairing, handshake, encryption, file chunks          |
| `apps/web`          | Vercel         | installable phone app (static Vite and React) and the `/api/ws` relay |
| `apps/agent`        | laptop, in WSL | terminals, clipboard, files, power actions                            |

The phone opens a WebSocket to `/api/ws`.
The relay copies frames between that socket and Redis pub/sub.
The agent subscribes to Redis directly, so a Vercel function runs only while a phone is connected.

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
- Clipboard history: the phone shows the Windows clipboard history (what Win+V shows) only when the button is tapped: the newest 25 items, each with the time and a visible preview of up to 200 characters, and the whole text of one item on a tap. Pictures and other items are listed as "Image" or "Not text" and cannot be opened. The laptop reads it through the Windows Runtime from PowerShell, with one 10 second time budget for all waits, inside the 20 second limit that every clipboard call has. Like the clipboard value, it goes only to an unlocked phone, is dropped if the phone locks first, and is never logged, not even a preview or a count. The phone keeps it in memory only and drops it on lock, disconnect or leaving the tab.
- Files: up to 100 MB, sent in encrypted chunks with a SHA-256 check and resumed after a reconnect. They land in the Windows Downloads folder under a safe, unused name.
- Terminals: `zsh` and PowerShell, each in its own tmux session on a separate tmux socket, so a dropped connection does not end them. A swipe scrolls tmux's own history, and the next key typed returns to the prompt.
- Power: shut down, restart, sleep, hibernate, lock. The phone confirms first, and the agent accepts only these five names.

## Starting with Windows

A sign-in task holds WSL open and the agent runs as a systemd service.
Starting before sign-in is unproven and needs a real restart to test.

## Tests

Tests are written first.
Vitest fails the build below 100% lines, branches, functions and statements of our own code.
Tests use fake power commands.
`pnpm test:e2e` runs the real app, relay, Redis and agent together in headless Chrome, with a virtual passkey.
Its first run uses real WSL and PowerShell terminals; its second uses a fake Windows for the clipboard, files and power.
It needs Chrome, `redis-server`, tmux and 3 GB of free memory, and is not part of `pnpm test`.
