# Changing the app

## Where things are

| Job                               | Files                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Message schemas, feature hints    | `packages/protocol/src/messages.ts`, with one group file per feature (`push.ts`, `approve.ts`, `devices.ts`, `screenlive.ts`, `direct.ts`) |
| Every size limit                  | `packages/protocol/src/limits.ts`                                                                                                          |
| One phone's session on the laptop | `apps/agent/src/session.ts` (`GUARDED`, `PASSIVE`, `route()`, `dispatch()`, `features()`, `announce()`)                                    |
| Sessions, pairing, revoke         | `apps/agent/src/agent.ts`; real wiring in `main.ts`, which tests do not cover                                                              |
| `copypasta` commands              | `apps/agent/src/cli.ts`, `control.ts`                                                                                                      |
| What each system can do           | `apps/agent/src/system.ts`                                                                                                                 |
| Screen and input                  | `apps/agent/src/desktopctl.ts`, `desktop.ts`, `fastdesktop.ts`, `worker.ts`, `worker-source.ts`, `workerexe.ts`, `native.ts`, `live.ts`    |
| SYSTEM helper                     | `apps/agent/helper/CopyPastaHelper.cs`, `apps/agent/src/helper.ts`, `helperctl.ts`                                                         |
| Terminals                         | `apps/agent/src/terminals.ts`, `termctl.ts`, `termtext.ts`, `apps/agent/tmux.conf`                                                         |
| Clipboard, power, links, paths    | `apps/agent/src/clipboard.ts`, `power.ts`, `links.ts`, `paths.ts`; `unix*.ts` for Linux and macOS                                          |
| Notifications, approvals, rules   | `apps/agent/src/pushctl.ts`, `notifier.ts`, `hooks.ts`, `asks.ts`, `approvals.ts`, `rulematch.ts`                                          |
| Direct link and TURN              | `apps/agent/src/direct.ts`, `rtc.ts`, `turnlogin.ts`, `turnctl.ts`, `apps/turn/`                                                           |
| Phone connection                  | `apps/web/src/net/connection.ts`, `direct.ts`, `pairing.ts`, `passkey.ts`                                                                  |
| Tabs and gating                   | `apps/web/src/ui/Session.tsx`, `TabBar.tsx`, `MoreTab.tsx`                                                                                 |
| Relay functions                   | `apps/web/entry/`, `apps/web/src/relay/`                                                                                                   |
| Service worker                    | `apps/web/src/sw/`                                                                                                                         |
| Test fakes                        | `apps/agent/test/rig.ts`, `apps/web/test/fake-agent.ts`, `e2e/b-agent.ts`                                                                  |

## Working with old and new versions

- `sys.info`, `state`, the `shell` of `term.open` and the list of power actions are closed.
  A third shell or a new power action ends the session of every older phone, which is why there is no Admin PowerShell terminal.
- The laptop announces features with an `ok` whose `re` is `cp-features`.
  Older phones drop it because they have no request with that id; newer ones ask `features.get` and hide what is not listed.
- The laptop answers an unlisted request with `unsupported`, but the phone must still hide the button.
- The laptop sends a list unasked only after the phone has asked for it once.
- Free-form names (features, activity actions) are matched by pattern, not by a fixed list, so a newer laptop cannot break an older phone.
- Stored data on the phone moves in one IndexedDB transaction.
  Rolling the web app back past the change that introduced several laptops would lose the pairings.
- Commit `7654634` (`unlock.state`) is a small complete example across protocol, laptop, helper, phone and docs.

## Add a message type

1. Add a `FEATURE_*` name and strict schemas in the protocol group file, with bounds from `limits.ts`.
2. Spread them into `phoneOnly` or `agentOnly` in `messages.ts`; export them from `index.ts` and update `index.test.ts`.
3. Add the `case` in `route()`.
   Nothing catches a forgotten case: typecheck and coverage pass, and the phone's request times out after 15 seconds.
4. Put the logic in a `*ctl.ts` file, list the feature in `features()` or `system.ts`, and refuse it when unlisted.
5. Decide on `GUARDED` and `PASSIVE`.
6. For a visible action, add its name to `ACTIONS` and `LABELS` in `devices.ts` and call `audit()` after it worked.
   Power is the exception: it is recorded before it runs.
7. On the phone, send it only when listed and pass a `canX` prop from `Session.tsx`.
8. Test the old and new combinations, add an e2e step, and update `docs/protocol.md` and `docs/design.md`.

## Add a tab or page

1. Add it to `TABS` in `Session.tsx`, an icon in `TabBar.tsx`, and its own branch where panels are drawn.
2. The filter that hides a gated tab names `'screen'` directly, so a new gated tab must be added to that condition.
3. Prefer a page inside More: five tabs already fill the bar.
4. Reuse `BottomSheet`, `ConfirmDialog`, `EmptyState`, `OverflowMenu` and the list styles.
5. Renaming a sheet or dialog also means editing `e2e/`, which finds them by exact title.

## Add a Windows action

1. Use a program with an argument list (`links.ts` and `power.ts` are the models), or a script on stdin inside `guarded()`.
2. A desktop operation needs all three paths: `desktop.ts`, `worker-source.ts` and `CopyPastaHelper.cs`, and all must accept the same list.
3. List it in `WINDOWS_FEATURES`; leave it unlisted on systems that cannot do it.
4. A changed worker rebuilds itself.
   A changed helper needs `copypasta helper install` on the laptop, with one administrator prompt.

## Traps in Windows scripts

- PowerShell carries on after an error and exits 0.
  Wrap every script in `guarded()` (`pwsh.ts`) so a failure exits 1.
- Name .NET types in full.
  `[IO.FileSystemRights]` worked in the checks but not in Windows PowerShell 5.1; `[Security.AccessControl.FileSystemRights]` does.
- Do not name a function `Sc`: the alias for `Set-Content` wins.
- C# is compiled by the .NET Framework compiler, so it is C# 5.
  The text in `native.ts` sits in a single-quoted one-line string, so no apostrophes and no `//` comments; `worker-source.ts` allows no backticks and no `${`.
- `cmd /c start` reads `&` in a link as a new command; do not use it.
- Never run `Remove-Item` with administrator rights on a folder a normal user can reach: it can follow a planted link.

## Limits worth knowing before designing

- A frame is 300 KiB and text is 64 KiB, but JSON escaping can make 64 KiB of text far larger, so check with `fitsMessage` first.
- A phone request times out after 15 seconds, so give slow laptop work its own shorter budget.
- A session handles messages one at a time: a slow capture delays what comes after it.
- Program output is cut at 1 MiB by default; pictures and deep terminal reads must fit or raise the limit on purpose.
- The control socket path must stay under 103 bytes, so keep config paths short.
- The unlock lasts 15 idle minutes and 12 hours at most.
  Check the clock when used rather than trusting a timer, because the laptop sleeps.
