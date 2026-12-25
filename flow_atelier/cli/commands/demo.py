"""`atelier demo` command: a real run with simulated agents, needing no login."""
from __future__ import annotations

import os

import typer

from flow_atelier.cli._shared import cli_error, console
from flow_atelier.cli.commands.run import drive_flow
from flow_atelier.cli.main import app
from flow_atelier.core.atelier import Atelier
from flow_atelier.core.settings import AtelierSettings

# Only the agents are scripted. The first fix misses a case, so the test really
# fails and the loop really goes round again.
_DEMO_CONDUIT = r"""name: demo
description: "Simulated agents: fix until the test passes, then two reviews at once"
max_concurrency: 2
tasks:
  - fix_until_green:
      description: fix and test until the test passes
      tool: tool:conduit
      repeat: 4
      until: output.match(TESTS PASSED)
      on_exhaust: fail
      inputs:
        feedback: '{{loop.previous}}'
      tasks:
        - fix:
            description: simulated agent writes slugify.sh
            tool: tool:bash
            task: |
              sleep 2
              case "$INPUT_FEEDBACK" in
                *"TESTS FAILED"*)
                  printf '%s\n' 'tr "[:upper:]" "[:lower:]" | tr " " "-"' > slugify.sh
                  echo "[simulated agent] Spaces are still there. I turned them into dashes." ;;
                *)
                  printf '%s\n' 'tr "[:upper:]" "[:lower:]"' > slugify.sh
                  echo "[simulated agent] slugify.sh now makes the title lowercase." ;;
              esac
        - test:
            description: real test of slugify.sh
            tool: tool:bash
            depends_on: [fix]
            task: |
              got=$(printf 'Hello Big World' | sh slugify.sh)
              echo "want: hello-big-world"
              echo "got:  $got"
              if [ "$got" = "hello-big-world" ]; then
                echo "TESTS PASSED"
              else
                echo "TESTS FAILED"
                exit 1
              fi
  - review_correctness:
      description: simulated agent reviews correctness
      tool: tool:bash
      depends_on: [fix_until_green]
      task: |
        sleep 3
        echo "[simulated agent] Correct for the tested title. Tabs are not handled."
  - review_maintainability:
      description: simulated agent reviews maintainability
      tool: tool:bash
      depends_on: [fix_until_green]
      task: |
        sleep 2
        echo "[simulated agent] Short and clear. Add a comment with one example."
  - verdict:
      description: simulated agent combines both reviews
      tool: tool:bash
      depends_on: [review_correctness, review_maintainability]
      task: |
        sleep 1
        echo "[simulated agent] Accept, with two follow-ups:"
        printf '1. %s' "$OUTPUT_REVIEW_CORRECTNESS"
        printf '2. %s' "$OUTPUT_REVIEW_MAINTAINABILITY"
"""


@app.command("demo", help="Watch a fix-and-review run with simulated agents. Needs no login.")
def demo_cmd(
    open_page: bool = typer.Option(False, "--open", help="Open the run in your browser."),
) -> None:
    """Run the demo in its own project, away from the current directory.

    :param open_page: open the run's page in the browser.
    """
    project = (AtelierSettings().global_atelier_dir / "demo").resolve()
    conduit = project / ".atelier" / "conduits" / "demo" / "conduit.yaml"
    conduit.parent.mkdir(parents=True, exist_ok=True)
    conduit.write_text(_DEMO_CONDUIT, encoding="utf-8")
    os.chdir(project)
    # The run and the server --open starts must both use the demo's own store.
    os.environ["ATELIER_ATELIER_DIR"] = str(project / ".atelier")
    atelier = Atelier()
    if problems := atelier.tool_readiness(atelier.store.read_conduit("demo")):
        raise cli_error("conduit_not_ready", "\n".join(problems), out=console)
    console.print(
        "The agents in this demo are [bold]simulated[/bold] shell scripts. "
        "The loop, the test and the parallel reviews are real."
    )
    drive_flow(
        lambda **callbacks: atelier.run_conduit("demo", {}, stoppable=True, **callbacks),
        total_tasks=4,
        open_page=open_page,
    )
    console.print(f"Read the workflow: {conduit}", soft_wrap=True)
    console.print("Use real agents in your project: [bold]atelier init[/bold]")
