# Phone app

## Install and update

- Chrome offers Install only with a manifest and icons that load without signing in.
- On iPhone, pair inside the installed app: Safari and the installed app do not share storage.
- Scan the pairing code from inside the app, not with the phone's camera.
- The service worker caches the app shell and never `/api`.
- After a deploy, the phone shows the old version until the app is closed and opened again.
- Android reads the share menu entry when the app is installed; if it is missing after an update, remove the app and add it again.

## Layout

- One slim top bar, five tabs at the bottom (Clipboard, Files, Terminal, Screen, More), and exactly one scrolling area per tab.
  The first design used 40% of the screen before any content and scrolled inside small boxes.
- The tab bar is the last item in the column, not `position: fixed`, so it moves with the visible viewport and hides while the keyboard is up.
- Use `dvh`, not `vh`.
- Give a new element its own class.
  Reusing `.hint` moved text on two other screens.
- Let bars wrap instead of fixing their height: large system text broke the Screen controls.
- Touch targets are 44 px, and state is never shown by colour alone.
- A form control outline needs 3:1 contrast; `tokens.test.ts` checks the colours.
- Check 390 and 320 px wide, a 568 px high screen, 24 px text, light and dark.
  Deny fell off the 320x568 screen and only the browser test noticed.

## Words

- Connected, Reconnecting…, Offline, Locked, Not paired.
- An empty screen says why it is empty and what to do next.
- Say what happened when an older laptop does less: "This laptop cannot click with a key held, so it was a plain click."

## Touch control of the laptop screen

- Trackpad mode is the default: drag moves a pointer drawn on the picture, tap clicks there.
  Tapping small targets directly under a finger is the other mode, not the default.
- Two-finger tap right-clicks, two fingers scroll, double-tap and hold drags, pinch zooms.
- Every gesture also has a button.
- A tap waits 300 ms so that a second one can make a double click.

## Share menu

- Any website can post a form to `/share`, so the service worker refuses `Sec-Fetch-Site` values `cross-site` and `same-site`.
- A real share should arrive as `none`; this was not checked on a phone.
  If shares vanish on some phone, look there first.
- Nothing is sent without a tap, and an unsent share is deleted after 10 minutes.
- iPhone has no share target for web apps.

## Notifications

- A browser keeps one push subscription for each service worker scope.
  Turning on a second laptop switched off the first, so each laptop registers `/sw.js` under its own scope, `/l/<tag>/`.
- The text says only that something is needed, with tool and terminal, never the command.
- A tap opens the request and does nothing else.
  A passkey needs the app on screen, so nothing can be approved from the lock screen.
- Drop a subscription when the push service answers 404 or 410.
- The push address comes from the phone, so refuse private and local hosts before posting to it.
  A name that later resolves to a private address is not caught.

## Approving Claude Code requests

- Approve always needs a fresh passkey check, even inside the 15-minute unlock; Deny does not.
  Before this, one tap could approve a command nobody had read.
- Bind the passkey challenge to that one request, use it once, and let it expire after 60 seconds.
- Keep the buttons pinned and let the command scroll.
- Give the dialog a Later button: without it, the app is stuck until the hook gives up after 120 seconds.
- Rules apply only in copy-pasta terminals.
  A Bash rule never matches `; & | < > ( )`, a backtick or a line break, so `git status; rm` cannot pass as `git status`.
- The hook's own `timeout` must be longer than `--wait`.
- `copypasta notify` exits 0 even when the agent is down, so a hook does not report a failure after every reply.
- `copypasta hooks print` shows the settings; nothing here edits `~/.claude/settings.json`.
- The laptop can answer `ask.where` with the working folder, but the phone does not show it yet.
