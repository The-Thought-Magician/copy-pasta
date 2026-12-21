# Testing and releasing

## Commands

```sh
pnpm exec vitest run <file>   # while working
pnpm coverage                 # the 100% gate
pnpm typecheck
pnpm lint
pnpm turn:test                # only after a change in apps/turn
pnpm test:e2e                 # real Chrome, Redis, relay and agent; not in CI
```

- Run the unfiltered `pnpm coverage`.
  A filtered run reported 0 of 0 files and passed.
- `main` takes pull requests only, and the `check` job must pass.
- Put checks and `git push` in separate commands.
  Tests piped into `grep`, or commands joined with `;`, pushed failing code more than once.

## What each kind of test finds

- 1,389 unit tests passed while pairing could not work at all.
  The first browser run found three bugs where the parts met.
- Every later round of the browser test also found a real fault: a scroll read as an arrow key, Deny off the screen, a click on the wrong monitor.
- Windows faults (a type name, the lock state, a service check) showed up only on the laptop, because tests treat PowerShell and C# as text.
  Run changed scripts on real Windows PowerShell 5.1.
- Only a phone can prove an Android keyboard, a real push, the share menu or iOS.
- Try a fix on the owner's kind of device before giving them steps for it.

## Browser test

- It needs 3 GB free memory and no tmux socket named `copypasta` in use.
  The running app uses that same socket, so a terminal open from the phone blocks the test; do not close it for them.
- Run one at a time.
- Run A uses real WSL terminals; run B uses a fake Windows.
- Long folder names break Unix sockets and Chrome's profile lock, so it links them to short paths.
- Headless Chrome cannot subscribe to push or open the real share menu; both are faked.
- Transfer tests that cut the relay must turn the direct link off first.
- Look at the screenshots yourself, light and dark: overlaps passed every assertion until a layout check was written.

## Flaky tests

- Wait for the result, never for a fixed time.
- Wait for the reply to your own request: another message can arrive first.
- Real tmux and heavy load need longer timeouts, and each Vitest project needs its own; the root setting is not inherited.

## Working in parallel

- One combined full run and one browser run at the end was far faster than every builder running everything.
- Features here touch the same files (`session.ts`, `messages.ts`, `styles.css`), so each merge into one branch took 10 to 25 minutes.
  Split work by file where possible.
- After a merge, check `styles.css` for a cut-off rule and `pnpm-lock.yaml` for a changed exact version.
- A builder's "100%" can be from before its last edit: run it again on the combined branch.
- Show the owner screenshots of a new design before pushing.

## Releasing

1. Merge the pull request.
   With the Vercel project connected to GitHub, that deploys the phone app and relay; otherwise build and deploy by hand as in `docs/setup.md`.
2. Check that the live address serves the new version.
3. Run `copypasta status` on the laptop: restarting the agent cuts off attached phones, though tmux terminals survive.
4. In the installed clone: `git pull --ff-only`, `pnpm install --frozen-lockfile`, `systemctl --user restart copypasta`.
5. If `CopyPastaHelper.cs` changed: `copypasta helper install`, with someone at the laptop to accept the prompt.
6. Close and open the app on the phone.

## Making a repo public

- Search every commit, not only the files, for secrets, addresses, names and chat links.
- A force push does not hide old commits: GitHub still serves them by id.
  Publish cleaned history as a new repository and keep the old one private.
- Add a licence, a way to report security problems, and CI before the first outside pull request.

## Recording a demo

- Use a local relay, a fake laptop and a demo desktop, never the real screen.
- Put the throwaway home outside any real project, or Claude Code shows the real path and reads the owner's instruction files.
- Record phone and laptop as separate clips for each scene, so one scene can be done again.
