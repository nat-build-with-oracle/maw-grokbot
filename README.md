# maw grokbot

Grok Bot desktop app from the terminal — a [maw-js](https://github.com/Soul-Brews-Studio/maw-js) plugin
that sends text chat to Grok Bot agents by driving the real macOS app over its local
CDP port. Loopback only; it never navigates the page and never touches credentials.

Verified against Grok Bot 1.3.0 (Electron 43.8.9, "sand"): the app honors
`--remote-debugging-port` even though its Node fuses (RunAsNode, `NODE_OPTIONS`,
`--inspect`) are disabled and asar integrity is on.

## Install

```
maw plugin install nat-build-with-oracle/maw-grokbot
maw grokbot --help
```

Dev: `maw plugin install /opt/Code/github.com/nat-build-with-oracle/maw-grokbot` (symlink link).

## Commands

```
maw grokbot launch [--restart]      start the app with --remote-debugging-port=9222
                                    (--restart quits a running instance first)
maw grokbot status                  app, CDP port, active agent, composer draft
maw grokbot agents                  sidebar agents (active marked)
maw grokbot open <name>             switch conversation (prefix match)
maw grokbot send <text...>          send one message to the active agent
maw grokbot read [--limit N]        transcript of the active conversation
maw grokbot chat <text...>          send, wait for the agent's reply, print it
                                    [--timeout S] default 180 · progress on stderr
maw grokbot tui                    interactive chat: agents · transcript · composer
                                    (polls every 1.5s; tab pane · ↵ send/open · ctrl+c quit)
maw grokbot desk                   native macOS window: the same, as an app (see below)
                                    [--port N] default 4777 · [--no-window] serve only
```

One round trip:

```
maw grokbot launch --restart
maw grokbot open Relic5
maw grokbot chat "what's on the board today?"
```

## Send feedback

`chat` reports its stages on stderr, so stdout carries the reply alone. The
`tui` shows the same states on its status line after a send.

```
sent ✓ (row 6)                     the message is in the transcript
waiting 15s…                       every 15 s while the reply is not finished
reply ✓ in 42s                     then the reply, on stdout
STALLED: no reply in 240s (last row: bot Searching relic5 for …)   exit code 2
```

The reply is found from the text of the message that was sent, never from a row
count: the app keeps only a few transcript rows mounted, and a bot turn can be
several rows (status notes, then the answer). The answer is the last bot row
after our message, once nothing is streaming and it has stood still for two
polls. `lib/reply.ts` holds that logic.

## TUI

`maw grokbot tui` is the same chat in one screen: agents on the left, the
transcript on the right, a one-line composer below. It polls the app every
1.5s, so replies stream in.

- tab / esc — switch between the agent list and the composer
- ↑/↓ then ↵ — open a conversation (j/k also move; q quits)
- ↵ in the composer — send; the text comes back if the send is refused
- pgup/pgdn, ↑/↓ in the composer — scroll the transcript; reaching the bottom follows again
- ctrl+u / ctrl+w — clear the composer / delete the word left of the cursor
- ctrl+l — repaint; ctrl+c — quit

The transcript shows the rows Grok Bot has rendered (it virtualizes long
conversations), the same rows `read` prints. A send is refused while the app's
own composer holds a draft.

While a reply is pending the status line reads `sent ✓ (row N) · waiting Ns…`,
then `reply ✓ in Ns` or `STALLED: no reply in Ns (last row: …)` after 180s.

## Environment

- `GROKBOT_CDP_PORT` — CDP port (default `9222`)
- `GROKBOT_APP` — app bundle path (default `/Applications/Grok Bot.app`)

## How it works

`launch` spawns `/Applications/Grok Bot.app/Contents/MacOS/Grok Bot --remote-debugging-port=9222`.
Everything else talks CDP to `127.0.0.1:9222`:

- composer `div.tiptap.ProseMirror.sand-prompt-field` — text via `execCommand("insertText")`
- send `button[aria-label="Send message"]`
- transcript `.sand-transcript-row` rows, text in `.sand-message-prose`, user rows carry a `You` label
- sidebar agent buttons — text ends with `Bot`; clicking switches conversations

DOM selectors live in `lib/dom.ts`; a Grok Bot UI update should only touch that file.

## Notes

- The CDP port lets any local process drive the app. Relaunch the app normally
  (`open -a "Grok Bot"`) when you don't need CLI control.
- `send` leaves the text as a draft (no message) when the send button is missing or disabled.
- Alternative transport, not wired here: the omx-grokbot bridge
  (`nat-build-with-oracle/omx-grokbot`) sends through the headless gateway on grokbot1 over SSH.

## Desk — the native window

`maw grokbot desk` opens **Grok Desk**, a window of its own with everything the
`tui` does: the agents sidebar (⌘K to filter, ⌘1–9 to jump), the transcript with
replies that stream in as the app writes them, a composer (↵ send, ⇧↵ new line)
and the send stages as a track — `Sent · row N` → `Thinking 12s` → `Reply 42s`,
or `Stalled` with the last row. Dark theme, Lucide icons, Schibsted Grotesk /
Newsreader / DM Mono (all vendored, nothing loads from the network).

```
maw grokbot desk              # first run builds the window shell with swiftc (~3s)
maw grokbot desk --no-window  # serve only; open the printed http://127.0.0.1:4777/ yourself
```

Why a Bun server plus a small Swift shell, not Electrobun: the CDP code is already
Bun/TypeScript, so the server is a thin skin over `lib/session.ts`. The shell
(`desk/shell/GrokDesk.swift`, ~130 lines of AppKit + WKWebView) is a real native
window with traffic lights, ⌘C/⌘V, ⌘R and window-state restore, needs no download and
no extra runtime — only the Xcode command-line tools the machine already has.

Local only: the server binds 127.0.0.1, answers only loopback `Host` headers, and the
API needs a per-launch token that only the served page carries; the window refuses to
navigate anywhere else. Nothing is published. The app must be running with its CDP
port (`maw grokbot launch`) — the desk never starts it, it reconnects by itself.

```
desk/web/      index.html · style.css · app.js · icons/ (Lucide, ISC) · fonts/
desk/shell/    GrokDesk.swift · AppIcon.icns   → built to desk/build/Grok Desk.app (ignored)
lib/session.ts the CDP poller: snapshot → SSE, send, open (trusted click), ReplyWatch stages
lib/desk-server.ts  static + /api/events (SSE) + /api/send + /api/open
```
