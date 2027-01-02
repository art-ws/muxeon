## [0.1.39](https://github.com/art-ws/muxeon/compare/v0.1.38...v0.1.39) (2027-01-02)


### Changes

* **T401:** routines in the panel; an engine that never runs one on its own

  Administration → Routines: create, change, switch, run and delete what agents do by the clock. The next three runs are counted by the server, the list says how the last one ended, and saving works at once. `report` names who gets the agent's answer; it arrives in that chat marked with the routine's title. ([6bde185](https://github.com/art-ws/muxeon/commit/6bde18598d1a03a7b17fa4927324e469f27275a0))

  Without `tz` a routine's time is now UTC, as documented; up to 0.1.38 it was the machine's. If your routine files have no `tz`, add it.

## [0.1.38](https://github.com/art-ws/muxeon/compare/v0.1.37...v0.1.38) (2027-01-02)


### Changes

* **T399:** settings applied without a restart

  Display names, colors, groups, tags, topology, grants, reactions, the message limits and the limits of schedules and alarms carry `live` in the registry. A batch of those alone is taken over by the running server: no restart, no waiting for busy agents, no turn and no connection ends. ([72c2bae](https://github.com/art-ws/muxeon/commit/72c2bae6183c4bb2fa0da98a1833ae5d63ff4596))

## [0.1.37](https://github.com/art-ws/muxeon/compare/v0.1.36...v0.1.37) (2027-01-02)


### Changes

* **T392:** two settings files, one configuration

  Muxeon now reads a second settings file of the same schema, which it will manage itself, and runs on the union of both. Named lists meet record by record, a null or a $delete mark removes what the other file declares, and either file may be missing or empty. The static file or the command line decides which one wins. ([1d92250](https://github.com/art-ws/muxeon/commit/1d9225087268d1571e89068bc1af6875eea840e4))
* **T393:** settings written and applied from the panel's API

  An administrator can read, check and apply edits of the runtime file. The server restarts inside its own process, waiting for busy agents or cutting their turns short, and the previous file and server come back when the new settings do not start, when a change of the panel's address or of one's own password is not conf… ([0ebdff1](https://github.com/art-ws/muxeon/commit/0ebdff1a78478d329922ea11f34a37c0a6ddc63d))
* **T394:** the administration page — every setting, simple and expert view

  The page is built from the configuration registry, so a new setting appears in it with its label, control and checks. Edits gather in a draft, the review lists them as "was → now", and the page follows the change across the restart. ([eb2d2ac](https://github.com/art-ws/muxeon/commit/eb2d2acf1936f5400c28be85e132ec84fe3b1c72))
* **T395:** the idle-session sweep no longer holds the stop for a minute

  Its sleep between two passes did not hear the abort, so a server with `teardown.idle` stopped only by the 15-second watchdog — and every change applied from the panel would have waited as long. ([0e64fe8](https://github.com/art-ws/muxeon/commit/0e64fe8a417f830794fb386f1b3f21096123d758))
* **T396:** the first run — from an empty folder to a working panel

  `muxeon --init`, or an empty config, opens a page on this machine only; it asks for a one-time code from the terminal, creates the administrator and optionally the first agent, and gives way to the panel at the same address. ([8e3d121](https://github.com/art-ws/muxeon/commit/8e3d12114e295dddc984e101f41b9278d3f60ad0))
* **T397:** the administration page's tests do not lean on a neighbour's localStorage

  Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com> ([f13a2d2](https://github.com/art-ws/muxeon/commit/f13a2d269b1f4c5a36100f3635d9b39160855df8))
* **T397:** voice — send by hand, and the send word leaves nothing behind

  "Manually": a dictated text is only recognized and waits on the line until the send word or the button. The sound now ends right after the message's last word: the beginning of the send word used to come out as a word of its own. A send word the engine closes too early ("отпра") sends as well. ([c1d97b7](https://github.com/art-ws/muxeon/commit/c1d97b7c86c2fa2bbf9b4ad287a65cfb48483e5c))
* **T398:** a stop that comes while a message is being typed is not missed

  The dispatcher listened for the abort only after the injection; one that came during it was lost, and the stop — or a settings change applied "now" — waited for the end of the turn. The settings tests now wait for the turn itself. ([4a4fa16](https://github.com/art-ws/muxeon/commit/4a4fa163179561352f0664029c38c2c46945309e))

## [0.1.36](https://github.com/art-ws/muxeon/compare/v0.1.35...v0.1.36) (2027-01-02)


### Changes

* **T390:** the panel on a phone and one look for both

  A window up to 720px wide gets a layout of its own: the list, a chat and a page each take the whole screen, menus rise from the bottom edge, and the ‹ button, the browser's back and the gesture do the same thing. ([6003ead](https://github.com/art-ws/muxeon/commit/6003eadb2ed2eb5f300ab82213b6d8b6ee4780c0))

## [0.1.35](https://github.com/art-ws/muxeon/compare/v0.1.34...v0.1.35) (2027-01-02)


### Changes

* **T387:** the synthesis command is told whose answer it reads (MUXEON_AGENT_NAME)

  A command may now give each agent a voice of its own. It is a variable and not an option, so a command that refuses unknown options keeps working. The server's value wins over tts.env; without an agent (`voice check`) the variable is unset. ([3ab11b5](https://github.com/art-ws/muxeon/commit/3ab11b5393e22f4fd15364f19f9d037aa3166a38))
* **T388:** waves over the voice line show who is speaking

  A cold blue standing wave glides while the mode listens and grows with the person's voice; four bright interfering ones run while an answer is prepared (low) and heard (following its loudness, taken from the sound itself). The line now also says that the voice is being prepared. ([33315c5](https://github.com/art-ws/muxeon/commit/33315c559e9776f701b94fb92c978a2c819f5bef))

## [0.1.34](https://github.com/art-ws/muxeon/compare/v0.1.33...v0.1.34) (2027-01-01)


### Changes

* **T385:** voice mode switches itself off after half a minute without a word

  The line counts the last ten seconds down, and words that were not sent go to the composer. Waiting for the agent's answer does not count, or the answer would not be heard; the interval is a preference, "never" included. ([b812ad4](https://github.com/art-ws/muxeon/commit/b812ad4c797c61b7593ecc9ceca762e669365317))

## [0.1.33](https://github.com/art-ws/muxeon/compare/v0.1.32...v0.1.33) (2027-01-01)


### Changes

* **T379:** voice mode, server side — dictated messages, answers read aloud

  The voice mode (§24) duplicates a text chat with speech and never replaces it: only text travels. A message may carry `voice: {lang}`; the agent's render then says that it was dictated and will be read aloud, and the answer to it is synthesized AFTER delivery by a command from the config (`voice.tts`) — argv without a… ([a87358b](https://github.com/art-ws/muxeon/commit/a87358b1e6276fb8631cc35885dc5256cf7aa575))
* **T380:** voice mode, recognition in the browser — engine, threads, end of a message

  Speech is recognized in a Web Worker by tinyasr, behind one small module ("sound in, events out"); an AudioWorklet brings the microphone down to 16 kHz with a proper low-pass. The sound never leaves the browser. ([74df505](https://github.com/art-ws/muxeon/commit/74df505a9cf3d9fb2a13d4e6d44e440b04f28378))
* **T381:** voice mode in the panel — the line, the spoken answers, the settings block

  One button in an agent's chat turns the composer into a voice line: what it hears, a countdown ring on the send button, one main action and "×". Clicking the text corrects it in the ordinary composer; a refused message comes back there with the reason. ([543e2c8](https://github.com/art-ws/muxeon/commit/543e2c892a54bc61e8da131ebca4852420e9321b))
* **T383:** the sentence being read aloud is highlighted; tts-say no longer stops at <word>

  The timing comes from the sound itself, recognized in the browser, so no synthesis command has to report it. A long answer scrolls along until the person scrolls. ([c458c13](https://github.com/art-ws/muxeon/commit/c458c133655ac2c4c9ee4c7e94de98dc7ecc7765))

## [0.1.32](https://github.com/art-ws/muxeon/compare/v0.1.31...v0.1.32) (2026-11-02)


### Changes

* **T377:** console attaches on tmux older than 3.2 (Ubuntu 20.04)

  The console socket spawned `attach-session -f ignore-size,read-only`, but client flags on attach-session exist only since tmux 3.2 (CHANGES 3.1c -> 3.2). On Ubuntu 20.04's tmux 3.0a every attach died before the upgrade with "tmux: unknown option -- f", so the panel's Console never opened. ([13a8c89](https://github.com/art-ws/muxeon/commit/13a8c89ddb625c91c4524a71a80e33ca88fba2ee))

## [0.1.31](https://github.com/art-ws/muxeon/compare/v0.1.30...v0.1.31) (2026-10-11)


### Changes

* **T374:** one pending rendezvous nudge per pair — a busy target no longer piles them up

  A rendezvous round (FR-105) was timed from the SEND of its notice. A target busy on one long turn never saw the notice, the 15s window elapsed anyway, and the next attempt — a new id, `rv:<A>:<B>:<attempt+1>` — was queued beside the unread one; the done/ dedup cannot merge different ids. ([79b2046](https://github.com/art-ws/muxeon/commit/79b204648333ee934ad7847f89e3e7ace0fb8996))
* **T376:** the topic field is quiet at rest — no fill, no frame

  Operator request: the header topic field should not catch the eye. At rest it now has a transparent background and a transparent border, and the leaf drops from 600 to 500 weight — it reads as the chat's context, not as a button. ([5d3224b](https://github.com/art-ws/muxeon/commit/5d3224b236b9bac5ab1af6fd6a70fd3472ce08e7))

## [0.1.30](https://github.com/art-ws/muxeon/compare/v0.1.29...v0.1.30) (2026-10-10)


### Changes

* **T359:** a message parked in the agent's composer is re-submitted, not completed

  An operator report through the panel, with a screenshot: message sending had started to stick — the text sat in the agent's input box and a human had to press Enter by hand. ([9965a99](https://github.com/art-ws/muxeon/commit/9965a99f51a5717ce6c24ed860c461ed3943649f))
* **T361:** auto knows the park's console runtimes — opencode and pi busy markers

  A peer agent's report, with a read-only diagnosis by another peer: two agents whose console runtime is neither claude nor codex sat at finished prompts while the coordinator held their in-flight turns and the WIP limit (FR-104) walled off everything queued behind them — a delivery defect on the critical path. ([4557572](https://github.com/art-ws/muxeon/commit/45575720bc40c9c35d32c1b981a760fce95e3e4a))
* **T366:** a long message is typed in bursts, not lost to the CLI's paste detection

  One `send-keys -l` of a whole message reached the agent as whatever the pty hands over per read; on macOS that is at most ~1 KB, so anything longer arrived as a ~1022-byte read plus the rest. ([85a8c43](https://github.com/art-ws/muxeon/commit/85a8c43eb60add7e78a2f1c40c156e5a297743ce))
* **T369:** conversation topics, server side — a tree per (user, agent) chat

  A topic splits the panel history of one pair into feeds (§23, FR-208…FR-216). The pair's JSONL stays the single log; membership lives in a sidecar beside it (`<peer>.topics.json`), keyed by message id, so the whole pre-topic log belongs to the default topic without being rewritten. ([822e366](https://github.com/art-ws/muxeon/commit/822e366b82b269b4e53aa664e2d1f1ab112ebb70))
* **T370:** conversation topics in the panel — the header field, the tree, the switch

  The panel side of §23 (FR-213…FR-215, FR-217) on top of T369. ([9bdf77e](https://github.com/art-ws/muxeon/commit/9bdf77eab07fb76cc407c29666e5df1d1b43c0a3))
* **T371:** a chat whose topic tree cannot be read falls back to the whole log

  With topics on, an agent chat waited for its topic tree before it selected the peer, marked it read and loaded a feed. When GET /api/topics failed — a server without §23 behind a newer panel bundle, or any failed call — the tree never came and the chat stayed empty. ([fa320df](https://github.com/art-ws/muxeon/commit/fa320df2086535581ee6990a182cfd43ec1571a1))

## [0.1.29](https://github.com/art-ws/muxeon/compare/v0.1.28...v0.1.29) (2026-09-27)


### Changes

* **T353:** agent alarms — an agent's cry for any human's attention

  Implements §22 (FR-202…FR-207, invariant §10.35). ([37edc88](https://github.com/art-ws/muxeon/commit/37edc886c135ded3cbb91d6ae0dd76cf95614d6f))
* **T358:** the alarm modal's mute button is an SVG icon, not an emoji

  The panel's icon set has one rule (T112): stroke SVGs on the 24-grid, currentColor, never an emoji glyph — emoji disagree in weight and render differently on every platform. The alarm modal broke it with 🔊/🔇 in its top-right corner (operator's screenshot). ([07d9b78](https://github.com/art-ws/muxeon/commit/07d9b78e91df800af6e231ca817eb0f3e464551e))

## [0.1.28](https://github.com/art-ws/muxeon/compare/v0.1.27...v0.1.28) (2026-09-25)


### Changes

* **T348:** four background loops left an abort listener behind on every tick

  Reported from the stand: 65-70% CPU while idle, after 20 days of uptime. ([43bad4c](https://github.com/art-ws/muxeon/commit/43bad4c3dec419920ca7bf47eb839dff0c8a4126))

## [0.1.27](https://github.com/art-ws/muxeon/compare/v0.1.26...v0.1.27) (2026-09-03)


### Changes

* **T344:** the token histogram lays columns on TIME, at a fixed 5px pitch

  The operator: the columns vary in width, they should be fixed and no wider than 5px; an interval with no data should leave a gap of exactly the same width, so the hour-long (per-minute) zone always keeps one width while the per-hour zone varies with the screen and shows only as many columns as fit. ([28bd72d](https://github.com/art-ws/muxeon/commit/28bd72dd1603ec81842ade3e42e06223896c925e))
* **T345:** the histogram measured its box in an effect that fired before the box existed

  Reported from the stand: after T344 the histogram was gone entirely. ([ce4fd1e](https://github.com/art-ws/muxeon/commit/ce4fd1e03aa5aac6c9e2890c7d6474fe1074f174))

## [0.1.26](https://github.com/art-ws/muxeon/compare/v0.1.25...v0.1.26) (2026-08-26)


### Changes

* **T342:** a self grant that is hidden reads as a missing one — list_commands says both

  The operator asked to add `clear` to every park agent's self grant. It was already there — all 14 agents carry `["clear", "compact", "pause", "unpause"]` in their own cell, and `clear` is in every type's catalog. ([0006013](https://github.com/art-ws/muxeon/commit/0006013b1b37806a4863131ee03ecda6b40181a8))

## [0.1.25](https://github.com/art-ws/muxeon/compare/v0.1.24...v0.1.25) (2026-08-24)


### Changes

* **T331:** the session clock — start time and last activity beside the status

  A status says WHAT an agent is and never HOW LONG. An `idle` agent untouched for six hours and one that finished a turn six seconds ago read identically, and a `busy` peer writing code looks exactly like one wedged mid-turn. ([97f9102](https://github.com/art-ws/muxeon/commit/97f9102564aa510919c5802b502c1c128337ec86))
* **T333:** "up 3d · quiet 2h" — the session clock in the chat header

  The two numbers the agent plane got in T331, now for the human reading the panel: the status names the state, the chip beside it names how long that state has lasted. ([c0ffb7c](https://github.com/art-ws/muxeon/commit/c0ffb7ce3b88537a7a05f9a0fa53adc3c57e44a8))
* **T335:** /pause and /unpause — an agent can fence its own sequence

  Pause has been an operator verb since §16, and the spec said so in as many words: "an agent cannot set or clear it". The operator now needs the opposite — an agent running its own sequence (a chain of slashes armed with schedule_self) must be able to keep other people's messages out of the middle of it. ([ad701f4](https://github.com/art-ws/muxeon/commit/ad701f45349fdd78bf061c56ef58befa3df7fb51))
* **T336:** a chain's own items are delivered unconditionally

  T335 gave an agent a fence: /pause keeps other people's messages out of its own sequence. But the fence also stopped the sequence — a chain's notes to itself are ordinary self-delivery, which §16.2 refuses, so they bounced with AGENT_PAUSED and were recorded as failed. ([1af76d3](https://github.com/art-ws/muxeon/commit/1af76d34b3e8df25e3222d436721360fd89ef1f5))
* **T338:** wait for the agent, not for the clock — `after: "quiet"`

  A chain could only say "later", and later is the wrong unit: what an agent actually finishes by is the end of its work. Commands and lifecycle items did have an `idle` gate, but `idle` is the ADAPTER'S CLAIM (the §5.2 detect), not an observation — a CLI that prints its prompt between phases reads as free, and the item… ([007f444](https://github.com/art-ws/muxeon/commit/007f444defb9bedb4c4acf2923bd5f9f1e565f94))
* **T340:** a chain step waits for the previous step's FACT, and leaves a trace

  A live re-spawn trial found the hole in T338 the same day it shipped. An agent armed five conditional steps with zero delays — pause, snapshot prompt, /clear, restore prompt, unpause — and they all fired at once. ([918cec8](https://github.com/art-ws/muxeon/commit/918cec89a5bf933faaa50a7e06a6875b28f699d5))

## [0.1.24](https://github.com/art-ws/muxeon/compare/v0.1.23...v0.1.24) (2026-08-22)


### Changes

* **T330:** documentation catches up with the recent features (LLM.md, operator guide, README)

  The agent runbook needed the honest version of token counting, which is what the operator asked for by name: Muxeon does not measure tokens, it READS the number the CLI already prints in its own pane. ([444bb2e](https://github.com/art-ws/muxeon/commit/444bb2edc85234643fe48f00fc396b366f3feec0))

## [0.1.23](https://github.com/art-ws/muxeon/compare/v0.1.22...v0.1.23) (2026-08-22)


### Changes

* **T316:** the console window gets a title bar that zooms and toolbar-shaped buttons

  Two operator requests about the same header. ([b5d593f](https://github.com/art-ws/muxeon/commit/b5d593f3f6dd7dcd38f8d6f9552546c9300239f4))
* **T318:** the console window can be dragged around by its title bar

  The window is positioned by an OFFSET from where the overlay centres it, not by absolute coordinates: the box keeps its own sizing rules, and "never dragged" stays the honest {0, 0}. ([1540c4d](https://github.com/art-ws/muxeon/commit/1540c4d790cd5b3b39054e60116021e55309d65a))
* **T319:** the prompt rack can be switched off, and is off by default

  A rack nobody keeps prompts in is three menu entries nobody reads, and a menu is the one place where an unused entry costs everybody. "Show the prompt rack" joins the Panel section of the settings page (muxeon-pref:prompts), OFF by default. ([8ac6a90](https://github.com/art-ws/muxeon/commit/8ac6a9035282bd8bccde92391fb311d2be587d46))
* **T322:** deferred self-chains — the core: planning, state, and the tick

  New package @muxeon/schedules, wired to nothing yet: the rules that decide what a terminal will be typed into are worth having under test before any of it reaches a pane. ([5e5f23f](https://github.com/art-ws/muxeon/commit/5e5f23f9d01976a448420814eeb1014657549948))
* **T323:** deferred self-chains — the three doors and the tick that fires them

  The core from T322 is now reachable and wired: three MCP tools, the outbox drop, the operator view, and the tick running against the real router, command port and session port. ([d6306a4](https://github.com/art-ws/muxeon/commit/d6306a45e996c070b47bac7fe5a21cdab74a3590))
* **T324:** deferred self-chains — the operator's view and its CLI

  `muxeon schedules list [<agent>]` and `muxeon schedules cancel <agent> <id> [<index>]` mirror the admin endpoints, as every operator operation does. There is no `create` on either surface and that is the point: planning is the agent's own act (§21.2), and an operator who wants a timed prompt already has routines (§6) —… ([c20e999](https://github.com/art-ws/muxeon/commit/c20e9994abca9dc41785b94f56ac0dc4e1584600))
* **T325:** a grant may name its own sender — the one §7.5 rule §21 had to relax

  Wiring the park's self grants ran straight into the config validator, and it was right to stop me: `{"ceo": {"ceo": [...]}}` was fatal, because until §21 no path to one's own pane existed and such a cell could only be a typo. ([503f838](https://github.com/art-ws/muxeon/commit/503f838536283ca69d4c8e0d3cbac2aa1c95660d))
* **T327:** the Prompts toolbar entry is configured by pinning it, not by the rack switch

  Yesterday's switch (FR-189) hid the toolbar entry along with the menus, and that produced a dead control: the "Prompts" row in Settings → Toolbar could still be turned on, and no button appeared. §12.10.7-Q1 forbids exactly that — the unavailable is hidden, never printed dead. ([cb426db](https://github.com/art-ws/muxeon/commit/cb426dbdcd2630b874bc81d38a6ad1cf8b353a17))
* **T328:** the architecture guard learns the 14th package

  The §8 layering test is the structural guard, and it caught the new package exactly as it should have: a package nobody declared a layer for is a package nobody reasoned about. ([d0b6478](https://github.com/art-ws/muxeon/commit/d0b6478b4b4dc052a29d98c4c53ded654bb106b1))

## [0.1.22](https://github.com/art-ws/muxeon/compare/v0.1.21...v0.1.22) (2026-08-21)


### Changes

* **T311:** the rack's menu items get SVG icons, not emoji

  The "+" menu spoke two languages at once: Full screen / Attach files / Camera carried stroke SVGs from the shared set (icons.tsx — a 24 grid, strokeWidth 2, currentColor), while the rack items carried colour emoji that inherit no theme colour, disagree in weight and render differently across platforms. ([64b7181](https://github.com/art-ws/muxeon/commit/64b7181438d0a6973548840229483cbc9ca4c181))
* **T312:** one page, one name — the composer's "Manage shelves…" becomes "Prompts"

  Three entrances led to #/prompts under two names: "Prompts" in the account menu and in the toolbar catalogue (FR-171, the single-source rule) — and "Manage shelves…" in the composer. From the menu one cannot tell whether the items lead to the same place; ([a97fe22](https://github.com/art-ws/muxeon/commit/a97fe22529242cec37c50fbd7376808d343f5c8e))
* **T313:** the sidebar filter survives a reload

  The needle and the All/Online side now persist like every other panel switch: key muxeon-pref:agent-filter-state, JSON {query, onlineOnly}. ([840190d](https://github.com/art-ws/muxeon/commit/840190d19f6b9cf416bf0b661ddc71f35fa5160d))

## [0.1.21](https://github.com/art-ws/muxeon/compare/v0.1.20...v0.1.21) (2026-08-21)


### Changes

* **T309:** the reply button moves to the bottom row, beside the reaction trigger

  Operator request: "кнопку reply удобнее иметь внизу рядом с кнопкой реакций". ([7cc3520](https://github.com/art-ws/muxeon/commit/7cc35202e20eda539347f07da310bc8c7f0fed85))

## [0.1.20](https://github.com/art-ws/muxeon/compare/v0.1.19...v0.1.20) (2026-08-21)


### Changes

* **T305:** prompt library — the per-user rack and its API

  The server half of the prompt rack: shelves holding prompts, stored beside the history as one JSON file per owner, reachable through seven pointwise endpoints. ([4cd3975](https://github.com/art-ws/muxeon/commit/4cd3975df51a44600ea2ee2406ac26a2e9971a6d))
* **T306:** the prompt rack in the panel — two composer gestures and the rack page

  The panel half of the rack. One loaded copy of the library (prompts-context) serves both surfaces, so the composer menu and the page can never disagree; it is PULLED — when the "+" menu opens and when the page mounts — because §20.3 adds no WS event and every mutation answers with the whole rack. ([0e1b397](https://github.com/art-ws/muxeon/commit/0e1b3974eef4006f293e5391e8a64899253e176c))

## [0.1.19](https://github.com/art-ws/muxeon/compare/v0.1.18...v0.1.19) (2026-08-21)


### Changes

* **T298:** a receipt that earns no receipt — expectsReply:false delivers a notice

  Between agents there was no free "принято". kind:"ack" is rejected (the kind set is closed), reactions live only in chats with a human, and every delivered message carries a reply contract — so a disciplined receiver answers even when the text says "don't answer". ([f4232cf](https://github.com/art-ws/muxeon/commit/f4232cff69eb212c1ba51aceb28d493cce249e13))
* **T299:** reactions between agents — the journal is the carrier

  §19.10 excluded an agent↔agent pair for a structural reason: a reaction needs a record to sit on, and such a pair keeps no panel history. That was true about the PANEL log and false about the existence of a record — the router is the single delivery point, so the transport journal (FR-48) holds every signal between two… ([5586aa2](https://github.com/art-ws/muxeon/commit/5586aa2c8f849b6fd880b9680ef29f10444e414e))
* **T300:** reaction badges on the transport journal, read-only

  Agent↔agent traffic is visible to the operator in exactly one place — the journal — so that is where the receipts agents exchange have to show up. A receipt nobody can see did not happen for them. ([db40fed](https://github.com/art-ws/muxeon/commit/db40fed3f4964a087c35ad4556ee3d4317c93135))

## [0.1.18](https://github.com/art-ws/muxeon/compare/v0.1.17...v0.1.18) (2026-08-19)


### Changes

* **T290:** a filter belongs where you can see it — hide the panel and the list comes back

  The operator asked the sidebar for a working panel over the agent list: filter by name, an all/online switch, expanded in place under the Transport entry, and a toolbar button next to the Settings switch to show or hide it. ([64cec51](https://github.com/art-ws/muxeon/commit/64cec513037354cbce8b013f65efcc8ed5213893))
* **T291:** the sidebar's two view toggles — same button idiom, and the filter starts hidden

  Three operator notes on T290, in one pass. ([13348fe](https://github.com/art-ws/muxeon/commit/13348fe4229cf078140b037022c11ad7fce1de78))
* **T292:** a reply hands over a reference, not a retelling — the agent resolves it by id

  The operator asked the panel for reply: quote any message in a chat, see that a message answers another one (and click through to it), and have the agent told — with the id — that this is a reply, so it can read that message and its context over MCP. Explicitly NOT by pasting the quote at the agent. ([f2c2518](https://github.com/art-ws/muxeon/commit/f2c251886a35c95e71cf6af4e198adfd666b7fdc))
* **T294:** a quote someone chose always prints — "origin is set" was never the test for a human

  The operator's first live reply answered the message directly above it and rendered as an ordinary bubble: no quote, nothing to click. That was T292's suppression rule doing exactly what it was written to do, on the one case the feature exists for. ([e91f302](https://github.com/art-ws/muxeon/commit/e91f302c8c3d3dab4407904fe309d5c7c1b6ec2b))

## [0.1.17](https://github.com/art-ws/muxeon/compare/v0.1.16...v0.1.17) (2026-08-19)


### Changes

* **T285:** the liveness probe says what it found — an out-of-band death is news

  A session that dies outside the system — a park script, a crashed CLI agent, a hand in a terminal — has exactly one witness: the liveness sweep (FR-93). It changed the status and said nothing, so "half the park is down" was a mystery with an empty log. ([6aee61c](https://github.com/art-ws/muxeon/commit/6aee61c648ba22fd2c99400581ce59ba6c3f5091))
* **T287:** trimming a capped log is not free — amortize it, or every message pays

  The transport journal and the panel history are append-only JSONL with a double age/count cap. The count cap was enforced the moment the log went one record ([cb9f345](https://github.com/art-ws/muxeon/commit/cb9f345c6e54347d08e16f606ffb8070b22004e8)), closes [#rewrite](https://github.com/art-ws/muxeon/issues/rewrite)
* **T289:** the sweep needed the slack more than append did — it runs on a clock

  T287 amortized the count cap on the append path and left prune() exact. Watching the deployed stand showed why that is not enough: the retention sweep runs every 60 s and calls prune(), which rewrote the whole journal whenever it found even one record over the cap. ([1b1db13](https://github.com/art-ws/muxeon/commit/1b1db132419ab41ab593dbc436061db18f215414))

## [0.1.16](https://github.com/art-ws/muxeon/compare/v0.1.15...v0.1.16) (2026-08-18)


### Changes

* **T279:** a header toolbar the user assembles — pinned shortcuts to the two menus

  The topbar was half empty while the actions people reach for most sat two clicks deep in the chat kebab and the account menu. Now any of those items can be pinned into the header, and Settings has a Toolbar section that lists the whole catalogue — icon, name, what it does — with a switch per row. ([8428cd2](https://github.com/art-ws/muxeon/commit/8428cd2e84679d0b0756b8f525fbda8e894b9c28))
* **T280:** the console stops blinking — a re-render must not detach the pane

  The translator comes from context and was rebuilt on every App render, so its identity changed constantly. The console's attach effect listed it among its dependencies, so an unrelated re-render disposed the terminal, closed the tmux client and built both again — the pane blinked. ([63f8f97](https://github.com/art-ws/muxeon/commit/63f8f97c6956cac022eef1b0def100afeac1514b))
* **T281:** the console stops flashing Reconnect — and says which build it is

  Still blinking after T280, in a way that names its own mechanism: "Reconnect" appeared and vanished at speed. That is one re-attach cycle drawn out — connecting → (the previous socket's close arrives) ended → live — so two things were wrong. ([ac9bf46](https://github.com/art-ws/muxeon/commit/ac9bf463175a8bc8192cdd9c1522d6345cad9fd3))
* **T282:** panel statics answer "is this still current?" — ETag and no-cache

  The entry bundle keeps a stable name, so a browser holding it had no way to learn that dist/ had been rebuilt: statics went out with no ETag, no Last-Modified and no Cache-Control. A soft reload could keep yesterday's panel alive, which is how two console fixes looked like no fix at all. ([c514f04](https://github.com/art-ws/muxeon/commit/c514f04dae3a3ec477c491abf8c6400215aea287))
* **T284:** a shim that outlives its agent stops being harmless — it now exits

  dev1 was producing a continuous stream of "identity taken over by a new session" on the stand: four processes claimed the name, three of them orphaned by earlier agent sessions (PPID 1, started Aug 14, Aug 16, Aug 17) and one belonging to the live agent. ([93eef4e](https://github.com/art-ws/muxeon/commit/93eef4eedcde8e97a5eb6ec5c45247205318093c))

## [0.1.15](https://github.com/art-ws/muxeon/compare/v0.1.14...v0.1.15) (2026-08-17)


### Changes

* **T276:** a sent message puts the composer back in its resting shape

  Full screen (FR-70, T222/T223) is the mode for writing a LONG message. Once that message is sent, the reason for the mode is gone — but the card stayed grown: an empty canvas over the whole feed, hiding the answer the operator was waiting for, with the collapse left as a chore for the human. ([ff8be67](https://github.com/art-ws/muxeon/commit/ff8be6762f7175591d62873b919b1a4d0d4cfc71))

## [0.1.14](https://github.com/art-ws/muxeon/compare/v0.1.13...v0.1.14) (2026-08-17)


### Changes

* **T274:** reactions — a mark on a message, and an instruction for an agent

  Implements §19 (FR-161…FR-168) and the console-input record §12.9.6 (FR-170). ([03600b4](https://github.com/art-ws/muxeon/commit/03600b4dff7d31013ec70f76eb29c729fed92b5b))

## [0.1.13](https://github.com/art-ws/muxeon/compare/v0.1.12...v0.1.13) (2026-08-17)


### Changes

* **T270:** the panel's console stops being a picture of a terminal

  Screen Live polled a text snapshot every 3s: you could watch, not work. The operator asked for the real thing — a terminal in the panel, typed into with the same effect as sitting at the machine (exchange 239c3390). ([9c5eabb](https://github.com/art-ws/muxeon/commit/9c5eabba1dc3f068e500c5c0b591c4a47ccefae1))
* **T271:** raw mode leaves the panel — one way to type into a pane, not two

  Raw was an approximation of a terminal from the time there was none: text in verbatim, a console snapshot back as the reply. T270 gave the panel the real pane, so a second and weaker way to type into the same place is UI with no purpose — and it carried its own rules (a global toggle, media switched off, its own placeh… ([4e46599](https://github.com/art-ws/muxeon/commit/4e4659939929be1bb5aba5406dbaa9bac8cd5f80))

## [0.1.12](https://github.com/art-ws/muxeon/compare/v0.1.11...v0.1.12) (2026-08-14)


### Changes

* **T267:** the compact contract stops naming the path it forbids

  Operator asked whether the trailing "do NOT write reply.md, do NOT delete message.json, do NOT repeat the answer elsewhere" is necessary. It is not, and it was actively working against itself. ([2860d53](https://github.com/art-ws/muxeon/commit/2860d538e5c20e5a168db9cbb82bd815b19fd21f))
* **T268:** document how to make the token gauge appear, not just how to enable counting

  The guide said which two shapes are recognised but not how to get one on screen — which is the half an operator actually acts on when an agent shows nothing. ([f750854](https://github.com/art-ws/muxeon/commit/f7508547f79f2fd3301c997c9bcec8584ea54284))
* **T269:** send carries files, so the compact contract stops being the poorer one

  Operator request, from a gap they spotted: agents on the compact reply contract had no way to attach artifacts. The file contract returns anything left beside message.json, but the compact form has no folder to use — its own clause says leave it untouched, and an MCP-closed turn is not collected at all. ([6782c6b](https://github.com/art-ws/muxeon/commit/6782c6b6c4f9163b88f3dc612ea8cf7475806cb1))

## [0.1.11](https://github.com/art-ws/muxeon/compare/v0.1.10...v0.1.11) (2026-08-14)


### Changes

* **T266:** the token orb shows the percentage; the count moves into its tooltip

  Operator request. The header caption was "226 813 tok (23%)" — the longest, fastest-changing part of the chat header, competing with the histogram for width, while the number a reader acts on is how close to the ceiling the agent is. The caption is now the percentage alone. ([32ad877](https://github.com/art-ws/muxeon/commit/32ad877b63adf89be507c5b33fada0c61a8aff04))

## [0.1.10](https://github.com/art-ws/muxeon/compare/v0.1.9...v0.1.10) (2026-08-14)


### Changes

* **T256:** README — where the name comes from

  Operator's request: the front page should say what "Muxeon" means, because the name is coined and reads as arbitrary until someone explains it. ([bdd901a](https://github.com/art-ws/muxeon/commit/bdd901a342ea3a3b7e968260938ae80b43a83d1f))
* **T258:** drop the temporary token — the trusted publisher is configured

  The token existed for exactly the window npm forces open: a trusted publisher ([d92bf66](https://github.com/art-ws/muxeon/commit/d92bf66e24e67f2192922b8ba2ddc5c1b1c343b0)), closes [npm/cli#8544](https://github.com/npm/cli/issues/8544)
* **T261:** the reply contract follows the live MCP session, and send ends the turn

  The file contract (§13.2) is self-sufficient but costs the agent two extra model round-trips at the end of every turn — write reply.md, then a second call to delete message.json — and the answer only leaves after the turn ends. MCP send delivers at the moment of the call and costs one. ([ed05514](https://github.com/art-ws/muxeon/commit/ed05514147280b4ca1f6aebd2e27235d3b2ad4e7))
* **T265:** the shim supervises its session instead of repairing it on demand

  Reconnecting on the next tool call stopped being enough the moment session liveness became a signal: since T261 the coordinator hands the compact reply contract only to agents holding a live agent-plane session. ([ff8b40a](https://github.com/art-ws/muxeon/commit/ff8b40aa5d3b7e5d09c6d764fa75458aafc75327))

## [0.1.9](https://github.com/art-ws/muxeon/compare/v0.1.8...v0.1.9) (2026-08-12)


### Changes

* **T252:** provenance lives in publishConfig, not in the plugin options

  0.1.8 published cleanly and without an attestation. The cause is a line that has been wrong since it was written: `.releaserc.cjs` passed `provenance: true` as an option to @semantic-release/npm, and that plugin has no such option — it wraps `npm publish`, so provenance must be configured where npm itself reads it, in… ([c5b4ee9](https://github.com/art-ws/muxeon/commit/c5b4ee96a7643d1f90c9fa81e528148e8ac7a9af))

## [0.1.8](https://github.com/art-ws/muxeon/compare/v0.1.7...v0.1.8) (2026-08-12)


### Changes

* **T239:** the turn dir is the coordinator's, and an undelivered answer is never silent

  Live complaint (operator, exchange 2026-08-09): "the file exchange has not picked up the reply twice in a row — message.json deleted, the folder with reply.md just sits there". ([d42eebe](https://github.com/art-ws/muxeon/commit/d42eebe9b95a79f71429bde7626e36f35af0b117))
* **T245:** rename the project to muxeon (B6/B7, prepared off the live checkout)

  Stage B6 of docs/spec-muxeon-migration.md, done ahead of the cutover window on a branch in a separate worktree so the live stand keeps running from the old checkout untouched. Nothing here renames data or moves directories — that is B5 and B8-B14, and they still need a stopped stand. ([c17666a](https://github.com/art-ws/muxeon/commit/c17666a05a1f46f515a8a63edcbad021764379b2)), closes [#3](https://github.com/art-ws/muxeon/issues/3)
* **T246:** release.yml — a temporary NPM_TOKEN for the first publish (C1)

  npm cannot configure a trusted publisher for a package that does not exist yet: the setting lives on the package's own settings page, and publishing an initial ([5de245d](https://github.com/art-ws/muxeon/commit/5de245da8e5c2af6ac3446399db468c2df53a630)), closes [npm/cli#8544](https://github.com/npm/cli/issues/8544)
* **T248:** C3 — the package is unscoped, so the docs must say so

  The layered rename left one thing wrong in prose. `@art-ws/teamai` became `@art-ws/muxeon` everywhere it appeared as text, which is right for repository ([f37c9bc](https://github.com/art-ws/muxeon/commit/f37c9bcb7a2efd7f48ae5df41aa1f97be1a0b21b)), closes [#3](https://github.com/art-ws/muxeon/issues/3)
* **T249:** write the name as Muxeon in prose, not MUXEON

  The all-caps spelling was inherited, not chosen: TEAMAI is an acronym-ish compound where caps read as a wordmark, and the rename carried the shape over to a coined word, where it reads as shouting. Operator's call to change it. ([c5b8481](https://github.com/art-ws/muxeon/commit/c5b84812f34de638d044b79414a8b4063dd932ad))
* **T250:** release — npm reads NODE_AUTH_TOKEN here, not NPM_TOKEN

  Both dry runs failed with `EINVALIDNPMTOKEN Invalid npm token`, which reads like a bad secret and is not one. The runner log shows what actually happens: setup-node's `registry-url` writes an .npmrc holding `_authToken=${NODE_AUTH_TOKEN}` and points NPM_CONFIG_USERCONFIG at it, then exports NODE_AUTH_TOKEN with its own… ([525b6f2](https://github.com/art-ws/muxeon/commit/525b6f22376f1f7971027e208e107e1e04bdad05))
* **T251:** publish under the @art-ws scope — npm refuses the bare name

  The real release reached the registry and was rejected ([9c2832a](https://github.com/art-ws/muxeon/commit/9c2832abe1fc2d38dbfa59762cf7e80d6b4294aa))

## [0.1.7](https://github.com/art-ws/muxeon/compare/v0.1.6...v0.1.7) (2026-08-02)


### Changes

* **T237:** an optional `title` labels an agent or a user in the panel

  The panel printed the topology name everywhere, so a stand's sidebar read `dev` / `ceo` / `operator-web` — precise, but not what a person wants on the screen. `agents[].title` and `users[].title` add ONE optional label: where the panel prints a name it now prints the title, and the name stays one hover away. ([31994d5](https://github.com/art-ws/muxeon/commit/31994d51f891680a04fd1f7983721301c162a4b5))
* **T238:** biome format for the T237 tests (CI lint was red)

  The two test files gained their FR-156 cases after the last local lint run, so `biome check .` on CI printed two format diffs and failed the check job. Pure formatting — biome's own output applied verbatim, no assertion touched (43 pass in the two files, typecheck clean). ([376ce60](https://github.com/art-ws/muxeon/commit/376ce6039328f609f0baa9134abcc28fd4310c0a))

## [0.1.6](https://github.com/art-ws/muxeon/compare/v0.1.5...v0.1.6) (2026-08-01)


### Changes

* **T234:** the account circle moves to the topbar's right corner

  The operator asked for the sidebar's bottom-left account menu to go away and for a bare user circle to sit in the header's right corner instead — no name, no "Account" label — opening the SAME menu on click. ([e79ba8a](https://github.com/art-ws/muxeon/commit/e79ba8aa31905bbe2d7f666e0e13a9079322f319))
* **T235:** the account menu sank under the chat header

  The menu opened but its first item was painted over by the chat pane's header: .chat-header is a layer of its own (z-index 6, T116) and the popover — hanging off the topbar, which was unpositioned — competed with it directly from the root stacking context at z-index 5. ([ce575b9](https://github.com/art-ws/muxeon/commit/ce575b94aaa4f72380ddd5d8457ad24caae2dc02))
* **T236:** the self-chat becomes the full mirror of a user's traffic

  FR-128 promised an aggregate inbox and the code never built one. What the operator did see there — their own outgoing messages — was a side effect of a bug: the panel calls "us" whoever is not a listed peer, but in users mode the viewer's own row IS in peers, so peerOf filed every outgoing record under the sender (the… ([b438912](https://github.com/art-ws/muxeon/commit/b4389128d01330127e151f91432dd5555dcb271a))

## [0.1.5](https://github.com/art-ws/muxeon/compare/v0.1.4...v0.1.5) (2026-08-01)


### Changes

* **T232:** relay mode joins two NAT-bound servers through a hub

  Two servers that cannot reach each other directly now talk through a shared hub they both import: the satellite adds publish: true to its import and the hub consents with relay: true on that accept entry — a two-sided opt-in (invariant §10.28) with both flags defaulting to false, so every existing link behaves exactly… ([719134c](https://github.com/art-ws/muxeon/commit/719134c83126d8da1fb73409444eab85a9c16845))
* **T232:** the docs catch up with federation and relay (LLM.md, SECURITY, CONTRIBUTING, README)

  The agent runbook (docs/LLM.md) gains a relay subsection in step 11 — the satellite/hub configs, the two-sided opt-in rules, the mailbox behaviour, the consent warning to state to the human — plus a security-posture bullet and two troubleshooting rows (the no-grant warning and the reachability formula). ([b2862db](https://github.com/art-ws/muxeon/commit/b2862dbea8c094418c57f7e780561d175827f08f))

## [0.1.4](https://github.com/art-ws/muxeon/compare/v0.1.3...v0.1.4) (2026-07-31)


### Changes

* **T228:** Screen Live moves to the chat's actions menu

  Watching an agent's console observes the AGENT — it is not a way to compose a message, which is what everything else in the composer's "+" menu is for. The entry moves to the chat header's kebab, next to Reload, Shutdown and Pause, where the other agent actions already live (operator's call). ([2cba811](https://github.com/art-ws/muxeon/commit/2cba8116c320b14c9d4202cf8d0adeac688a9c0a))

## [0.1.3](https://github.com/art-ws/muxeon/compare/v0.1.2...v0.1.3) (2026-07-31)


### Changes

* **T217:** federation of servers

  A Muxeon server can now export its actors and import a neighbour's — agents and users on different instances interact as if they shared one machine, addressed by email-style FQNs (`dev@hq`, chains grow right, resolve by the LAST `@` — decision §18.10-8). ([ff81829](https://github.com/art-ws/muxeon/commit/ff81829327447ef2fd736e79f83e63e9c4386f71))
* **T219:** LLM.md learns federation (§18) — the runbook can now join stands

  The agent runbook stops at a single server; the product no longer does. New step 11 "Federation — joining stands (only if asked)": both sides of a link (exporter's federation{} + exported actors, importer's imports[] + the edge on the import node), the FQN naming rule, the debugging-cycle notes ($env-only tokens in bot… ([97b46ec](https://github.com/art-ws/muxeon/commit/97b46ec5562273cecb6ae33797d5647e85b6708e))
* **T220:** the agent accent becomes a Gemini-style halo

  The open chat's wash turns RADIAL — brightest around the composer, melting into the background toward the edges (the reference the operator sent), still color-mix'ed with the themed --bg so both themes work. ([d2e6a8a](https://github.com/art-ws/muxeon/commit/d2e6a8acd949ac526c7d70023bd0c7cf051b876c))
* **T221:** message times grow a "how long ago" tooltip

  Everywhere a message shows its clock time — chat bubbles and the transport journal — hovering now answers the question the clock alone does not: the tooltip carries the full local date-time plus a relative phrase ("5 minutes ago" / "5 минут назад", Intl.RelativeTimeFormat in the panel's language). ([c04a5fe](https://github.com/art-ws/muxeon/commit/c04a5feb0622e9c2940c41ed8f6b08711ad7d11e))
* **T222:** the composer floats on frosted glass and grows in place

  Three moves from the operator's Gemini reference ([ad28275](https://github.com/art-ws/muxeon/commit/ad282757a0c9c9d2ebbf1e66cbcf811158ba6493))
* **T223:** the grown composer owns the pane — Enter, one toggle, glass, edge wash

  Six panel fixes on top of T220/T222, from the operator's review ([de549af](https://github.com/art-ws/muxeon/commit/de549af71fec56874fe9f51a00306056134580e9))
* **T224:** the composer's glass was trapping every full-screen overlay

  Screen Live opened as a dark plate over the composer with its dialog spilling off the card's edge. The popup was fine; its containing block was not. ([1433b69](https://github.com/art-ws/muxeon/commit/1433b696b619c76c9177dda5f8988f3cb910aba9))
* **T225:** the transport journal reads like the chat — meta under the message

  The row was two columns: time and route on the left, the text hanging in the rest of the width. Long payloads — most of them, since agents talk in paragraphs — read as a narrow ribbon beside an empty gutter. ([ca5b236](https://github.com/art-ws/muxeon/commit/ca5b236bff1a2eaedf6796bb27843db2c9d79a11))
* **T226:** the rail circles get a dome

  The collapsed sidebar was a column of flat discs. They now read as slightly domed: a light catches the upper left, the lower right falls off into shade, and a whisper of a drop shadow lifts them off the rail. ([67c2df8](https://github.com/art-ws/muxeon/commit/67c2df86d2e3c1ba6ddff4396aec358639e0f5a7))
* **T227:** the changelog says what changed (release notes from commit bodies)

  Two releases' worth of entries read "ci: exempt package.json from the formatter" and nothing else, while eight tasks — federation among them — went out invisibly. ([9e21e74](https://github.com/art-ws/muxeon/commit/9e21e746b07d479feeb1e868aa2abe5eef80fd4b))

## [0.1.2](https://github.com/art-ws/muxeon/compare/v0.1.1...v0.1.2) (2026-07-31)


### Bug Fixes

* **ci:** exempt package.json from the formatter — the release job owns its style ([3848eb1](https://github.com/art-ws/muxeon/commit/3848eb1ba5aac8e14e522a7cde0a21d8cdf9a966))

## [0.1.1](https://github.com/art-ws/muxeon/compare/v0.1.0...v0.1.1) (2026-07-30)


### Bug Fixes

* **ci:** drop an input setup-node@v4 does not accept ([e0f60ca](https://github.com/art-ws/muxeon/commit/e0f60cabe853d6fb6e8b16526396b37fd2a6a351))
