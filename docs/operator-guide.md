# Muxeon operator guide

How to run a team, talk to it, and keep it healthy.

> `§`/`FR-` markers in parentheses are traceability labels pointing into the
> project's internal specification, which is not part of this repository. This
> guide is self-contained — you never need the spec to operate Muxeon.

## 1. Launching

```
muxeon [path/to/config.json]      # or: muxeon --config <path>
```

Without a path the config is discovered by convention (§7.4): the current
directory, then upward, looking for `muxeon.config.json`, then
`.muxeon/config.json` (a `muxeon.runtime.json` alone marks the place too,
section 2.1). The directory of the found config is `<config_dir>` —
the base for queues (`<config_dir>/queue`), routine state
(`<config_dir>/state`), central routines (`<config_dir>/routines`) and
relative `$ref`s.

Boot is fail-fast on configuration (every §7.5 rule), but tolerant on agents:
a missing tmux session makes the agent `down`, not the boot fatal — its queue
accumulates until you bring it up. You can start (or kill) a session **by hand**
at any time after boot: a liveness sweep (FR-93, §5.1) re-probes every non-busy
session every `livenessProbeMs` and reconciles its status (`down` → `idle` on a
hand-start, `idle` → `down` on a hand-kill), so the panel reflects reality
without a server restart. The sweep is attach-only — it never starts a session
itself (bring-up stays `provision`/auto-revive/operator territory).

### 1.1 From nothing (§26.10, FR-250/FR-251)

In an empty folder that is to hold the settings:

```
muxeon --init
muxeon: open http://127.0.0.1:8091/ and enter the code  7K4M-Q2XP-9TRD
```

The page asks for the code, for a login and a password of the administrator, a name of
the instance and, if you like, the first agent — then the panel opens, and the rest is
done in **Administration** (section 2.3). No file has to be written by hand. An existing
but empty config (`{}`) does the same without the flag.

| Switch | What |
|---|---|
| `--panel-port <port>` | Where the page and then the panel listen; 8091 by default |
| `--panel-bind <address>` | The address; only this machine by default. For a server without a screen an ssh tunnel (`ssh -L 8091:127.0.0.1:8091 host`) is safer than opening it |

The page hands over the machine — an agent's command is any program — so the code is
shown in the terminal only and changes after ten misses; the page is gone once the
administrator exists; and a damaged `muxeon.runtime.json` stops the start instead of
opening it. If the default internal port 8080 is taken by another instance, the next free
one is used and written down.

## 2. Configuration reference (§7)

```jsonc
{
  "name": "prod-cluster",         // optional (FR-90): a label for this instance — shown in
                                  //   the panel topbar next to the logo and in the page title
                                  //   ("<name> - Muxeon"); omitted ⇒ the server's hostname()
  "server": {
    "port": 8080,                 // both planes share this port (§8.1)
    "mcp": true,                  // agent-plane gate; false = no agent coordination
    "queueDir": "./queue",        // queue root override (default <config_dir>/queue)
    "retain": { "age": "7d", "count": 1000 },   // done/-window double cap (§5.4)
    "cadence": {                  // NFR-10, calibrated defaults — all optional
      "outputPollMs": 100, "downProbeMs": 1000,
      "routineTickMs": 1000, "routineRescanMs": 30000, "retentionSweepMs": 60000,
      "idleTeardownSweepMs": 60000,  // idle auto-teardown sweep (§5.1/FR-92)
      "livenessProbeMs": 2000,       // liveness re-probe of non-busy sessions (§5.1/FR-93)
      "presenceSweepMs": 60000       // user-presence fade-out sweep (§17.5/FR-133)
    },
    "presenceTtl": "15m"            // a user counts as online this long after their
                                    //   last outgoing message (§17.5/FR-133)
  },
  "agents": [
    {
      "name": "researcher",       // topology identity
      "title": "Researcher",      // optional label for the panel (FR-156); the panel
                                  //   prints it instead of the name and keeps the
                                  //   name in the tooltip. Labels only — you still
                                  //   address, route and grep by `name`
      "type": "claude",           // adapter
      "tmux": "researcher-session", // the stable session name = queue key
      "cwd": "/path/to/repo",     // optional; enables cwd routines (§6.2)
      "provision": {
        "command": ["claude"], "cwd": "...", "env": {},   // argv, no shell
        "auto": true,                                     // provision on boot (FR-50)
        "teardown": { "slash": "exit", "graceMs": 5000,   // graceful shutdown (FR-64)
          "idle": "1h" }            // auto-teardown after 1h idle (FR-92); true = 1h
      },
      "retain": { "age": "3d" }   // optional per-agent retention override
    }
  ],
  "types": {                      // optional per-adapter-type defaults
    "claude": { "tokens": { "enabled": true } }   // context meter in the panel — see §8.1b
  },
  "topology": {                   // undirected: an edge = permission to talk
    "researcher": ["writer", "operator"]
  },
  "commandGrants": {              // opt. (FR-94/95): who may run which slash commands on whom
    "writer": { "researcher": ["clear", "compact"] },  // directed: <from>: { <to>: [<slash>] }
    "*": { "researcher": ["*"] }  // "*" = any sender / any recipient / every command
  },
  "sessionGrants": {              // opt. (FR-96/97): who may start/stop/… whose session
    "writer": { "researcher": ["restart", "stop"] },   // directed: <from>: { <to>: [<action>] }
    "*": { "researcher": ["*"] }  // "*" = any sender / any recipient / every action
  },
  "users": [                      // the PEOPLE on this stand (§17.2, section 8.1a)
    { "name": "alex", "role": "admin",
      "auth": { "password": { "$env": "MUXEON_ALEX_PASSWORD" } },
      "channels": { "web": true, "tg-main": { "alias": "alex_tg" } } }
  ],
  "channels": [                   // `name` = the binding key (default: the type)
    { "name": "tg-main", "type": "telegram",           // users mode: identities
      "token": { "$env": "TELEGRAM_TOKEN" } },         //   come from users[]
    { "name": "web", "type": "webchat", "port": 8091,  // web panel (§12, section 8)
      "auth": { "mode": "users" } },
    // legacy single-login channels still work — one channel binds ONE operator (§7.5):
    { "type": "slack", "token": { "$env": "SLACK_TOKEN" }, "channel": "C0123456",
      "bindOperator": "ops2" },
    { "type": "web", "port": 8090, "deliverUrl": "https://hooks.example/muxeon",
      "secret": { "$env": "WEB_HOOK_SECRET" }, "bindOperator": "ops3" }
  ]
}
```

- **Secrets only via `$env`** (§7.3) — an inline token fails validation; a
  missing variable fails the boot. Resolved secrets never appear in queue
  records, logs, or error responses (§8.7).
- Humans are declared **explicitly** in `users[]` (§17.2) — or implicitly by a
  channel's `bindOperator` in the legacy shape. Either way they become topology
  nodes; give them edges or they can neither send nor receive (warning at boot).
  A user with no edges still has a working self-chat.
- **Agent→agent slash commands (`commandGrants`, FR-94/95)** let one agent run
  another's slash commands over MCP (`send_command`), and introspect what it may
  run (`list_commands`). The grant is **directed** — `{ "<from>": { "<to>":
  ["<slash>"] } }` — and only NARROWS: a command still needs a topology edge
  (§10.2) **and** the command in the recipient's catalog (its `commands` ∪ the
  internal ones). `"*"` is a wildcard for any sender, any recipient, or every
  command. No block ⇒ no agent→agent commands (the default). An operator is never
  a sender or recipient (it commands via the operator-plane / CLI, section 4).
  Validation is fail-fast: unknown agent, an explicit pair without an edge, or an
  unknown command name all fail the boot (§7.5).
