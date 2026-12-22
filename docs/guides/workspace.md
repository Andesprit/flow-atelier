# The workspace

`atelier serve` opens on the workspace: one page for your folders, with agent
chats, terminals, files, git changes and workflow runs side by side. The agents
are the ones already installed and signed in on the computer that runs the
server.

## Folders and worktrees

The sidebar lists folders. The project you started the server in is there from
the start. The folder button at the top adds others, or clones a repository.
Under each folder are its chats, terminals and workflow runs, with a mark for
the ones that need you.

A new chat can work in the folder itself or in a new worktree: a second copy of
the files on its own branch, so two agents do not get in each other's way.
Worktrees are made under `~/.atelier/worktrees`. Removing one keeps its branch, unless the
branch has no commits of its own.
One with changes that are not committed is not removed.

The play button keeps the commands you run often in a folder, such as the tests
or a local server, and runs them in a terminal. A command can also run by itself
in each new worktree, to install what the project needs. They are saved in
`~/.atelier/workspace.json`, not in the project, so a repository from somebody
else cannot bring its own. The button beside it opens the folder, or the file on
show, in VS Code, Cursor, Zed or another program on the server's computer.

## Chats

Write a message and press Enter. `@` adds a file of the folder, and `/` lists
the agent's own commands and the folder's workflows. Pictures and other files,
up to 50 MB each, can be pasted, dropped or chosen with the paper clip. The
up arrow brings back the last message you sent. Under the message, choose who
answers, its model, and what it may do:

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

The pencil under a message takes it back, with everything after it, to write it
again. The files can go back too, or the new message can go in a copy of the
chat. The button at the end of a turn copies the chat up to there. An agent
starts a new session after both, and is told what was said before: in a long
chat, only the last part.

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

The changes panel lists what is not committed, everything the branch adds, or
the branch's earlier commits. Choose files, write a message or let the agent
write it, commit and push. The name of the branch at the bottom opens the list
of branches: go to another one, start a new one, or look for new commits on the
server. **Pull** brings those in when nothing has to be merged. A folder does
not change its branch while an agent works in it. Opening a pull request uses the
GitHub command line tool, `gh`. A comment on a line of a diff goes to the agent
as your next message. Discarded changes can be brought back from the notice that
follows.

## Workflows

A workflow answers in a chat, as an agent does. Choose it where you choose the
agent, or type `/` and its name. Your message fills in its main input, and the
other inputs are fields above it. Before the first run, the page lists what the
workflow may do. A workflow that changes after you read that does not run until
you read it again.

The chat shows each step as it happens: what a command prints, what an agent
does, and the steps of a workflow inside a workflow. Questions and approvals
appear above the message box. The result comes last. Send another message to run
it again, or choose an agent to go on from the result: it is told what the
workflow did.

After a failure, **Continue** keeps the steps that are done, and **Fix with an
agent** hands the chat to an agent.

A run started from a terminal or a schedule is in the sidebar too, and reads the
same way. It can be stopped or answered only where it was started. When it is
over, **Run again** and **Ask an agent about it** open a chat that begins with
it. The sidebar shows the last three runs you have read, and all that are new.

## Limits

- One server at a time can open the workspace on a computer.
- The local site pane shows only sites on the computer your browser runs on.
- A page you reach over the network can do all of this on the server's computer.
  Read [Security](../configuration/security.md) before you expose the server.
