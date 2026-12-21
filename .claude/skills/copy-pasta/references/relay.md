# Relay, network and security

## Vercel

- Every connection crashed after Vercel CLI 69, which builds each file under `api/` as its own function and replaced the bundled relay.
  Keep entry files in `apps/web/entry/`, never `api/`.
  Check with a local build: there must be exactly two functions, `ws` and `ice`.
- After a rollback, Vercel stops moving the address to new deploys.
  A deploy can say Ready while the address serves the old one; promote it by hand and check the live address.
- A vercel.json region is ignored by a prebuilt deploy: set `RELAY_REGION` at build time, close to Redis.
- `RELAY_MAX_DURATION` is 800 on Pro and must be 300 on Hobby.
- Changing an environment variable needs a new deploy.
- The addresses Vercel makes for each deployment ask for a Vercel login; use the project address or your domain.
- The first deploy of a new project is production, even when you asked for a preview.
- WebSockets work in a Vercel function.
- The content security policy needs only `connect-src 'self'`, which covers the app's own WebSocket; `csp.test.ts` refuses any host.

## Domain

- Choose the address before pairing.
  Passkeys belong to one exact address, and changing it means pairing every phone again.
- Order: `vercel domains add`, create the DNS record it prints, `vercel domains verify`, and `vercel certs issue` if the certificate is late.
- Certificate errors can come and go for a few minutes while it spreads.
- Before changing DNS by hand or through an API, save the existing records and compare after.
  Namecheap's `setHosts` replaces every record: read them all, send them all back, and keep the email setting.

## Redis

- The laptop subscribes to Redis itself, so the Vercel function runs only while a phone is connected.
- Accept the Upstash terms in the browser before the CLI can create a store.
- ioredis can be ready before your code listens for `ready`.
  The agent never subscribed until it also checked the current status.
- `socketTimeout` counts only while a command is waiting, so a quiet dead link looks alive.
  Ping the subscriber.
- A timer that fires far too late means the laptop slept: replace both connections at once.
- Refuse `redis://` except on the same machine.
- The free plan has a monthly command limit.
  Give another app its own store, or at least its own key prefix, and remember that both count.

## Pairing and encryption

- The pairing secret stays after the `#` of the link, which browsers do not send, and is removed from the address bar.
- A key used with a fixed nonce must be new for every attempt.
  Retrying a pairing reused both, so the phone now adds a random salt.
- Check again after every wait: a phone revoked during its passkey check could still open the unlock.
- Limit connections for each device as well as in total, or one device can fill every slot.
- Relay tokens last 90 days and the relay does not know about removed phones.
  Never let a phone's token alone buy anything valuable; the laptop, which knows, hands out TURN logins.
- "Only the owner phone may remove others" is a convenience, not a security boundary: any paired phone has a shell.
- Whoever controls the Vercel account or the domain can change the app that phones load.
  Use two-factor sign-in on both.
- Pairing an AI assistant gives its service full control of the laptop.
  Say so before pairing, and answer `n` to any device name you do not know.

## Direct link

- The relay always works; WebRTC is only faster.
  Mobile networks often block it, and then the app stays on Relay, which is normal.
- WSL in its default network mode sits behind another NAT, so even the same Wi-Fi may use the relay.
- Frames can arrive on both paths, so they are ordered by counter and a few MiB are kept for resending.
- Candidates arrive before the server list is ready: keep them and replay them.
- Act on one resend request per attempt, or a locked phone can make the laptop send the same data again and again.
- If the native WebRTC module does not load, the laptop leaves out the `direct` feature and all else works.

## TURN at home

Built, installed and then removed, because the ports on the home router could not be opened.
Check these before spending time on it:

1. You can sign in to the router as administrator.
   The login on the sticker may not be that account, and routers lock out after a few tries.
2. The home address is public.
   Behind carrier NAT, port forwarding cannot work.
3. The router does not use port 443 itself.
4. The router lets a device inside reach the public address.
   Without that, the laptop cannot use its own server.

- Keep the port range out of the Windows dynamic range (49152 and up); the default is 40000 to 40039.
- Relay only to public addresses, and to the server's own address only on ports it has open.
- Move the DNS name only when the laptop is on its home network, or a café's address replaces it.
