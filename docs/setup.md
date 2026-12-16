# Set up your own copy

This first release supports Windows 11 with WSL2 only, with systemd turned on in WSL.
Linux and Mac are not supported yet.

Each person runs their own copy: your own Vercel project, your own Redis store and your own laptop.
Nothing is shared with anyone else.

## What you need

- A Windows 11 laptop with WSL2 and an Ubuntu distro with systemd on.
  Check with `wsl --version` in PowerShell, and in WSL that `/etc/wsl.conf` holds `[boot]` and `systemd=true`.
  After you change that file, run `wsl --shutdown` in PowerShell and open WSL again.
- Inside WSL: Node 24, pnpm, tmux, zsh, git, and the build tools that `node-pty` compiles with (`sudo apt install build-essential python3 tmux zsh git`).
- The Vercel CLI (`npm install -g vercel`) and a Vercel account.
- An Upstash Redis store, which you create through the Vercel Marketplace below.
- A phone with a current browser.
  The app also runs in a browser tab, but on iPhone pair from the home screen app: Safari and the installed app do not share storage.

## 1. Clone and install

```sh
git clone https://github.com/The-Thought-Magician/copy-pasta.git
cd copy-pasta
pnpm install --frozen-lockfile
mkdir -p ~/.local/bin
ln -s "$PWD/apps/agent/src/main.ts" ~/.local/bin/copypasta
copypasta help
```

`copypasta help` must print the usage text.
If the shell does not find `copypasta`, add `~/.local/bin` to your `PATH` and open a new shell.

## 2. Link a Vercel project

```sh
vercel login
vercel link
```

Answer the questions to create a new project.
This writes `.vercel/project.json` in the repository folder.

## 3. Create the Redis store

The terms of the Upstash integration must be accepted in the browser first: open the Vercel dashboard, Marketplace, Upstash, and accept them.
Then run:

```sh
vercel integration add upstash/upstash-kv --plan free --name copy-pasta-redis \
  -m primaryRegion=bom1 -m eviction=false -m prodPack=false -m autoUpgrade=false \
  -e production --no-claim --no-env-pull
```

`primaryRegion` is your choice.
Pick the Upstash region closest to you, and remember it for step 7.
The command adds `REDIS_URL` to the production environment of your project.

## 4. Choose the web address

The passkeys on your phone are tied to the address.
If you change the address later, you must pair the phone again.

- Free address: `https://<project name>.vercel.app`, using the project name from step 2.
  Check the exact address in the project's Domains tab in the Vercel dashboard.
- Custom domain: for example `https://paste.example.com`.
  Add it with `vercel domains add paste.example.com`, then create the DNS record that Vercel prints at your DNS provider.
  Check it with `vercel domains verify paste.example.com`.
  The certificate can take a few minutes after the DNS record exists.
  If the address still shows a certificate error after that, request it with `vercel certs issue paste.example.com`.

Use one of the addresses above, not the longer ones Vercel makes for each deployment: those can ask for a Vercel login.
If your address also shows a Vercel sign-in page, turn that protection off with `vercel project protection disable --sso`.

Write the address as an origin: `https://`, the host, and nothing after it.

## 5. Write the laptop config

```sh
umask 077
vercel env pull .vercel/production.env --environment production
grep '^REDIS_URL=' .vercel/production.env | cut -d= -f2- | tr -d '"' > .vercel/redis-url
{ echo https://paste.example.com; cat .vercel/redis-url; } | copypasta init
rm .vercel/production.env .vercel/redis-url
umask 022
```

`umask 077` keeps the two temporary files readable by you alone.

Use your own address from step 4 in place of `https://paste.example.com`.
`copypasta init` also asks for both values if you run it without input: the Redis URL is not shown as you type.
It writes `~/.config/copy-pasta/config.json` with a new random relay secret, and refuses to overwrite an existing file.
It never prints the secret or the Redis URL.

## 6. Set the other production variables

```sh
copypasta relay-secret | vercel env add RELAY_SECRET production --sensitive
vercel env add APP_ORIGIN production
```

`copypasta relay-secret` prints only the secret, and only when its output is piped, never to a terminal.
`vercel env add APP_ORIGIN production` asks for the value: type the address from step 4.

If you used the wrong address, fix it with `vercel env update APP_ORIGIN production` and deploy again.

## 7. Build and deploy

```sh
export RELAY_REGION=bom1
export RELAY_MAX_DURATION=800
node apps/web/scripts/build.mjs
mkdir -p apps/web/.vercel
cp .vercel/project.json apps/web/.vercel/project.json
vercel deploy --prebuilt --prod --cwd apps/web
```

