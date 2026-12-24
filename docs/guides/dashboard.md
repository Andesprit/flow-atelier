# Dashboard and run pages

Start the server with `atelier serve`, open the address it prints and choose
**Dashboard**. The page it opens on is [the workspace](workspace.md). Use
`--no-scheduler` when you only want the dashboard and API.

These pages call a conduit a **workflow** and its tasks **steps**. Every
workflow is drawn as a line that splits where steps run side by side and joins
again where the next step waits for them.

Choose a workflow to see its inputs and what each step will do before you run
or schedule it. A workflow whose file does not load is listed below the others
with the error `atelier check` gives. It cannot be run until the file is fixed;
reload the page then.

## Designer

Open a workflow to change it, or start a new one. Press the **+** under a step
to go on from it, and choose a step to edit it. An agent step has a permissions
choice, and a loop with a stop condition can fail at its first failed try.
Saving keeps the fields the Designer has no control for. **Workflow file** shows
the YAML.

![The Designer with a workflow that runs three tests side by side and asks before the merge](../img/designer.jpg)

## Board

**Kanban** has a column for what is to do, in progress and done. Add a workflow
or one task for an agent, and drag its card to **In progress** to start it. A
card says when its run needs you.

## Runs outlive the page

A run you start or resume in the dashboard or on the board belongs to the
server. Close the tab, reload it or go away: the run goes on. Open the
dashboard again and the run is there, live, with any question it is waiting on.
You can answer it or cancel it as before. Questions wait until someone answers
them or the run is cancelled.

Stopping `atelier serve` stops its runs. They are saved as failed, so you can
resume them.

## Run pages

Every run also has a page at `/runs/<flow_id>`: the drawing of its steps, blue
as far as the run has come and yellow where it waits for you, and the log of
whichever step you click. It works for
runs started from the CLI, the dashboard or the scheduler. The server follows
the run's files and pushes each new line over `/ws/flows/<flow_id>` within a
quarter second, shell output included.

`atelier run` and `atelier ask` print that page's address when a server at the
configured address can load the flow, for example
`· run page http://127.0.0.1:8000/runs/20260925_0eb21391_hello`, so an agent
driving the CLI can hand the link to you. The page loads only while
`atelier serve` runs from the same project directory as the run. Set
`ATELIER_SERVE_URL` when you serve on another host or port. If the server is absent,
unresponsive, or serves another project, the CLI gives an instruction instead:
run `atelier serve --port 0 --no-scheduler --open` from this project. Port 0 chooses a free
port, and `--open` shows the dashboard in your browser.

`atelier run <conduit> --open` does this for you. It opens the run's page in your browser and,
when no server can load the run, starts one in the background that stops itself after 10 idle
minutes. Later runs in the same project use that server again.

A server started only to show a run page does not need to live forever.
`atelier serve --no-scheduler --idle-exit 30` skips scheduling and stops itself after 30 minutes with no open page,
no request, no running flow in that directory and no scheduled run in progress.
Without the flag it runs until you stop it.

## Dashboard chat

On Linux, set `ATELIER_API_TOKEN` when starting the server to enable chat controls.
For Claude on macOS, run `claude setup-token` and set `CLAUDE_CODE_OAUTH_TOKEN`
in the server environment. The sandboxed adapter uses that token to sign in.

Chat previews show the resolved conduit path before a start and the project
destination before saving a recipe. Stop, resume, start, schedule enablement and
recipe saves each need a dashboard click. Chat runs the proposed recipe in an
isolated checkout first. It uses `atelier save-recipe <name>` because that command
takes the complete tested definition as JSON on stdin, validates it, and writes
it to the selected project when you confirm.

See [Where conduits live](../configuration/locations.md) for project selection and run history, and [Security](../configuration/security.md) for server access.