- **Self-pause (`/pause`, `/unpause`, FR-198).** Two INTERNAL commands — executed
  by Muxeon, never typed into a console — let an agent stop delivery to itself and
  resume it: senders get `AGENT_PAUSED` and the queue is held, exactly as when you
  pause it from the panel. It exists so an agent can fence its own sequence (a
  chain of slashes armed with `schedule_self`) against messages arriving in the
  middle of it: pause as the first item, unpause as the last. Because they touch
  no console they need no idle session — the closing `unpause` fires even while
  the agent is busy, which is what keeps a self-pause from getting stuck.
  Addressing them to **your own name** is the one exception to the neighbour rule
  (a pane command aimed at yourself is still refused — `list_commands` on one's
  own name reports such a command under `schedulable` instead, meaning "granted,
  but arm it with schedule_self"). Grant them per agent, in
  its own cell — a `"*"` recipient does **not** cover the agent itself:
  `"commandGrants": { "dev": { "dev": ["pause", "unpause"] } }`. A chain's own
  items pass the fence unconditionally (FR-199): notes the agent scheduled for
  itself are delivered while it is paused, and its own plan is never refused by
  its WIP cap — everything ELSE stays held, in order, until the unpause. A down
  agent is not woken by them: the item waits in the queue and goes in when the
  session returns.
- **Agent→agent session control (`sessionGrants`, FR-96/97)** let one agent
  start/stop/restart a peer's tmux session over MCP (`control_session`), and
  introspect what it may do (`list_controls`) — agents hard-managing each other
  (forced restart, emergency shutdown). The grant is the **directed** twin of
  `commandGrants` — `{ "<from>": { "<to>": ["<action>"] } }` — where `<action>` is
  one of `start` (=provision), `stop` (=kill, immediate), `shutdown` (graceful),
  `restart` (=kill+provision), `reload` (graceful). It only NARROWS: an action
  still needs a topology edge (§10.2) **and** to be applicable to the recipient
  (`stop`/`shutdown` work on any session; `start`/`restart`/`reload` need a
  `provision` command). `"*"` wildcards any sender/recipient/action. No block ⇒ no
  agent→agent session control (the default); an operator is never a sender or
  recipient. Fail-fast validation: unknown agent, an explicit pair without an edge,
  an unknown action, or `start`/`restart`/`reload` on a provision-less recipient all
  fail the boot (§7.5).
- **Users (`users[]`, FR-121…FR-135)** declare the PEOPLE on this stand — see
  section 8.1a. Each one is a full transport participant (their own topology
  edges, queue, history and channel identities), so `users[]` is what replaces
  the single shared `bindOperator` login. `channels[].name` names a channel
  instance and is the key of a user's binding; it defaults to the channel `type`.
- The config may be split across files with local `$ref` (§7.2); the monolith
  stays equivalent.
- **Idle auto-teardown (`teardown.idle`, FR-92)** retires an agent **the system
  raised** (a `provision`ed session — not one you attached to) after it has been
  idle with no transport traffic for the window (`"1h"`/`"30m"`/…, or `true` = 1h).
  `idle` lives in the `teardown` block, so it resolves agent → `types.<type>`
  like the rest of the strategy, and uses that strategy to close gracefully
  (an idle-only block ⇒ a hard kill). A new message later lazy-revives the agent
  (FR-51) — a bring-up/idle-down cycle. Hand-started / attach-only sessions are
  left alone (the liveness sweep marks them `external` precisely so this holds).

### 2.1 Two settings files (§26, FR-239…FR-241)

Muxeon reads **two** files of the same schema and runs on their union: yours,
`muxeon.config.json`, and `muxeon.runtime.json` next to it, which Muxeon itself
manages. They are independent — neither is a copy of the other, and Muxeon never
writes into yours. Both are read anew at every start; either may be missing or empty.

Where both set the same thing, the **runtime** file wins. Change that in the static
file, or on the command line, which beats the file:

```jsonc
"runtimeConfig": { "file": "muxeon.runtime.json", "priority": "static" }
```
```
muxeon --runtime-config <path> --config-priority runtime|static --no-runtime-config
```

`--no-runtime-config` starts on your file alone — the way back in if a runtime
setting has locked you out.

How they are united:

- Objects meet field by field. Named lists (`agents`, `users`, `groups`, `channels`,
  `imports`, `federation.accept`, reactions, `commands`) meet record by record, by name.
  Other lists (`tags`, a start command, the actions of a grant) are taken whole from
  the winning file; so are a user's `auth` block and a channel whose `type` changed.
- `topology`: a participant named in the winning file gets its **whole** neighbour
  list from there. Connections are mutual, so one could not be removed otherwise.
- To remove what the other file declares: `null` for a field, and
  `{ "name": "dev1", "$delete": true }` for a record of a named list.
- Only the union is validated. `$ref` works in the static file only; `$env` in both.

```
muxeon config show            # the union, secrets hidden
muxeon config show --origin   # every value with the file it comes from
muxeon config check           # would the server start?
```

An unknown field is reported at start as `unknown setting … — ignored`.

### 2.2 Changing settings while the server runs (§26.6–§26.8, FR-243…FR-247)

An administrator of the panel (`role: "admin"`) can change any setting; the change goes
into the runtime file only. Nobody else can: not other users, not agents, not the
password-less `/admin` plane.

**At once, without a restart** (FR-252): display names, colors, groups and tags of agents
and people, `topology`, `commandGrants`, `sessionGrants`, `reactions`, the message limits
(`wipLimit` of an agent and of the server), and the limits of `schedules` and `alarms`.
Running turns go on and nobody is waited for; open panels follow by themselves. A removed
connection is closed from that moment: an answer on its way over it is not delivered any
more, and an open console of that agent closes. Messages already in a queue stay there.

**Everything else** restarts the server inside its own process, and so does a batch with at
least one such setting — well under a second on an idle
instance. Agents' tmux sessions, queues, history and logins survive; the panel reconnects.
If an agent is in the middle of a turn you choose: *wait* (new messages stay queued until
it finishes) or *now* (its turn is cut short and the message is sent to it again).

**If it does not work** — a taken port, a wrong token — the previous file and the previous
server come back, and the reason is shown. A change of the panel's own address, or of your
own password, must be confirmed from the new address within 60 seconds; otherwise it is
undone too. A change cut off by a crash is undone by the next start. The file that failed
is kept as `state/config-rejected.json`.

**An agent's command, folder and environment** take effect with its next session: restart
that agent when it suits you.

What Muxeon keeps in `<config_dir>/state/` (all of it readable by its account only):

| File | What |
|---|---|
| `secrets.json` | Values typed into secret fields. The settings hold `{ "$env": "NAME" }`; this file answers before the environment (after it with `"priority": "static"`). The values are never shown again and never reach the process environment, so agents do not inherit them. **Keep it out of git** — Muxeon warns if it is not ignored. |
| `config-history/` | The last 50 versions: who, when, what. Secrets are left out. |

Edits by hand keep working: the panel notices that a file differs from what is running,
shows the difference and applies it when you say so.

### 2.3 The administration page (§26.9, FR-248/FR-249)

**Account menu → Administration** (administrators only): agents, people, connections,
channels and general settings. Every setting of the configuration is there — the page is
built from the same description the server checks the files with.

- **Simple / Expert** changes what is shown, in this browser only. *Simple* has what an
  ordinary setup needs and says when a record holds more. *Expert* has everything, plus
  agents' rights, agent types, federation, a search, the runtime file as JSON, the whole
  configuration as one download, and the versions. Next to each value it says which file
  it comes from; **runtime ×** gives the value back to the static file.
- **Nothing changes until you apply.** Edits gather in a draft, checked as you type;
  *Review and apply* lists them as "was → now".
- **Secrets and passwords** are typed once and never shown: the field only says whether
  one is set.
- **Removing** an agent or a person also removes its connections and rights. Its messages
  stay on the disk; its session ends only if you tick that.
- **Routines** have a section of their own, and their own *Save*: see section 5.

## 3. Talking to agents through a channel (§3.2)

Address an agent with `@name` anywhere in the message — the first matching
token wins; with no match the channel's `defaultTarget` applies; with neither
you get a clear error back in the same chat. Attach files/media: they are
stored as blobs and delivered to the agent as opaque references. Agent replies
come back on the same channel, attributed `[agent-name] …`.

Delivery is **at-least-once**: after a crash or a channel outage the same
message may be pushed twice; dedup by id suppresses most repeats.

**With `users[]` (§17.6) a channel carries many people.** The sender is resolved
through the bindings — `users[].channels[<channel>].alias` — to exactly one user;
an account nobody claims gets a polite refusal and never reaches the transport
(there are no guests). The recipient is then resolved in order: a channel-native
mention of another bound user, else an `@name` of one of the sender's peers, else
the message is a **note to self** and lands in their own chat. `defaultTarget`
does not apply in that mode — there is no single sender to authorize it against.
Outbound messages fan out to **every** channel the user is bound to; their panel
history is the durable copy, each channel push is best-effort.

### 3.1 Agent replies: the file exchange (§13, FR-52..56) — the default path

Every agent gets an **exchange directory** (`agent.exchangeDir` → `<cwd>/.muxeon`
→ `<queue root>/<session>/exchange`) and needs NOTHING configured — no MCP, no
hooks. Each delivered message materializes as
`<exchange>/inbox/<id>/message.json`, and the injected text is a self-sufficient
instruction telling the agent the contract:

- write the answer into `reply.md` next to `message.json` (plain text/markdown),
  **in the same language as the request** (mirror request language; the
  instruction text itself is always English — an invariant protocol surface);
- any **other files** created in that folder go back to the sender as
  attachments (capped at 25 MiB each);
- **delete `message.json`** as the **very last step** — deleting it ends the
  turn immediately (file-detect, FR-53), so anything written afterwards is no
  longer collected; an agent that forgets to delete is still finished by the
  output detector (§5.2).

The collected reply routes back to the sender as the agent's own message
(`<id>:reply`); with no `reply.md` the console-scrape/nudge chain (FR-47/45)
applies as before. To **initiate** a send (not a reply), the agent drops a file
into `<exchange>/outbox/`:

```jsonc
// <exchange>/outbox/anything.json
{ "to": "writer", "payload": "текст", "files": ["report.pdf"] } // files optional, cwd-relative
```

The system picks it up (cadence `outboxPollMs`), validates the topology edge and
file containment, and routes it as the folder's owner. A refused message comes
back as `<name>.rejected.json` in the same folder with a logged reason.

#### Receipts: a message that asks for nothing (§13.7, FR-180)

Every delivered message carries a reply contract, so a receipt ("ok", "принято",
"closing this") earns a receipt back, which earns another one — a live park
measured three rounds of that, each one occupying a WIP slot of the agent it
interrupted. Telling the recipient "no need to answer" in the text does not help:
what the recipient acts on is the contract, and the contract asks.

The sender ends it. Any producer can mark a message as a **notice**:

```jsonc
// MCP:    send({ to: "tl", payload: "принято", replyTo: "<turn id>", expectsReply: false })
// outbox: { "to": "tl", "payload": "принято", "expectsReply": false }
// admin:  POST /signals/send { "from": "dev1", "to": "tl", "payload": "принято", "expectsReply": false }
```

```bash
muxeon signals send --from dev1 --to tl --no-reply "принято"
```

The recipient then reads the attribution, your text and one closing line — *"no
reply is expected"* — and is given **no reply path at all**: no `message.json`
folder, no file contract, no `send` hint. No reply window is armed either, so the
console-scrape and the reply-nudge (FR-47/FR-45) stay silent. There is no middle
setting ("answer only if you have something"): naming a path is asking, so the
contract is either stated exactly once or not stated at all.

Two boundaries worth knowing:

- A notice still **occupies a queue slot** until the recipient reads it — the
  flag removes the round trip, not the delivery. WIP and pause refuse it exactly
  like any other message, and the refusal is returned to the sender.
- `reply.md` carries no flag and will not get one: a second reserved name in the
  turn folder would be a second named reply path. An agent on the file contract
  sends its receipts through `outbox/` instead (the drop above), which also
  counts as its answer for the turn.

#### The compact form for agents with MCP (§13.6, FR-156/FR-157)

The file contract costs the agent **two extra model round-trips** at the end of
every turn (write `reply.md`, then a second call to delete `message.json`), and
the answer only leaves once the turn has ended. So when an agent has a **live**
agent-plane session (§3.2), Muxeon injects a shorter instruction instead: reply
with **one** `send(to, replyTo)` call, which delivers the answer *and* ends the
turn. Nothing else changes — `message.json` is still materialized, and a long
payload still lives only in that file.

You configure nothing for this. The choice is made **per message, at injection
time**, from whether that agent's MCP session is connected *right now*: unplug
the shim and the next message arrives with the file contract again, with no
config edit and no restart. A merely *configured* MCP server does not count —
only one that actually connected.

The two forms are never mixed. An instruction offering a fallback path gets both
used, and the sender receives every answer twice (this happened in production).
So the compact form does not mention the file path **at all — not even to forbid
it**: a prohibition still teaches the alternative, and it would be the only place
an agent on the compact contract could hear that `reply.md` exists. It says
"leave the message folder untouched" instead, which covers writing and deleting
without naming either. What actually guarantees the single answer is structural:
a turn closed by `send` is not collected from the exchange at all.

Override per agent when you need to:

```jsonc
{ "name": "researcher", "type": "claude", "tmux": "researcher-s",
  "replyVia": "auto" }   // "auto" (default) | "exchange" | "mcp"
```

`"exchange"` is the safe pin — it keeps an agent on the universal path even with
MCP up, which is what you want if that agent's shim is flaky: the liveness signal
is only true at injection time, and a client that dies mid-turn leaves the compact
form with nowhere to answer. `"mcp"` forces the compact form for a client the
server cannot observe.

Two things worth knowing about `send` as a turn-ender: it closes the turn only
after the message was actually **accepted** (a WIP-limit or paused-recipient
refusal leaves the agent holding the floor, so it can retry), and it closes only
the **caller's own** turn. The receipt carries `turnClosed` whenever the call had
a `replyTo`.

**Attaching files (FR-159).** The compact form has no folder to leave artifacts
in, so `send` carries them itself:

```jsonc
send({ to: "tl", replyTo: "<id>", payload: "готово",
       files: ["report.pdf", "out/chart.png"] })   // absolute, or relative to the agent's cwd
```

They arrive exactly as any other attachment — the recipient sees `[attachment]
name (mime) → <path>` and the bytes land in the blob store. The rules are the
outbox's, because it is literally the same ingest: a path must resolve **inside
the agent's own cwd or exchange dir** (§8.7, symlinks resolved), each file is
capped at 25 MiB, and it is **all-or-nothing** — one bad path fails the whole
call with `ATTACH_FAILED` and nothing is delivered. That ordering is deliberate:
an answer that arrives without the report it promised is worse than an error the
agent can see and retry.

### 3.2 Optional acceleration: connecting an agent to the agent-plane MCP (§8.6, FR-44)

The MCP client is **no longer required** for replies (before §13 an agent
without one was receive-only). It remains useful for mid-turn
reactions/progress, `get_status`, `get_screen` (read a neighbour's console as
text — see below) and tool-style sends — and it is what earns an agent the
compact reply contract above, which is the cheapest way to shorten the gap
between "the agent finished thinking" and "the sender has the answer".
Connecting it is the **owner's deliberate action** — Muxeon never touches agent
configuration (FR-11b). Step by step:

1. **Prerequisites.** `server.mcp` must not be `false` in `muxeon.config.json`
   (default `true`); know the agent's **topology name** (`agents[].name`) and
   its workspace (`agents[].cwd` — the dir its CLI runs in) and `server.port`.
2. **Register the shim** in the agent's own MCP-client config. A CLI agent's
   native MCP client cannot declare the agent's topology name at `initialize`,
   so use the shipped stdio-shim. For claude/openclaude — `.mcp.json` in the
   agent's workspace (MERGE with existing `mcpServers`, don't clobber them; use
   an absolute path to the shim):

   ```jsonc
   {
     "mcpServers": {
       "muxeon": {
         "command": "bun",
         "args": ["/path/to/muxeon/packages/server/src/mcp/shim.ts"],
         "env": {
           "MUXEON_AGENT_NAME": "researcher",            // agents[].name, EXACTLY
           "MUXEON_MCP_URL": "http://127.0.0.1:8080/mcp" // server.port
         }
       }
     }
   }
   ```

