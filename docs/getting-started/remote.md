# Remote and integrations

[Flow Atelier Remote](https://flow-atelier-remote.andesprit.com/) starts
workflows you approve on your own computer. The **0.14.1** CLI works for the
[local Quickstart](quickstart.md). To connect a computer, use **guided setup**.
It installs a separate pinned version of the runner with uv. You can leave
your public CLI in place.

## Before you pair

Use macOS or Linux, Bash, [Git](https://git-scm.com/) and
[uv](https://docs.astral.sh/uv/getting-started/installation/). Keep the
computer awake and online, with the runner open in a terminal. It connects
out to the service. Only pair a computer you control.

A connected computer handles **one dashboard job at a time**. Conduits run
with local permissions and their saved defaults. A command can change files
and an agent can use your provider account, send data or incur charges.
Choose a trusted, low-impact project first. Keep workflows that ask questions
or need interactive approval on the local dashboard. On the current
runner, shell steps receive end-of-file on standard input. Give them
defaults or use a local file instead of waiting for terminal input.

Google sign-in opens your Remote workspace. Each coding agent uses its own
credentials on the paired computer. The sample and project check need no
agent account. Before approving an agent workflow, check the provider's
[terms for unattended use](../configuration/agent-logins.md).
Never paste an agent login file or API key into a pairing prompt.

Remote shows status, timing and safe labels. It stores account and computer
identifiers, your chosen labels, approved workflow names, random
approval IDs and job history. File fingerprints stay on the computer.
Task events are visible for 30 days. Job IDs and outcomes persist until
account deletion. Read the [privacy notice](https://flow-atelier-remote.andesprit.com/privacy). Paths, command output and full logs stay on your computer.
An agent or script may send information to its own provider.

## Pair and verify the sample

1. Sign in or create an account with Google or a verified email in Remote.
   Choose **Pair a computer**. Google signup and return visits use the same button.
2. Name your computer. Create a one-time pairing code and download
   `atelier_connect.py` from Remote. Read it first. Run the guided command
   shown on the page on the computer you want to connect.
3. Enter the code at the hidden prompt. Keep the code private. Choose the
   sample (option 1), review the local folder, command and fingerprint, then approve.
   The helper handles pairing, registration, approval and starting the runner.
   Leave this terminal open.
4. Return to the dashboard. Start **build-report** once. Check that one new
   UTC timestamp was appended to the local `report.txt` shown by setup.
   This is separate from the local `hello` example.
5. When idle, use Ctrl+C, rerun the same helper and press Enter to restart.
   Choose option 2 to add an existing conduit. Inspect all steps and bundled
   scripts. Changes to the approved bundle require fresh local approval.

## Try a check in your own project

Before connecting, expand **Check your project before pairing**. Run the
shown command from the project, replacing NAME with your conduit. The
check reads your files locally and leaves approvals unchanged. Required
inputs need local defaults, including in child workflows. Agent steps need
explicit permissions. Shell scripts belong inside the approved bundle.

For a first useful test, choose **4** in guided setup. It adds a workflow
called `project-check` in the selected project. Inspect the files, then
approve it. You need Bash and Python 3. Start the check from Remote and
read `.atelier/project-check.txt` locally. It scans common source files for
unresolved merge markers without executing project code. Hidden folders,
dependency folders, binary files, symlinks and files over 2 MB are skipped.
Remove any markers you find and run again. Keep projects you do not trust
off this computer.

## Check status and recover

If no launch button appears, check the last sync and the terminal for hidden
names. Short, distinct project and task labels without private details work
best. Never turn off filtering to advertise a secret. After a disconnect,
work already accepted may finish. Check the local result before retrying.
Use the full run ID to find jobs older than the 20 on the dashboard.
Open a job to see its last 100 events. If it says **May still start**, the
request was already claimed. Reconnect the same computer. Avoid another
launch. For **Check locally**, use the lookup command to inspect the
outcome. When you have verified that the job ended, record the result.
This releases the computer without repeating the work. If you are unsure,
keep the ID and [contact support](https://flow-atelier-remote.andesprit.com/support#recovery).

**Cancel request** removes queued work. **Request stop** on current runners
waits for confirmation. A computer that is offline may keep working.
Stopping cannot reverse prior actions. Older runners can finish work but
lack active stop and individual removal. Restart with the latest guided
download when idle and review the new version in **Computers**.
Keep tokens, personal paths and logs out of the message.

## Optional preview CLI

The commands below need a CLI with runner support. They are unavailable
in 0.14.1. Guided setup above already includes this code.

```sh
atelier runner connect --origin https://flow-atelier-remote.andesprit.com
atelier runner status
atelier runner folders
```

To inspect a workflow in advance, use `atelier runner check NAME --path .`.
If its name is filtered, supply a distinct, non-sensitive `--public-name`.
Project labels can fall back to an ID. The local status reports withheld task
names by count. Never put private information in a public label.

If you want automatic restarts, use a persistent CLI installation and
verify the runner manually first. Stop the foreground runner when idle.
`atelier runner service install` registers a service for your own login.
Check `atelier runner service status` and verify the heartbeat in Remote.
The service can start approved workflows whenever you are signed in.
Its PATH and agent logins may differ from your terminal. Remove the service
with `atelier runner service uninstall` before moving the installation,
forgetting the pairing or returning to a foreground runner.

## Free today

Remote currently has unlimited connections and runs, with no card required.
Subscriptions are planned. Three connections will always be free. Plans
would include 100 connections for $10 USD per month or 1,000 for $20 USD
per month. One connection means one approved conduit in one project on one
computer. Running it again uses the same connection. These planned prices
apply to Remote. Agent usage is separate.

A repeated approval of the same workflow replaces its prior approval.
The last synced inventory counts while offline. Filtered names do not count.
Use **Computers → Remove** to stop offering a connection, or option 5 in
guided setup to withdraw it locally. Reconnect to sync local changes.
Disconnect old computers before pairing replacements. Read the
[preview terms and proposed transition](https://flow-atelier-remote.andesprit.com/terms#plans).

## Optional local integrations

| Integration | Requirements and limits |
| --- | --- |
| [VS Code and Cursor](https://github.com/Andesprit/flow-atelier-vscode) | Requires 0.15.0 or later. Replying from the editor also needs the server’s mobile input endpoints. |
| [Claude Code](https://github.com/Andesprit/flow-atelier-claude-mod) | macOS or Linux and Claude Code 2.1.330+. Basic runs work with 0.14.1. Showing a waiting run needs 0.15+. |
| [Herdr](https://github.com/Andesprit/flow-atelier-herdr) | macOS or Linux, Herdr 0.7.5+, Python 3.9+. Basic layout and run notifications work with 0.14.1. Full status needs 0.15+. Opening its dashboard can start schedules. |

[Example workflows](https://github.com/Andesprit/atelier-examples) include
executable steps. Read every file and check dependencies first.
[Agent skills](https://github.com/Andesprit/flow-atelier-skills) are instructions
for an agent. Installing a skill does not approve a Remote workflow.