- `RELAY_REGION` is the region of the relay function and defaults to `bom1` (Mumbai).
  Set it to the Vercel region closest to the Redis region you chose in step 3, so each message makes a short trip.
- `RELAY_MAX_DURATION` is how many seconds a phone connection may last before it reconnects.
  It defaults to 800, which needs the Pro plan.
  On the free Hobby plan set it to `300`.

Open the address on the phone.
It should show the app's install page.

## 8. Run the agent on the laptop

In WSL, from the repository folder:

```sh
mkdir -p ~/.config/systemd/user
sed -e "s|@NODE@|$(command -v node)|" -e "s|@REPO@|$PWD|" \
  apps/agent/install/copypasta.service > ~/.config/systemd/user/copypasta.service
systemctl --user daemon-reload
sudo loginctl enable-linger "$USER"
systemctl --user enable --now copypasta
systemctl --user status copypasta
```

`enable-linger` keeps your user services running when no terminal is open.
The agent refuses to start if a file in `~/.config/copy-pasta` can be read by group or others.
Logs go to the journal: `journalctl --user -u copypasta`.

## 9. Keep WSL open after sign-in

WSL stops when nothing uses it.
This registers a Windows scheduled task that starts at sign-in and keeps the distro open without a visible window.
Run it once from WSL:

```sh
powershell.exe -NoProfile -ExecutionPolicy Bypass \
  -File "$(wslpath -w apps/agent/install/keep-wsl-open.ps1)" -Distro "$WSL_DISTRO_NAME"
```

It starts at your next sign-in.
To start it now, in PowerShell: `Start-ScheduledTask -TaskName 'copy-pasta keep WSL open'`.

## 10. Pair the phone

1. Open the address on the phone and add it to the home screen, then open it from there.
2. Run `copypasta pair` in WSL. It shows a QR code.
3. Scan the code from inside the app.
4. Check that the phone and the laptop show the same 6-digit code, then answer `y` on the laptop.
5. Unlock on the phone with its passkey.

## 11. Check that it works

- `copypasta status` lists the phone and its unlock state.
- On the phone, the Clipboard tab sends text, and `copypasta send-text` on the laptop sends text back.
- Open a terminal tab on the phone and run `echo hi`.

## Update

```sh
git pull
pnpm install --frozen-lockfile
systemctl --user restart copypasta
node apps/web/scripts/build.mjs
vercel deploy --prebuilt --prod --cwd apps/web
```

Use the same `RELAY_REGION` and `RELAY_MAX_DURATION` as before.

## Remove everything

On the laptop, in WSL:

```sh
systemctl --user disable --now copypasta
rm ~/.config/systemd/user/copypasta.service ~/.local/bin/copypasta
rm -r ~/.config/copy-pasta
tmux -L copypasta kill-server
```

In PowerShell on Windows:

```powershell
Unregister-ScheduledTask -TaskName 'copy-pasta keep WSL open' -Confirm:$false
```

On Vercel:

```sh
vercel domains remove paste.example.com
vercel integration resource remove copy-pasta-redis
vercel project remove <project name>
```

Skip the first command if you used the free address.

## Troubleshooting

| What you see                                   | What to check                                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| The phone shows a Vercel sign-in page          | Use the address from step 4, or run `vercel project protection disable --sso`.                          |
| Certificate error on a custom domain           | Wait a few minutes after the DNS record, then run `vercel certs issue <domain>`.                        |
| `copypasta pair` says the agent is not running | `systemctl --user status copypasta` and `journalctl --user -u copypasta`.                               |
| The agent stops with "readable by group"       | `chmod 700 ~/.config/copy-pasta && chmod 600 ~/.config/copy-pasta/*`.                                   |
| The phone cannot reach the laptop              | `REDIS_URL`, `RELAY_SECRET` and `APP_ORIGIN` on Vercel must match the laptop config, then deploy again. |
| The phone says the pairing code is not valid   | The code lasts 5 minutes and works once: run `copypasta pair` again.                                    |
| It worked, then stopped after you signed out   | Check step 9 and that linger is on: `loginctl show-user "$USER" -p Linger`.                             |
| The app asks you to pair again                 | The address changed, so the passkey no longer fits. Pair again.                                         |
| `pnpm install` fails on `node-pty`             | Install `build-essential` and `python3`, then run it again.                                             |

## What it may cost

You pay Vercel and Upstash directly.
The relay function runs only while a phone is connected, and it bills the time it runs.
The Vercel Hobby plan and the Upstash free plan are free within their limits, and both have monthly usage caps.
Read their current pricing pages before you rely on that.
A custom domain costs what your registrar charges.