3. **Restart the agent** so its client picks the config up: `muxeon restart
   <name>` (CLI §4) or restart its CLI inside the tmux session by hand. A
   mid-turn restart re-sends the in-flight message after the agent is back
   (§10.9). (This is needed once, to load `.mcp.json` — NOT after every server
   restart; see the durability note below.)
4. **Verify.** The agent now sees the §8.6 read/route tools
   (`whoami`/`list_peers`/`send`/`get_status`/`get_history`/`get_screen`): in its
   session run `/mcp` (the client's server list) or ask it to call `whoami` — the
   echo must be the topology name. On the server side a rebind under an existing
   name logs `identity … taken over` (FR-44b).

**How long has it been like that (the session clock, FR-194…FR-196).** A status
says WHAT a neighbour is; the clock beside it says FOR HOW LONG. `get_status`
returns `startedAt`/`uptimeMs` (when the current session came up — read off tmux
for a session Muxeon merely attached to, so it survives a coordinator restart) and
`lastActivityAt`/`quietForMs` with `lastActivity` naming the newest signal and
`signals` breaking the stamps down by source: `transport` (a message routed to or
from it), `turn` (a turn started or ended), `tokens` (its console token gauge
moved — the one sign of an agent working on its own local task, available for
types with token tracking on, §12.8), `session` (it came up). `list_peers` carries
the two durations on every agent row, so "who in my neighbourhood has been quiet
longest" costs one call. Unknown fields are ABSENT, never zero — and
`observedSince` tells you when this coordinator started watching, so "quiet for
two days" is never confused with "we booted two minutes ago". A `busy` peer whose
token gauge has not moved in an hour is the classic wedged turn; an `idle` peer
quiet since yesterday is simply forgotten. The idle auto-teardown clock (FR-92)
is a SEPARATE clock and is not affected by any of this.

**Watching a neighbour's console (`get_screen`, FR-147).** Every agent may read
the **visible terminal pane** of any agent it has a topology edge with, as plain
text — the same capture that primes the panel's console (§8.1c). It answers "what is this
peer actually doing" when `get_status` only says `busy`: which prompt it sits on,
what it printed last, whether it is waiting for input. The edge is the whole
gate — no grant to configure, symmetric with being allowed to talk to it. It is
**read-only**: nothing is typed, sent or changed. `historyLines` (default 0, max
500) adds scrollback above the visible screen. A peer with no console (a person,
a group, a tag) answers `NOT_CAPTURABLE`, a peer with no live session
`AGENT_DOWN`, a non-neighbour `UNKNOWN_PEER`. The text is scrubbed of resolved
`$env` secrets before it leaves the server (§8.7) — but remember that whatever is
on an agent's screen becomes readable by its neighbours: that is what the edge
now means.

**Durable across server restarts (FR-89).** The shim is a self-healing stdio
interface: it connects to the agent-plane lazily and reconnects on any upstream
failure, so a Muxeon **server** restart (a deploy) no longer severs agents — you
do NOT need to `muxeon restart <name>` afterwards. The next tool call simply
re-initializes (the old session 404s, the shim re-handshakes); during the blip
`get_status`/`send` return a retryable `UPSTREAM_UNAVAILABLE`, and `tools/list`
serves the last-known set. A shim started **before** the server warms up in the
background and surfaces the tools (`tools/list_changed`) once the server appears.

**Supervised, not merely repaired-on-demand (FR-158).** The shim keeps probing
after that first connect — one cheap `tools/list` every `MUXEON_SHIM_PROBE_MS`
(default 30s, `0` disables), which travels the same path as a real call and so
re-handshakes a session the server restart invalidated.

This matters because of the reply contract (§3.1): the compact form is chosen
only for agents holding a **live** session. Repair driven by the next tool call
would deadlock — a restart kills every session, each agent is handed the file
contract, the file contract never touches MCP, so nothing reconnects and the
whole park silently stays on the file path. We found this on a real deploy; the
supervision loop is what closes it. There is no event-driven alternative: the
plane answers with plain JSON, so no stream exists whose close could be noticed.

One consequence to plan for: **the shim only updates when the agent's session
restarts.** After deploying a Muxeon version that changes the shim, restart the
agents once (`muxeon restart <name>`); from then on coordinator restarts need no
intervention at all.

**Operational notes.** A crashed agent/shim does NOT lock its name: a new
`initialize` under the same name takes the identity over (FR-44b); the same log
line is your trace of a duplicate-name misconfiguration (two live agents
claiming one name). The shim bypasses local `*_PROXY` interception itself
(re-exec with a clean env).

**Disconnecting** is the reverse: remove the `muxeon` entry from the agent's
`.mcp.json` (delete the file if it held nothing else) and restart the agent.
The exchange path (§3.1) keeps working either way.

## 4. Operator CLI (§7.4/§8.5)

The CLI talks to the loopback HTTP-admin on `server.port` (`/admin`). It reads
the port from the discovered config (`--config <path>` to point elsewhere) or
takes `--url http://127.0.0.1:8080/admin` explicitly.

```
muxeon agents                                  # list: name (session): status [paused]
muxeon provision|kill|restart <agent>          # lifecycle (§4)
muxeon pause|resume <agent|user>               # block/unblock message delivery (§16/§17.8)
muxeon channels                                # operator bindings + deliver status
muxeon signals send --from <node> --to <node> [--id <id>] [--reply-to <id>] <text…>
muxeon queues peek <participant>               # pending/ + cur/ records
muxeon queues cancel <participant> <id>        # remove from pending (cur is refused)
muxeon queues requeue <participant> <id>       # failed/ → pending tail, same id
muxeon routines list [<owner>]
muxeon routines get|delete|enable|disable|run-once <owner> <id>
muxeon routines put <owner> <id> <file.md>
muxeon schedules list [<agent>]                # deferred self-chains agents armed (§21)
muxeon schedules cancel <agent> <id> [<index>] # …disarm one item, or the whole chain
muxeon hash-password [--stdin]                 # argon2id hash for users[].auth (§17.4)
muxeon voice fetch [<lang>…]                   # the browser's speech recognizer (section 12)
muxeon voice check                             # is the voice mode ready; tries the synthesis
muxeon config show [--origin] | check          # the settings in force (section 2.1)
```

Notes:

- `kill` is the interrupt: it works mid-turn; the in-flight message stays in
  `cur/` and is re-sent after `restart`/`provision` (at-least-once, §10.9).
- `provision`/`restart` and queue mutations run **inside the session's own
  loop** between turns — a mid-turn restart waits for the current turn.
- `requeue` of an id already in the done/ window is an explicit no-op.
- `signals send` requires `--from` to be an existing agent/operator (§8.7).
- `hash-password` needs **no running server and no config**: it reads a password
  without echoing it (or from stdin with `--stdin`) and prints the hash to paste
  into `users[].auth.passwordHash`.
- `pause` blocks the **transport**, not the agent: the session keeps running,
  slash commands and lifecycle still work, and a turn already in flight finishes.
  Anyone sending to a paused agent is refused **immediately** (`AGENT_PAUSED`,
  HTTP 409 on the admin plane) and **the message is discarded** — senders must
  retry after the resume, nothing is queued up behind the pause. Whatever was
  already queued stays put and drains on `resume`. The flag is recorded in
  `<config_dir>/state/paused.json`, so it survives a restart; `muxeon agents`
  and the panel both mark it. A **user** can be paused too (§17.8) — that is
  Do-not-disturb: everything from others is refused, their own notes to self
  still land.

## 5. Routines (§6)

A routine is a Markdown file with YAML frontmatter; the body is the signal text
sent to the agent:

In the panel: **Administration → Routines**. Give it a name, choose the agent, write what
to do, pick the time and who gets the result. The page shows the next three runs, counted
by the server. *Save* works at once, without a restart and without *Apply*. The list says
when each routine runs next and how its last run ended; the switch turns it off.

The same as a file:

```markdown
---
id: nightly-report
title: Nightly report     # optional; what people see instead of the id
schedule: "0 9 * * *"     # cron, or the literal "once"
at: "2026-07-01T09:00:00" # optional, for schedule: once
tz: "Europe/Moscow"       # optional IANA zone (default UTC), DST-aware
target: writer            # optional; default = the owning agent (self)
report: alice             # optional; who gets the agent's answer
enabled: true
---
Compile the nightly report.
```

Two locations, merged by id (§6.2):

- **central** — `<config_dir>/routines/<agent>/*.md`, owned by the operator
  (this is what the CLI CRUD edits);
- **cwd** — `<agent.cwd>/.muxeon/routines/*.md`, versioned with the agent's
  repo.

Central wins a collision — in particular a central `enabled: false` is the
kill-switch for an agent-native routine. The panel never writes into an agent's folder:
switching off or changing such a routine makes a central copy, *Return as it was* deletes
the copy.

**The answer.** With `report` the agent's answer goes to that participant, marked with the
routine's title; the recipient must be connected with the one who does the work. Without it
a routine for the agent itself asks for no answer, and a routine with a `target` is answered
to its owner.

**When it does not run.**

- Missed ticks during server downtime are skipped, never replayed; after a gap (the machine
  slept) only the latest one runs. A `once` routine survives restarts as "done".
- Switching a routine on, or changing its schedule or time zone, counts from that moment.
  A `once` routine with a new time runs again.
- While the previous message of a routine still waits or is being worked on, the new run is
  skipped, and the list says so.

Without `tz` the time is UTC. (Up to 0.1.38 it was the time zone of the machine: if you have
files without `tz`, add it.)

An edit of a file by hand takes effect within one re-scan interval (default 30s). A schedule
that cannot be read, a missing connection or an empty text is refused by the panel and by
`routines put`; a broken file is listed on the page with the reason. `run-once` (*Run now*)
fires immediately, ignores `enabled: false`, and does not touch the schedule.

## 6. Queues on disk (§5.3, NFR-9)

Everything is inspectable under `<root>/<session>/`:

```
tmp/      in-progress writes        pending/  the queue (FIFO by filename)
cur/      the ONE in-flight record  done/     archive = the dedup window
failed/   render/inject errors (requeue-able)
```

`done/` and `failed/` are pruned by `retain.age`/`retain.count`; blobs under
`<root>/blobs/` are garbage-collected once unreferenced and older than
`retain.age`. Editing queue files by hand while the server runs is unsupported
— use `muxeon queues …`, which serializes through the owning dispatcher.

## 7. Troubleshooting

| Symptom | Likely cause / action |
|---|---|
| Agent shows `down` at boot | tmux session absent — `muxeon provision <agent>` (needs a `provision` block) or start the session and `restart`. |
| Agent stuck `busy` | The turn never finished (no per-message timeout in baseline) — `muxeon kill <agent>` then `restart`; the in-flight message is re-sent. |
| Operator gets no replies | `muxeon channels` — `pending` means the connector has not registered its deliver port; for telegram the bot cannot initiate: write to it once first. |
| Message sits in `pending/` | Recipient down or busy — queues drain on idle; `muxeon queues peek` to confirm. |
| "no topology edge" errors | Add the edge in `topology`: in the panel it works at once (§2.2); after an edit of the file by hand, restart the server or apply it in the panel. |
| A routine never fires | Administration → Routines: the page shows the next run, how the last one ended and what is wrong with the file. |

## 8. Web panel (`webchat`, §12)

A ChatGPT-style chat with any topology neighbor of the panel's operator: text,
files, voice notes (microphone), photos/clips (camera); per-agent history with
live status and message-lifecycle ticks. It runs on its **own port** and is
meant to face the internet only through a TLS reverse-proxy.

The topbar shows the instance label next to the logo and the browser tab reads
`<name> - Muxeon`, where `<name>` is the optional top-level `name` (§2) or, when
omitted, the server's hostname — handy for telling apart several panels.

Each chat's actions menu (the ⋮ kebab) carries **Pause / Resume** (§16): a
reversible switch — no confirm step — that blocks message delivery to that agent
while leaving its session and console alone. A paused agent is marked in the
sidebar (the status line reads `paused`, the dot goes hollow, the row dims; the
real session status stays in the row's tooltip) and in the chat header, and the
composer explains that messages will be rejected rather than queued. The marker
is server state, so every open tab reflects a flip within a poll tick.

The **Settings** page has a build-info footer (FR-91): the server version, the
deployed commit, and its date (the server runs from source, so "build time" is
the HEAD commit's date). It is served behind auth, so it never leaks the version
to unauthenticated visitors; a non-git deployment simply shows the version.

Two sidebar affordances are worth knowing about, both off by default and both
switched in Settings → Panel (or from a pinned toolbar button):

- an **agent filter** above the peer list — a name field plus an All/Online
  switch. It applies only while its panel is on screen, and both halves now
  survive a reload, so the sidebar you left is the sidebar you come back to. That
  is safe precisely because a restored filter always returns together with the
  field, the lit side and the "showing N of M" counter that explain the shortened
  list;
- the **Transport** entry — the server-wide journal, admin-only (§17).

Everything the panel remembers about your view — theme, auto-scroll, sidebar
layout, the filter, the pinned toolbar, the prompt-rack switch — lives in your
browser's `localStorage`, never on the server. Another browser starts from the
defaults.

### 8.1 Configuration (§12.2)

```jsonc
{
  "name": "web",                    // the binding key for users[].channels (§17.2)
  "type": "webchat",
  "auth": { "mode": "users" },      // identities = the users bound to this channel
  // legacy alternative, mutually exclusive with the two lines above:
  //   "bindOperator": "operator-web",  // its topology edges = the visible agents (§10.2)
  //   "auth": { "password": { "$env": "MUXEON_WEB_PASSWORD" } },  // $env only
  "port": 8091,                     // REQUIRED, ≠ server.port
  "bind": "127.0.0.1",              // default; keep loopback, proxy from outside
  "upload": { "maxBytes": 26214400, "mime": ["image/*", "audio/*", "video/*",
              "application/pdf", "text/*"] },                 // defaults shown
  "history": { "retain": { "age": "90d", "count": 10000 } }   // defaults shown
}
```

`defaultTarget` is rejected here — the recipient is always chosen in the UI.
Chat history lives in `<config_dir>/webchat/history/<user>/<agent>.jsonl`
(append-only; survives restarts; pruned by `history.retain`; its blob
references keep media alive past the queue's `done/` window).

**Raw mode (§14, FR-88) — a terminal turn through the queue.** The panel no
longer offers it: the **console** (§8.1c) gives you the agent's real terminal, so
a second, weaker way to type into the same pane was UI with no purpose. The
transport modifier itself stayed and is reachable from a script:
`POST /api/send {"to": "<agent>", "id": "<uuid>", "text": "…", "raw": true}` —
the text reaches the terminal **as-is** (no protocol wrapping) and the **console
snapshot** comes back as the reply, rendered monospace in the chat. Media is not
allowed in this mode (the server rejects `blobs`). Unlike the console, it goes
through the normal queue (one turn at a time), so it never collides with a
running turn — that is the reason to reach for it instead of typing. By default
the capture stabilizes and snaps the visible pane; to customize it (e.g. navigate
a pager before snapping) set a key-DSL rule — the SAME grammar as slash-command
`keys` (FR-80) — per type or per agent:

```jsonc
"types": { "claude": { "raw": { "keys": "capture" } } }   // default = stabilize + capture
// "agents": [{ ..., "raw": { "keys": "C-b capture q" } }]  // per-agent override
```

Raw mode is direct terminal access for the (already trusted, loopback+auth)
operator; it adds no new capability to agents (the flag is operator-side only).

### 8.1a Many people on one stand: `users[]` (§17)

Since §17 the panel can carry **named people** instead of one shared login. A
user is a full transport participant: their own topology edges, their own
pseudo-session queue, their own history, and — optionally — their own telegram
or slack identity.

```jsonc
{
  "users": [
    {
      "name": "alex",                    // one namespace with agents/groups/tags
      "title": "Alexander",             // optional label in the panel (name in the tooltip)
      "color": "#4488ff",                // optional accent, like an agent's
      "role": "admin",                   // "admin" | "user" (default) — see below
      "group": "managers",               // optional; a broadcast to the group reaches them
      "tags": ["leadership"],            // optional; same rules as an agent's
      "auth": { "password": { "$env": "MUXEON_ALEX_PASSWORD" } },
      "channels": { "web": true, "tg-main": { "alias": "alex_tg" } }
    }
  ],
  "channels": [
    { "name": "web", "type": "webchat", "port": 8091, "auth": { "mode": "users" } },
    { "name": "tg-main", "type": "telegram", "token": { "$env": "TG_TOKEN" } }
  ],
  "topology": { "alex": ["researcher", "kim"] }
}
```

- **`channels[].name`** is the stable instance name and the key of a user's
  binding; it defaults to the `type`, which is enough while there is only one
  channel of that type. Naming them lets you run two telegram bots side by side.
- **Passwords** (`auth`, exactly one of the two): `password` — a literal or an
  `$env` reference — or `passwordHash`, an inline argon2id hash produced by
  `muxeon hash-password` (works offline, reads the password without echoing it).
  A literal password is allowed but warns at boot.
- **Roles** are a panel capability, never a transport ACL: who may talk to whom
  is the topology and nothing else. `admin` additionally sees the Transport
  journal and may toggle another user's Do-not-disturb.
- **Self-chat**: you are a row of your own sidebar, listed and sorted among the
  others and rendered exactly like any other person — presence dot, last-message
  preview, unread badge, your group, the same actions menu. Notes to yourself
  plus everything addressed to you. It always works — self-delivery needs no
  edge — and writing to yourself counts as activity, so your own dot turns
  online just like anyone else's.
- **Do not disturb** (§16 for people): you can pause yourself, an `admin` can
  pause anyone. While paused, messages from others are rejected (not queued) —
  your own notes still land.
- **Presence**: a user shows online while their last outgoing message is younger
  than `server.presenceTtl` (default `15m`); it is derived, never set by hand.
- **External channels**: an inbound telegram/slack message is attributed to the
  user whose `alias` matches the sender — an unlinked account is refused politely
  and never reaches the transport. Addressing inside the channel: a mention of
  another bound user, else an `@name` of one of your peers, else it is a note to
  self. Outbound messages fan out to **every** channel you are bound to; the
  panel history is the durable copy, a channel push is best-effort.

The legacy `bindOperator` shape keeps working unchanged (with a deprecation
warning once `users[]` exists), so migration is a config edit, not a data move:
keep the operator's name as a user name and the history/queue stay where they
are.

**Agent initiative without a recipient (§17.11).** An outbox file (§13.4) with
no `to` is fanned out to every `role:"admin"` user — one addressed copy each.
With no admins configured, `to` stays mandatory and such a file is rejected as
before.

### 8.1a2 The session clock: how long, not only what (§5.5, FR-197, FR-234)

Hover the dot, the name or the status in an agent's header: "session up for 3d ·
last sign of life 2h ago (tokens)". The status names the state, these two spans
name its duration. On a phone they are two rows of the agent card (§8.1a3).

One case is printed in the header itself: a `busy` agent with no sign of life for
**10 minutes or more** wears a `quiet 12m` mark — that is a turn that has probably
stopped moving.

The signal in brackets is the newest one: a routed message, a turn boundary, or the
token gauge moving (§12.8 — the sign of an agent working on its own local task, with
nothing crossing the transport). Two honest details: a `down` agent has no uptime to
report, and when the coordinator has witnessed nothing since it started, the span is
a floor — `≥12m` — and the tooltip says so in words. A person has no session and no
clock.

### 8.1a3 On a phone (§25, FR-236…FR-238)

A window up to 720px wide gets the phone layout, whatever the device. One screen
shows one thing: the list, or a chat, or a page; `‹`, the browser's back button and
the back gesture all return to the list. An open menu is closed by "back" first.

- **The header** holds the name, `status · topic`, the context percentage and `⋮`.
  Tap the name or the percentage for the agent card: the token histogram, the
  context, the session clock. The message filter is in `⋮`.
- **A message** shows its actions when tapped: reply, read aloud, copy, and the rest
  under "More". Tap again to put them away.
- **Enter** is a new line where the pointer is a finger; the button sends.
- **Home screen:** use "Add to Home Screen" in the phone's browser — the panel then
  opens without an address bar. It still needs the network, and it sends no push
  notifications.

The microphone and the voice mode need HTTPS, like everywhere outside `localhost`.

### 8.1b Token accounting: the context meter in the chat header (§12.8, FR-103)

The header of an agent chat can show how loaded that agent's context is: a spend
histogram across the last 24h, and — pinned right — a health orb with the
percentage of the ceiling. **Hover the orb for the exact count and the ceiling it
is a percentage of**.

The histogram is drawn on a grid of real time: every column takes a **5px slot,
always**, and a stretch with no samples leaves an empty slot of the same width, marked
by a faint dot on the baseline —
so distance across the histogram means elapsed time, not "how many samples there
happen to be". The recent per-minute zone (purple) always covers its whole
`minuteSpan`, so it keeps one width; the older per-hour zone (blue) takes
whatever width is left and shows as many hours as fit, dropping the oldest
first — narrow the window and you lose deep history, never the last hour of
detail. The drawing hugs the right edge, next to the orb, so "now" is always in
the same place.

**Where the number comes from — and what that implies.** Muxeon does not talk to
any vendor API and counts nothing itself. It periodically captures the agent's
tmux pane and reads the context gauge **the CLI already prints in its own
terminal**. Two dialects are recognised:

| CLI | What the pane must show | Example |
|---|---|---|
| Claude Code | `<n> tokens` | `61245 tokens` |
| Codex | `<n>[.d][K\|M] used` | `230.4K used` |

Both print this natively, so usually nothing extra is needed. But the rule that
matters is: **if the number is not on screen, it is not counted.** A `down` agent
has no pane and is skipped, so gaps in the histogram are honest — they mean "not
observed", not "spent nothing".

#### Making sure the gauge is actually on screen

**First, check.** One line tells you whether an agent is countable at all — run it
against the agent's tmux session and look for a match:

```sh
tmux capture-pane -t <session> -p | grep -oE '[0-9][0-9, ]*[[:space:]]*tokens|[0-9.]+[KM]?[[:space:]]*used' | tail -1
# claude → "61245 tokens"      codex → "202K used"      no output → nothing to count
```

**The exact shape the parser accepts** — worth knowing before you write your own
status line, because two details are easy to get wrong:

- **Claude dialect — `<n> tokens`:** a **plain integer** right before the word
  `tokens` (thousands separators are fine). A fractional or `k`-suffixed number is
  **deliberately ignored**: `↓ 7.1k tokens` is the streaming counter of one
  response, not the context gauge, and counting it would be wrong.
- **Codex dialect — `<n>[.d][K|M] used`:** here the `K`/`M` suffix **is** part of
  the gauge and scales the number; a decimal point is fine (`23.4K used`). The
  distinct word `used` is what keeps the two dialects from colliding.
- **The bottom-most match wins.** Both dialects are scanned across the whole pane
  and the lowest match on screen is taken — that is the live gauge. So a custom
  status line must sit at the bottom, and nothing below it may accidentally match.

**If your CLI does not print it,** add a status line that does; the parser looks at
the shape, not at who wrote it. For Claude Code that is `statusLine` in the agent's
`settings.json` — the command receives a JSON blob on stdin and whatever it prints
becomes the bottom line:

```jsonc
// ~/.claude/settings.json (or the agent's project-level settings)
"statusLine": { "type": "command", "command": "bash ~/.claude/statusline-command.sh" }
```

The only requirement is that the output contains the count in one of the shapes
above — e.g. ending the line with `… 61245 tokens`. Print a plain integer: a `k`
suffix would put you in the ignored streaming form.

**The type selects the config block, not the dialect.** Both dialects are always
scanned, whatever `agents[].type` says — so an agent declared `auto` that happens
to run Codex is counted correctly, as long as its type has a `tokens` block.
Verified on the live stand: `sherlock` (`type: "claude"`) reports `61245 tokens`,
`dev1` (`type: "auto"`, running Codex) reports `202K used`.

**Switching it on** — per agent *type*, in `types.<type>.tokens`. There is no
per-agent switch: the gauge format is a property of the CLI, not of the agent.

```jsonc
"types": {
  "claude": {
    "tokens": {
      "enabled": true,          // default true when the block is present
      "sampleEvery": "60s",     // pane capture cadence
      "minuteSpan": "60m",      // per-minute detail depth; older folds into hourly maxima
      "maxThreshold": 1000000   // the ceiling = 100% / red on the orb
    }
  }
}
```

**No `tokens` block ⇒ the type is not tracked** and the meter simply does not
render for its agents — that is the default, not a misconfiguration.

`maxThreshold` is yours to set: it is the denominator of the percentage and the
red end of the colour scale, not a limit Muxeon enforces. Nothing is throttled or
refused when it is crossed — the orb just goes red and the percentage passes
100%. Set it to the context window you actually want to stay under.

Cost is one `capture-pane` per tracked agent per `sampleEvery`, and the series is
persisted (two small JSON files per session) so a restart does not lose history;
a 24h window is retained.

### 8.1c The agent's console in the browser (§12.9, FR-160)

The chat's ⋮ menu carries **Console** for every local agent. It opens a real
terminal — not a picture of one: the popup is a full emulator attached to the
agent's tmux pane, so you both **see** what the agent sees and **type into it**,
with the same effect as sitting at the machine. Ctrl-C interrupts, arrows walk
the history, Tab completes, paste pastes, `vim` and full-screen TUIs render.

What it is wired to:

- **Output** — a tmux *control-mode* client (`tmux -C attach-session`) attached
  read-only and with `ignore-size`, so the browser is invisible to the session:
  it never joins the window-size calculation and cannot reflow the agent's
  screen. The popup opens with the pane's scrollback already painted.
- **Input** — plain `send-keys`, the very path the coordinator uses to inject
  messages (§4). The console gives a new place to type from, not a new way into
  the pane.
- **Size** — the agent's, mirrored. The font scales so that grid fills the popup;
  "Full screen" grows the popup, not the terminal. If you want a bigger grid,
  resize the agent's own tmux window.
- **The window behaves like a window.** Double-click the title bar to zoom it and
  back (the same state the ⤢ button owns), and drag the title bar to move it out
  of the way of the chat underneath. It cannot be dragged out of reach: the box
  goes anywhere it still fits on screen and no further.
- **The keyboard is the terminal's.** Esc goes to the pane (it is a key an agent
  CLI needs), so the popup closes with ✕ — and a click on the backdrop does
  nothing on purpose: a stray click must not tear down a console you are working
  in. Copy/paste keep their platform shortcuts (⌘C/⌘V, Ctrl+Shift+C/V).

Who may open it: the same gate as every other console action — an authenticated
panel identity plus a **topology edge** to that agent (§10.2). It is exactly the
authority raw mode (§14) carried before it and the lifecycle actions carry; if you do not
want someone typing into an agent, do not give them the edge.

Two things to keep in mind:

- **You are a second pair of hands on one keyboard.** Typing while the agent is
  mid-turn is the same as typing at its real terminal: it lands in whatever the
  CLI is doing. The queue discipline (§10.1) governs *messages*, not keystrokes.
- **Everyone attached sees the same pane.** Two panels, plus whoever is attached
  to the session in a real terminal, share one console — as they always did.

Closing the popup detaches immediately; nothing keeps running in the background.
If the agent's session dies (a restart, a shutdown), the console says so and
offers **Reconnect**. The read-only text capture is still available for scripts
as `GET /api/agents/:name/screen` — that is what `get_screen` (FR-147) hands an
agent, and it needs no socket.

> Behind a reverse-proxy the console needs the same WebSocket upgrade the push
> feed does (§8.3) — and a `proxy_read_timeout` long enough that a *quiet*
> console is not dropped mid-session (an idle terminal sends nothing).

### 8.1d Reactions on messages (§19, FR-161…FR-168)

A reaction is a **mark on an existing message** instead of a new message: hover a
bubble, press the smiley, pick an emoji. For a person that is the familiar
gesture. For an **agent** it is more: the reaction delivers the text *you* wrote
for that emoji, with `replyTo` pointing at the very message it marks — so "🔁"
can mean "redo the result of that message and say what changed", and the agent
gets the instruction with its context already attached, without costing anyone a
turn of conversation.

The palette is **closed by your config**: there is no free-emoji input, because an
undeclared emoji would have no text for an agent, no category and no meaningful
place in the frequency-ordered *Recent* block.

#### The config block

Top-level `reactions`, next to `agents` / `groups` / `users` — it is shared by the
panel and the agent plane, so it belongs to no channel. Copy this, keep the keys
you want, and edit the texts: **`agentMessage` is what an agent actually reads.**

```jsonc
{
  "reactions": {
    // Picker blocks, in this order. `title` is the heading; absent ⇒ the name.
    "categories": [
      { "name": "feedback", "title": "Feedback" },
      { "name": "work",     "title": "Rework" },
      { "name": "process",  "title": "Process" },
      { "name": "mood",     "title": "Mood" }
    ],
    "items": [
      // --- plain acknowledgements: a notice, no answer expected ---------------
      { "key": "ok", "emoji": "👍", "label": "Accepted", "category": "feedback",
        "agentMessage": "The operator marked this message as accepted. This is a notice; no answer is needed." },
      { "key": "thanks", "emoji": "🙏", "label": "Thanks", "category": "feedback",
        "agentMessage": "The operator thanks you for this message. A notice; no answer is needed." },
      { "key": "celebrate", "emoji": "🎉", "label": "Great", "category": "feedback",
        "agentMessage": "The operator is happy with the result in this message. A notice; no answer is needed." },
      { "key": "seen", "emoji": "👀", "label": "Looking", "category": "feedback",
        "agentMessage": "The operator has seen this and is looking into it. Carry on; no answer is needed." },

      // --- instructions: real work, so they ASK for an answer ----------------
      // `expectsReply: true` makes the delivery an ordinary turn with a reply
      // contract; without it the agent is told explicitly not to answer.
      { "key": "redo", "emoji": "🔁", "label": "Redo", "category": "work", "expectsReply": true,
        "agentMessage": "The result in this message is not good enough. Re-read the original requirement, find the weak spot and do it again. In your answer say what changed and why the previous attempt did not fit." },
      { "key": "shorter", "emoji": "✂️", "label": "Shorter", "category": "work", "expectsReply": true,
        "agentMessage": "Too long. Say the same thing three times shorter, without losing facts and without preamble." },
      { "key": "details", "emoji": "🔍", "label": "More detail", "category": "work", "expectsReply": true,
        "agentMessage": "I need the details of this message: what exactly was done, in which files, how it was verified, what is left." },
      { "key": "verify", "emoji": "🧪", "label": "Verify", "category": "work", "expectsReply": true,
        "agentMessage": "Check the claims in this message against facts — run the tests, read the logs and the files — and answer with the result of that check, not a restatement." },
      { "key": "bug", "emoji": "🐛", "label": "Broken", "category": "work", "expectsReply": true,
        "agentMessage": "What this message claims does not work. Reproduce it, find the cause, fix it, and answer with the analysis: cause, fix, evidence." },
      { "key": "document", "emoji": "📝", "label": "Write it down", "category": "work", "expectsReply": true,
        "agentMessage": "Record the content of this message in the project documentation following the repository's rules, and answer with where you put it." },
      { "key": "question", "emoji": "❓", "label": "Unclear", "category": "work", "expectsReply": true,
        "agentMessage": "The main point of this message is unclear. Explain it simply, step by step, without jargon." },

      // --- process: instructions that need no receipt ------------------------
      { "key": "urgent", "emoji": "⚡", "label": "Urgent", "category": "process",
        "agentMessage": "This has become the priority: work on it before your other tasks. No receipt needed — a result is." },
      { "key": "hold", "emoji": "⏸️", "label": "Hold", "category": "process",
        "agentMessage": "Pause the work on this message until further notice. Do not start anything; no answer is needed." },
      { "key": "closed", "emoji": "✅", "label": "Closed", "category": "process",
        "agentMessage": "The question in this message is closed. No need to return to it; no answer is needed." },

      // --- mood: no agentMessage at all ⇒ the coordinator's own short notice --
      { "key": "fire", "emoji": "🔥", "label": "Fire", "category": "mood" },
      { "key": "mindblown", "emoji": "🤯", "label": "Unexpected", "category": "mood" },
      { "key": "smile", "emoji": "🙂", "label": "Smile", "category": "mood" },
      { "key": "meh", "emoji": "😐", "label": "Meh", "category": "mood" }
    ],
    // Length of the frequency-ordered "Recent" block shown first; 0 hides it.
    "picker": { "recentLimit": 12 }
  }
}
```

Field by field:

| Field | Meaning |
|---|---|
| `key` | the reaction's identity — its own namespace, never an address; stored with every placement |
| `emoji` | exactly **one** grapheme (`👍`, `👍🏽`, `❤️` are one; `👍👍` is rejected at startup) |
| `label` | the picker tooltip and the popup heading; absent ⇒ the key |
| `category` | must name a declared category; absent ⇒ the item lands in a last, unheaded block |
| `agentMessage` | delivered to an agent **verbatim**, in whatever language you write it; absent ⇒ a short English notice from the coordinator |
| `expectsReply` | `false` (default) — a notice that explicitly asks for no answer; `true` — an ordinary turn with a reply contract |
| `picker.recentLimit` | how many keys the Recent block shows (default 12, `0` hides it) |

Validation is fail-fast (§7.5): a duplicate key, an undeclared category, a
two-glyph emoji or an unknown field aborts startup with the JSON pointer of the
offending entry. **No `reactions` block at all ⇒ the feature is simply off** —
no picker in the panel, and both MCP tools answer `REACTIONS_DISABLED`.

#### What happens when a reaction is placed

- **On an agent's message** — the agent receives exactly one signal
  (`kind: "reaction"`, `replyTo` = the marked message) carrying your
  `agentMessage`. With `expectsReply: false` the injected text ends with an
  explicit *"no reply is expected"* and no reply path is named at all, so a
  reaction cannot start a receipt ping-pong. With `expectsReply: true` the turn
  gets the ordinary reply contract and the answer lands in the chat.
- **On a person's message** — nothing is routed: the badge itself is the
  notification, live in every open tab of that person.
- **Repeats and self-reactions notify nobody**: the same key twice is a no-op, and
  nobody pings themselves.
- **A refused notification is reported, not lost.** If the agent is paused (§16)
  or at its WIP cap (FR-104) the reaction is still placed and the badge popup says
  why the agent was not notified.

#### In the panel

The badge shows the emoji and a **count only from 2 up**; your own reactions carry
an accent ring. Clicking a badge opens **who reacted and when**, with *Remove my
reaction* at the bottom — only your own, never someone else's (an admin included).
The picker opens with **Recent** (ordered by how often the whole stand uses each
key), then your categories in config order.

Reactions live in 1:1 chats — with an agent or with a person, notes to self
included. A group/tag broadcast feed has none (there is no single author to
notify), and they never cross a federation link.

#### For agents (MCP)

Two tools join the agent plane (§8.6) for agents connected through the shim:

```
list_reactions()                                  → the declared palette
react({ peer, messageId, key, remove? })          → mark one message of a neighbour
```

`peer` is the neighbour whose chat holds the message, `messageId` the id the agent
already sees in its own delivery (`[muxeon] … id=<id>`) or in `get_history`. The
gate is the topology edge alone — the same stance as `get_screen`: a reaction is a
mark in a conversation the agent is already allowed to have.

#### Between two agents (§19.13)

A neighbour may be another **agent**, and then the reaction is the cheapest receipt
there is: no message, no turn of theirs, no answer owed. Two things differ from the
human case, both on purpose:

- **The carrier is the transport journal** (FR-48), because an agent pair keeps no
  panel chat log. An id the journal has already pruned answers `UNKNOWN_MESSAGE` —
  a reaction is a gesture on a live conversation, not an archive tool.
- **It is always a notice.** `expectsReply: true` on a catalog item is ignored
  between agents: those texts are written in *your* voice ("Оператор отметил…"),
  and a gesture that sends a peer back to redo work would restart exactly the
  receipt loop that §13.7 ends. What the peer reads is the head line alone —
  `[muxeon reaction] 👍 Принято from tl on your message <id>` — never your
  `agentMessage`.

You see those receipts in the **transport journal**: a marked row carries the same
badges as a chat bubble, read-only — hover for who placed them, and they appear live
while the journal is open. There is no picker there: the journal is observation, and
you do not react inside someone else's pair.

An agent with **no** agent-plane session reacts through its outbox instead, with the
same hub, the same refusal codes and the same `*.rejected.json` receipt:

```jsonc
// <exchange>/outbox/anything.json — a drop is either a message or a reaction
{ "react": { "peer": "tl", "messageId": "<id>", "key": "ok" } }   // "remove": true takes yours back
```

#### Where it is stored

```
<config_dir>/webchat/reactions/<user>/<peer>.jsonl   # append-only events, folded on read
<config_dir>/reactions/agents/<a>/<b>.jsonl          # agent↔agent, ONE file per pair
<config_dir>/webchat/reactions-usage.json            # global "Recent" counters
```

Beside the history, never inside it: the chat log stays a pure stream of message
envelopes. Reactions are pruned together with the messages they annotate — the agent
pair's sidecar against the journal — and `POST /api/history/:peer/clear` drops both.
The history export (FR-84) gains a `reactions` field and its document `version` is
now `2`. The agent pair's file sits outside `webchat/` because the owner of that
record is not a user; the two agents in the pair see each other, so there is one
file and nothing to mirror.

### 8.1e The console writes into the chat too (§12.9.6, FR-170)

Whatever you **type** into an agent's pane through the Console (§8.1c) is also
recorded in that chat: one bubble per submitted line, marked *from the console*.
It is a record, not a delivery — the keystrokes already reached the agent, so
nothing is routed: no queue, no transport-journal line, no reply expected. The
point is that a day later the chat still shows what you told the agent.

The reconstruction is honest rather than clever: printable text, `Backspace` and
`Shift/Alt-Enter` are followed exactly; **arrows, history recall (`↑`), `Ctrl-C`,
`Ctrl-U`, `Ctrl-W` and `Tab` drop the line** — after the cursor has moved we cannot
know what is left on it, and writing something false down would be worse than
writing nothing. A dropped line is reported as a server warning, never silently.
Lines over 16 KiB are dropped the same way: the console is a line of input, and
long texts belong in the composer with its attachments.

### 8.1f The prompt rack: reusable prompts (§20, FR-183…FR-189)

Shelves of prompts a person keeps and reuses: **stored on the server, per user**
(`<config_dir>/webchat/prompts/<user>.json`), so a collection built over months
does not die with the browser profile. The owner comes from the session and never
appears in an API path — another person's rack cannot be listed, read or changed.

Three surfaces, all in the panel and none in the config:

- the composer's `+` menu — **Insert from shelf** (appends the prompt to the
  draft; it never replaces what is typed and never sends) and **Save to shelf**
  (saves the draft as a copy — the composer keeps its text);
- the account menu's **Prompts**, and the page itself at `#/prompts`: full CRUD
  over shelves and prompts, move between shelves, reorder, filter;
- a **toolbar button**, if you pin one.

**Off by default** (Settings → Panel → *Show the prompt rack*). A rack nobody
keeps prompts in is three menu entries nobody reads, and a menu is where an
unused entry costs everybody who opens it. Switching it off hides the entries,
never the data: the shelves stay on the server and `#/prompts` still answers a
typed URL — the same bargain the Transport entry strikes.

**The toolbar button is the exception, and deliberately so.** It is offered in
Settings → Toolbar whatever the rack switch says, because *pinning it is the
configuration*: a menu entry costs everyone who opens the menu, a pinned button
costs only the person who put it there — and putting it there is already an
explicit "I want the rack". So you can have both: menus without the rack, and one
button in the header.

A prompt is not a message: nothing in this feature routes, queues, journals or
reaches an agent. Agents have no access to it on any surface.

### 8.2 Building the UI

The SPA ships as a workspace package and is served automatically once built:

```
cd packages/webchat-ui && bun install && bun run build   # → dist/, auto-served
```

Without a build the panel still answers its API (useful for scripting); the
browser shell just 404s.

### 8.3 Reverse-proxy reference (NGINX)

```nginx
server {
  listen 443 ssl;
  server_name team.example.com;
  # ... ssl_certificate / ssl_certificate_key ...
  client_max_body_size 25m;                  # ≥ upload.maxBytes

  location / {
    proxy_pass http://127.0.0.1:8091;        # the webchat port
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;   # turns on Secure cookies
    proxy_set_header X-Forwarded-Host $host;
    proxy_http_version 1.1;                  # WebSocket (§12.4)
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;                # push feed + a quiet console (§12.9)
  }
}
```

Checklist before exposing it:

- `MUXEON_WEB_PASSWORD` is long and unique — everyone holding it acts as the
  same operator (one shared credential; per-user logins are OOS-14).
- TLS terminates at the proxy; the panel itself stays on loopback.
- Login is rate-limited app-side; add proxy-side request-rate caps for depth
  (`limit_req`) — there is no per-message flood cap past login (OOS-5).
- Sessions are durable with a TTL (FR-57): a server restart does NOT log
  browsers out; a session lives `auth.session.ttl` (default `1d`, same duration
  grammar as `retain.age`). The store under `<config_dir>/webchat/sessions/`
  keeps only SHA-256 hashes of the tokens — delete the file to force a global
  logout.

## 9. Federation (§18)

Federation joins several Muxeon servers so agents and users on different
instances interact as if they shared one machine. Names are email-style FQNs:
`dev@hq` is "the actor exported as `dev` by the server I import as `hq`";
chains grow on the right (`bob@c@b`) and resolve by the last `@`.

**Exporting** (the incoming side): declare a `federation` block — a separate
listener port, loopback by default (put a TLS reverse-proxy in front for the
open network) — and issue one token per importer in `accept`. Mark the actors
that should exist to the outside with `exported: true` (own name) or
`exported: "<alias>"` on `agents[]`/`users[]`; everything else is invisible,
even by enumeration. Tokens are `$env`-only, like every channel secret.

**Importing** (the outgoing side): list the neighbours in `imports` — the
`name` you choose becomes the FQN suffix and a topology node: an edge on it
(`"operator": ["hq"]`) grants the actor access to *all* actors of that server.
`transit: true` (the default) re-exports the neighbour's actors to your own
importers, suffix appended.

```jsonc
{
  "imports": [
    { "name": "hq", "url": "https://hq.example.com:8092",
      "token": { "$env": "MUXEON_FED_HQ_TOKEN" } }
  ],
  "federation": {
    "port": 8092,                       // its own listener, never server.port
    "accept": [ { "name": "branch", "token": { "$env": "MUXEON_FED_BRANCH_TOKEN" } } ]
  },
  "agents": [ { "name": "dev", "...": "...", "exported": true } ]
}
```

**Relay mode** (§18.11): two servers that cannot reach each other directly —
typically both behind NAT — talk through a shared hub they both import. The
satellite adds `"publish": true` to its import (it needs **no** `federation`
block at all: no listener, no port, no reverse-proxy); the hub consents with
`"relay": true` on that satellite's `accept` entry. Both flags default to
false, and without either one the link behaves exactly as before. Once both
are set, the satellite's export surface travels *up* its own link and the hub
re-exports it to every neighbour: on the hub the branch appears under the
accept's name (`ann@a`), one server further as `ann@a@c`. The accept name then
becomes a topology node like an import's, and the hub queues for an offline
satellite (`fed/<accept>/`) — a mailbox that drains on reconnect. Note that
`publish` is a broad consent: your exported actors become reachable to the
hub's whole downstream, and the hub sees the transit traffic in plain text —
relay is for hubs you trust.

What to expect at runtime:

- **Delivery is store-and-forward.** A send to `dev@hq` lands in a persistent
  per-link queue (`<queue root>/fed/<name>/`, visible to `muxeon queues`); a
  dead link accumulates and drains on reconnect — nothing is lost. Receipts
  (delivered / WIP_LIMIT / AGENT_PAUSED / UNKNOWN_ACTOR) come back
  asynchronously; a failure appears as a `[federation]` notice in the sender's
  own chat with that peer.
- **`from` cannot be forged.** The receiving link stamps its own suffix on
  every inbound sender name (`alex` → `alex@branch`).
- **Replies flow back without extra config**: an exported actor answering an
  importer's message uses the stamped FQN with `replyTo`. Full initiative in
  the reverse direction needs a mutual import — or relay mode, where published
  actors are first-class addressees.
- **Statuses are a read-only projection.** Remote agents show
  `idle`/`busy`/`down` (+ pause), remote users show presence — published by
  the owner, coalesced (`statusDebounceMs`). When the link (or a transit hop)
  is down, or the neighbour sets `publishStatus: false`, the panel and
  `list_peers` show **`unknown`** — never a stale value, never a fake `down`.
  The panel groups remote actors in a **Servers** sidebar section with a link
  marker per import; a remote chat is an ordinary 1:1 without console,
  lifecycle or pause controls.
- **What never crosses the link**: slash commands, lifecycle, raw mode, Screen
  Live/`get_screen`, group/tag broadcasts, the transport journal. Local queue
  internals stay home; only the availability flags travel.
- **Local testing**: several instances on one machine are a first-class
  scenario — `http://127.0.0.1:<port>` URLs (a warning, fine on loopback),
  mutual imports, one `<config_dir>` per instance. If your shell exports
  `HTTP_PROXY`, exempt loopback (`NO_PROXY=127.0.0.1,localhost`) or the link
  client will try to reach the neighbour through the proxy.

## 10. Deferred self-chains (§21, FR-190…FR-193)

An agent cannot wait for itself: everything it does happens inside a turn, and
the turn ends. Worse, the only real cure for a clogged context — `/clear`, or a
restart — **destroys the plan along with the context**: an agent that decides to
clear itself no longer remembers that it meant to come back.

A deferred chain moves the plan out of the agent and into the coordinator, where
it survives the end of the turn, the clearing, the restarted session and a
restart of Muxeon itself. The scenario it exists for is exactly:

> *save your working state to a file* → `/clear` → *read the file and continue*

**How an agent arms one.** Three agent-plane tools — `schedule_self`,
`list_schedules`, `cancel_schedule` — or, for an agent that has no MCP session, a
drop in its own outbox (`{"schedule": {"items": [...]}}`). The file door matters
more here than anywhere else: a shim can be dead exactly when self-repair is what
the agent needs.

```jsonc
// what an agent submits
{ "items": [
    { "delay": "0s", "text": "Save your state to .muxeon/state.md: what you are doing, where you stopped, the next step." },
    { "delay": "3m", "command": "clear" },     // a slash on its OWN console
    { "delay": "1m", "text": "Read .muxeon/state.md and continue from the step described there." }
] }
```

**Delays are cumulative** — each one counts from the previous item, the first
from the moment the chain is accepted. The first delay therefore decides when the
whole chain starts, and the order can never be broken by arithmetic.

**Waiting for the agent instead of the clock (FR-200).** A step that must not land
mid-thought takes `after: "quiet"` (or `"quiet:90s"`) instead of trusting the
delay: the item then fires only once the agent has been **observably** still for
that long — console unchanged, token gauge unmoved, session not busy. That is a
stronger test than `idle`, which is the adapter's claim and can read "free" while
a CLI merely printed its prompt between phases — the case where a `/clear` lands
in the middle of live work. `delay` and `after` compose ("not before 10m, and only
once it is quiet"), and every wait is bounded by `timeout` (default 30m): on
expiry the item is recorded as failed with a reason and the chain moves on, so a
step can never hang forever. The probe costs one console capture and is only taken
while such an item is waiting.

```jsonc
{ "items": [
    { "text": "Refactor the parser and report when done." },
    { "after": "quiet:2m", "timeout": "2h", "command": "compact" }
] }
```

**Fired mechanically, by the clock.** Muxeon does not check how the agent
digested a step, does not branch on the result, and one item failing neither
cancels the rest nor moves their hour. A note is delivered as a NOTICE (no reply
contract is printed — a reminder one wrote oneself is an instruction, not
correspondence); a slash or a lifecycle action goes down the same control lane an
operator's command uses, so it waits briefly (`idleWait`) for a busy agent and
then gives up with a recorded reason.

**What it does NOT give anybody.** The scheduler owns time, never authority:

- a chain has **no recipient at all** — `to` does not exist in any of the three
  tools, so scheduling into someone else's terminal is not refused, it is
  unrepresentable;
- notes to oneself need no permission (an agent may always message itself), but a
  slash on its own console needs `commandGrants.<agent>.<agent>` and a restart of
  its own session needs `sessionGrants.<agent>.<agent>`, both empty — denied —
  until you write them;
- a `"*"` recipient does **not** grant it: the wildcard means "any neighbour",
  and an agent is not its own neighbour. This is deliberate — those wildcards
  were written when no path to one's own pane existed at all;
- self-restart is refused at boot for an attach-only agent (no
  `provision.command`): for it, "restart yourself" means "kill yourself and stay
  dead";
- every gate is evaluated when the item **fires**, not when it was written down,
  so a chain armed yesterday cannot run today on rights you revoked in between.

**Caps and the kill switch** live in the top-level `schedules` block (all fields
optional; no block ⇒ these defaults):

```jsonc
"schedules": {
  "enabled": true,
  "maxChainsPerAgent": 8,
  "maxItems": 16,
  "minDelay": "5s",        // floor of a NON-zero delay; "0s" means "right after the previous item"
  "maxDelay": "24h",       // horizon of the whole chain — the SUM of its delays
  "maxText": 32768,
  "idleWait": "60s",
  "catchUpGrace": "10m"    // how late an item may still fire after the server was down
}
```

Exceeding a cap is a refusal (`SCHEDULE_LIMIT`), never a silent trim: a trimmed
chain would run differently from the one the agent designed.

**Your side of it.** This subsystem types into live panes by the clock, and the
agent that armed it may have cleared its own memory of doing so — so you can look
and revoke, from the CLI (`muxeon schedules list|cancel`) or over the admin plane
(`GET /admin/schedules[?agent=]`, `DELETE /admin/schedules/<agent>/<id>[?index=]`).
There is deliberately no "create": planning is the agent's own act, and an
operator who wants a timed prompt already has routines (§5) — files you own.

State lives in `<config_dir>/state/schedules/<agent>/<chain>.json`, written
atomically, with a step marked done only after the path accepted it — so a crash
between two items replays at worst one of them (dedup quenches the repeat) rather
than losing it.

## 11. Agent alarms (§22, FR-202…FR-207)

A message has no volume: in the sidebar an agent that is about to break
production looks exactly like one that said "done". An **alarm** is the loud
path — an agent's cry for the attention of *any* person who is around the
panel, even one who is only half-looking at the screen.

**It is the agent's state, not a message.** Each agent has ONE alarm slot; a
new alarm replaces the old one whole — the latest is the actual state. An alarm
takes no place in a queue, leaves no envelope in a chat and no row in the
journal. There is no addressee: every person who is a **topology neighbour** of
the agent sees it (a user, or in legacy mode the webchat operator). `role`
changes nothing; a person without an edge to the agent never sees its alarm.

**How an agent raises one.** The agent-plane tool `alarm`, or — for an agent with
no MCP session — a drop in its own outbox:

```jsonc
// tool arguments, or {"alarm": {...}} as an outbox file
{ "text": "Migration failed on step 3, the database is half-way. Roll back or fix forward?",
  "level": 0.85,                               // 0…1, required: 0 = FYI, 1 = a cry of pain
  "options": ["Roll back", "Fix forward", "Don't touch, I'm coming"] }  // optional
// …and to withdraw it when the problem is gone:
{ "clear": true }
```

The result tells the agent who can see it (`audience`) and how many of them will
see it **loudly right now** (`watching`: people with the panel open and not in
DND). `0` means nobody is looking; the alarm is kept and comes up the moment a
panel opens.

**What the person sees.** While an alarm is *raised*:

- a **modal** over whatever is on screen, tinted by the level — green at 0,
  yellow at 0.5, red at 1, continuously in between, pulsing faster as the level
  rises; the level is printed as words and a percent too ("critical · 85%"),
  so color is never the only signal;
- a **sound**, synthesized from the level (higher, more beeps, louder), repeated
  every 60 → 10 seconds until somebody reacts when the level is 0.5 or more;
- a scrolling **tab title** (`🔴 dev: Migration failed…`), visible in the tab
  strip while the panel sits in the background;
- a **desktop notification**, one per agent (a newer alarm replaces the older).

Every way out of the modal leads to the agent's chat. Choosing an option answers;
"Open chat" (or Esc) says "I am here". The first reaction of **any** person
silences the alarm for everybody, and the others see who took it. An alarm
**with options** does not vanish when someone only opened the chat: it stays as
a banner under the chat header, buttons included, until it is answered or
dismissed. A person in DND gets that quiet part only — the banner and a colored
ring around the agent's dot in the sidebar — never the modal or the sound.

**What the agent gets back.** Exactly one message per alarm, and always a
notice (no reply is expected): the chosen option, or "you were heard", or
"closed without choosing". The text quotes the alarm, because the agent may have
cleared its context since it cried. An answer is recorded only after it was
really delivered: if the agent is paused or its queue is full, the modal says so
and the buttons stay live. Replacing or withdrawing an alarm sends the agent
nothing.

**Your side of it.** Each browser decides how loud it may be — Settings →
Alarms: "Play alarm sounds" (on by default; the 🔇 button in the modal flips the
same switch, and off also silences the OS notification) and "Desktop
notifications for alarms" (switching it on is what asks the browser's
permission). Browsers set three limits worth knowing: a tab makes no sound until
you have clicked or typed in it once (the modal tells you); only one tab per
browser speaks, so three open panels do not make a choir; desktop notifications
and the one-voice rule need HTTPS or localhost.

The whole feature is **on by default** and switched off for the stand with a
top-level block (all fields optional):

```jsonc
"alarms": {
  "enabled": true,
  "maxText": 4096,          // bytes of alarm text
  "maxOptions": 6,
  "maxOptionLength": 80     // characters per option
}
```

Exceeding a cap is a refusal (`ALARM_LIMIT`), and a level outside 0…1 is
`INVALID_ARGS` — never clamped: a trimmed cry is not the one the agent made. An
agent with no human neighbour is told `NO_AUDIENCE`. The slot lives in
`<config_dir>/state/alarms/<agent>.json` and survives a restart; each transition
is one line in the server log (`alarm dev <id> answered K=0.85 by alex`).

## 12. Voice mode (§24, FR-218…FR-231)

Talk to an agent and hear it answer. The mode **duplicates** the text chat, it does
not replace it: what you say arrives as an ordinary text message, the answer arrives
as ordinary text and is then read aloud. History, topics, search and channels see a
normal conversation, and when any part of the speech fails the text still gets through.

**In the panel.** In a chat with an agent, press the voice button beside the
microphone. The composer turns into one line: an indicator that moves with your voice,
the text as it is recognized, one main action and "×". Say your message and stop: after
a pause — with a visible countdown — it is sent. Or finish with the word "send"
("отправить" in Russian): said **last** it sends at once and is not part of the message.
To decide yourself when it leaves, set "Send messages" to "manually": the text is only
recognized and stays on the line, however long you are silent, until you say the word or
press the send button.

- Click the text to correct it by hand; click the indicator to mute the microphone.
- The answer plays by itself. While it plays the microphone is not listened to, so the
  agent never hears itself; "Stop" or Esc ends it.
- Every agent message also has a ▶ that reads it aloud, with the mode off too.
- The sentence being read is highlighted in the message, and a long answer scrolls along
  until you scroll it yourself. Your browser works the timing out from the sound, so it
  needs the recognizer's files: they are there once the voice mode has been on.
- Waves above the line show who is speaking: a cold blue one while it listens (it grows
  with your voice), bright red, blue, green and yellow ones while the agent's voice is
  prepared and heard. With "reduce motion" on in your system they stand still.
- Leaving the chat, signing out or reloading the page switches the mode off. So does
  half a minute in which nobody says a word; the line counts the last ten seconds down.
  The time an agent works on its answer, or reads it to you, does not count.

All preferences are in Settings → Voice: speech language, when to send, the length of
the pause, the send word, the silence that switches the mode off, whether to attach the
recording (off by default), whether to highlight what is read and whether to show the
waves (both on by default). Speech is recognized **in your browser**; the sound leaves it
only if you switch that on.

**Setting it up.** Two things are needed; without either there is no button at all.

1. The recognizer the browser runs (about 36 MB, kept in `<config_dir>/webchat/voice/`).
   Each file is pinned by size and SHA-256:

   ```
   muxeon voice fetch            # English, Russian, Ukrainian — one model
   muxeon voice fetch de fr      # other languages
   ```

2. A command that turns text into an audio file, in a top-level `voice` block:

   ```jsonc
   "voice": {
     "tts": {
       "command": ["/opt/muxeon/tts-say"],       // argv, no shell; an absolute path
       "format": "m4a",                          // m4a (default) | mp3 | wav
       "voices": { "ru": "Milena", "en": "Samantha" },   // language → --voice
       "env": { "TTS_KEY": { "$env": "TTS_KEY" } },      // secrets only via $env
       "timeout": "60s",
       "maxChars": 2000                          // a longer answer is read up to here
     },
     "vocabulary": ["Muxeon", "staging"]         // words the recognizer should expect
   }
   ```

`muxeon voice check` reports what is missing and has the command read a test phrase.

**The command** can be anything — a system voice, a local model, a cloud API — as long
as it keeps this contract:

```
<command…> --lang <BCP-47> --format <ext> --out <absolute path> [--voice <name>]
```

The text comes on **stdin** (UTF-8). Success is exit code 0 **and** a non-empty file at
`--out`; anything else is a failure, and the end of stderr goes to the server log. One
call runs at a time. The command gets `PATH`, `HOME`, `TMPDIR`, `LANG`, the proxy
variables and `tts.env` — never the server's own secrets. `examples/tts-say` is a
complete one for macOS.

`MUXEON_AGENT_NAME` in its environment is the name of the agent whose answer is being
read, as in `agents[].name` — use it to give agents different voices, or ignore it. The
server sets it, so a value in `tts.env` has no effect; `muxeon voice check` reads nobody's
answer and leaves it unset.

> A cloud speech service receives the **text of your agents' answers**. That is your
> decision to make when you choose the command; a local voice keeps them on the machine.

Code, tables, formulas and links are shown in the chat but not read. A dictated message
tells the agent so, which is why answers to speech tend to be shorter and plainer. An
answer whose synthesis failed is marked "not read aloud", with a retry.

Browsers give the microphone only to HTTPS or `localhost`. On a plain `http://<ip>`
address the panel says so instead of listening.

Security posture, the trust boundary and the reporting process are documented in
[SECURITY.md](../SECURITY.md); the invariants the test suite defends are listed
in [CONTRIBUTING.md](../CONTRIBUTING.md).
