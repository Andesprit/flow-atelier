# The workspace

`atelier serve` opens on the workspace: one page for your folders, with agent
chats, terminals, files, git changes and workflow runs side by side. The agents
are the ones already installed and signed in on the computer that runs the
server.

## Folders and worktrees

The sidebar lists folders. The project you started the server in is there from
the start; the folder button at the top adds others. Under each folder are its
chats, terminals and recent runs, with a mark for the ones that need you.

A new chat can work in the folder itself or in a new worktree: a second copy of
the files on its own branch, so two agents do not get in each other's way.
Worktrees are made under `~/.atelier/worktrees`. Removing one keeps its branch.
One with changes that are not committed is not removed.

## Chats

Write a message and press Enter. `@` adds a file, `/` lists the agent's own
commands, and pictures can be pasted. Under the message, choose the agent, its
model, and what it may do:

| Level | What the agent may do |
| --- | --- |
| Plan only | Read and propose. Nothing is changed. |
| Ask first | Ask before each edit and command. |
| Edit files | Edit on its own, and ask before other steps. |
| Full access | Everything, without asking. |

Not every agent can be held to a level. A `*` beside the level means this one
cannot; hover over it for the reason.

A message sent while the agent works waits for the turn to end. The lightning
button stops the turn and sends it now. Each turn that changed files ends with a
list of them: **Review** shows the diff, **Undo** puts the files back as they
were before that turn, later changes included, after asking you. The line that
says so has an **Undo** of its own. This needs a git repository, and files that
git ignores are never touched.

Chats and terminals belong to the server, so closing the page leaves them
working. Chats are saved in `~/.atelier/chats` and continue after the server
starts again. Terminals end with the server, and are not available on Windows
yet.

## Panes

Every tab can be split to the right or down, with a different thing in each
pane.

| Keys on a Mac | Elsewhere | |
| --- | --- | --- |
| `⌘K` | `Ctrl+K` | Find any command, chat, file or workflow |
| `⌘P` | `Ctrl+P` | Open a file |
| `⌥N`, `⌘J` | `Alt+N`, `Ctrl+J` | New chat, new terminal |
| `⌘\`, `⇧⌘\` | `Ctrl+\`, `Ctrl+Shift+\` | Split to the right, split down |
| `⌥[`, `⌥]` | `Alt+[`, `Alt+]` | Go to the pane before or after |
| `⌥Z`, `⌥W` | `Alt+Z`, `Alt+W` | Fill the tab with this pane, close it |
| `⌥U` | `Alt+U` | Go to the next chat or run that needs you |
| `⇧⌘E`, `⇧⌘G`, `⇧⌘F` | `Ctrl+Shift+E`, `G`, `F` | Files, changes, search |

In a terminal, `Ctrl` without `Shift` belongs to the program that runs there.

## Changes

The changes panel lists what is not committed, or everything the branch adds.
Choose files, write a message, commit and push. Opening a pull request uses the
GitHub command line tool, `gh`. A comment on a line of a diff goes to the agent
as your next message. Discarded changes can be brought back from the notice that
follows.

## Workflows

**Run a workflow** lists the folder's conduits, asks for their inputs and shows
the run in a pane, where you answer its questions and approvals. **Stop** ends a
run on purpose. After a failure, **Continue** keeps the steps that are done, and
**Fix with an agent** opens a chat with the error in it.

## Limits

- One server at a time can open the workspace on a computer.
- The local site pane shows only sites on the computer your browser runs on.
- A page you reach over the network can do all of this on the server's computer.
  Read [Security](../configuration/security.md) before you expose the server.
