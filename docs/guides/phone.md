# Use Atelier on your phone

Your phone can open [the workspace](workspace.md) that runs on your computer:
follow flows, answer their questions, start new ones, read changes and see the
site an agent works on. The computer does the work, so it has to be on, awake
and running Atelier.

## Pair a phone

1. Connect the phone to the same Wi-Fi as the computer.
2. On the computer, start `atelier serve` and open its page.
3. Choose the phone button in the sidebar, then **Turn on phone access**. If the
   computer asks whether Python or Atelier may accept connections, allow it.
4. Point the phone's camera at the code and open the link.

The code works once and for ten minutes. If the page does not open, try another
of the addresses below the code. A guest or company Wi-Fi often does not let one
device reach another. Use Tailscale there.

On an iPhone, choose **Add to Home Screen** in Safari's share menu to open it as
an app. Android browsers offer to install it.

Phone access stays on after a restart, until you turn it off. The same page
lists the paired devices and unpairs them. A device that was not used for 30
days has to be paired again.

## Away from home, and notifications

On plain Wi-Fi the connection is not encrypted, and it ends where the Wi-Fi
ends. [Tailscale](https://tailscale.com) solves both: install it on the computer
and the phone, sign in to the same account, and its address shows below the
code.

A phone shows notifications only for pages with `https`. Three more steps give
you a notice when a flow needs you or ends:

1. Install Atelier with its `push` extra:
   `uv tool install 'flow-atelier[push]'`.
2. Run the command that the phone page shows, such as
   `tailscale serve --bg 8470`.
3. Pair the phone at the `https` address, and choose **Turn on notifications**
   in the menu of the phone's page.

Do not use `tailscale funnel`, or another tunnel that puts this address on the
public internet.

## On the phone

The first page lists all flows, with those that need you at the top and a search
over what was said in them. Return begins a new line, and the arrow sends. To
talk and not type, use the microphone of the phone's keyboard.
A message sent without a connection waits in its box, and goes when the
connection is back. The paper clip takes pictures too. A terminal has a row of keys that a phone
does not have, such as Escape, Tab and Ctrl. Back closes a menu or dialog first,
then goes to what was open before.

A site that runs on the computer opens under **Local site**, through a port of
its own from 8500 to 8519. Only paired devices reach it. A site that calls
`localhost` addresses itself does not work there, because `localhost` on a phone
is the phone.

## Start a flow from another app

The address `/work/new?text=Fix%20the%20login&folder=shop` opens a new flow with
that text in its box. Nothing is sent until you press Send. On an iPhone, a
Shortcut can ask for text and open this address. On Android, install the page
at its `https` address, and **Atelier** is in the share menu of other apps.

## What a paired phone can do

All that you can do at the computer: run commands, read files and let agents
work with full access. Unpair a phone you lose. Read
[Security](../configuration/security.md#paired-phones) for the details.
