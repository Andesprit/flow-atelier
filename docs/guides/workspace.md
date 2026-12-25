# The workspace

`atelier serve` opens on the workspace: one page for your folders, with agents,
terminals, files, git changes and workflow runs side by side. The agents are the
ones already installed and signed in on the computer that runs the server. You
can use the same page [on your phone](phone.md).

Everything in the list on the left is a **flow**: one conversation with an
agent, or one run of a workflow. A flow that another flow started is its
**subflow**. A **workflow** is the recipe, a conduit you can run again.

## Folders and worktrees

The project you started the server in is there from the start. The folder button
at the top adds others, clones a repository or starts a new project. It offers
the folders where you worked with Claude Code or Codex lately. Under each
folder are its flows and terminals, with a mark for the ones that need you.

A new flow can work in the folder itself or in a new worktree: a second copy of
the files on its own branch, so two agents do not get in each other's way. You
choose this for each flow, and **Settings** can make the worktree the usual way.
Worktrees are made under `~/.atelier/worktrees`, with the project's workflows.
Removing one keeps its branch, unless the branch has no commits of its own. A
worktree with changes that are not committed is not removed. The flow stays, and
brings its worktree back when you open it again.

**New flow without a project** is for a question that belongs to no folder.
These flows share one folder of their own.

A folder that you moved, renamed or deleted stays in the list as **not found**,
with its flows. Click it and show where it is now, and they go on there.
Windows does not rename a folder while an agent runs in it. Stop Atelier first.

The play button keeps the commands you run often in a folder, such as the tests
or a local server, and runs them in a terminal. A command can also run by itself
in each new worktree, to install what the project needs. They are saved in
`~/.atelier/workspace.json`, not in the project, so a repository from somebody
else cannot bring its own. The button beside it opens the folder, or the file on
show, in VS Code, Cursor, Zed or another program on the server's computer.

## Write to an agent

Write a message and press Enter. `@` adds a file or names another flow, `#`
names an issue or a pull request, and `/` lists the agent's own commands and the
folder's workflows. An agent that gets the name of a flow can read it. Files up
to 50 MB each can be pasted, dropped or chosen with the paper clip. This browser
keeps a message you have not sent, with its pictures. Click a file in a message
to read it. The up arrow brings back
the last message you sent. Under the message, choose who answers,
its model, and what it may do:

| Level | What the agent may do |
| --- | --- |
| Plan only | Read and propose. Nothing is changed. |
| Ask first | Ask before each edit and command. |
| Edit files | Edit on its own, and ask before other steps. |
| Full access | Everything, without asking. |

What an agent does without a question also depends on its own settings. Codex
runs commands that only read, and a command that you allowed for good in Codex
or Claude Code is not asked about here either.

Not every agent can be held to a level. A `*` beside the level means this one
cannot; hover over it for the reason.

When an agent asks something, choose an answer or write your own. A picture or
a file can go with it.

A message sent while the agent works waits for the turn to end. The lightning
button stops the turn and sends it now. More ways to send:

- `Mod+Enter` sends it and lets you go on: to another new flow, or to the next
  flow that needs you. `Mod` is `⌘` on a Mac and `Ctrl` elsewhere.
- `Mod+S` puts the message aside. The archive button in the box brings it back,
  in any flow.
- The clock sends it later: at a time, or again and again, in this flow or in a
  new one each time. The computer has to be on, with Atelier running. What it
  missed is sent once when it is back.

When an agent is signed out, the flow offers to sign in. When a message fails or
a turn is cut short, it offers to send it again or to continue. When your plan
is used up, it offers to go on by itself once the plan allows it.

## Read and correct

Once a turn is over, what the agent did on the way to its answer is one line.
Click it to read all of it.

Each turn that changed files ends with a list of them: **Review** shows the
diff, **Undo** puts the files back as they were before that turn, later changes
included, after asking you. The line that says so has an **Undo** of its own.
When other flows worked in the same folder at the same time, the list names
them, since their changes are in it too. A worktree for each flow avoids this.
This needs a git repository, and files that git ignores are never touched.

The pencil under a message takes it back, with everything after it, to write it
again. The files can go back too, or the new message can go in a copy of the
flow. The button at the end of a turn copies the flow up to there. An agent
starts a new session after both, and is told what was said before: in a long
flow, only the last part.

