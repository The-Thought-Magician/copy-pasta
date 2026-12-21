# Terminal, keyboard, clipboard and files

## Phone keyboards

- Android holds letters in a composition, so xterm.js receives nothing until a space, Enter or loss of focus, and a tapped Ctrl is lost.
  Desktop Chrome tests pass while real phones fail.
  Reproduce it with the DevTools command `Input.imeSetComposition`.
- The fix is in `apps/web/src/terminal/composition.ts`: with a modifier on, the first character is sent at once and the composition is ended.
- `beforeinput` cannot be cancelled for composition text, and clearing the field during a composition leaves xterm stuck.
  End it with blur then focus, and clear the field after.
- Send the unfinished word before any toolbar key, modifier or paste.
- Never leave a sent word in xterm's hidden text box: the keyboard opens it again and the word shows twice.
  Between words the box holds one space, so Backspace still has a character to delete.
- The keyboard counts from an empty box when it opens, whatever the box holds.
  A space put there before the first text costs the first word its first letter.
- xterm clears the box on Enter, and its check after keydown 229 then sends a stray delete, so put the space back in the same event.
- After a toolbar key ends a word, the keyboard may send the whole word again: drop one that arrives in one step within a second.
- A simulated keyboard missed two of these faults.
  Test on a real phone with a page that logs every keyboard event, and read the log even when the screen looks right.
- Toolbar buttons must cancel `pointerdown` and `mousedown`, or the tap closes the keyboard.
- The key row needs Enter and Esc in plain sight, with no sideways scrolling.
- Claude Code needs Ctrl+D twice, so the row of Ctrl letters stays for 2 seconds after a tap.
- One tap on a modifier holds it for the next key; two quick taps lock it.

## xterm.js on a touch screen

- Import `@xterm/xterm/css/xterm.css`, and keep the app's `input` and `textarea` styles away from `.xterm-helper-textarea`.
- It has no touch scrolling: turn finger travel into rows, and set `touch-action: none`.
- It has no touch text selection: the Text view shows the same lines as normal page text, read from tmux.
- Paste through xterm's own `paste()`, so bracketed paste works.
- Split long input without cutting a surrogate pair.
- A short flick (30 to 80 px in under 250 ms) sends an arrow key.
  Without the upper limit, a fast scroll was read as an arrow.

## tmux

- It runs on its own socket (`tmux -L copypasta`), so the owner's tmux is never touched.
- Turning the alternate screen off does not give scrollback for a burst of output, because tmux redraws and skips lines.
  Scroll tmux's own history with wheel events.
- tmux has no "any key leaves copy mode", so the app sends Alt+F12 before typing after a swipe.
- Address sessions as `=id`, or a shorter id can match another session.
- tmux does not say which rows are wrapped: ask for the joined and unjoined text in one call and match them up.
- Set a UTF-8 `LANG`, or accents turn into `_`.

A terminal opened from any paired device is visible to all of them.
One started elsewhere (Windows Terminal, VS Code) cannot be moved in.
Start work with `tmux -L copypasta new-session -A -s work`, or stop Claude Code there and run `claude --continue` in the same folder in a copy-pasta terminal.

## Clipboard

- A script cannot open the Windows clipboard history window, but it can read the same list (Win+V), up to 25 text items.
  It is empty after a restart except for pinned items.
- Reading it takes 0.3 to 0.5 seconds.
- Previews can show copied passwords, so the list loads only on a tap and is dropped when the phone locks.
- `wl-copy` stays running to hold the selection, so do not wait for its output to close.
- On X11 and macOS there is no way to mark text as a password.

## Files

- Trust the receiving side for where to resume, not the sender's count.
- A transfer cut off on its way to the phone is kept for 10 minutes and offered again; a file that changed meanwhile fails instead.
- At most 100 MiB a file, and 2 uploads at once.
- There is no request to fetch a file from the laptop: the laptop pushes it with `copypasta send`, to the phone that unlocked last.
- Find the real Downloads folder by asking the system; people move it.
