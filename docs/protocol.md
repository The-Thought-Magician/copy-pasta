# Protocol contract

`packages/protocol` exports everything here from `src/index.ts`.
It uses WebCrypto (`globalThis.crypto`) and runs unchanged in the browser and in Node 24.
All binary values are `Uint8Array`; all text encodings of them are unpadded base64url.
Functions that need the time take `now: number` in milliseconds.

## Outer frames

Every WebSocket message is binary.
The first byte is the kind.

| Kind | Body                                                            | Used for                       |
| ---- | --------------------------------------------------------------- | ------------------------------ |
| `0`  | UTF-8 JSON                                                      | handshake and pairing          |
| `1`  | 8-byte big-endian counter, then AES-256-GCM ciphertext with tag | everything after the handshake |

Frames over 300 KiB are rejected before parsing.

## Relay tokens

`signToken(secret, { sub, exp })` returns `<b64u JSON>.<b64u HMAC-SHA-256>`.
The HMAC covers `copypasta token v1` and the encoded JSON.
`sub` is `device:<id>` or `pair:<id>`; `exp` is in milliseconds.
`verifyToken(secret, token, now)` returns the claims, or `null` when the token is malformed, altered or expired.
`secret` is at least 32 bytes.
It compares MACs with `crypto.subtle.verify`.

## Relay bus

The relay gives each WebSocket a random `conn` id.

- Relay to agent, channel `cp:agent`: one byte event (`0` open, `1` data, `2` close), 16-byte `conn`, then the body. For `open` the body is the token's `sub` as UTF-8, and for `close` it is empty.
- Agent to relay, channel `cp:conn:<conn as hex>`: one byte event (`1` data, `2` close), then the body.

`encodeToAgent`, `decodeToAgent`, `encodeToConn` and `decodeToConn` do this packing.
Decoders throw `ProtocolError` on bad input.

## Relay socket

The phone opens `wss://<host>/api/ws` with subprotocols `["cp.v1", <relay token>]`, and the relay answers `cp.v1`.
Before the upgrade it returns 403 for a wrong `Origin` and 401 for a bad token.
Each frame goes to Redis in order: one publish finishes before the next starts.
The relay sends WebSocket pings every 25 seconds, and these never reach Redis.

| Close code | Meaning                                          | Phone does                                        |
| ---------- | ------------------------------------------------ | ------------------------------------------------- |
| `1009`     | frame over the size limit                        | reconnects with backoff                           |
| `1011`     | the relay lost Redis                             | reconnects with backoff                           |
| `1012`     | the function is about to reach its time limit    | reconnects at once                                |
| `1013`     | this client is too slow or sends too fast        | reconnects with backoff                           |
| `4400`     | frame that is not binary                         | reconnects with backoff                           |
| `4404`     | no agent is listening (`PUBLISH` reached nobody) | shows the laptop as offline, retries with backoff |
| `4410`     | the agent closed the session                     | reconnects with backoff                           |

The relay reads `REDIS_URL`, `RELAY_SECRET` and `APP_ORIGIN` from its environment.
The agent's `redisUrl` and the relay's `REDIS_URL` must use `rediss://`; `redis://` is accepted only for `localhost`, `127.0.0.1` and `[::1]`.

The agent treats everything from the bus as hostile.
It drops a `data` message for an unknown connection and answers it with `close`.
A connection whose `sub` is `pair:<id>` may only pair with that id, and one whose `sub` is `device:<id>` may only send a handshake for that device.
A connection that has not finished its handshake in 15 seconds is closed.
At most 4 connections per `sub` and 16 in all are open at once.
A fifth connection for one `sub` ends that `sub`'s oldest connection that has not finished its handshake and has not sent its first pairing message; if every one has, the new connection is closed.

## Pairing

The QR code holds `https://paste.example.com/#pair=<b64u JSON>` with `{ v: 1, id, agentKey, secret, token, exp }`.
`encodeOffer(origin, offer)` and `parseOffer(text, now)` convert it; `parseOffer` accepts the URL or the bare code and throws `ProtocolError` for a bad or expired one.

Each attempt has its own keys.
The phone picks a fresh random 16-byte `salt` for every attempt, and keys come from HKDF-SHA-256 over `secret`, salt `id || salt`, with info `copypasta pair phone v1` and `copypasta pair agent v1`.
Each key seals one message with a zero nonce, so a key is never used twice, and a phone that retries the same code uses a new salt and so new keys.
The salt is sent in the clear and is not part of `pairChallenge` or `pairCode`; a changed salt gives a different key and the box fails to open.
The agent answers under the agent key from the salt of the request it accepted.

1. Phone to agent: `{ t: 'pair', salt, box }`, `salt` being 16 bytes in base64url, sealing `{ deviceKey, name, passkey }`. `passkey` is a WebAuthn registration response whose challenge is `pairChallenge(id, agentKey, deviceKey)`.
2. Both ends show `pairCode(id, agentKey, deviceKey)`, six digits from SHA-256.
3. Agent to phone: `{ t: 'paired', box }`, sealing `{ ok: true, deviceId, token }` or `{ ok: false }`.

## Handshake

Identity keys are ECDSA P-256 and ephemeral keys are ECDH P-256, both sent as raw 65-byte points.

1. Phone to agent: `{ t: 'hello', v: 1, deviceId, eph, nonce }`
2. Agent to phone: `{ t: 'welcome', eph, nonce, sig }`
3. Phone to agent: `{ t: 'finish', sig }`

`nonce` is 32 random bytes.
The transcript is SHA-256 over length-prefixed fields: `copypasta handshake v1`, device id, agent identity key, phone identity key, phone ephemeral key, agent ephemeral key, phone nonce, agent nonce.
`sig` signs the role (`agent` or `phone`) and the transcript, so one side's signature cannot be used as the other's.
Session keys come from HKDF-SHA-256 over the ECDH secret, salt transcript, with info `copypasta phone to agent v1` and `copypasta agent to phone v1`.

`startPhone(identity, agentKey, deviceId)` returns `{ hello, finish(welcome) }`, and `finish` resolves to `{ message, channel, transcript }`.
`answerHello(identity, deviceKey, hello)` returns `{ welcome, finish(message) }`, and `finish` resolves to `{ channel, transcript }`.
Both `finish` functions throw `ProtocolError` on a bad signature, and can be called once.

`unlockChallenge(transcript)` is SHA-256 over `copypasta unlock v1` and the transcript.

## Channel

