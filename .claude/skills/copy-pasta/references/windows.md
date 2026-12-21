# Windows and WSL setup

`docs/setup.md` has the install steps.
This page is the whole Windows side in order, why each step is there, and the automatic sign-in that the guide does not cover.

The goal: after any restart, with nobody at the laptop, Windows signs in, locks itself, starts WSL, and the phone connects.
Expect one to two minutes from the restart tap to Connected.

## The full setup, in order

| Step                                    | Why                                                                  |
| --------------------------------------- | -------------------------------------------------------------------- |
| 1. systemd on in WSL                    | The agent is a systemd user service                                  |
| 2. `copypasta` service, with linger on  | Keeps the agent running with no terminal open                        |
| 3. Task "copy-pasta keep WSL open"      | WSL stops when no Windows program holds it open, even with linger on |
| 4. Windows helper                       | Lock screen, administrator prompts, awake on mains power             |
| 5. Unlock PIN                           | The phone's Unlock laptop button                                     |
| 6. Automatic sign-in                    | Step 3 only runs after someone signs in                              |
| 7. Task "copy-pasta lock after sign-in" | Locks the screen that step 6 opened                                  |

Steps 1 to 3 are needed.
Steps 4 to 7 are choices with a security cost, described below.

## 1 to 3: the agent and WSL

- `/etc/wsl.conf` needs `[boot]` and `systemd=true`, then `wsl --shutdown` from PowerShell.
- `sudo loginctl enable-linger "$USER"` needs `sudo`.
- The service uses the full path to Node.
  With nvm, removing that Node version stops the agent; fill in the unit again after changing versions.
- `KillMode=process` in the unit lets tmux terminals survive an agent restart.
- Run the service from its own clean clone (for example `~/.local/share/copy-pasta`), so development in another checkout cannot break the running copy.
- `apps/agent/install/keep-wsl-open.ps1` registers the task.
  It runs `conhost.exe --headless wsl.exe -d <distro> --exec sleep infinity`, because the task's Hidden setting alone still shows a console window.
- The task has no time limit and is allowed on battery; the Windows defaults would stop it.
- Locking the screen is fine: the agent keeps running.

## 4: the helper

```sh
copypasta helper install
copypasta helper status
```

- Say yes to one administrator prompt, read the window, press Enter.
  Cancelling the prompt changes nothing.
- Read `SECURITY.md` first: any program running as the same Windows user can then ask the helper to approve an administrator prompt.
- It turns off sleep and hibernate on mains power only, and `uninstall` puts the old values back.

## 5: the PIN

1. If the PIN was ever typed into a chat or a file, change it first in Settings, Accounts, Sign-in options, PIN.
2. Run `copypasta helper set-pin` in your own terminal and type it in the administrator window.
3. `copypasta helper status` should end with `PIN: stored`.
4. Test it: press Win+L, then on the phone open Screen, the `⋯` menu, Unlock laptop.

Only the owner phone, the first one paired, may unlock.
Changing the Windows PIN means running `set-pin` again.

## 6: automatic sign-in

Without this, a restarted laptop stays Offline until someone signs in.
A task that starts WSL at boot was considered instead.
It needs the Windows password stored in Task Scheduler, and whether WSL runs without a signed-in user was not confirmed.

1. Settings, Accounts, Sign-in options: turn off "For improved security, only allow Windows Hello sign-in for Microsoft accounts on this device".
   While it is on, Windows will not sign in with a password.
2. Run Autologon from Microsoft Sysinternals as administrator.
3. The owner types the account password into Autologon and nowhere else, then clicks Enable.
4. If it says the user name is invalid, use the short local account name with the computer name as Domain.
   If that fails, try `MicrosoftAccount\` followed by the account's email.
5. If the password was just changed, first sign in to Windows once with the new one (Win+L, Sign-in options, the key icon), then Enable again.

Use Autologon, not the `DefaultPassword` registry value, which keeps the password as plain text.
Autologon stores it encrypted, though an administrator on the laptop can still read it.
A Microsoft account needs its password here; the PIN does not work.

## 7: lock right after signing in

Run in a normal PowerShell:

```powershell
$action = New-ScheduledTaskAction -Execute 'rundll32.exe' -Argument 'user32.dll,LockWorkStation'
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
Register-ScheduledTask -TaskName 'copy-pasta lock after sign-in' -Action $action -Trigger $trigger -Settings $settings -Principal $principal
```

If Windows answers "Access is denied", use an administrator PowerShell and put the account name in place of `$env:USERNAME`.
The cost: the desktop is open for a moment after every restart, and every normal sign-in locks once too.

## Check it

This reads the setup and prints no password:

```powershell
Get-ScheduledTask -TaskName 'copy-pasta*' | Get-ScheduledTaskInfo | Select-Object TaskName, LastRunTime, LastTaskResult
Get-Service copypasta-helper
$w = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
"automatic sign-in: $($w.AutoAdminLogon), plain password stored: $([bool]$w.DefaultPassword)"
```

Expected: the keep-open task shows 267009 (still running), the lock task shows 0, the service is Running, sign-in is 1 and plain password is False.
Then restart from the phone and wait for Connected.
Do that only with the owner's agreement, since a failed sign-in leaves the laptop unreachable.

## The phone says Offline

1. Check that the laptop is on, awake and signed in.
   The phone cannot wake it or power it on.
2. In WSL, run `systemctl --user status copypasta` and `copypasta status`.
3. Check that the keep-open task ran at the last sign-in.
4. Read `journalctl --user -u copypasta`: `agent.started`, then `session.ready` for each phone.
5. If the laptop shows no connection attempt at all, look at the relay instead: [relay.md](relay.md).

## Turn it off again

- Automatic sign-in: open Autologon and click Disable, then turn the Windows Hello setting back on.
- Tasks: `Unregister-ScheduledTask -TaskName 'copy-pasta lock after sign-in'`, and the same for the keep-open task.
- PIN and helper: `copypasta helper clear-pin`, `copypasta helper uninstall`.
- Everything else is in `docs/setup.md`, "Remove everything".