Select text in an answer to quote it in your next message. Select text in a
terminal to give it to the agent. An answer can be copied, or read aloud, and a
whole flow copied as text. A plan can be approved with one press. Diagrams in
`mermaid` blocks are drawn. An agent can show you a picture, a file or a small
page in the flow. It can also ask for a password or key: the agent gets a file
it can read for 24 hours, and the value is not in the conversation.

The meter in the message box shows how full the agent's memory is or, when it
matters more, what is left of your plan. **Settings** lists every plan.

## Several flows at once

An agent can start subflows: other agents, or workflows, that work beside it. It
gets a message when they end. They are listed above its message box and under it
in the sidebar, and you can open, answer or stop each of them. A workflow
started this way waits for your approval first, unless the agent has full
access. The card lists what it may do, and what you read there is what runs. A
flow can have eight subflows at work, and a subflow can start its own.

- `/side` and a question asks something beside a flow, in a subflow that knows
  what was said, while the flow goes on.
- **Also ask** under a new message gives it to up to six agents, each in its own
  worktree. Compare what they did, and bring the work of one into your folder.
  When both sides changed the same lines, an agent can do it.
  They start from the last commit, without changes you have not committed. Each
  uses its own plan.
- An agent can plan a message to itself, to look again at something slow. After
  ten rounds without a word from you, it stops.

A flow in the list can be pinned, renamed, snoozed until a time, or put in the
archive. Quiet flows go to the archive by themselves after 14 days. **Settings**
changes that, and can also delete the worktree of an archived flow when all its
work is committed. Files that git ignores go with the worktree.

Choose several flows with `⌘` click, or all up to one with `Shift` click, to
pin, archive or delete them together. On a phone, **Choose several** in the menu
of a flow starts this.

**Move to another folder** in the menu of a flow takes it to a new worktree, or
to another copy of the same project, with the changes that are not committed.
The folder it leaves stays as it is. The menu of a flow or subflow in a worktree
can also bring its work to the folder of the project. **Open in its own window**
puts one flow in a small window beside your other programs. **Find anything**
(`⌘K`) does all of this to the flow in view, and renames it.

**Earlier conversations** in the menu of a folder lists what you did with Claude
Code, Codex and others in a terminal. Close it there before you go on with it
here.

Flows and terminals belong to the server, so closing the page leaves them
working. Flows are saved in `~/.atelier/chats` and continue after the server
starts again. Terminals end with the server, and are not available on Windows
yet.

## Panes and keys

Every tab can be split to the right or down, with a different thing in each
pane. A right click on a tab closes the others. A folder keeps twelve tabs: the
flow you have not looked at for the longest makes room, and stays in the list.
Files and terminals keep their tabs. A dot marks a file with changes that are
not saved. This browser keeps them until you come back.

Press `Mod+/` for all the keys, and click the keys of a command to choose
your own. The most useful ones:

