# Bugs already fixed, by commit

Use this to find the fix when a symptom looks familiar, or before removing code that looks unneeded.
`git show <commit>` has the detail.

## Relay and connection

| Symptom                                                                  | Cause                                                            | Commit               |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------- | -------------------- |
| Every phone connection crashed after a Vercel CLI update                 | Files under `api/` were built unbundled and replaced the relay   | `eb16886`            |
| The laptop never saw any phone                                           | Redis was ready before the bus listened for it                   | `c253747`            |
| Connected, but nothing arrived                                           | A frozen Redis link with no command waiting never times out      | `1238736`, `3a08514` |
| A removed phone kept a TURN login, and could ask for resends without end | The relay cannot know about removed phones; resends had no limit | `7b272af`            |
| Devices on the home network could be reached through TURN                | The server's own address was allowed on any port                 | `d8fcaca`            |
| The TURN name pointed at a café                                          | The name followed the laptop to every network                    | `6053c79`            |

## Pairing, unlock and approvals

| Symptom                                             | Cause                                          | Commit    |
| --------------------------------------------------- | ---------------------------------------------- | --------- |
| Answering `y` on the laptop counted as no           | The prompt closed before it passed the line on | `4bf17e8` |
| Pairing worked but the phone showed an error        | The laptop closed right after its reply        | `4bf17e8` |
| A retry reused the pairing key                      | Same secret and a fixed nonce                  | `b2ce721` |
| A phone revoked during its passkey check was let in | The state was not checked again after the wait | `4829beb` |
| Approve worked without reading the command          | The 15-minute unlock was enough                | `61be9c4` |
| A tap on a notification answered the request        | The tap carried the answer                     | `7238aad` |
| Terminal text was still sent after the unlock ended | Messages already queued were not dropped       | `c547bcb` |

## Windows

| Symptom                                                   | Cause                                                    | Commit    |
| --------------------------------------------------------- | -------------------------------------------------------- | --------- |
| Every helper call said `unavailable`                      | A normal user cannot inspect a SYSTEM process            | `260013f` |
| Unlock said "already unlocked" on the lock screen         | The clock picture runs on the normal desktop             | `dc10dc1` |
| Unlock was offered on an unlocked laptop                  | There was no way to ask for the lock state               | `7654634` |
| `set-pin` failed only on the laptop                       | A short .NET type name that PowerShell 5.1 does not find | `a89184e` |
| A normal user could take over the helper's folder or pipe | Both can be created in advance by anyone                 | `61c8c7b` |
| A swapped worker program would have been started          | The exe was found by name only                           | `a89192d` |
| A failed script reported success                          | PowerShell exits 0 after most errors                     | `646bf9c` |
| Restarting the agent closed every terminal                | systemd stopped the whole group                          | `bc04091` |

## Terminal and files

| Symptom                                 | Cause                                                         | Commit               |
| --------------------------------------- | ------------------------------------------------------------- | -------------------- |
| Letters and Ctrl did nothing on Android | The keyboard holds a composition                              | `ef14962`            |
| A word showed twice on Android          | The sent word stayed in xterm's text box                      | `797226a`            |
| The first word lost its first letter    | The keyboard counts from an empty box when it opens           | `93f5424`            |
| Enter sent a stray delete               | xterm cleared the box before its own check                    | `1633374`            |
| Long pastes failed or ran line by line  | No bracketed paste, and one message that was too big          | `fd91d89`            |
| A fast scroll sent an arrow key         | The flick had no upper distance                               | `fa4334b`            |
| Older output could not be read back     | tmux redraws in bursts and skips lines                        | `cc3dfae`            |
| Long lines could not be copied          | xterm draws its own grid, so the page has no text             | `7f8baee`, `eae6512` |
| A stray text box and no touch scrolling | xterm's stylesheet was missing and the app's styles leaked in | `7e71e59`            |
| Accents showed as `_` on macOS          | The agent had no UTF-8 `LANG`                                 | `8010227`            |
| A resumed download was corrupt          | One chunk was counted twice                                   | `3090065`            |
| A failed transfer was offered again     | Failed ones were kept with the paused ones                    | `d1a03e8`            |

## Phone screens

| Symptom                                             | Cause                                               | Commit    |
| --------------------------------------------------- | --------------------------------------------------- | --------- |
| Notifications for one laptop switched off another's | One push subscription for each service worker scope | `e70ea78` |
| A website could plant a share                       | Any site can post a form to `/share`                | `e70ea78` |
| A notification opened the wrong laptop              | The push did not say which laptop                   | `c08042f` |
| A click landed on the wrong monitor                 | The pointer was kept when the monitor changed       | `22e9b6b` |
| Approve and Deny scrolled away                      | The whole sheet scrolled, not only the command      | `9196538` |
| Rules were stacked on top of each other             | A list style beat the row style on the same element | `ce1b744` |
| Text moved on Files and Clipboard                   | A new note reused the `.hint` class                 | `3d7f1c7` |
| The last item was hidden under the tab bar          | No space was left below it                          | `8a584ed` |
| Screen buttons were cut off with large text         | A fixed bar height                                  | `2e45b81` |
