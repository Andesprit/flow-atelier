# Changelog

## 0.15.0

### The workspace

- `atelier serve` now opens on a workspace. It shows agents, terminals, files,
  git changes and workflow runs in tabs and split panes. Each conversation and
  each run is a flow. Flows and terminals keep going when the page closes, and
  flows continue after the server restarts. The dashboard is one click away at
  `/dashboard`.
- A flow can work in its own worktree, queue messages, ask before edits and
  commands, and undo the files of one turn. Take a message back to write it
  again, copy a flow, and attach any file.
- An agent can start subflows: other agents or workflows that work beside it
  and report back. Ask something beside a flow with `/side`, or give one
  message to several agents and keep the best result.
- Use the workspace on your phone. Pair it once with a code, on your Wi-Fi or
  over Tailscale, and answer agents, read changes and see local sites from
  there. A message sent without a connection goes when it is back.
  Notifications need `https` and the new `push` extra. See
  [the phone guide](https://flow-atelier.andesprit.com/docs/guides/phone/).
- See the flows of your other computers in the same list, and open them with a
  click.
- Move a flow to another worktree with its changes, or open it in a window of
  its own.
- Send a message later, or again and again. A flow can go on by itself when
  your plan allows it again. `atelier service install` starts the page at
  login.
- Open an issue or a pull request as a flow. A flow shows the checks and
  reviews of its pull request, and the agent can look after them.
- Go on with earlier conversations from Claude Code, Codex and others.
- Point at something in a local site to tell the agent what should change.
  Pictures, videos, PDF files, HTML pages and diagrams show in the page.
- Pin, snooze, archive and search flows, find text in one, put a message aside,
  and choose your own keys.
- See what is left of each plan, and give the same tool servers to every agent.
- Begin with a chat or run a workflow. Fill in its inputs or run it with the
  defaults, and choose the project or a new worktree to run it in. A workflow of
  one project runs in the others too.
- A workflow answers in a flow, as an agent does, and shows its steps as they
  happen. Runs started from a terminal or a schedule are listed with the
  flows. A run can be stopped, continued after a failure, started again with
  the same inputs, or handed to an agent to fix.
- Turn a flow that went well into a workflow, to run it again with other
  inputs. The agent reads all that was done, also by subflows and other agents.
  Atelier checks the workflow before it is saved, and refuses one that seems to
  have a key or a password in it. `atelier check` warns of them in any conduit.
- Commit, push, pull, change the branch, read earlier commits and open a pull
  request from the page. The agent can write the commit message. A comment on
  a line of a diff goes to the agent. Mark files as viewed, and go from a name
  to where it is defined.
- Start flows and follow them from a terminal or a script with `atelier flow`.
- Save the commands you run often in a folder, open it in your editor, and
  clone a repository into the list.
- An agent that `npx` has fetched once starts without it from then on. It is
  ready two to three times sooner and uses about 100 MB less memory. Workflow
  steps gain the same.
  Changing the agent of a flow takes a fifth of a second, not up to three.
- `atelier logs` and the page show what an agent said in a step that is still
  running or was cut short. It was missing until the step ended.
- A new look and a new logo. A flow is drawn as a line: it splits where subflows
  start, joins again where they end, and shows where it waits for you.
- The Dashboard, the Designer, the board and the run pages have the same look.
  The Designer lays a workflow out by itself, and **+** under a step adds the
  next one. Approve or reject from the panel of a run. These pages work on a
  phone.
- Choose a theme, or make your own and share it as one small file. The page
  follows the light or dark setting of your computer until you choose one.
- Terminals are not available on Windows yet.
- See [the workspace guide](https://flow-atelier.andesprit.com/docs/guides/workspace/).

### Free Remote preview and local launch checks

- Use `atelier runner connect` with the Remote dashboard, or its separate
  guided installer. Review a recipe with `atelier runner check NAME`.
  `atelier runner project-check` installs a small, inspectable local check.
  An optional `atelier runner service` runs the paired worker at login.
  Unattended agents now need explicit permissions. Review nested defaults
  and reapprove changed bundles before connecting them.
- Current runners support individual approval removal, stop requests and
  local lookup by Remote job ID. Older runners can still finish jobs. Use
  the latest guided setup to enable these controls. The Remote preview
  allows unlimited free connections and runs.
- The dashboard previews folders, shell steps and permissions before
  launching. Remembering a working directory is opt-in and lasts for the
  tab. Stored inputs from earlier dashboards are discarded. Check restored
  board cards before running them. Newly reviewed schedules reject a changed
  recipe or permission grant and show scheduler health and next fire time.
- The macOS and Linux installer now installs an unpacked build. Commands
  start in about 0.2 seconds instead of one. Run the installer again to
  switch an existing install.
- `atelier ask` no longer reports a question as a finished answer, or an
  agent's own error as a question. Separate agent messages no longer run
  together, and the live view no longer cuts lines inside a word.
- The bundled agent list is current, so new Codex models work without
  `atelier harness sync`. If you use `atelier harness install` or dashboard
  chat, run `atelier harness install` again for the new versions.
- With current Codex versions, `interaction.permissions: human` and
  `supervisor` ask you or the supervisor again. Codex's own reviewer answered
  instead.
- The run page opens on the final result. Earlier steps and optional
  commands are folded. History shows each run's project, and small text is
  larger.
- The updater can resolve a release from the GitHub release URL when the API
  is rate-limited. Asset checksums remain mandatory.

### Upgrading

<!-- --8<-- [start:upgrade-0-15-0] -->
- New run history is stored in `~/.atelier/projects/<project>/<flow_id>.jsonl`.
  Existing runs stay in the original project's `.atelier/flows/` directory
  and remain readable from that project. Use `atelier list flows` there to
  find them. New and migrated runs appear in cross-project history in the
  dashboard and CLI. Run `atelier migrate runs --dry-run` from each original
  project to preview migration, then `atelier migrate runs` to move verified
  run trees to the global store. Migration keeps run IDs and worktrees and
  archives the original records under `.atelier/migrated-runs/`.
- Automatic cleanup is off by default. Set `cleanupPeriodDays` in
  `~/.atelier/settings.json`. `ATELIER_CLEANUP_PERIOD_DAYS` in the process
  environment overrides that setting. With a positive value, each run in an
  eligible tree must be at least that many days old before the tree expires.
  Use `0` to expire all eligible run history at the next sweep. To disable
  cleanup, leave the environment variable unset and omit the JSON setting or
  set it to `null`.
- Run `atelier init` again to add read-only permissions to `pair` and
  `explain` files that exactly match the stock 0.14.1 starters, with either
  LF or CRLF line endings. Atelier preserves the agents and layout and prints
  `upgraded .atelier/conduits/<name>/conduit.yaml to read-only`. If an edited
  starter has writable agent tasks, Atelier keeps the file and prints
  `warning .atelier/conduits/<name>/conduit.yaml has writable agent tasks.`
  Add or set `permissions: read-only` on every agent task in that file.
- The macOS desktop app is removed. Use the CLI, or the dashboard from
  `atelier serve`, which your browser can install as an app. To keep
  schedules firing without an open terminal, run
  `atelier schedule service install` once. It starts the scheduler at login
  on macOS, Linux and Windows. See [Running on a schedule](https://flow-atelier.andesprit.com/docs/guides/schedules/#starting-the-scheduler-at-login).
- The review steps that `atelier create --template code-review` and `fix-loop`
  write now ask for `permissions: read-only`. A review step swapped to an agent
  without a read-only or asking mode stops with an error. Conduits created
  earlier keep their settings.
- `atelier ask` without a terminal no longer fails when the agent asks a question
  and no piped line is left. It saves the question, prints the command that
  answers it, and exits with 0 instead of 1, as `--json` does. A script that
  reads exit 0 as a final answer should use `--json` and check `status`, or look
  for the `request_id:` line. A turn the agent refuses for usage now fails at once
  there instead of waiting for the reset. Piped answers work as before, and a
  terminal conversation is unchanged.
- Closing or reloading the dashboard no longer stops its runs, and the browser
  no longer asks before you leave. Use **Cancel** to stop a run. A script that
  closed the `/ws/run-conduit` socket to stop a run must send `cancel` instead.
  Questions from these runs are also listed by `GET /mobile/inputs`, so the
  VS Code extension can answer them, and an incomplete `hitl_answer` is
  refused instead of failing the step. One without `request_id` is refused
  for approvals and whenever several forms wait, so it cannot approve the wrong gate.
- Git packages are cached per URL. Before, installing a package could return
  files from another repository with the same name. Reinstall any package whose
  repository shares its name with another one you installed.
- Each project keeps its own record of the packages installed into it. Before,
  `update` and `uninstall` could change or delete a workflow of the same name in
  another project. A project install made by 0.14 does not say which project it
  is in, so both commands refuse it and print the `atelier install` command that
  records it. Global installs need no action.
<!-- --8<-- [end:upgrade-0-15-0] -->

<!-- --8<-- [start:privacy-0-15-0] -->
### Privacy and credentials

- On Unix, new run history files use owner-only permissions (`0600`), and
  run history directories use `0700`.
- History from 0.14.1 in `<project>/.atelier/flows/` keeps its existing
  permissions. To protect it, run `atelier migrate runs` or
  `chmod go-rwx .atelier/flows` from that project.
- **Forget token** clears the browser's saved token, conduit inputs, run paths,
  Kanban task history, and Designer drafts. Saved inputs and drafts expire
  after seven days and are removed when the dashboard reads them.
- The Vite development server accepts `VITE_API_TOKEN`. Production builds
  ignore it. Sign in at runtime using the server's API token in the browser.
- The mobile launcher hides **Enable completion notifications** when Web
  Push is unavailable.
- Dashboard chat copies an existing Codex `auth.json` from `CODEX_HOME`
  (default `~/.codex`) into a private temporary adapter profile. After the
  adapter exits, Atelier writes back a refreshed copy only if the original
  login is still current. Claude chat can use an environment token or an
  existing login file, and the Dictaria integration reads its bearer token
  from the OS keychain. See [agent credentials](https://flow-atelier.andesprit.com/docs/configuration/agent-logins/#optional-ai-harnesses)
  for the exact copy and write-back behavior.
<!-- --8<-- [end:privacy-0-15-0] -->

### Added

- A run that an agent or a shell step starts with the CLI can be at most five
  runs deep, so a step that keeps starting Atelier again stops with a clear
  error. [How the limit works](https://flow-atelier.andesprit.com/docs/configuration/security/#agent-and-shell-processes)
- `atelier demo` runs a fix-and-review workflow with simulated agents. It needs
  no login and works in its own project under `~/.atelier/demo`.
- `atelier run --open` and `atelier serve --open` show the dashboard in your
  browser. When no server can load the run, `run --open` starts one that stops
  itself after 10 idle minutes.
- `atelier --help` groups the commands by what they are for.
- `atelier ask --json` also returns the `harness`, `duration_seconds` and, when the
  agent reports it, `usage` of the last turn, and the `permissions` level of a
  pending question.
- `approval: true` on a `tool:hitl` step makes it an approval. Only `y` or
  `yes` continues. Any other answer, an empty one, or no one to answer fails
  the run with `approval rejected`, on the terminal, in the dashboard, through
  the API and in scheduled runs. A resume asks again. A gate without it works
  as before: it takes any answer, so a plain `depends_on` also runs after a
  `no`. `atelier check` and `atelier run` warn about such a gate and now
  suggest the new field. See [Asking for approval](https://flow-atelier.andesprit.com/docs/reference/conduit-yaml/#asking-for-approval).

### Fixed

- A run started or resumed in the dashboard or on the board goes on when the
  page closes or reloads. The next page shows it live, with the questions it is
  waiting on, and can answer or cancel it.
- Stopping `atelier serve` saves the runs it stopped as failed. A run started
  from a phone or an editor was left as running and shown as crashed.
- The dashboard lists a conduit whose file does not load, with the error
  `atelier check` gives, instead of leaving it out.
- The Designer inserts an input into a shell step as `"$INPUT_<NAME>"`, the safe
  form `atelier check` asks for, instead of `{{inputs.<name>}}`.
- The Designer sets `permissions` on agent tasks and `on_failed_try` on loops.
  Its YAML preview shows every field a task sets. Turning a loop off no longer
  leaves rules behind that make the save fail, and saving keeps the names
  inside structured task inputs.
- The mobile launcher says which command to run in a project with no conduits.