| Keys on a Mac | Elsewhere | |
| --- | --- | --- |
| `⌘K` | `Ctrl+K` | Find any command, flow, file or workflow |
| `⌘P` | `Ctrl+P` | Open a file |
| `⌥N`, `⌘J` | `Alt+N`, `Ctrl+J` | New flow, new terminal |
| `⌥⌘N` | `Ctrl+Alt+N` | New flow without a project |
| `⌥U` | `Alt+U` | Go to the next flow that needs you |
| `⌥J`, `⌥K` | `Alt+J`, `Alt+K` | Go to the flow below or above in the list |
| `⌘F` | `Ctrl+F` | Find in this flow |
| `⌥↑`, `⌥↓` | `Alt+↑`, `Alt+↓` | Go to your message before or after |
| `⌥A`, `⌥M`, `⌥E`, `⌥P` | `Alt+A`, `M`, `E`, `P` | Choose who answers, the model, the effort, what it may do |
| `⌘.` | `Ctrl+.` | Stop the agent |
| `⌘\`, `⇧⌘\` | `Ctrl+\`, `Ctrl+Shift+\` | Split to the right, split down |
| `⌥[`, `⌥]` | `Alt+[`, `Alt+]` | Go to the pane before or after |
| `⌥Z`, `⌥W`, `⌥R` | `Alt+Z`, `Alt+W`, `Alt+R` | Fill the tab with this pane, close it, open it again |
| `⇧⌘E`, `⇧⌘G`, `⇧⌘F` | `Ctrl+Shift+E`, `G`, `F` | Files, changes, search |
| `⌘B` | `Ctrl+B` | Show or hide the sidebar |

In a terminal, `Ctrl` without `Shift` belongs to the program that runs there. On
keyboards where Option writes a character, such as the first half of an `ñ`, the
character wins while the message box has text in it.

## Changes and pull requests

The changes panel lists what is not committed, everything the branch adds, or
the branch's earlier commits. Choose files, write a message or let the agent
write it, commit and push. The name of the branch at the bottom opens the list
of branches: go to another one, start a new one, or look for new commits on the
server. **Pull** brings those in when nothing has to be merged. A folder does
not change its branch while an agent works in it. A comment on a line of a diff
goes in your next message to the agent. You stay in the review until you have
said all, and a button above it goes to the message. Discarded changes can be
brought back from the notice that follows. Tick **Viewed** on a file to fold it.
It opens again when it changes.

Hold `⌘` or `Ctrl` and click a name in a file or a diff to go to where it is
defined, or press `F12`. On the definition itself it lists where the name is
used. It reads lines, not programs, so a common name can offer several places.

What follows needs the GitHub command line tool, `gh`, signed in. The panel can
put a repository on GitHub and open a pull request. A strip in the flow then
shows its checks, reviews and conflicts, and merges it. **Let the agent look
after it** tells the agent about failed checks, conflicts and reviews, so it can
fix them. It stops after ten rounds, and what strangers write goes to you, not
to the agent. Once the pull request is merged, the flow offers to go to the
archive.

**Issues and pull requests** in the menu of a folder opens one as a flow, in a
worktree of its own. A pull request from somebody else's copy of the repository
can bring instructions, settings and commands that agents follow. The page names
those files before you start, and the commands that prepare a worktree do not
run for it.

## Local sites

**View a local site** shows a site that runs on the server's computer, at the
width of a phone, a tablet or the pane. Click the pointer and then something in
the page to tell the agent what should change there. The site loads again at
another address for this, so a sign-in it keeps in the browser is not there.
Errors of the page can go to the agent too. **Let agents open pages too** gives
every agent a browser of its own, to look at what it builds.

A site that an agent started ends when its flow is deleted or gets another agent,
and when Atelier stops. Start one that should stay in a terminal, or with the
play button.

Pictures, videos, PDF files and HTML pages in a folder open as what they are. An
HTML page runs in a sandbox: it cannot reach Atelier, but can load things from
the web.

## Workflows

A new flow begins in one of two ways: **Chat** with an agent, or **Run a
workflow**. The second lists the workflows of this folder, those for every
folder, and those of your other projects. Choose one, and then:

- **What it needs.** Each input is a field that shows its usual value. What you
  leave empty gets that value. When nothing has to be filled in, the button says
  **Run with the defaults**.
- **Where it runs.** Click the name of the folder in the title to choose another
  project, or run it in a new worktree. The workflow stays where it is saved, so
  one workflow can serve all your projects.

Before the first run, the page lists what the workflow may do. A workflow that
changes after you read that does not run until you read it again.

You can also type `/` and the name of a workflow in any flow. Your message fills
in its main input. **Options** shows and hides the inputs with a usual value.

The flow shows each step as it happens: what a command prints, what an agent
does, and the steps of a workflow inside a workflow. Questions and approvals
appear above the message box. The result comes last. Send another message to run
it again, or choose an agent to go on from the result: it is told what the
workflow did.

### Turn a chat into a workflow

When a flow went well and you will need it again, choose **Turn into a workflow**
where the flow ended, or in its menu. Say what will be different each time, or
leave that empty. The agent then reads all that was done: every message, the
commands and how they ended, the changed files, your answers, and what the
subflows and other agents did. It keeps the steps that worked, makes inputs of
what differs, and saves the workflow in the project's `.atelier` folder. Atelier
checks it first, and refuses one that cannot run or that seems to have a key or a
password in it. A very long flow is shortened for the agent.

Keys are left out of what the agent reads, too. Both go by the usual shapes of
keys, so look at a workflow yourself before you share it.

A card in the conversation runs the workflow or opens its file. Run it once and
read the result before you rely on it. Its agents often have full access: they
work without the questions that you answered in the chat. Before the first run,
the page says so. To limit a step, open the workflow in the Designer. You can also ask any agent for a new
workflow, or to change one, in your own words.

After a failure, or when Atelier was closed in the middle, **Continue** keeps the
steps that are done, and **Fix with an agent** hands the flow to an agent. A no
at an approval stops the workflow there and is not a failure. To go on after all,
run it again.

A run started from a terminal or a schedule is in the sidebar too, and reads the
same way. It can be stopped or answered only where it was started. When it is
over, **Run again** and **Ask an agent about it** open a flow that begins with
it. The sidebar shows the last three runs you have read, and all that are new.

## From a terminal or a script

While `atelier serve` runs, `atelier flow` starts flows and follows them. They
are in the sidebar too, and on your phone:

```sh
id=$(atelier flow start "Find why the tests are slow" --agent codex --worktree)
atelier flow send "$id" "Now fix it" --wait
atelier flow list
atelier flow show "$id"
```

`--wait` prints the answer, once the subflows are done too. It ends with 1 when
the flow fails, and with 2 when the agent needs you. A flow asks before edits
and commands, as one from the page does, so give a script that nobody watches
`--level edits` or `--level full`. `-` as the message reads it from the standard
input, and `--json` prints the flow as JSON.

## Your other computers

The list can also show the flows of another computer that runs Atelier, and tell
you when one needs you:

1. On the other computer, choose the phone button in the sidebar, turn on phone
   access, and copy the link with the code.
2. On this one, find **Connect another computer** with `⌘K` or `Ctrl+K`, and
   paste the link.

A click on one of its flows opens that computer's own page in another tab, where
you can do [all that a phone can](phone.md). Both have to be on, and on the same
network or on Tailscale. Remove the computer from the list to unpair the two.

## Themes

Choose **Themes** at the foot of the sidebar, or in the menu of the list on a
phone. *Flow* is the usual one, and *Valley* has trees and houses. Each theme has
light and dark colours. The page follows your computer until you choose one of
the two.

**Make your own** starts from the theme you use, and shows each change on the
whole page. Your themes are kept in this browser. **Save as a file** gives a
small JSON file, which others can add with **Add a theme file**:

```json
{
  "name": "Ours",
  "picture": "hills",
  "font": "Barlow",
  "corner": 9,
  "light": {
    "paper": "#ffffff", "side": "#f1f4f1", "ink": "#16211c", "water": "#1f7fa6",
    "action": "#1d4d3f", "sign": "#f7c948", "land": "#c9dccb"
  },
  "dark": {
    "paper": "#151b19", "side": "#0f1412", "ink": "#e6ece8", "water": "#56b1d6",
    "action": "#8ccdb0", "sign": "#efc04a", "land": "#294035"
  }
}
```

`picture` is `none`, `hills` or `valley`, `font` is `Barlow`, `Figtree` or
`System`, and `corner` goes from 0 to 18.

## Tools for every agent

**Settings** has a list of tool servers (MCP). Each agent in the workspace gets
them, beside its own. Paste a command, a web address or the JSON from the docs
of the server, and test it. Keys are saved in a file that only your user can
read. Servers that need a sign-in page are not supported.

## Keep it running

Planned messages, schedules and your phone need Atelier to run. To start it each
time you sign in to the computer, tick **Start Atelier when I sign in** in
**Settings**, or run this in the project it should open on:

```bash
atelier service install
```

`atelier service status` shows whether it runs and where it logs, and `atelier
service uninstall` stops it. Run `install` again after an update. While a server
from a terminal has the port, the service waits and then takes its place.

On a Mac, the computer does not go to sleep by itself while a flow works. The
screen may turn off, and a laptop that is closed still sleeps.

## Limits

- One server at a time can open the workspace on a computer.
- Pages that call `localhost` addresses themselves do not work on a phone.
- A page you reach over the network, and a paired phone, can do all of this on
  the server's computer. Read [Security](../configuration/security.md) before you
  expose the server.
