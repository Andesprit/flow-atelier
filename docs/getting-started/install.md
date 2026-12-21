# Install

The current public release is **0.14.1**. Run `atelier --version` after
installation and start with the [stable Quickstart](quickstart.md).
The reference pages also describe the **0.15.0 preview**.

## One-command install (no Python needed)

The quickest way. The script downloads a prebuilt `atelier`, verifies its
SHA-256 checksum against the published release, and adds `~/.atelier/bin` to
your `PATH`. It is safe to re-run to upgrade.

From 0.15.0 the macOS and Linux build is a folder in `~/.atelier/app`, linked
from `~/.atelier/bin/atelier`. It starts in about 0.2 seconds; the single file
used before took about one second. After upgrading from an earlier version,
run the script once more to switch.

Once a day the binary checks GitHub for a newer release and, if one
exists, says so on stderr. Nothing is installed until you run
`atelier self-update`. Set `ATELIER_NO_UPDATE_CHECK=1` to silence the
check.

The published 0.14.1 Mac download has an ad hoc signature. On Windows,
check the publisher before launching. If your operating system blocks the
binary, keep its protection enabled and use the [Python installation](#install-with-uv-for-python-users).

**macOS (Apple Silicon) / Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/Andesprit/flow-atelier/main/install.sh | bash
export PATH="$HOME/.atelier/bin:$PATH"
```

## Windows

Install Git for Windows with Bash available, then run this in PowerShell.

```powershell
irm https://raw.githubusercontent.com/Andesprit/flow-atelier/main/install.ps1 | iex
```

Prebuilt binaries are published for **Linux x86_64**, **macOS arm64
(Apple Silicon)**, and **Windows x86_64**. Intel Macs are not supported
(no Rosetta fallback exists for an arm64 binary). Open a new terminal
after installing on Windows so the updated `PATH` takes effect.

Open Git Bash in an empty directory and run `atelier --version`, `atelier init`,
`atelier run hello --input name=world` and `atelier outputs latest`. For WSL,
use the Linux installer inside WSL.

Claude Code and Codex steps start through `npx`, so they also need
[Node.js](https://nodejs.org/). On Linux arm64 and Intel Macs, install with uv.

## Install with uv (for Python users)

If you have Python 3.13+ and [uv](https://docs.astral.sh/uv/), you can
install from PyPI instead:

```bash
uv tool install flow-atelier
uv tool update-shell
```

Open a new terminal and run `atelier --version`. Later, use `uv tool upgrade flow-atelier` to update or `uv tool uninstall flow-atelier` to remove it.

For agent tasks, [install and sign in to your AI harnesses](../configuration/agent-logins.md#optional-ai-harnesses).