`channel.seal(bytes)` and `channel.open(frame)` use the counter as the last 8 bytes of the 12-byte nonce, starting at 0, and as additional data.
`open` accepts only the next counter.
Any failure closes the channel: later calls throw `ProtocolError`.
Calls made at the same time run in order.

## Messages

Inside the channel, the first byte is `0` for a JSON message or `1` for a file chunk (16-byte file id, 8-byte big-endian offset, data).
`encodeMessage` and `decodeMessage` convert both.
Zod schemas check every message, objects reject unknown keys, and there is one schema per direction: `PhoneMessage` and `AgentMessage`.
A chunk decodes to `{ t: 'file.chunk', id, offset, data }` and may go either way.

Phone to agent:

| `t`                        | Fields                                                                 |
| -------------------------- | ---------------------------------------------------------------------- |
| `unlock`                   | `assertion`                                                            |
| `lock`                     |                                                                        |
| `clip.set`                 | `re`, `text` (up to 64 KiB), `secret`                                  |
| `clip.get`                 | `re`                                                                   |
| `clip.history`             | `re`                                                                   |
| `clip.item`                | `re`, `id` (a history item id)                                         |
| `term.open`                | `re`, `shell` (`zsh` or `powershell`), `cols`, `rows`                  |
| `term.attach`              | `re`, `id`, `cols`, `rows`                                             |
| `term.input`               | `id`, `data` (up to 64 KiB)                                            |
| `term.resize`              | `id`, `cols`, `rows`                                                   |
| `term.detach`, `term.kill` | `id`                                                                   |
| `term.typed`               | `id`, `length` (1 to 4096)                                             |
| `term.read`                | `re`, `id`                                                             |
| `term.line`                | `re`, `id`, `row` (0 to 299)                                           |
| `power`                    | `re`, `action` (`shutdown`, `restart`, `sleep`, `hibernate` or `lock`) |
| `sys.get`                  | `re`                                                                   |
| `features.get`             | `re`                                                                   |
| `status.get`               | `re`                                                                   |
| `link.open`                | `re`, `url` (an `http` or `https` link, see below)                     |
| `dev.get`                  | `re`                                                                   |
| `dev.disconnect`           | `re`, `id` (a device id)                                               |
| `dev.remove`               | `re`, `id`                                                             |
| `term.who`                 | `re`                                                                   |
| `activity.get`             | `re`, and `device` (a device id) to see only that device               |
| `direct.offer`             | `re`, `sdp` (a WebRTC offer, see "Direct path")                        |
| `ice.get`                  | `re`                                                                   |

Agent to phone:

| `t`             | Fields                                                                           |
| --------------- | -------------------------------------------------------------------------------- |
| `state`         | `unlocked`, `host`, `terms` (list of `{ id, shell }`), and `token` when unlocked |
| `ok`            | `re`                                                                             |
| `error`         | `code`, `message`, and `re` when it answers a request                            |
| `clip.value`    | `text`, `secret`, and `re` when it answers `clip.get`                            |
| `clip.list`     | `re`, `state`, `items`                                                           |
| `clip.text`     | `re`, `text` (up to 64 KiB)                                                      |
| `term.opened`   | `re`, `id`                                                                       |
| `term.output`   | `id`, `data`                                                                     |
| `term.exit`     | `id`                                                                             |
| `term.text`     | `re`, `text` (up to 64 KiB)                                                      |
| `sys.info`      | `re`, `os` (`wsl`, `linux` or `darwin`), `power` (actions), `shells`             |
| `features.info` | `re`, `features` (up to 64 names)                                                |
| `status.info`   | `re`, `uptime` (seconds), `battery` (`{ percent, charging }` or `null`)          |
| `dev.list`      | `re`, `self` (the asking device), `devices` (up to 64, see below)                |
| `term.owners`   | `re`, `owners` (list of `{ id, by }`, `by` a device name or `null`)              |
| `activity.list` | `re`, `entries` (up to 200, newest first, see below)                             |
| `screen.get`    | `re`                                                                             |
| `input.mouse`   | `re`, `action` (`click`, `right`, `double` or `move`), `x`, `y`                  |
| `input.click`   | `re`, `action` (`click`, `right` or `double`), `x`, `y`, `mods` (no repeats)     |
| `input.drag`    | `re`, `x`, `y`, `toX`, `toY`                                                     |
| `input.scroll`  | `re`, `x`, `y`, `steps` (-20 to 20, not 0; positive scrolls up)                  |
| `input.text`    | `re`, `text` (1 to 4096 bytes of UTF-8)                                          |
| `input.keys`    | `re`, `key` (from the list below), `mods` (no repeats)                           |
| `open.path`     | `re`, `path` (up to 1024 characters)                                             |
| `open.place`    | `re`, `place` (`documents`, `downloads`, `desktop` or `home`)                    |

Agent to phone:

| `t`             | Fields                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------ |
| `state`         | `unlocked`, `host`, `terms` (list of `{ id, shell }`), and `token` when unlocked           |
| `ok`            | `re`                                                                                       |
| `error`         | `code`, `message`, and `re` when it answers a request                                      |
| `clip.value`    | `text`, `secret`, and `re` when it answers `clip.get`                                      |
| `clip.list`     | `re`, `state`, `items`                                                                     |
| `clip.text`     | `re`, `text` (up to 64 KiB)                                                                |
| `term.opened`   | `re`, `id`                                                                                 |
| `term.output`   | `id`, `data`                                                                               |
| `term.exit`     | `id`                                                                                       |
| `term.text`     | `re`, `text` (up to 64 KiB)                                                                |
| `sys.info`      | `re`, `os` (`wsl`, `linux` or `darwin`), `power` (actions), `shells`                       |
| `features.info` | `re`, `features` (up to 64 names)                                                          |
| `status.info`   | `re`, `uptime` (seconds), `battery` (`{ percent, charging }` or `null`)                    |
| `screen.part`   | `shot`, `index` (0 to 7), `data` (1 byte to 160 KiB of the picture, base64url)             |
| `screen.image`  | `re`, `parts`, `bytes`, `width`, `height`, `left`, `top`, `desktopWidth`, `desktopHeight`  |
| `direct.answer` | `re`, `sdp` (the answer to `direct.offer`)                                                 |
| `ice.list`      | `re`, `iceServers` (at most 4, each with `urls`, and `username` and `credential` for TURN) |

Either way:

| `t`            | Fields                                                               |
| -------------- | -------------------------------------------------------------------- |
| `file.offer`   | `id`, `name` (1 to 255 characters), `size` (up to 100 MiB), `sha256` |
| `file.ack`     | `id`, `offset`                                                       |
| `file.done`    | `id`                                                                 |
| `file.cancel`  | `id`, `reason`                                                       |
| `direct.ice`   | `candidate` (an ICE candidate line, up to 1024 characters), `mid`    |
| `direct.ready` | `fp` (SHA-256 fingerprint of the sender's DTLS certificate)          |
| `direct.back`  | `next` (the counter the sender expects next)                         |

`clip.list` answers `clip.history` with the clipboard history of Windows (what Win+V shows), newest first.
`state` is `available`, `off` (turned off in Windows) or `unsupported`, and `items` is empty unless it is `available`.
Linux and macOS always answer `unsupported`, because they have no clipboard history.
There are at most 25 items, each `{ id, kind, at, preview, cut }`.
`id` is the GUID that Windows gives the item, in braces and upper case, such as `{0A1B2C3D-4E5F-6789-ABCD-EF0123456789}`; nothing else is accepted, because the agent puts it into a PowerShell script.
`kind` is `text`, `image` or `other`, `at` is the time it was copied in milliseconds, `preview` is at most 200 characters of the text and `cut` says the text is longer.
`preview` is empty and `cut` is false unless `kind` is `text`.
Previews cannot make a list too large for one message: 25 items of 200 characters, each escaped to 6 bytes, stay under 40 KiB.

`clip.text` answers `clip.item` with the whole text of one item.
It follows the rules of `clip.value`: an error with code `too_large` when the text is over 64 KiB, or too large for one message once escaped.
An item that is no longer in the history gets an `error` with code `gone`, and one that is not text gets code `not_text`.
The agent drops `clip.list` and `clip.text`, like `clip.value`, when the phone locks before they are sent.

`re` is a request id chosen by the phone, and terminal and file ids are 16 random bytes in base64url.
`cols` is 2 to 500 and `rows` is 1 to 300.
The shell `zsh` means the Unix shell: on Linux and macOS it is the login shell of the user when that is zsh or bash.

## System information

Messages are strict, so a new field or a new message type would end the session of an older phone or agent.
System information therefore travels in a way that both ends already accept.

An agent on Linux or macOS sends `{ t: 'ok', re: 'cp-system' }` (`SYSTEM_HINT`) right after every `state` that says `unlocked`.
An older phone has no request with that `re`, so it drops the message.
A phone that knows it sends `sys.get`, once for each connection, and the agent answers `sys.info` with the system, the power actions it can do and the shells it can start.
An agent on WSL sends no hint, so its traffic is the same as before.
A newer phone never sends `sys.get` unless it saw the hint, because an older agent would end the session on an unknown message.
A phone that gets no `sys.info` offers all five power actions and both shells, as it always did.
A newer agent still refuses a power action it does not list: it answers `error` with code `unsupported` and runs nothing, which is what an older phone sees if it asks for hibernate on a Mac.
An older phone that opens `powershell` on Linux or macOS gets an `error` with code `failed`.
`sys.get` does not count as use of the phone, so it does not extend the unlock.

## Terminal text

A phone can ask for the text of a terminal as the laptop holds it, which a phone cannot rebuild from the rows it draws.
Under tmux every row is drawn on its own, so a long line reaches the phone broken at the screen width, with tmux's own position marker over the last row, and what has scrolled off is not there at all.

The agent lists the feature `term.text` in `features.info`, as described under "Features", so the phone learns it the same way as `status` and `link`.
A phone sends `term.read` and `term.line` only if the name is listed, and shows no button for them before.
An older agent never lists it, so it is never asked and never ends the session.
Both requests answer with `term.text`, or with an `error` that carries the same `re`.

`term.read` answers with the newest lines of the terminal, wrapped lines joined into one line and the end of each line trimmed, at most 500 lines.
Blank lines at the end are dropped.
If the text is over 64 KiB, or over what one message can hold once escaped, the oldest whole lines are dropped until it fits.
A last line that does not fit alone gets the error `too_large`.

`term.line` answers with the whole line that covers one row of the screen, `row` counting from the top row the phone shows, 0 first, even when the terminal is scrolled back.
A blank row gives an empty `text`, and a line over 64 KiB gets the error `too_large`.
A terminal running a full-screen program, which tmux holds on a second screen, gets the error `unsupported`, and a row that is not on the screen gets `failed`.
The agent reads the scroll position, the lines joined and the lines row by row in one tmux call, so output that arrives meanwhile cannot move the rows, and it works out which row belongs to which joined line from the text itself.

An unknown terminal gets the error `unknown`, as for other terminal messages.
Both requests need an unlocked phone and count as use of it.
The agent drops `term.text`, like `clip.value`, when the phone locks before it is sent, and never logs the text.

## Features

`sys.info` is strict, so it cannot grow.
Everything new that the laptop may or may not do is announced through a second hint and a list of names.
This is the one way to add a feature, and later builders follow it.

An agent that has features sends `{ t: 'ok', re: 'cp-features' }` (`FEATURES_HINT`) right after every `state` that says `unlocked`, on every system, WSL included.
It comes after the `cp-system` hint on Linux and macOS.
An older phone has no request with that `re`, so it drops the message.
A phone that knows it sends `features.get`, once for each connection, and the agent answers `features.info` with the names it supports, for example `["status", "link", "term.text"]`.
This agent always has `term.text`, so it always sends the hint. An agent with an empty list would send none.
A name is 1 to 32 characters of `a-z`, `0-9`, `.` and `-`, starting with a letter; the list has at most 64.
A phone ignores a name it does not know, and the schema accepts any name, so a newer laptop never ends the session of an older phone.

Rules for a new feature:

- Pick one new name, and add new message types for its requests and answers. Never add a field to an existing message, `features.info` and `status.info` included.
- The phone sends a feature's requests only if the name is in the list. An older laptop sends no hint, so it is never asked and never ends the session.
- The agent refuses a request for a feature it did not list: it answers `error` with code `unsupported`.
- A feature the laptop lacks is hidden on the phone, not shown broken.
- Answers that carry laptop content are sent only to an unlocked phone and are dropped if it locks first.
- A request that only reads, and that the phone repeats by itself, must not extend the unlock.
  `features.get` and `status.get` are of this kind; `link.open` is a user action and does extend it.
- An answer that needs no data reuses `ok`, and a failure reuses `error`.

Features today:

| Name              | Phone sends                                                             | Agent answers                                                                                 |
| ----------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `status`          | `status.get`                                                            | `status.info`, or `error` with code `failed`                                                  |
| `link`            | `link.open` with the `url`                                              | `ok` once the default browser was started, or `error` with code `failed`                      |
| `term.text`       | `term.read`, `term.line`                                                | `term.text`, or `error` (see "Terminal text")                                                 |
| `term.typed`      | `term.typed` with the `id` and the `length`                             | nothing (see "Saved commands")                                                                |
| `screen`          | `screen.get`                                                            | `screen.part` messages, then `screen.image`, or `error`                                       |
| `input`           | `input.mouse`, `input.drag`, `input.scroll`, `input.text`, `input.keys` | `ok`, or `error`                                                                              |
| `screen.monitors` | `mon.get`, `mon.shot`                                                   | `mon.list`, or `screen.part` messages then `screen.image` (see "Monitors and live view")      |
| `screen.live`     | `live.start`, `live.stop`, `live.ack`                                   | `ok`, then `live.part` and `live.image` frames, and `live.end` (see "Monitors and live view") |
| `open.path`       | `open.path`, `open.place`                                               | `ok`, or `error`                                                                              |
| `unlock`          | `desk.unlock`                                                           | `ok` once the Default desktop is back, or `error` (see "Windows helper")                      |
| `unlock.state`    | `desk.get`                                                              | `desk.state` with `locked` (see "Windows helper")                                             |
| `notify`          | `push.get`, `push.set`, `push.modes`, `push.off`                        | `push.info` or `ok` (see "Notifications and approvals")                                       |
| `approve`         | `ask.get`, `ask.answer`, `ask.begin`, `ask.approve`                     | `ask.list`, `ask.new`, `ask.gone` or `ok` (see "Notifications and approvals")                 |
| `devices`         | `dev.get`                                                               | `dev.list` (see "Devices and activity")                                                       |
| `devices.manage`  | `dev.disconnect`, `dev.remove`                                          | `ok`, or `error` with code `forbidden` or `unknown`                                           |
| `term.owner`      | `term.who`                                                              | `term.owners`                                                                                 |
| `activity`        | `activity.get`                                                          | `activity.list`                                                                               |
| `direct`          | `direct.offer`, then `direct.ice`, `direct.ready`, `direct.back`        | `direct.answer`, then the same three (see "Direct path")                                      |

`screen`, `input` and `open.path` are always listed on Windows with WSL.
On Linux and macOS (experimental) the agent lists each only when its tools are present, checked at start and on every `features.get`, so a phone that connected before a tool was installed sees it at the next connection.
The messages and limits are the same.

`status.info` has the seconds since Windows (or the laptop) started, and the battery of the first battery, or `null` for a desktop.
The phone asks when it connects and then every 60 seconds while the app is open and visible.

`url` must parse with the WHATWG URL parser, be at most 2048 characters, use `http` or `https`, and have no user name or password.
Both ends check it, and both use the serialized form (`URL.href`) from then on, so the agent never opens the text it was sent.
A request that does not pass ends the session like any invalid message.
The agent starts the default browser with the link as a single argument, never through a shell, and logs that a link was opened with its host only.

## Direct path

The feature `direct` lets the phone and the laptop move the session from the relay to a WebRTC data channel, for speed.
The relay session stays up the whole time.
It carries the signalling, it is where everything goes when the channel is gone, and it is the only path of an older phone or laptop.

What goes over the data channel is the same sealed frames that go over the relay, made by the same channel with the same keys and counters.
DTLS is an extra layer and is not the security boundary.
There is one counter per direction, so a frame sent over either path is a frame of the same session.

Rules:

- The laptop lists `direct` only when its WebRTC library loaded.
  The phone never sends a `direct.*` message before it saw the name, and the laptop never starts a path: it only answers an offer.
- Every `direct.*` message travels over the encrypted relay session, and only after the unlock. The laptop answers an offer from a locked phone with `error` code `locked`, and silently ignores a `direct.ice` or `direct.ready` from one.
  None of them extends the unlock.
- The phone starts about 1.5 seconds after it is connected and unlocked, whatever tab is open.
  It was chosen over starting when the Screen tab or a terminal opens because that would tie the network code to the tabs, and an idle data channel costs little.
- ICE servers: `GET /api/ice` with `Authorization: Bearer <relay token>`. The answer is `{ "iceServers": [{ "urls": [...], "username"?, "credential"? }] }`.
  A phone's `device:` token gets the STUN server only (`stun:stun.l.google.com:19302` unless `ICE_STUN` says otherwise, or none), because a relay token lives for months and the relay cannot know that a phone was removed.
  The laptop asks with its own one minute token (`device:laptop`, which no phone can have). When `TURN_URLS` and `TURN_SECRET` are both set it also gets a TURN entry with a login for about 10 minutes: username `<unix expiry>:<id>`, credential `base64(HMAC-SHA1(TURN_SECRET, username))`, which is what coturn and the home TURN server accept.
  If the request fails, the laptop uses the public STUN server alone.
  The phone gets its list from the laptop, in the feature `ice`: the phone sends `ice.get` (`re`) and the laptop answers `ice.list` (`re`, `iceServers`, at most 4), only while the phone is unlocked. A locked phone gets `locked`, and a laptop without WebRTC `unsupported`.
  With the home TURN server (`turn.json` and `turn-secret` in `~/.config/copy-pasta`) the list is the STUN servers and a login that the laptop makes itself for that phone, with the phone's device id, so a phone the laptop has removed gets none. Without it the list is what the relay gave the laptop.
  A phone without the feature, or one the laptop does not answer, uses `/api/ice` and has STUN only.
  Both ends leave out a server whose address is written out and is on this machine or a private, link-local, shared (100.64.0.0/10), multicast or reserved range. A name is not looked up.
  ICE itself tries a direct pair first and a TURN relay candidate after that.

Setting up:

1. The phone sends `direct.offer` with its SDP, and the laptop answers `direct.answer` with its SDP.
   An SDP is at most 16 KiB.
2. Each end sends `direct.ice` for every candidate it finds, and adds those it receives. A `direct.ice` that comes before the remote description is held until it is set.
3. When its data channel is open, each end sends `direct.ready` with the SHA-256 fingerprint of its own DTLS certificate.
   The receiver compares it with the certificate fingerprint of the connection (on the laptop what libdatachannel reports for the remote certificate, on the phone what `getRemoteCertificates()` gives, and the SDP's fingerprint where the browser cannot say) and ends the attempt on a mismatch.
4. An end starts sending frames over the data channel once its own channel is open and the other end's `direct.ready` matched. Each end switches by itself, at a frame boundary.

A frame over the data channel is cut into pieces of at most 16 KiB, because a data channel message may be limited to 64 KiB and a frame may be 300 KiB.
The first byte of a piece is `1` when more follow and `0` for the last; the pieces of one frame are sent one after the other on an ordered, reliable channel.

Ordering:

- Once an offer has been sent or received, each end puts the frames that arrive over either path in order by counter before it opens them, drops a counter it has already seen, and holds at most 256 frames or 8 MiB for a missing one.
  Before that, frames go straight to the channel as always, so a phone or laptop without the feature behaves as before.
- Frames that went over the data channel are kept (the newest 4 MiB). The other end can ask for them again.
- When the data channel closes or fails, when the phone locks, when a piece is bad, or when a frame is missing for 3 seconds, an end switches its own sending to the relay and sends `direct.back` with `next`, the counter it expects next.
  The one that gets `direct.back` sends again over the relay every kept frame from `next` on, switches to the relay too (answering with its own `direct.back` if it had not), and carries on.
  A `direct.back` is handled even when the phone is locked, but an end acts on only one for each direct attempt, sends each kept frame again once (the kept frames are dropped after that, and when the phone locks), so a phone cannot make the laptop send the same frames again and again.
- If a frame is still missing after 12 seconds, or the kept frames no longer reach back to `next`, the end closes the session, and the phone reconnects as it does after any lost connection. A file transfer then resumes and terminals are still in tmux.

File transfer and terminal output use the same frames, so they follow all of this without knowing which path they are on.
The phone tries again 30 seconds after a failure, up to 3 times for each connection, and not at all for a laptop that did not list `direct`.

The phone shows the path in its top bar: `Direct`, `TURN` (the connection goes through a TURN server) or `Relay`.
The rest of the app reads `isFastPath()` from `apps/web/src/net/path.ts`, which is true on the first two, to pick a frame rate.

## Devices and activity

Four features, one for each thing a phone may ask for: `devices`, `devices.manage`, `term.owner` and `activity`.
A phone sends their requests only when the name is in `features.info`, and an agent answers a request for a name it did not list with the error `unsupported`.
The existing `state` and `term.*` messages are not changed: who opened a terminal travels in `term.owners`, which the phone asks for.
All of them need an unlocked phone, and the answers are dropped if the phone locks first.
The three reads (`dev.get`, `term.who`, `activity.get`) do not extend the unlock; `dev.disconnect` and `dev.remove` do.

`dev.list` has `self`, the id of the phone that asked, and for each paired device `{ id, name, online, unlocked, seen, owner }`.
`seen` is the time in milliseconds the device was last connected or disconnected, or `null`; for a device that is online it is the time of the answer.
There is exactly one owner, as `owner: true`.
A phone knows it is the owner when its own entry says so, and then shows Disconnect and Remove.

`dev.disconnect` ends the live session of the device at once and locks it, so it must unlock again.
`dev.remove` does what `copypasta revoke` does.
Both answer `ok`.
The laptop refuses them with the error `forbidden` unless the asking device is the owner, and also when the target is the asking device itself.
An unknown id gets the error `unknown`.
A phone that is not the owner is refused even for an id that does not exist, so it learns nothing from the answer.

`term.owners` lists `{ id, by }` for every terminal: `by` is the name of the device that opened it, or `null` when the laptop has no record, when that device was removed since, or when the terminal is older than the feature.

`activity.list` has `entries`, newest first, at most 200, each `{ at, id, name, action, detail }`.
`at` is in milliseconds, `id` and `name` are those of the device, `action` is a name such as `file.received` and `detail` is a short text (up to 100 characters) or empty.
`action` is any name of 1 to 32 characters of `a-z`, `0-9`, `.` and `-`, and the phone shows a name it does not know as it is, so a newer laptop never ends the session of an older phone.
The names today: `paired`, `unlocked`, `locked`, `connected`, `disconnected`, `terminal.opened` (detail: the shell), `terminal.closed`, `file.sent` and `file.received` (detail: the size), `clip.read`, `clip.written`, `clip.history`, `link.opened` (detail: the host), `power` (detail: the action), `screen.viewed` (detail: empty for a picture, `live 42 s` for a live view, which is one entry written when it ends), `click.sent` (detail: `click`, `right`, `double`, `move`, `drag` or `scroll`), `keys.sent`, `text.typed` (detail: the number of characters, also for a saved command typed into a terminal), `laptop.unlocked` (nothing about the PIN), `notification` (detail: `on` or `off`, when a phone changes its setting), `approval` (detail: `approved` or `denied`, then the terminal name), `path.opened` (detail: the place name for `open.place`, otherwise empty), `dropped` and `removed` (detail: who did it).
`activity.get` with `device` lists only that device.
A status read is never logged, and nothing the log holds is content: no text, file name, link beyond its host, or screen data.

## Notifications and approvals

Three features, `notify`, `approve` and `approve.verify`, listed in `features.info` only by a laptop that has a push key.
A phone sends their requests only when the name is listed, and a laptop answers a request for a name it did not list with the error `unsupported`.
Everything here needs an unlocked phone: before that the laptop answers `locked`.
`push.get` and `ask.get` do not extend the unlock; the others do.

Phone to agent:

| `t`           | Fields                                                                                 |
| ------------- | -------------------------------------------------------------------------------------- |
| `push.get`    | `re`                                                                                   |
| `push.set`    | `re`, `sub` (`endpoint`, `p256dh`, `auth` of the browser's push subscription), `modes` |
| `push.modes`  | `re`, `modes`                                                                          |
| `push.off`    | `re`                                                                                   |
| `ask.get`     | `re`                                                                                   |
| `ask.answer`  | `re`, `id` (a question id), `allow`                                                    |
| `ask.begin`   | `re`, `id`                                                                             |
| `ask.approve` | `re`, `id`, `assertion` (a WebAuthn assertion, as in `unlock`)                         |

Agent to phone:

| `t`             | Fields                                                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| `push.info`     | `re`, `key` (the laptop's VAPID public key, 65 bytes), `on` (this device has a subscription), `modes` |
| `ask.list`      | `re`, `asks` (up to 8)                                                                                |
| `ask.challenge` | `re`, `id`, `nonce` (32 random bytes, base64url)                                                      |
| `ask.new`       | `ask`                                                                                                 |
| `ask.gone`      | `id`                                                                                                  |

`modes` is `{ needs, done, command }`, each `loud`, `quiet` or `off`.
`sub.endpoint` is an `https` address of at most 2048 characters without a user name or password; the laptop refuses a name without a dot, `.local`, `.internal` and similar names, and private, loopback and link-local addresses, with the error `bad_endpoint`. A build run with `COPYPASTA_TEST_PUSH=1` also accepts `http` on `localhost` and `127.0.0.1`, for tests.
`push.set` replaces the subscription and the choices of the asking device and answers `ok`.
`push.modes` changes only the choices and answers the error `not_on` when the device has no subscription.
`push.off` removes the subscription and answers `ok`.
The laptop also drops a subscription when the device is removed, and when the push service answers 404 or 410.

An `ask` is `{ id, tool, term, label, at, detail }`: `tool` is the tool name (at most 64 characters), `term` the terminal id or `null`, `label` its name on the phone such as `zsh 2` or `null`, and `detail` the text of the request, at most 2000 characters, such as the command.
`ask.get` answers `ask.list` and starts the laptop's `ask.new` (a question came) and `ask.gone` (it was answered, cancelled or timed out) for that session.
The phone sends `ask.get` again after every unlock, because a lock ends it.
`ask.list` and `ask.new` carry laptop content, are in the GUARDED set and are dropped if the phone locks first; `ask.gone` carries only an id.
`ask.answer` with `allow: false` (Deny) answers `ok` to the first answer, which also ends the waiting `copypasta ask`, and the error `gone` to any later one.
`ask.answer` with `allow: true` is refused with the error `passkey_required`.

An Approve is `ask.begin`, then `ask.approve`, and needs a fresh passkey check every time, also in an unlocked session.
`ask.begin` answers `ask.challenge` with a random nonce for that question (the error `gone` if the question is not waiting).
The phone asks its passkey, with user verification required, to sign the challenge `SHA-256(len("copypasta approve v1") || "copypasta approve v1" || len(id) || id || len(nonce) || nonce)`, where `id` and `nonce` are the decoded bytes, and sends it as `ask.approve`.
The laptop checks it as it checks an unlock: the credential of that device, the origin and relying party, user presence and verification, and a counter that moves on, which it stores.
The nonce is single use and valid for 60 seconds; a missing, used or old nonce gives the error `challenge`, and a signature that does not pass gives `passkey_failed`.
Any attempt uses the nonce up, and a failed check counts toward the five failures that end the session, as in unlock.
A good `ask.approve` answers `ok` as `ask.answer` does.
The nonces end with the session.
`ask.begin` and `ask.approve` need an unlocked phone and extend the unlock like the other requests.
Any unlocked paired phone may answer, with its own passkey.

The laptop lists `approve.verify` next to `approve` when it takes this.
A phone that sees `approve` without `approve.verify` (an older laptop) approves with `ask.answer`, as before.
An older phone sends `ask.answer` with `allow: true` to a newer laptop and gets `passkey_required`, so it can Deny but not Approve until it is updated; the web app updates on each load.

The push itself is a Web Push message (RFC 8030, encrypted as RFC 8291 `aes128gcm`, signed as RFC 8292 VAPID), whose decrypted body is the JSON `{ k, host, laptop, term, label, tool?, ask?, quiet }`.
`laptop` is the laptop's tag, the first 8 hex digits of the SHA-256 of its public key, which the phone has stored for it; it holds nothing secret and tells a phone with several laptops which one sent the push.
A phone that does not know `laptop` ignores it, because it reads only the fields it knows.
`k` is `needs`, `done` or `command`, `host` the laptop name, `term` and `label` the terminal or `null`, `tool` the tool name and `ask` the question id (only for a question), and `quiet` whether the phone chose a silent one.
The service worker builds the fixed title from `k` and `host`.
It reads nothing else into a notification, and shows a plain message for a body it cannot read.
Tapping the notification, or Approve or Deny on it, opens `/?term=<id>`, `/?ask=<id>` or `/?ask=<id>&answer=allow|deny`, or tells a running app the same through `postMessage`.
The address starts with `laptop=<tag>` when the push had one, as in `/?laptop=<tag>&term=<id>`.
The app opens the laptop with that tag before it unlocks or shows anything, and stays on the current laptop when no paired laptop has the tag.
Approve and Deny only open the app and focus that button in the dialog on the request; nothing is sent, and no passkey prompt starts, until the owner taps there: Deny is `ask.answer`, and Approve starts the passkey check above, once the app is unlocked and shows the request.

### Approval rules and the Approvals page

The features `approve.rules`, `approve.sessions`, `approve.history`, `approve.session` and `approve.where` are listed with `approve`, only by a laptop that has a push key.
An older phone never sends these messages and an older laptop never lists them, so the page then shows only the waiting questions.
All of these messages are for an unlocked phone; the lists the laptop sends are guarded like `ask.list` and dropped if the phone locks first.

| Phone to laptop                   | Answer                                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `rules.get {re}`                  | `rules.list {re?, defaults: string[], sessions: [{id, tool, terminal, label, at}]}`                         |
| `claude.get {re}`                 | `claude.list {re?, sessions: [{terminal, label, state, since}]}`, `state` is `working`, `waiting` or `done` |
| `answers.get {re}`                | `answers.list {re?, items: [{at, tool, label, allow, by}]}`, the last 50 answers, never a command or a path |
| `ask.where {re}`                  | `ask.wheres {re?, items: [{id, cwd}]}`, the working folder of each waiting question                         |
| `rule.begin {re, rule}`           | `rule.challenge {re, nonce}`, or an error `bad_rule`                                                        |
| `rule.add {re, rule, assertion}`  | `ok`                                                                                                        |
| `rule.remove {re, rule}`          | `ok`, needs only the unlocked session                                                                       |
| `rule.revoke {re, id}`            | `ok`, ends a session rule                                                                                   |
| `ask.session {re, id, assertion}` | `ok`, answers the question with allow and adds a session rule                                               |

After the first `.get` of a list, the laptop sends the same list again, without `re`, whenever it changes, until the phone locks or asks again.
`rule.add` takes a passkey assertion over `sha256(lengthPrefixed("cp-rule-add", rule, nonce))`, with the nonce from `rule.challenge` (single use, 60 seconds), so a check made for one rule text cannot add another.
`ask.session` follows `ask.begin` and `ask.challenge`; the assertion is over `sha256(lengthPrefixed("cp-ask-session", askId, nonce))`, a different label from `ask.approve`, so an Approve assertion cannot start a session rule.
A change of a rule is `rule.add` of the new text and then `rule.remove` of the old one.
A rule is a tool name, alone or with `: ` and a prefix, such as `Read`, `Bash: git status` or `Edit: ~/code/app`.
Only `Bash` and the file tools (`Read`, `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Grep`, `Glob`) take a prefix.
A Bash rule matches a command that equals the prefix or continues it after a space, and never a command with `;`, `&`, `|`, a backtick, `<`, `>`, `(`, `)` or a line break.
A path prefix starts with `/` or `~/`, holds no `..`, and is compared with the real path of the file (links followed), at a folder boundary.
The control request of `copypasta ask` has new optional fields `cwd`, `session`, `command` and `path`; they stay on the laptop.

## Saved commands

The phone keeps its saved commands itself and types them with ordinary `term.input`.
A laptop that lists `term.typed` is also sent `term.typed` with the number of characters, right after a saved command was typed, so that the activity log can show `text.typed` with that number.
It carries no text and gets no answer.
A phone never sends it unless the name is listed, and an older laptop never sees it.

## Files

Chunks are 256 KiB.
The receiver answers an offer with `file.ack` at offset 0, or at the bytes it already holds when the same id, size and hash are offered again.
The sender keeps at most 4 unacknowledged chunks in flight.
The receiver acknowledges each chunk it has stored.
After the last chunk it checks the SHA-256 and sends `file.done`, or `file.cancel` with reason `hash`.

`FileSender` takes a `read(offset, length)` function and `FileReceiver` takes a sink with `write(offset, data)` and `hash()`, so each end brings its own storage.
Both expose `handle(message)`, return the messages to send, and report progress as bytes acknowledged.

## Screen, input and open path

Only a laptop on Windows lists `screen`, `input` and `open.path`.
On Linux and macOS they are missing, so the phone hides them, and an agent that is asked anyway answers `error` with code `unsupported`.
All of them need an unlocked phone: a locked phone gets `error` with code `locked`.

### Screen

`screen.get` is a read, so it does not extend the unlock.
The picture is the whole virtual desktop, scaled to at most 1600 pixels wide, as a JPEG of at most 700,000 bytes.
It is sent as `screen.part` messages with `index` 0, 1, 2 and so on, each holding up to 160 KiB, so a message stays under 300 KiB.
`shot` is the `re` of the request.
A part has no `re` on purpose: the phone's request is answered by the first message that has its `re`, and that must come last.
`screen.image` follows the last part. `parts` and `bytes` let the phone check that it has everything, and the phone discards the picture if it does not.
`width` and `height` are the size of the picture in pixels.
`left`, `top`, `desktopWidth` and `desktopHeight` are the real bounds of the virtual desktop in pixels; `left` and `top` are negative when a monitor sits to the left of or above the main one.
Both messages are dropped when the phone locks before they are sent, so a phone that locks mid-picture gets no `screen.image` and shows nothing.
The picture is held in memory only and never logged.

Errors for `screen.get` are `desktop_locked` (the screen is locked or a Windows security prompt is showing), `no_desktop` (no interactive desktop) and `failed`.
The `message` is in plain words and is shown to the person.

### Input

`x`, `y`, `toX` and `toY` are pixels of the picture of the last `screen.image` that the agent sent to this phone: 0 to 1599 across and 0 to 8191 down by the schema, and inside the picture for the agent.
A pointer request before any picture, or after the phone locked, gets `error` with code `no_screen`; a point outside the picture gets `out_of_range`.
`input.text` and `input.keys` need no picture.
The agent maps a pixel to the whole virtual desktop, so `left` and `top` need no further handling by the phone.
`input.click` is a click with the keys in `mods` held, such as Shift+click.
Only a laptop that lists `input.mods` is sent it, and only the Windows desktop lists it.
`input.scroll` moves the wheel by `steps` notches at the point. A positive number scrolls up.
`input.text` types the text as it is, one UTF-16 unit at a time; a newline presses Enter, a tab presses Tab and a carriage return is skipped.
`key` is one of `enter`, `esc`, `tab`, `space`, `backspace`, `delete`, `up`, `down`, `left`, `right`, `home`, `end`, `pageup`, `pagedown`, `win`, `f1` to `f12`, `a` to `z` and `0` to `9`.
`mods` lists the keys to hold while it is pressed, from `ctrl`, `alt`, `shift` and `win`, without repeats.
Each request is answered by `ok`, or by `error` with one of the codes above, `input_blocked` (Windows refused the input, as on the lock screen, a User Account Control prompt or Ctrl+Alt+Del), `desktop_locked`, `no_desktop` or `failed`.
Each request counts as use of the phone, and extends the unlock.
After `ok` the phone takes a new picture, after about 400 ms.

### Open a path

`path` is a drive path (`C:\Users\me`, `D:/data`) or an absolute Linux path (`/home/me`), without control characters. Network paths that start with two slashes are refused by the schema.
`open.place` names a folder the phone cannot know the path of: the Windows Documents, Downloads or Desktop folder, or the home folder of the Linux user.
The agent checks that the path exists (`error` with code `not_found` if not), converts it with `wslpath`, and opens a folder in File Explorer or a file in its default program, as one argument and never through a shell.
The answer is `ok` or `error` with code `failed`. Both requests count as use of the phone.
The log says only that a path was opened.

## Monitors and live view

Two features that only a laptop on Windows lists, and only after the phone has learned them through `features.info`: `screen.monitors` and `screen.live`.
A phone that does not know the names never sends their messages, and an older laptop never lists them, so `screen.get`, `screen.part` and `screen.image` work as before and show the whole desktop.
A request for a feature the laptop did not list gets `error` with code `unsupported`.
All of it needs an unlocked phone, and none of it extends the unlock.

### Monitors

`mon.get` has `re` and is answered by `mon.list`: `monitors`, 1 to 16 entries of `{ id, left, top, width, height, primary, dpi }`.
`id` counts from 1, the main monitor first and then the others from left to right, and the entries are in that order.
`left` and `top` are in pixels of the virtual desktop and are negative for a monitor left of or above the main one.
`dpi` is the effective DPI of that monitor, 96 at 100 percent scaling.
The list can change at any moment, so the phone asks again whenever the Screen tab opens.
The phone shows the buttons `1`, `2` and so on and `All` only when there is more than one monitor.

`mon.shot` has `re` and `monitor`, a number from 1 to 16 or `null` for the whole desktop.
It is answered like `screen.get`, with `screen.part` messages and then `screen.image`, or with `error`: `no_monitor` when that number is not there, and the errors of `screen.get`.
The picture shows that monitor only, scaled to at most 1600 pixels wide, as before.
`left`, `top`, `desktopWidth` and `desktopHeight` of `screen.image` still describe the virtual desktop, not the monitor.
Pointer requests (`input.mouse`, `input.drag`, `input.scroll`) use pixels of the picture of the last `screen.image`, as before, and the laptop places them on that monitor.
The laptop keeps which part of the desktop the picture shows for that and never sends it.

### Live view

`live.start` has `re` and `monitor` as for `mon.shot`, and is answered by `ok`.
The laptop then sends `live.part` messages (`frame`, `index`, `data`, as `screen.part`) and a `live.image` (`frame`, `parts`, `bytes`, `width`, `height`) for each frame.
`frame` counts up from 1 for the live view, and carries on when the phone sends `live.start` again for another monitor.
A frame is sent only when the screen changed since the last frame, so a quiet screen costs nothing on the link.
A phone that sends `live.start` while a live view runs moves it to the new monitor; it is still one live view.

The phone sends `live.ack` with the `frame` after it has drawn the frame, or has dropped it because it did not arrive whole.
It has no `re` and no answer.
The laptop keeps at most 2 unacknowledged frames over a fast link and 1 over the relay, and looks at the screen at most every 100 ms and every 400 ms.
When acknowledgements come late (over 1.2 seconds), the next frames are encoded at a lower quality and a smaller width, in four steps from 70 at 1600 pixels to 40 at 640 pixels, and they step back up after five acknowledgements within 0.4 seconds.
The size of a frame can change, so a pointer request is placed on the picture of the last frame that was acknowledged, not the last one sent.
Until the first acknowledgement it is placed on the picture of the last `screen.image`, if any.

`live.stop` has `re` and is answered by `ok`; it is safe when nothing runs.
The laptop also ends the live view, without a message, when the phone locks, disconnects or its unlock runs out.
It ends it with `live.end` (`reason`, a short word) when it cannot go on: `desktop_locked`, `no_desktop`, `no_monitor`, `idle` (no acknowledgement for 2 minutes), `unsupported` or `failed`.
A phone treats a reason it does not know like `failed`.
The phone asks for the live view only while the Screen tab and the page are on screen, and sends `live.stop` when either leaves.

`live.part` and `live.image` carry laptop content, so they are in the set of messages that go only to an unlocked phone and are dropped if it locks first, and nothing in them is logged.
The log gets one `screen.viewed` entry for a live view when it ends, with `live` and the duration in seconds, and none for a frame.

## Windows helper

The optional Windows helper (see `docs/design.md`) adds one feature and changes what two others can reach.
Nothing on the wire changes for `screen` and `input`: the same messages, the same limits, the same errors.
With the helper they also work on the lock screen, on a User Account Control prompt and on elevated windows, so `desktop_locked` and `input_blocked` stop appearing.
Without it, or when its service is not running, the agent uses PowerShell as before and answers the same plain errors.

The feature `unlock` is listed only while the helper answers and a PIN is stored.
The agent looks again when it answers `features.get`, so the phone sees a helper installed or a PIN stored since the last connection.
A phone sends `desk.unlock` only when `unlock` is listed.
It is a user action: it extends the unlock, and the request has only `t` and `re`, so no PIN ever passes through the phone, the relay or WSL.
The agent answers `ok` once the Default desktop was back within a few seconds of typing the PIN, or `error` with one of these codes:

| Code            | Meaning                                                                         |
| --------------- | ------------------------------------------------------------------------------- |
| `forbidden`     | the device is not the owner device                                              |
| `unlock_failed` | the PIN was typed but the desktop did not come back                             |
| `uac_prompt`    | a User Account Control prompt is showing, not the lock screen, so nothing typed |
| `no_pin`        | no PIN is stored                                                                |
| `no_desktop`    | there is no lock screen to unlock                                               |
| `no_helper`     | the helper stopped answering                                                    |
| `unsupported`   | `unlock` is not listed, or the laptop is not Windows                            |
| `failed`        | anything else                                                                   |

On a desktop that is already unlocked the answer is `ok` and nothing is typed.
The agent logs only that an unlock was asked for, never the PIN or any part of it.

The feature `unlock.state` is listed together with `unlock`, and only when the helper's `status` reply carries `locked`, so a helper installed before this field exists never lists it.
A phone sends `desk.get` (`re` only) when `unlock.state` is listed, and the agent answers `desk.state` with `re` and `locked`, a boolean, or `error` with code `failed` when the helper cannot say or `unsupported` when the feature is not listed.
`desk.get` is a read that the phone repeats by itself (about every 3 seconds while the Screen tab is shown), so it does not extend the unlock, and `desk.state` is sent only to an unlocked phone.
The agent asks the helper at most once every 2 seconds and shares one question between phones.
The phone shows "Unlock laptop" while the laptop is locked or not known, and hides it once `desk.state` says `locked: false`.
No existing message gained a field, so an older phone or laptop never sees the new ones.

The agent talks to the helper through the client mode of the helper's exe, which it runs from WSL: `copypasta-helper.exe client` with one JSON request on standard input and one JSON reply on standard output.
The exe sends the request over the named pipe `\\.\pipe\copypasta-helper`, which only SYSTEM and the user who installed the helper may open.
Requests are `{"op":"status"}`, `{"op":"capture"}`, `{"op":"unlock"}` and `{"op":"input","ops":[...]}`, where `ops` are the triples the agent already plans for the PowerShell input script (kind and two numbers).
The service accepts nothing else: unknown operations and fields, numbers out of range, key codes outside the fixed list, more than 30,000 numbers, waits over 1 s each or 5 s together, and requests over 400,000 bytes are refused with `{"ok":false,"code":"bad_request"}`.
A reply is `{"ok":true,...}` or `{"ok":false,"code":"..."}`.
The code `unavailable` is made by the client when it cannot reach the service, and `no_session` by the service when nobody is signed in at the console; the agent treats both as "no helper" and falls back to PowerShell.
`status` answers `pin` and `locked` (a helper from before `locked` was added leaves it out, and the agent accepts that), `capture` answers the geometry of the picture and the JPEG in base64, and `unlock` answers `unlocked`.
