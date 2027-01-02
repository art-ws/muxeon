// Base config schema (§7.1): the validated, resolved shape plus a hand-written
// structural validator. Runs after $ref/$env resolution (§7.2/§7.3); every
// violation is a fatal ConfigError with its location (FR-33). Cross-field rules
// (§7.5 — topology closure, queue-key uniqueness, …) are added in T05.

import { type CommandGrantsMap, type SessionGrantsMap, isLanguageTag } from "@muxeon/core";
import { hasEnvKey, joinPointer } from "./env";
import { ConfigError } from "./error";
import { parseKeyScript } from "./key-script";

export interface RetainConfig {
  readonly age?: string;
  readonly count?: number;
}

/**
 * Polling cadences (§7.1, NFR-10) — calibrated defaults (T41), each overridable:
 * outputPollMs 100 (output-fallback/native status poll, §5.2 — must stay below the
 * shortest agent turn; measured dummy-agent turn ≈ 300ms, capture-pane ≈ 3ms),
 * downProbeMs 1000 (§5.1 busy→down probe; has-session ≈ 2ms), routineTickMs 1000 and
 * routineRescanMs 30000 (§6 — the kill-switch/hot-add latency bound),
 * retentionSweepMs 60000 (§5.4), outboxPollMs 1000 (outbox pickup §13.4 — agent
 * initiative is not latency-critical; the settle window is a multiple of the tick),
 * idleTeardownSweepMs 60000 (idle auto-teardown sweep §5.1/FR-92 — coarse: the
 * window is minutes/hours, so ±sweep slop is immaterial), livenessProbeMs 2000
 * (liveness-probe sweep of non-busy sessions §5.1/FR-93 — has-session ≈ 2ms/agent,
 * ~0.1% duty-cycle; the panel sees a hand start/kill within the cadence).
 */
export interface CadenceConfig {
  readonly outputPollMs?: number;
  readonly downProbeMs?: number;
  readonly routineTickMs?: number;
  readonly routineRescanMs?: number;
  readonly retentionSweepMs?: number;
  readonly outboxPollMs?: number;
  /** Idle auto-teardown sweep cadence (§5.1/FR-92); default 60000. */
  readonly idleTeardownSweepMs?: number;
  /** Liveness-probe sweep cadence (§5.1/FR-93); default 2000. */
  readonly livenessProbeMs?: number;
  /**
   * Rendezvous safety-sweep cadence (§8.2/FR-105); default 5000. Backstop for the
   * event-driven trigger (`Dispatcher.afterTurn`): catches a sender that is already
   * idle with a pending intent, or a window that expires with no counter-send.
   */
  readonly rendezvousSweepMs?: number;
  /** User-presence fade-out sweep cadence (§17.5/FR-133); default 60000. */
  readonly presenceSweepMs?: number;
}

export interface ServerConfig {
  readonly port: number;
  readonly mcp: boolean;
  readonly queueDir?: string;
  readonly retain?: RetainConfig;
  readonly cadence?: CadenceConfig;
  /**
   * Presence window of users (§17.5, FR-133): a user counts as `online` while their
   * last SUCCESSFUL outgoing send is younger than this — sliding expiration, every
   * send pushes the window forward. Duration string (§7.1 grammar); absent ⇒
   * {@link DEFAULT_PRESENCE_TTL}. The state is in-memory (a restart starts everyone
   * offline until their first send); the fade-out sweep runs on `cadence.presenceSweepMs`.
   */
  readonly presenceTtl?: string;
  /**
   * Default WIP limit for every gated agent (§8.2 backpressure, FR-104): the most
   * un-drained records (pending + cur) the router admits before refusing new sends
   * with a NACK receipt. Per-agent `agent.wipLimit` overrides it; `0` means
   * unlimited. Absent ⇒ {@link DEFAULT_WIP_LIMIT}.
   */
  readonly wipLimit?: number;
  /**
   * Rendezvous after a WIP strike (§8.2, FR-105): when `A→B` is refused `WIP_LIMIT`
   * (FR-104) the server records an intent and, when sender A next goes idle, notifies
   * target B that A is free and waits for the counter-send `B→A`. Absent ⇒ resolved
   * defaults (enabled). See {@link resolveRendezvous}.
   */
  readonly rendezvous?: RendezvousConfig;
}

/** Default `server.port` (§26.3): an empty config must still load. */
export const DEFAULT_SERVER_PORT = 8080;

/** Default per-agent WIP limit when neither the agent nor the server sets one (FR-104). */
export const DEFAULT_WIP_LIMIT = 3;

/** Default `server.presenceTtl` (§17.5, FR-133) — the user online window. */
export const DEFAULT_PRESENCE_TTL = "15m";
/** Default presence fade-out sweep cadence in ms (§17.5, FR-133). */
export const DEFAULT_PRESENCE_SWEEP_MS = 60_000;

/**
 * Rendezvous / resume-after-WIP-strike config (§8.2, FR-105). Closed shape. When
 * `A→B` is refused `WIP_LIMIT`, an intent `(A→B)` is queued under A; on A going idle
 * the coordinator notifies B ("A is free — send it your message") and opens `window`
 * for the counter-send `B→A`. The intent is dropped ONLY on an accepted `B→A` or on
 * reaching `maxAttempts` (operator decision — no wall-clock TTL).
 */
export interface RendezvousConfig {
  /** Master switch; defaults to `true` when absent. */
  readonly enabled?: boolean;
  /** Wait for the counter-send `B→A` after notifying B; duration string (default `"15s"`). */
  readonly window?: string;
  /** Max notify rounds before the intent is dropped (default `8`). */
  readonly maxAttempts?: number;
}

/** Resolution defaults for {@link RendezvousConfig} (FR-105). */
export const DEFAULT_RENDEZVOUS_ENABLED = true;
export const DEFAULT_RENDEZVOUS_WINDOW = "15s";
export const DEFAULT_RENDEZVOUS_MAX_ATTEMPTS = 8;
/** Default rendezvous safety-sweep cadence in ms (§8.2/FR-105) when `cadence` omits it. */
export const DEFAULT_RENDEZVOUS_SWEEP_MS = 5000;

/** The rendezvous config with defaults applied (FR-105); `window` stays a duration string. */
export interface ResolvedRendezvous {
  readonly enabled: boolean;
  readonly window: string;
  readonly maxAttempts: number;
}

/** Resolve `server.rendezvous` against the FR-105 defaults. */
export function resolveRendezvous(server: ServerConfig): ResolvedRendezvous {
  const r = server.rendezvous;
  return {
    enabled: r?.enabled ?? DEFAULT_RENDEZVOUS_ENABLED,
    window: r?.window ?? DEFAULT_RENDEZVOUS_WINDOW,
    maxAttempts: r?.maxAttempts ?? DEFAULT_RENDEZVOUS_MAX_ATTEMPTS,
  };
}

/**
 * Resolve an agent's effective WIP limit (§8.2, FR-104): agent override, else the
 * server default, else {@link DEFAULT_WIP_LIMIT}. `0` is preserved (unlimited).
 */
export function resolveWipLimit(agent: AgentConfig, server: ServerConfig): number {
  return agent.wipLimit ?? server.wipLimit ?? DEFAULT_WIP_LIMIT;
}

/**
 * Graceful shutdown strategy (FR-64, §5.1): ask the agent to quit itself
 * (slash command and/or raw keys), wait up to graceMs for the session to die,
 * then hard kill-session. At least one of slash/keys/idle is required — a
 * teardown with none IS the hard kill, so the block would be noise.
 */
export interface TeardownConfig {
  /** Slash command name asking the agent to quit (the adapter renders it, FR-9). */
  readonly slash?: string;
  /** Raw tmux key names to send (e.g. ["C-c", "C-d"]); after slash when both set. */
  readonly keys?: readonly string[];
  /** Grace window in ms before the hard kill (default 5000). */
  readonly graceMs?: number;
  /**
   * Idle auto-teardown (FR-92, §5.1): retire a SYSTEM-RAISED session (provisioned
   * by Muxeon, not attached) after this much transport inactivity — no messages
   * routed to/from it while it stays idle. A duration string (`retain.age` grammar
   * §7.1, e.g. "1h"/"30m") or `true` (the 1h default); absent / `false` ⇒ off. The
   * resolved teardown strategy (this block) does the graceful close; new queued
   * work later lazy-revives the agent (FR-51).
   */
  readonly idle?: string | boolean;
}

export interface ProvisionConfig {
  readonly command: string | readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Auto-provision at server start on attach-miss (FR-50, §5.1); default false. */
  readonly auto?: boolean;
  /** Per-agent graceful shutdown override (FR-64); falls back to types.<type>.teardown. */
  readonly teardown?: TeardownConfig;
}

/**
 * An operator-invokable slash command (FR-66, §8.5/§12.4): rendered by the
 * agent's adapter (FR-9), output captured from the pane as-is. `keys`
 * (T118/T119, FR-80) is the key-DSL script (key-script.ts) interleaving
 * keystrokes, quoted literals and delays around the `capture` point — dialog
 * commands (/usage) close with `keys: "capture Escape"`.
 */
export interface CommandConfig {
  readonly slash: string;
  readonly keys?: string;
}

/**
 * Raw-mode capture rule (FR-88, §14.2): how the dispatcher captures the console
 * AFTER a raw turn completes (busy→idle). `keys` is the SAME key-DSL as slash
 * commands (FR-80, key-script.ts) — steps before `capture` navigate, the marker
 * snapshots the pane (default: the end, after stabilization), steps after return
 * the agent to its prompt. Absent / `{}` ⇒ the default rule (stabilize, then
 * capture the visible pane as-is). The block is closed; per-agent `raw` overrides
 * the per-type one (resolveRaw, like teardown).
 */
export interface RawModeConfig {
  readonly keys?: string;
}

/**
 * Names reserved for INTERNAL slash commands (FR-67): executed by Muxeon
 * itself, never typed into the agent's console — available on every agent
 * without configuration. A configured command may not shadow one (validation
 * rejects it, §7.5); the implementations live in @muxeon/lifecycle, which
 * keys its registry on this list (a test pins the two together).
 *
 * `pause`/`unpause` (§16.5, FR-198) mutate the pause registry rather than read
 * anything — the property that keeps every internal command laneless is not
 * "read-only" but "never types into the console", and these two never do.
 */
export const INTERNAL_COMMAND_SLASHES = ["screenshot", "pause", "unpause"] as const;

/**
 * Per-agent-type token accounting (§12.8, FR-103): sample the agent console's
 * token gauge every `sampleEvery`, keep per-minute detail for `minuteSpan`
 * (anything older folds into the hourly maximum), retain a 24h window. Absent
 * block (or `enabled: false`) ⇒ no sampling for the type. The block is closed.
 */
export interface TokenTrackingConfig {
  /** Master switch; defaults to `true` when the block is present. */
  readonly enabled?: boolean;
  /** Console-sample cadence, duration string (default `"60s"`). */
  readonly sampleEvery?: string;
  /** Depth of per-minute resolution, duration string (default `"60m"`); older → hourly max. */
  readonly minuteSpan?: string;
  /** Token ceiling for the panel health indicator — 100% / red (default `1000000`). */
  readonly maxThreshold?: number;
}

/** Per-agent-type defaults (§7.1): teardown strategy + slash commands (FR-64/FR-66). */
export interface AgentTypeConfig {
  readonly teardown?: TeardownConfig;
  /** Type-level command list; merged with agent.commands (agent wins by name). */
  readonly commands?: readonly CommandConfig[];
  /** Type-level raw-mode capture rule (FR-88); per-agent `raw` overrides it. */
  readonly raw?: RawModeConfig;
  /** Type-level token accounting (§12.8, FR-103); absent ⇒ off for the type. */
  readonly tokens?: TokenTrackingConfig;
}

export interface AgentConfig {
  readonly name: string;
  /**
   * Display label in the panel (§12.7, FR-156); absent ⇒ the `name` is shown.
   * Purely presentational: `name` stays the identity, the queue key and the
   * address — a title is never routable and needs no uniqueness.
   */
  readonly title?: string;
  readonly type: string;
  readonly tmux: string;
  readonly cwd?: string;
  /** File-exchange dir override (§13.1); default <cwd>/.muxeon → <root>/<session>/exchange. */
  readonly exchangeDir?: string;
  /**
   * Which reply contract this agent is instructed with (§13.6, FR-156). Default
   * `auto`: the compact MCP form while the agent holds a live agent-plane session,
   * the file contract otherwise — re-decided per message, so removing a shim needs
   * no config change. The pins exist because the auto signal is truth at injection
   * time only: `exchange` keeps an agent on the universal path even when its MCP
   * is up (the safe pin — a shim dying mid-turn cannot strand an answer), `mcp`
   * forces the compact form for an agent whose client the server cannot observe.
   */
  readonly replyVia?: "auto" | "exchange" | "mcp";
  readonly provision?: ProvisionConfig;
  /** Per-agent retention override (§5.4/§7.1); falls back to server.retain. */
  readonly retain?: RetainConfig;
  /** Agent-level slash commands (FR-66); merged over types.<type>.commands. */
  readonly commands?: readonly CommandConfig[];
  /** Agent-level raw-mode capture rule (FR-88); overrides types.<type>.raw. */
  readonly raw?: RawModeConfig;
  /** UI accent color (FR-73), `#rgb`/`#rrggbb`; absent ⇒ the panel picks from its palette. */
  readonly color?: string;
  /**
   * WIP-limit override (§8.2 backpressure, FR-104): the most un-drained records
   * (pending + cur) the router admits for THIS agent before refusing new sends.
   * Falls back to `server.wipLimit` then {@link DEFAULT_WIP_LIMIT}. `0` ⇒ unlimited
   * — set it on hub/coordinator nodes whose reachability must never be throttled.
   */
  readonly wipLimit?: number;
  /**
   * Group membership (§15.1, FR-106): the ONE group this agent belongs to (a
   * broadcast to that group — or any ancestor — reaches it). Must name a group
   * declared in top-level `groups`. Absent ⇒ the agent sits at the tree root.
   */
  readonly group?: string;
  /**
   * Flat tags this agent carries (§15.1, FR-107). The tag namespace is IMPLICIT —
   * the union of every agent's `tags`; a broadcast to a tag reaches all carriers.
   * Non-empty strings, deduped within the agent.
   */
  readonly tags?: readonly string[];
  /**
   * Federation export (§18.2, FR-137): only an exported actor exists to other
   * servers — `true` exports under the own name, a string under that alias.
   * Absent ⇒ invisible from outside, even by enumeration (§10.24).
   */
  readonly exported?: true | string;
}

/**
 * An agent group (§15.1–15.2, FR-106): a node in the broadcast forest. `parent`
 * (when set) names another declared group, forming a hierarchy; a broadcast to a
 * group reaches every agent in it or any transitive descendant. Closed shape
 * `{ name, parent? }`; uniqueness/acyclicity/reference rules are §7.5 (validate.ts).
 */
export interface GroupConfig {
  readonly name: string;
  readonly parent?: string;
}

export interface ChannelConfig {
  readonly type: string;
  /**
   * Stable instance name of the channel (§17.2, FR-125) — the key of a user's
   * binding (`users[].channels`). Absent ⇒ the `type` (valid while there is only
   * one channel of that type); names are unique across channels, which is what
   * allows two telegram bots side by side (decision §17.10-10).
   */
  readonly name?: string;
  /**
   * Legacy single-operator binding (§12.1): the ONE operator node this channel
   * serves. In users mode (§17.2) it is absent — identity comes from the
   * `users[].channels` bindings instead (FR-125/FR-132).
   */
  readonly bindOperator?: string;
  readonly defaultTarget?: string;
  /** Channel-type-specific fields (e.g. a resolved token); preserved verbatim. */
  readonly [key: string]: unknown;
}

/**
 * A user's password (§17.2, FR-122): EXACTLY one of the two forms.
 * `password` is a literal or an `$env` reference (the point relaxation of §10.7 —
 * a literal warns at boot, decision §17.10-1); `passwordHash` is an inline
 * argon2id/bcrypt hash (a hash is not a secret in the §10.7 sense), generated by
 * `muxeon hash-password` (§17.4).
 */
export interface UserAuthConfig {
  readonly password?: string;
  readonly passwordHash?: string;
}

/**
 * One channel binding of a user (§17.2, FR-125), keyed by `channels[].name`:
 * `true` for webchat (the login IS the identity), `{ alias }` for telegram/slack
 * (the identity inside that channel — unique within the channel).
 */
export type UserChannelBinding = true | { readonly alias: string };

/** Reply-contract modes (§13.6, FR-156) — see AgentConfig.replyVia. */
export const REPLY_VIA_MODES = ["auto", "exchange", "mcp"] as const;
export type ReplyViaConfig = (typeof REPLY_VIA_MODES)[number];

/** Roles (§17.2, FR-121): panel-surface coarse role; NO transport ACL (§17.8). */
export const USER_ROLES = ["admin", "user"] as const;
export type UserRole = (typeof USER_ROLES)[number];

/**
 * A human participant (§17.1, FR-121). A full topology node with ONE pseudo-session
 * queue (§5.3) and ≥0 channel bindings; `group`/`tags` work exactly as an agent's
 * (§15.2). `wipLimit` is not settable — a human is never throttled (§17.2).
 */
export interface UserConfig {
  readonly name: string;
  /** Display label in the panel (§12.7, FR-156) — the agent's field verbatim. */
  readonly title?: string;
  /** UI accent color (FR-73), `#rgb`/`#rrggbb`; absent ⇒ the panel picks one. */
  readonly color?: string;
  /** The ONE group this user belongs to (§15.2, FR-130); must be declared. */
  readonly group?: string;
  /** Flat tags this user carries (§15.2, FR-130). */
  readonly tags?: readonly string[];
  /** Panel role (§17.7, FR-131); absent ⇒ "user". */
  readonly role?: UserRole;
  /** Password block (FR-122); required when the user binds a webchat channel. */
  readonly auth?: UserAuthConfig;
  /** Channel bindings keyed by `channels[].name` (FR-125). */
  readonly channels?: Readonly<Record<string, UserChannelBinding>>;
  /** Federation export (§18.2, FR-137) — same semantics as an agent's `exported`. */
  readonly exported?: true | string;
}

/**
 * One outgoing federation link (§18.2, FR-137): a named reference to another
 * server. `name` is the importer-chosen local alias (hosts-file style) — it
 * becomes the FQN suffix of every actor imported through this link AND a legal
 * topology node (§18.5, decision §18.10-6). `token` is issued by THE OTHER side
 * and must arrive as an `$env` reference (§10.7 — channel-class secret, no
 * relaxation). `transit` (default true, decision §18.10-1) re-exports the
 * neighbour's visible actors to this server's own importers. `publish`
 * (default false, §18.11/FR-152) sends this server's OWN export surface UP the
 * link — the satellite half of relay mode; it takes effect only when the hub's
 * accept entry consents with `relay` (invariant §10.28), and needs no
 * `federation` block of its own.
 */
export interface ImportConfig {
  readonly name: string;
  readonly url: string;
  readonly token: string;
  readonly transit?: boolean;
  readonly publish?: boolean;
}

/**
 * One issued federation token (§18.2): `name` is what THIS server calls the
 * importer holding it — the suffix stamped onto inbound `from` FQNs (§18.5,
 * anti-spoof §10.24) and the reply tail those FQNs resolve back through.
 * `relay` (default false, §18.11/FR-152) is the hub half of relay mode: accept
 * this importer's published surface and re-export it to every neighbour; the
 * name then joins the shared link-name namespace (§10.17) as a topology node.
 */
export interface FederationAcceptConfig {
  readonly name: string;
  readonly token: string;
  readonly relay?: boolean;
}

/**
 * The incoming side of federation (§18.2, FR-137): a SEPARATE listener (§18.7,
 * decision §18.10-9 — never the §8.1 surface), loopback by default, behind a
 * reverse-proxy in the general case (§12.6 rules). `publishStatus` (default
 * true, §18.4/FR-149) publishes the availability projection of this server's
 * exported actors to its importers — per SERVER, matching the export-grant
 * granularity (§18.10-2); turning it off hides only availability, not the
 * actors (importers see them as `unknown`). `statusDebounceMs` (default 1000,
 * the §7.1 cadence family) coalesces outgoing status frames so a flapping
 * `idle↔busy` agent does not flood the link.
 */
export interface FederationConfig {
  readonly port: number;
  readonly bind?: string;
  readonly publishStatus?: boolean;
  readonly statusDebounceMs?: number;
  readonly accept: readonly FederationAcceptConfig[];
}

/** Default `federation.bind` (§18.2): loopback — the internet goes through a reverse-proxy. */
export const DEFAULT_FEDERATION_BIND = "127.0.0.1";
/** Default `federation.publishStatus` (§18.4, FR-149). */
export const DEFAULT_FEDERATION_PUBLISH_STATUS = true;
/** Default `federation.statusDebounceMs` (§18.4, FR-149). */
export const DEFAULT_FEDERATION_STATUS_DEBOUNCE_MS = 1000;
/** Default per-import `transit` (§18.2, decision §18.10-1). */
export const DEFAULT_IMPORT_TRANSIT = true;
/** Default per-import `publish` (§18.11, FR-152) — relay is a two-sided opt-in. */
export const DEFAULT_IMPORT_PUBLISH = false;
/** Default per-accept `relay` (§18.11, FR-152). */
export const DEFAULT_ACCEPT_RELAY = false;

/** The channel's binding key (§17.2, FR-125): its `name`, defaulting to its `type`. */
export function channelName(channel: ChannelConfig): string {
  return channel.name ?? channel.type;
}

/** A user's effective role (§17.2, FR-121): the declared one, default "user". */
export function userRole(user: UserConfig): UserRole {
  return user.role ?? "user";
}

/** One picker block of the reaction catalog (§19.2, FR-161). Closed shape. */
export interface ReactionCategoryConfig {
  readonly name: string;
  /** Block heading in the picker; absent ⇒ the panel prints `name`. */
  readonly title?: string;
}

/**
 * One declared reaction (§19.2, FR-161). `key` is the identity (its own namespace
 * — a key is never an address, §19.3); `emoji` is the presentation; `agentMessage`
 * is what an agent whose message was reacted to actually receives, verbatim, and
 * may be a full instruction rather than an emotion (§19.1). `expectsReply` is the
 * ONE switch between a notice and a real turn (§19.6).
 */
export interface ReactionItemConfig {
  readonly key: string;
  readonly emoji: string;
  readonly label?: string;
  readonly category?: string;
  readonly agentMessage?: string;
  readonly expectsReply?: boolean;
}

/** Picker presentation knobs (§19.2/§19.8, FR-166). */
export interface ReactionPickerConfig {
  /** Length of the frequency-ordered "Recent" block; 0 hides it. Default 12. */
  readonly recentLimit?: number;
}

/**
 * The reaction catalog (§19.2, FR-161) — a TOP-LEVEL block like `groups`: it is
 * shared by the panel and the agent plane and belongs to no channel. Absent ⇒
 * reactions are off everywhere (no picker, surfaces answer REACTIONS_DISABLED).
 * The palette is CLOSED by this catalog on purpose: an emoji nobody declared has
 * no text for an agent, no category and no meaningful place in Recent (§19.1).
 */
export interface ReactionsConfig {
  readonly categories?: readonly ReactionCategoryConfig[];
  readonly items: readonly ReactionItemConfig[];
  readonly picker?: ReactionPickerConfig;
}

/** Default length of the Recent block (§19.8, FR-166). */
export const REACTIONS_DEFAULT_RECENT_LIMIT = 12;

/**
 * Deferred self-chains (§21.6, FR-193) — a TOP-LEVEL block like `reactions`: the
 * caps within which an agent may schedule work for itself, and the switch that
 * turns the whole subsystem off. Absent ⇒ the defaults below; the DANGEROUS half
 * of the feature is not gated here at all but by `commandGrants`/`sessionGrants`
 * with an explicit self cell (§21.6), which are empty — deny — until an operator
 * writes them.
 */
export interface SchedulesConfig {
  readonly enabled?: boolean;
  readonly maxChainsPerAgent?: number;
  readonly maxItems?: number;
  /** Floor of a NON-ZERO delay; `"0s"` is always allowed (§21.9-Q5). */
  readonly minDelay?: string;
  /** Horizon of the WHOLE chain — the sum of its delays (§21.9-Q5). */
  readonly maxDelay?: string;
  readonly maxText?: number;
  readonly idleWait?: string;
  /** Default stillness window for `after: "quiet"` (§21.10, FR-200). */
  readonly quietWindow?: string;
  /** Default cap on a conditional wait when an item names no `timeout` (§21.10). */
  readonly quietTimeout?: string;
  readonly catchUpGrace?: string;
}

/**
 * Agent alarms (§22.8, FR-207) — a TOP-LEVEL block like `schedules`: the caps an
 * alarm must fit and the subsystem's kill switch. Absent ⇒ ON with the defaults
 * below (the operator's request: "enabled by default"). Unlike reactions there is
 * nothing to declare before the feature works — an alarm needs only a human
 * neighbour to be heard by.
 */
export interface AlarmsConfig {
  readonly enabled?: boolean;
  /** Bytes of alarm text. */
  readonly maxText?: number;
  /** Answer options an alarm may offer. */
  readonly maxOptions?: number;
  /** Characters per answer option. */
  readonly maxOptionLength?: number;
}

/** Defaults of the `alarms` block (§22.8). */
export const ALARMS_DEFAULT_MAX_TEXT = 4096;
export const ALARMS_DEFAULT_MAX_OPTIONS = 6;
export const ALARMS_DEFAULT_MAX_OPTION_LENGTH = 80;

/** Audio formats a synthesis command may be asked for (§24.8) — all play in every browser. */
export const VOICE_FORMATS = ["m4a", "mp3", "wav"] as const;
export type VoiceFormat = (typeof VOICE_FORMATS)[number];

/**
 * The synthesis command of the voice mode (§24.6.1, FR-224): an argv with a fixed
 * contract behind which any engine may stand. `command[0]` is an absolute path — the
 * command runs without a shell and without a lookup.
 */
export interface VoiceTtsConfig {
  readonly command: readonly string[];
  readonly format?: VoiceFormat;
  /** Language → the command's `--voice`; a base tag ("ru") covers its regions. */
  readonly voices?: Readonly<Record<string, string>>;
  /** Extra environment of the command; secrets arrive here as `$env` (§7.3). */
  readonly env?: Readonly<Record<string, string>>;
  readonly timeout?: string;
  /** Characters read aloud; a longer answer is cut at a sentence (§24.6.2). */
  readonly maxChars?: number;
}

/**
 * The voice mode (§24.8, FR-227). Absent ⇒ there is no voice mode: no button, no
 * settings section, no synthesis — the panel is exactly what it was.
 */
export interface VoiceConfig {
  readonly tts: VoiceTtsConfig;
  /** Words the speech recognizer should expect — names, jargon (§24.4). */
  readonly vocabulary?: readonly string[];
}

/** Defaults of the `voice` block (§24.8). */
export const VOICE_DEFAULT_FORMAT: VoiceFormat = "m4a";
export const VOICE_DEFAULT_TIMEOUT = "60s";
export const VOICE_DEFAULT_MAX_CHARS = 2000;

export type TopologyMap = Readonly<Record<string, readonly string[]>>;

/** Which settings file wins where both set the same thing (§26.2). */
export const CONFIG_PRIORITIES = ["runtime", "static"] as const;
export type ConfigPriority = (typeof CONFIG_PRIORITIES)[number];

/** Where the runtime settings live and how they rank (§26.2, FR-239) — static file only. */
export interface RuntimeConfigBlock {
  /** Relative to <config_dir>; default `muxeon.runtime.json`. */
  readonly file?: string;
  readonly priority?: ConfigPriority;
}

export interface MuxeonConfig {
  /**
   * Optional human label for this configuration/instance (FR-90, §7.1) — shown in
   * the web panel topbar and page title (`<name> - Muxeon`). Absent ⇒ the server
   * resolves it to the host's `hostname()` (the default is environment-derived, so
   * it lives at boot, not here).
   */
  readonly name?: string;
  /** The second settings file (§26.2, FR-239); legal in the static file only. */
  readonly runtimeConfig?: RuntimeConfigBlock;
  readonly server: ServerConfig;
  readonly agents: readonly AgentConfig[];
  readonly topology: TopologyMap;
  readonly channels: readonly ChannelConfig[];
  /**
   * Human participants (§17.1, FR-121): named people with their own login, queue
   * and channel bindings. Absent ⇒ the legacy single-operator world (§12.1) — the
   * behaviour of every existing config is unchanged (FR-132).
   */
  readonly users?: readonly UserConfig[];
  /**
   * Agent groups (§15.1, FR-106): a forest (`parent`) of broadcast targets; each
   * agent belongs to ≤1 group (`agents[].group`). Absent ⇒ no groups. Groups are
   * input-only topology nodes — addressable `to`, never a queue/session/status.
   */
  readonly groups?: readonly GroupConfig[];
  /**
   * Message reactions (§19.2, FR-161): the declared palette — categories, keys,
   * emoji, the text each reaction delivers to an agent. Absent ⇒ reactions are off
   * (every existing config behaves exactly as before).
   */
  readonly reactions?: ReactionsConfig;
  /**
   * Deferred self-chains (§21.6, FR-193): the caps an agent's own schedules live
   * within, and the subsystem's kill switch. Absent ⇒ defaults (the feature is
   * on, but its command/control halves stay denied until a self grant exists).
   */
  readonly schedules?: SchedulesConfig;
  /**
   * Agent alarms (§22.8, FR-207): caps and the kill switch. Absent ⇒ the feature
   * is ON with defaults; `enabled: false` switches every door off at once.
   */
  readonly alarms?: AlarmsConfig;
  /** The voice mode (§24.8, FR-227): the synthesis command; absent ⇒ no voice mode. */
  readonly voice?: VoiceConfig;
  /** Per-agent-type defaults keyed by adapter type (§7.1, FR-64). */
  readonly types?: Readonly<Record<string, AgentTypeConfig>>;
  /**
   * Directed agent→agent slash-command ACL (FR-94/FR-95, §7.1): a grant
   * `{ "<from>": { "<to>": ["<slash>"] } }` lets agent `from` run those commands
   * on agent `to` via the agent-plane MCP tools (`send_command`/`list_commands`).
   * It NARROWS within the topology — a command still needs a §10.2 edge AND the
   * recipient's catalog (FR-66). `"*"` matches any sender key, any recipient key,
   * and (as a command-list element) every command the recipient has. Absent ⇒ no
   * agent→agent commands are permitted (the §10.10 default).
   */
  readonly commandGrants?: CommandGrantsMap;
  /**
   * Directed agent→agent session-control ACL (FR-96/FR-97, §7.1): a grant
   * `{ "<from>": { "<to>": ["<action>"] } }` lets agent `from` run those lifecycle
   * actions (start/stop/shutdown/restart/reload, SESSION_ACTIONS) on agent `to`'s
   * session via the agent-plane MCP tools (`control_session`/`list_controls`). It
   * NARROWS within the topology — an action still needs a §10.2 edge AND the
   * recipient's applicable catalog (start/restart/reload need a provision command).
   * `"*"` matches any sender key, any recipient key, and (as an action-list element)
   * every action the recipient supports. Absent ⇒ no agent→agent session control is
   * permitted (the §10.10 default).
   */
  readonly sessionGrants?: SessionGrantsMap;
  /**
   * Outgoing federation links (§18.2, FR-137): this server as an importer.
   * Absent ⇒ no outgoing federation; together with an absent `federation`
   * block the server behaves exactly as before (FR-146).
   */
  readonly imports?: readonly ImportConfig[];
  /**
   * Incoming federation side (§18.2, FR-137): the separate link listener and the
   * tokens this server issues. Absent ⇒ nothing to connect to (FR-146).
   */
  readonly federation?: FederationConfig;
}

// Channel fields treated as secrets: they MUST be `$env` references, never inline
// (§7.3). Channel implementations (T29) may extend this set.
const CHANNEL_SECRET_FIELDS = [
  "token",
  "secret",
  "apiKey",
  "apiSecret",
  "password",
  "webhookSecret",
];

// --- structural helpers -----------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireObject(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw new ConfigError("expected an object", { path });
  return value;
}

function requireArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new ConfigError("expected an array", { path });
  return value;
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== "string") throw new ConfigError("expected a string", { path });
  return value;
}

function requireNonEmptyString(value: unknown, path: string): string {
  const text = requireString(value, path);
  if (text.length === 0) throw new ConfigError("expected a non-empty string", { path });
  return text;
}

function requireBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new ConfigError("expected a boolean", { path });
  return value;
}

function requireNonNegativeInt(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new ConfigError("expected a non-negative integer", { path });
  }
  return value;
}

function optionalField<T>(
  obj: Record<string, unknown>,
  key: string,
  basePath: string,
  validate: (value: unknown, path: string) => T,
): T | undefined {
  const value = obj[key];
  return value === undefined ? undefined : validate(value, joinPointer(basePath, key));
}

// --- section validators -----------------------------------------------------

function validateRetain(value: unknown, path: string): RetainConfig {
  const obj = requireObject(value, path);
  const retain: { age?: string; count?: number } = {};
  const age = optionalField(obj, "age", path, requireNonEmptyString);
  const count = optionalField(obj, "count", path, requireNonNegativeInt);
  if (age !== undefined) retain.age = age;
  if (count !== undefined) retain.count = count;
  return retain;
}

const CADENCE_FIELDS = [
  "outputPollMs",
  "downProbeMs",
  "routineTickMs",
  "routineRescanMs",
  "retentionSweepMs",
  "outboxPollMs",
  "idleTeardownSweepMs",
  "livenessProbeMs",
  "rendezvousSweepMs",
  "presenceSweepMs",
] as const;

function validateCadence(value: unknown, path: string): CadenceConfig {
  const obj = requireObject(value, path);
  const cadence: Record<string, number> = {};
  for (const field of CADENCE_FIELDS) {
    const fieldPath = joinPointer(path, field);
    const raw = obj[field];
    if (raw === undefined) continue;
    const ms = requireNonNegativeInt(raw, fieldPath);
    if (ms === 0) throw new ConfigError(`${field} must be a positive integer`, { path: fieldPath });
    cadence[field] = ms;
  }
  for (const key of Object.keys(obj)) {
    if (!(CADENCE_FIELDS as readonly string[]).includes(key)) {
      throw new ConfigError(`unknown cadence field "${key}"`, { path: joinPointer(path, key) });
    }
  }
  return cadence;
}

function validateServer(value: unknown, path: string): ServerConfig {
  const obj = requireObject(value, path);
  const portPath = joinPointer(path, "port");
  const port = requireNonNegativeInt(obj.port, portPath);
  if (port > 65535) throw new ConfigError("server.port must be in 0..65535", { path: portPath });
  const mcp = obj.mcp === undefined ? true : requireBoolean(obj.mcp, joinPointer(path, "mcp"));
  const queueDir = optionalField(obj, "queueDir", path, requireNonEmptyString);
  const retain =
    obj.retain === undefined ? undefined : validateRetain(obj.retain, joinPointer(path, "retain"));
  const cadence =
    obj.cadence === undefined
      ? undefined
      : validateCadence(obj.cadence, joinPointer(path, "cadence"));
  const wipLimit = optionalField(obj, "wipLimit", path, requireNonNegativeInt);
  const presenceTtl = optionalField(obj, "presenceTtl", path, requireDuration);
  const rendezvous =
    obj.rendezvous === undefined
      ? undefined
      : validateRendezvous(obj.rendezvous, joinPointer(path, "rendezvous"));
  const server: {
    port: number;
    mcp: boolean;
    queueDir?: string;
    retain?: RetainConfig;
    cadence?: CadenceConfig;
    wipLimit?: number;
    presenceTtl?: string;
    rendezvous?: RendezvousConfig;
  } = {
    port,
    mcp,
  };
  if (queueDir !== undefined) server.queueDir = queueDir;
  if (retain !== undefined) server.retain = retain;
  if (cadence !== undefined) server.cadence = cadence;
  if (wipLimit !== undefined) server.wipLimit = wipLimit;
  if (presenceTtl !== undefined) server.presenceTtl = presenceTtl;
  if (rendezvous !== undefined) server.rendezvous = rendezvous;
  return server;
}

// rendezvous: { enabled?, window?, maxAttempts? } — closed (§8.2, FR-105). `window`
// is a duration string (retain.age grammar §7.1), parsed to ms at boot; `maxAttempts`
// a positive integer. No TTL field — an intent is dropped only on an accepted B→A or
// on maxAttempts (operator decision).
function validateRendezvous(value: unknown, path: string): RendezvousConfig {
  const obj = requireObject(value, path);
  for (const key of Object.keys(obj)) {
    if (key !== "enabled" && key !== "window" && key !== "maxAttempts") {
      throw new ConfigError(`unknown rendezvous field "${key}"`, { path: joinPointer(path, key) });
    }
  }
  const out: { enabled?: boolean; window?: string; maxAttempts?: number } = {};
  if (obj.enabled !== undefined) {
    out.enabled = requireBoolean(obj.enabled, joinPointer(path, "enabled"));
  }
  if (obj.window !== undefined) {
    out.window = requireDuration(obj.window, joinPointer(path, "window"));
  }
  if (obj.maxAttempts !== undefined) {
    const maxPath = joinPointer(path, "maxAttempts");
    const n = requireNonNegativeInt(obj.maxAttempts, maxPath);
    if (n === 0)
      throw new ConfigError("rendezvous.maxAttempts must be a positive integer", { path: maxPath });
    out.maxAttempts = n;
  }
  return out;
}

function validateCommand(value: unknown, path: string): string | string[] {
  if (typeof value === "string") {
    if (value.length === 0) throw new ConfigError("provision.command must be non-empty", { path });
    return value;
  }
  const arr = requireArray(value, path);
  if (arr.length === 0) throw new ConfigError("provision.command must be non-empty", { path });
  return arr.map((item, i) => requireNonEmptyString(item, joinPointer(path, String(i))));
}

function validateStringMap(value: unknown, path: string): Record<string, string> {
  const obj = requireObject(value, path);
  const out: Record<string, string> = {};
  for (const [key, child] of Object.entries(obj)) {
    out[key] = requireString(child, joinPointer(path, key));
  }
  return out;
}

// Duration grammar (§7.1, same as retain.age): "<n>ms|s|m|h|d", positive amount.
// Parsed to ms at boot (parseRetainAge); the shape/grammar check is fail-fast here.
const DURATION = /^(\d+)(ms|s|m|h|d)$/;

function requireDuration(value: unknown, path: string): string {
  const text = requireNonEmptyString(value, path);
  const match = DURATION.exec(text);
  if (match === null || Number(match[1]) <= 0) {
    throw new ConfigError(`expected a positive duration (e.g. "1h", "30m"), got "${text}"`, {
      path,
    });
  }
  return text;
}

// teardown: { slash?, keys?, graceMs?, idle? } — closed; at least one of
// slash/keys/idle (a teardown with none IS the hard kill — the block would be
// noise, FR-64). `idle` (FR-92): a duration string or boolean — auto-teardown on
// transport inactivity for system-raised sessions (§5.1).
function validateTeardown(value: unknown, path: string): TeardownConfig {
  const obj = requireObject(value, path);
  for (const key of Object.keys(obj)) {
    if (key !== "slash" && key !== "keys" && key !== "graceMs" && key !== "idle") {
      throw new ConfigError(`unknown teardown field "${key}"`, { path: joinPointer(path, key) });
    }
  }
  const slash = optionalField(obj, "slash", path, requireNonEmptyString);
  const keys =
    obj.keys === undefined
      ? undefined
      : requireArray(obj.keys, joinPointer(path, "keys")).map((key, i) =>
          requireNonEmptyString(key, joinPointer(joinPointer(path, "keys"), String(i))),
        );
  // idle: boolean (true ⇒ default 1h, false ⇒ off) or a positive duration string.
  const idle =
    obj.idle === undefined
      ? undefined
      : typeof obj.idle === "boolean"
        ? obj.idle
        : requireDuration(obj.idle, joinPointer(path, "idle"));
  const hasSlashOrKeys = slash !== undefined || (keys !== undefined && keys.length > 0);
  if (!hasSlashOrKeys && obj.idle === undefined) {
    throw new ConfigError("teardown requires slash, keys, and/or idle (else it IS the hard kill)", {
      path,
    });
  }
  const graceMs = obj.graceMs;
  if (
    graceMs !== undefined &&
    (typeof graceMs !== "number" || !Number.isInteger(graceMs) || graceMs < 0)
  ) {
    throw new ConfigError("teardown.graceMs must be a non-negative integer", {
      path: joinPointer(path, "graceMs"),
    });
  }
  const teardown: { slash?: string; keys?: string[]; graceMs?: number; idle?: string | boolean } =
    {};
  if (slash !== undefined) teardown.slash = slash;
  if (keys !== undefined) teardown.keys = keys;
  if (graceMs !== undefined) teardown.graceMs = graceMs as number;
  if (idle !== undefined) teardown.idle = idle;
  return teardown;
}

function validateProvision(value: unknown, path: string): ProvisionConfig {
  const obj = requireObject(value, path);
  const command = validateCommand(obj.command, joinPointer(path, "command"));
  const cwd = optionalField(obj, "cwd", path, requireNonEmptyString);
  const env =
    obj.env === undefined ? undefined : validateStringMap(obj.env, joinPointer(path, "env"));
  const auto = optionalField(obj, "auto", path, requireBoolean);
  const teardown =
    obj.teardown === undefined
      ? undefined
      : validateTeardown(obj.teardown, joinPointer(path, "teardown"));
  const provision: {
    command: string | string[];
    cwd?: string;
    env?: Record<string, string>;
    auto?: boolean;
    teardown?: TeardownConfig;
  } = {
    command,
  };
  if (cwd !== undefined) provision.cwd = cwd;
  if (env !== undefined) provision.env = env;
  if (auto !== undefined) provision.auto = auto;
  if (teardown !== undefined) provision.teardown = teardown;
  return provision;
}

// commands: [{slash, keys?}] — closed per entry; slash names unique in one
// list (the merge keys on them, FR-66) and never an internal name (FR-67);
// `keys` must parse as a key script (FR-80).
function validateCommands(value: unknown, path: string): CommandConfig[] {
  const seen = new Set<string>();
  return requireArray(value, path).map((item, i) => {
    const itemPath = joinPointer(path, String(i));
    const obj = requireObject(item, itemPath);
    for (const key of Object.keys(obj)) {
      if (key !== "slash" && key !== "keys") {
        throw new ConfigError(`unknown command field "${key}"`, {
          path: joinPointer(itemPath, key),
        });
      }
    }
    const slash = requireNonEmptyString(obj.slash, joinPointer(itemPath, "slash"));
    if ((INTERNAL_COMMAND_SLASHES as readonly string[]).includes(slash)) {
      throw new ConfigError(`command "/${slash}" is reserved for an internal command (FR-67)`, {
        path: itemPath,
      });
    }
    if (seen.has(slash)) {
      throw new ConfigError(`duplicate command "/${slash}"`, { path: itemPath });
    }
    seen.add(slash);
    const keys = optionalField(obj, "keys", itemPath, requireNonEmptyString);
    if (keys !== undefined) {
      try {
        parseKeyScript(keys); // fail-fast (§7.5): a broken script is a config error
      } catch (error) {
        throw new ConfigError(error instanceof Error ? error.message : String(error), {
          path: joinPointer(itemPath, "keys"),
        });
      }
    }
    return { slash, ...(keys !== undefined ? { keys } : {}) };
  });
}

// raw: { keys? } — closed; `keys` (when set) must parse as a key script (FR-80),
// the SAME validation slash commands get, so a broken rule is a config error at
// load (§7.5), never a runtime surprise during a raw turn (FR-88, §14.2).
function validateRaw(value: unknown, path: string): RawModeConfig {
  const obj = requireObject(value, path);
  for (const key of Object.keys(obj)) {
    if (key !== "keys") {
      throw new ConfigError(`unknown raw field "${key}"`, { path: joinPointer(path, key) });
    }
  }
  const keys = optionalField(obj, "keys", path, requireNonEmptyString);
  if (keys !== undefined) {
    try {
      parseKeyScript(keys); // fail-fast (§7.5): a broken rule is a config error
    } catch (error) {
      throw new ConfigError(error instanceof Error ? error.message : String(error), {
        path: joinPointer(path, "keys"),
      });
    }
  }
  return keys !== undefined ? { keys } : {};
}

// tokens: { enabled?, sampleEvery?, minuteSpan?, maxThreshold? } — closed (§12.8, FR-103).
// Per-agent-type token accounting: the shape/grammar check is fail-fast here; the
// duration strings are parsed to ms by the sampler at boot (parseRetainAge grammar).
function validateTokens(value: unknown, path: string): TokenTrackingConfig {
  const obj = requireObject(value, path);
  for (const key of Object.keys(obj)) {
    if (
      key !== "enabled" &&
      key !== "sampleEvery" &&
      key !== "minuteSpan" &&
      key !== "maxThreshold"
    ) {
      throw new ConfigError(`unknown tokens field "${key}"`, { path: joinPointer(path, key) });
    }
  }
  const out: {
    enabled?: boolean;
    sampleEvery?: string;
    minuteSpan?: string;
    maxThreshold?: number;
  } = {};
  if (obj.enabled !== undefined) {
    if (typeof obj.enabled !== "boolean") {
      throw new ConfigError("tokens.enabled must be a boolean", {
        path: joinPointer(path, "enabled"),
      });
    }
    out.enabled = obj.enabled;
  }
  if (obj.sampleEvery !== undefined) {
    out.sampleEvery = requireDuration(obj.sampleEvery, joinPointer(path, "sampleEvery"));
  }
  if (obj.minuteSpan !== undefined) {
    out.minuteSpan = requireDuration(obj.minuteSpan, joinPointer(path, "minuteSpan"));
  }
  if (obj.maxThreshold !== undefined) {
    if (
      typeof obj.maxThreshold !== "number" ||
      !Number.isInteger(obj.maxThreshold) ||
      obj.maxThreshold <= 0
    ) {
      throw new ConfigError("tokens.maxThreshold must be a positive integer", {
        path: joinPointer(path, "maxThreshold"),
      });
    }
    out.maxThreshold = obj.maxThreshold;
  }
  return out;
}

// types: { <adapter-type>: { teardown?, commands?, raw?, tokens? } } — closed per entry (§7.1).
function validateTypes(value: unknown, path: string): Record<string, AgentTypeConfig> {
  const obj = requireObject(value, path);
  const out: Record<string, AgentTypeConfig> = {};
  for (const [type, entry] of Object.entries(obj)) {
    const entryPath = joinPointer(path, type);
    const record = requireObject(entry, entryPath);
    for (const key of Object.keys(record)) {
      if (key !== "teardown" && key !== "commands" && key !== "raw" && key !== "tokens") {
        throw new ConfigError(`unknown type field "${key}"`, { path: joinPointer(entryPath, key) });
      }
    }
    const teardown =
      record.teardown === undefined
        ? undefined
        : validateTeardown(record.teardown, joinPointer(entryPath, "teardown"));
    const commands =
      record.commands === undefined
        ? undefined
        : validateCommands(record.commands, joinPointer(entryPath, "commands"));
    const raw =
      record.raw === undefined ? undefined : validateRaw(record.raw, joinPointer(entryPath, "raw"));
    const tokens =
      record.tokens === undefined
        ? undefined
        : validateTokens(record.tokens, joinPointer(entryPath, "tokens"));
    out[type] = {
      ...(teardown !== undefined ? { teardown } : {}),
      ...(commands !== undefined ? { commands } : {}),
      ...(raw !== undefined ? { raw } : {}),
      ...(tokens !== undefined ? { tokens } : {}),
    };
  }
  return out;
}

// color: a CSS hex color (FR-73) — the closed shape keeps the value safely
// injectable into the panel's styles (no arbitrary CSS reaches the client).
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function validateColor(value: unknown, path: string): string {
  const text = requireNonEmptyString(value, path);
  if (!HEX_COLOR.test(text)) {
    throw new ConfigError(`color must be a hex color ("#rgb" or "#rrggbb"), got "${text}"`, {
      path,
    });
  }
  return text;
}

// exported: true | "<alias>" — the federation export attribute (§18.2, FR-137).
// Only agents[] and users[] may carry it (groups/types are closed shapes and
// reject it structurally; operators have no config entity at all — §18.2).
function validateExported(value: unknown, path: string): true | string {
  if (value === true) return true;
  if (typeof value === "string" && value.length > 0) return value;
  throw new ConfigError(
    "exported must be true or a non-empty alias (remove the attribute to unexport, §18.2)",
    { path },
  );
}

// imports: [{name, url, token, transit?}] — closed per entry (§18.2, FR-137).
// The token arrives here already $env-resolved (§7.3); inline values were
// rejected pre-resolution (assertFederationTokensAreEnvRefs). Name uniqueness,
// namespace and url-scheme rules are §7.5 (validate.ts).
const IMPORT_FIELDS = ["name", "url", "token", "transit", "publish"] as const;

function validateImports(value: unknown, path: string): ImportConfig[] {
  return requireArray(value, path).map((item, i) => {
    const itemPath = joinPointer(path, String(i));
    const obj = requireObject(item, itemPath);
    for (const key of Object.keys(obj)) {
      if (!(IMPORT_FIELDS as readonly string[]).includes(key)) {
        throw new ConfigError(`unknown import field "${key}"`, {
          path: joinPointer(itemPath, key),
        });
      }
    }
    const name = requireNonEmptyString(obj.name, joinPointer(itemPath, "name"));
    const url = requireNonEmptyString(obj.url, joinPointer(itemPath, "url"));
    const token = requireNonEmptyString(obj.token, joinPointer(itemPath, "token"));
    const transit = optionalField(obj, "transit", itemPath, requireBoolean);
    const publish = optionalField(obj, "publish", itemPath, requireBoolean);
    return {
      name,
      url,
      token,
      ...(transit !== undefined ? { transit } : {}),
      ...(publish !== undefined ? { publish } : {}),
    };
  });
}

// federation: { port, bind?, publishStatus?, statusDebounceMs?, accept } — closed
// (§18.2, FR-137). Port distinctness from server.port/channel ports is §7.5.
const FEDERATION_FIELDS = ["port", "bind", "publishStatus", "statusDebounceMs", "accept"] as const;

function validateFederation(value: unknown, path: string): FederationConfig {
  const obj = requireObject(value, path);
  for (const key of Object.keys(obj)) {
    if (!(FEDERATION_FIELDS as readonly string[]).includes(key)) {
      throw new ConfigError(`unknown federation field "${key}"`, {
        path: joinPointer(path, key),
      });
    }
  }
  const portPath = joinPointer(path, "port");
  const port = requireNonNegativeInt(obj.port, portPath);
  if (port > 65535) {
    throw new ConfigError("federation.port must be in 0..65535", { path: portPath });
  }
  const bind = optionalField(obj, "bind", path, requireNonEmptyString);
  const publishStatus = optionalField(obj, "publishStatus", path, requireBoolean);
  let statusDebounceMs: number | undefined;
  if (obj.statusDebounceMs !== undefined) {
    const msPath = joinPointer(path, "statusDebounceMs");
    const ms = requireNonNegativeInt(obj.statusDebounceMs, msPath);
    if (ms === 0) {
      throw new ConfigError("statusDebounceMs must be a positive integer", { path: msPath });
    }
    statusDebounceMs = ms;
  }
  const acceptPath = joinPointer(path, "accept");
  const accept = requireArray(obj.accept, acceptPath).map((item, i) => {
    const itemPath = joinPointer(acceptPath, String(i));
    const record = requireObject(item, itemPath);
    for (const key of Object.keys(record)) {
      if (key !== "name" && key !== "token" && key !== "relay") {
        throw new ConfigError(`unknown accept field "${key}"`, {
          path: joinPointer(itemPath, key),
        });
      }
    }
    const relay = optionalField(record, "relay", itemPath, requireBoolean);
    return {
      name: requireNonEmptyString(record.name, joinPointer(itemPath, "name")),
      token: requireNonEmptyString(record.token, joinPointer(itemPath, "token")),
      ...(relay !== undefined ? { relay } : {}),
    };
  });
  return {
    port,
    accept,
    ...(bind !== undefined ? { bind } : {}),
    ...(publishStatus !== undefined ? { publishStatus } : {}),
    ...(statusDebounceMs !== undefined ? { statusDebounceMs } : {}),
  };
}

function validateAgent(value: unknown, path: string): AgentConfig {
  const obj = requireObject(value, path);
  const name = requireNonEmptyString(obj.name, joinPointer(path, "name"));
  const title = optionalField(obj, "title", path, requireNonEmptyString);
  const type = requireNonEmptyString(obj.type, joinPointer(path, "type"));
  const tmux = requireNonEmptyString(obj.tmux, joinPointer(path, "tmux"));
  const cwd = optionalField(obj, "cwd", path, requireNonEmptyString);
  const exchangeDir = optionalField(obj, "exchangeDir", path, requireNonEmptyString);
  const replyVia = optionalField(obj, "replyVia", path, validateReplyVia);
  const provision =
    obj.provision === undefined
      ? undefined
      : validateProvision(obj.provision, joinPointer(path, "provision"));
  const retain =
    obj.retain === undefined ? undefined : validateRetain(obj.retain, joinPointer(path, "retain"));
  const commands =
    obj.commands === undefined
      ? undefined
      : validateCommands(obj.commands, joinPointer(path, "commands"));
  const raw = obj.raw === undefined ? undefined : validateRaw(obj.raw, joinPointer(path, "raw"));
  const color = optionalField(obj, "color", path, validateColor);
  const wipLimit = optionalField(obj, "wipLimit", path, requireNonNegativeInt);
  const group = optionalField(obj, "group", path, requireNonEmptyString);
  const tags =
    obj.tags === undefined ? undefined : validateTags(obj.tags, joinPointer(path, "tags"));
  const exported = optionalField(obj, "exported", path, validateExported);
  const agent: {
    name: string;
    title?: string;
    type: string;
    tmux: string;
    cwd?: string;
    exchangeDir?: string;
    replyVia?: ReplyViaConfig;
    provision?: ProvisionConfig;
    retain?: RetainConfig;
    commands?: CommandConfig[];
    raw?: RawModeConfig;
    color?: string;
    wipLimit?: number;
    group?: string;
    tags?: string[];
    exported?: true | string;
  } = {
    name,
    type,
    tmux,
  };
  if (title !== undefined) agent.title = title;
  if (cwd !== undefined) agent.cwd = cwd;
  if (exchangeDir !== undefined) agent.exchangeDir = exchangeDir;
  if (replyVia !== undefined) agent.replyVia = replyVia;
  if (provision !== undefined) agent.provision = provision;
  if (retain !== undefined) agent.retain = retain;
  if (commands !== undefined) agent.commands = commands;
  if (raw !== undefined) agent.raw = raw;
  if (color !== undefined) agent.color = color;
  if (wipLimit !== undefined) agent.wipLimit = wipLimit;
  if (group !== undefined) agent.group = group;
  if (tags !== undefined) agent.tags = tags;
  if (exported !== undefined) agent.exported = exported;
  return agent;
}

function validateAgents(value: unknown, path: string): AgentConfig[] {
  return requireArray(value, path).map((item, i) =>
    validateAgent(item, joinPointer(path, String(i))),
  );
}

// tags: [string] — non-empty, deduped within the agent (§15.2, FR-107). The tag
// namespace is implicit (union across agents); cross-name disjointness (§10.17) is §7.5.
function validateTags(value: unknown, path: string): string[] {
  const seen = new Set<string>();
  return requireArray(value, path).map((item, i) => {
    const tag = requireNonEmptyString(item, joinPointer(path, String(i)));
    if (seen.has(tag)) {
      throw new ConfigError(`duplicate tag "${tag}"`, { path: joinPointer(path, String(i)) });
    }
    seen.add(tag);
    return tag;
  });
}

// groups: [{ name, parent? }] — closed per entry (§15.2, FR-106). Name uniqueness,
// acyclic hierarchy and parent/reference closure are §7.5 (validate.ts); this is shape only.
function validateGroups(value: unknown, path: string): GroupConfig[] {
  return requireArray(value, path).map((item, i) => {
    const itemPath = joinPointer(path, String(i));
    const obj = requireObject(item, itemPath);
    for (const key of Object.keys(obj)) {
      if (key !== "name" && key !== "parent") {
        throw new ConfigError(`unknown group field "${key}"`, {
          path: joinPointer(itemPath, key),
        });
      }
    }
    const name = requireNonEmptyString(obj.name, joinPointer(itemPath, "name"));
    const parent = optionalField(obj, "parent", itemPath, requireNonEmptyString);
    return { name, ...(parent !== undefined ? { parent } : {}) };
  });
}

// reactions: { categories?, items, picker? } — closed shapes (§19.2/§19.3, FR-161).
// Shape and WITHIN-block uniqueness live here; the category reference closure is a
// §7.5 rule (validate.ts), like every other reference in the config.
const REACTION_ITEM_FIELDS = ["key", "emoji", "label", "category", "agentMessage", "expectsReply"];

function validateReactions(value: unknown, path: string): ReactionsConfig {
  const obj = requireObject(value, path);
  for (const key of Object.keys(obj)) {
    if (key !== "categories" && key !== "items" && key !== "picker") {
      throw new ConfigError(`unknown reactions field "${key}"`, { path: joinPointer(path, key) });
    }
  }
  const categoriesPath = joinPointer(path, "categories");
  const seenCategories = new Set<string>();
  const categories = (
    obj.categories === undefined ? [] : requireArray(obj.categories, categoriesPath)
  ).map((entry, i) => {
    const entryPath = joinPointer(categoriesPath, String(i));
    const record = requireObject(entry, entryPath);
    for (const key of Object.keys(record)) {
      if (key !== "name" && key !== "title") {
        throw new ConfigError(`unknown reaction category field "${key}"`, {
          path: joinPointer(entryPath, key),
        });
      }
    }
    const name = requireNonEmptyString(record.name, joinPointer(entryPath, "name"));
    if (seenCategories.has(name)) {
      throw new ConfigError(`duplicate reaction category "${name}"`, {
        path: joinPointer(entryPath, "name"),
      });
    }
    seenCategories.add(name);
    const title = optionalField(record, "title", entryPath, requireNonEmptyString);
    return { name, ...(title !== undefined ? { title } : {}) };
  });

  const itemsPath = joinPointer(path, "items");
  const seenKeys = new Set<string>();
  const items = requireArray(obj.items, itemsPath).map((entry, i) => {
    const entryPath = joinPointer(itemsPath, String(i));
    const record = requireObject(entry, entryPath);
    for (const key of Object.keys(record)) {
      if (!REACTION_ITEM_FIELDS.includes(key)) {
        throw new ConfigError(`unknown reaction field "${key}"`, {
          path: joinPointer(entryPath, key),
        });
      }
    }
    const key = requireNonEmptyString(record.key, joinPointer(entryPath, "key"));
    if (seenKeys.has(key)) {
      throw new ConfigError(`duplicate reaction key "${key}"`, {
        path: joinPointer(entryPath, "key"),
      });
    }
    seenKeys.add(key);
    const emoji = requireNonEmptyString(record.emoji, joinPointer(entryPath, "emoji"));
    if (graphemeCount(emoji) !== 1) {
      // One badge is one glyph (§19.3): "👍🏽" and "❤️" are single graphemes, "👍👍"
      // is two and would break both the badge and the picker grid.
      throw new ConfigError(`reaction "${key}" emoji must be exactly one grapheme`, {
        path: joinPointer(entryPath, "emoji"),
      });
    }
    const label = optionalField(record, "label", entryPath, requireNonEmptyString);
    const category = optionalField(record, "category", entryPath, requireNonEmptyString);
    const agentMessage = optionalField(record, "agentMessage", entryPath, requireNonEmptyString);
    const expectsReply = optionalField(record, "expectsReply", entryPath, requireBoolean);
    return {
      key,
      emoji,
      ...(label !== undefined ? { label } : {}),
      ...(category !== undefined ? { category } : {}),
      ...(agentMessage !== undefined ? { agentMessage } : {}),
      ...(expectsReply !== undefined ? { expectsReply } : {}),
    };
  });

  const pickerPath = joinPointer(path, "picker");
  let picker: ReactionPickerConfig | undefined;
  if (obj.picker !== undefined) {
    const record = requireObject(obj.picker, pickerPath);
    for (const key of Object.keys(record)) {
      if (key !== "recentLimit") {
        throw new ConfigError(`unknown reaction picker field "${key}"`, {
          path: joinPointer(pickerPath, key),
        });
      }
    }
    const recentLimit = optionalField(record, "recentLimit", pickerPath, requireNonNegativeInt);
    picker = { ...(recentLimit !== undefined ? { recentLimit } : {}) };
  }

  return {
    ...(categories.length > 0 ? { categories } : {}),
    items,
    ...(picker !== undefined ? { picker } : {}),
  };
}

// schedules: { enabled?, caps… } — a closed shape (§21.6, FR-193). Every cap is
// checked here so a typo cannot become a silent default at runtime; the
// cross-field rule (minDelay ≤ maxDelay) lives here too, because both fields are
// in the same block and there is no reference to resolve.
const SCHEDULE_FIELDS = [
  "enabled",
  "maxChainsPerAgent",
  "maxItems",
  "minDelay",
  "maxDelay",
  "maxText",
  "idleWait",
  "quietWindow",
  "quietTimeout",
  "catchUpGrace",
];

function requirePositiveInt(value: unknown, path: string): number {
  const num = requireNonNegativeInt(value, path);
  if (num === 0) throw new ConfigError("expected a positive integer, got 0", { path });
  return num;
}

function validateSchedules(value: unknown, path: string): SchedulesConfig {
  const obj = requireObject(value, path);
  for (const key of Object.keys(obj)) {
    if (!SCHEDULE_FIELDS.includes(key)) {
      throw new ConfigError(`unknown schedules field "${key}"`, { path: joinPointer(path, key) });
    }
  }
  const out: {
    enabled?: boolean;
    maxChainsPerAgent?: number;
    maxItems?: number;
    minDelay?: string;
    maxDelay?: string;
    maxText?: number;
    idleWait?: string;
    quietWindow?: string;
    quietTimeout?: string;
    catchUpGrace?: string;
  } = {};
  if (obj.enabled !== undefined) {
    out.enabled = requireBoolean(obj.enabled, joinPointer(path, "enabled"));
  }
  for (const field of ["maxChainsPerAgent", "maxItems", "maxText"] as const) {
    if (obj[field] !== undefined)
      out[field] = requirePositiveInt(obj[field], joinPointer(path, field));
  }
  for (const field of [
    "minDelay",
    "maxDelay",
    "idleWait",
    "quietWindow",
    "quietTimeout",
    "catchUpGrace",
  ] as const) {
    if (obj[field] !== undefined)
      out[field] = requireDuration(obj[field], joinPointer(path, field));
  }
  // A floor above the horizon would refuse every chain that is otherwise legal —
  // a config that can only say "no" is a mistake, not a policy.
  if (out.minDelay !== undefined && out.maxDelay !== undefined) {
    if (parseDurationMs(out.minDelay) > parseDurationMs(out.maxDelay)) {
      throw new ConfigError(
        `schedules.minDelay (${out.minDelay}) is above maxDelay (${out.maxDelay})`,
        { path: joinPointer(path, "minDelay") },
      );
    }
  }
  // A quiet window longer than the cap it is measured inside could never be met —
  // every conditional item would sit out its timeout and fail (§21.10).
  if (out.quietWindow !== undefined && out.quietTimeout !== undefined) {
    if (parseDurationMs(out.quietWindow) > parseDurationMs(out.quietTimeout)) {
      throw new ConfigError(
        `schedules.quietWindow (${out.quietWindow}) is above quietTimeout (${out.quietTimeout})`,
        { path: joinPointer(path, "quietWindow") },
      );
    }
  }
  return out;
}

// voice: { tts: { command, format?, voices?, env?, timeout?, maxChars? }, vocabulary? }
// — closed shapes (§24.8, FR-227). Whether `command[0]` can be run is checked at boot,
// where the file system is (the config layer only reads the shape).
const VOICE_FIELDS = ["tts", "vocabulary"];
const VOICE_TTS_FIELDS = ["command", "format", "voices", "env", "timeout", "maxChars"];

export function validateVoice(value: unknown, path: string): VoiceConfig {
  const obj = requireObject(value, path);
  rejectUnknown(obj, VOICE_FIELDS, "voice", path);
  const ttsPath = joinPointer(path, "tts");
  const tts = requireObject(obj.tts, ttsPath);
  rejectUnknown(tts, VOICE_TTS_FIELDS, "voice.tts", ttsPath);
  const commandPath = joinPointer(ttsPath, "command");
  const command = requireArray(tts.command, commandPath).map((part, i) =>
    requireNonEmptyString(part, joinPointer(commandPath, String(i))),
  );
  if (command[0] === undefined || !command[0].startsWith("/")) {
    throw new ConfigError("voice.tts.command must start with an absolute path", {
      path: commandPath,
    });
  }
  const formatPath = joinPointer(ttsPath, "format");
  const format = VOICE_FORMATS.find((known) => known === tts.format);
  if (tts.format !== undefined && format === undefined) {
    throw new ConfigError(`expected one of ${VOICE_FORMATS.join(", ")}`, { path: formatPath });
  }
  const voicesPath = joinPointer(ttsPath, "voices");
  const voices = tts.voices === undefined ? undefined : validateStringMap(tts.voices, voicesPath);
  for (const [lang, voice] of Object.entries(voices ?? {})) {
    if (!isLanguageTag(lang)) {
      throw new ConfigError(`"${lang}" is not a language tag`, {
        path: joinPointer(voicesPath, lang),
      });
    }
    requireNonEmptyString(voice, joinPointer(voicesPath, lang));
  }
  const vocabularyPath = joinPointer(path, "vocabulary");
  return {
    tts: {
      command,
      ...(format !== undefined ? { format } : {}),
      ...(voices !== undefined ? { voices } : {}),
      ...(tts.env !== undefined
        ? { env: validateStringMap(tts.env, joinPointer(ttsPath, "env")) }
        : {}),
      ...(tts.timeout !== undefined
        ? { timeout: requireDuration(tts.timeout, joinPointer(ttsPath, "timeout")) }
        : {}),
      ...(tts.maxChars !== undefined
        ? { maxChars: requirePositiveInt(tts.maxChars, joinPointer(ttsPath, "maxChars")) }
        : {}),
    },
    ...(obj.vocabulary !== undefined
      ? {
          vocabulary: requireArray(obj.vocabulary, vocabularyPath).map((word, i) =>
            requireNonEmptyString(word, joinPointer(vocabularyPath, String(i))),
          ),
        }
      : {}),
  };
}

function rejectUnknown(
  obj: Record<string, unknown>,
  known: readonly string[],
  what: string,
  path: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!known.includes(key)) {
      throw new ConfigError(`unknown ${what} field "${key}"`, { path: joinPointer(path, key) });
    }
  }
}

// alarms: { enabled?, maxText?, maxOptions?, maxOptionLength? } — a closed shape
// (§22.8, FR-207). A cap is a positive integer; a typo must fail the boot rather
// than become a silent default on the one path an agent uses to cry for help.
const ALARM_FIELDS = ["enabled", "maxText", "maxOptions", "maxOptionLength"];

function validateAlarms(value: unknown, path: string): AlarmsConfig {
  const obj = requireObject(value, path);
  for (const key of Object.keys(obj)) {
    if (!ALARM_FIELDS.includes(key)) {
      throw new ConfigError(`unknown alarms field "${key}"`, { path: joinPointer(path, key) });
    }
  }
  const out: {
    enabled?: boolean;
    maxText?: number;
    maxOptions?: number;
    maxOptionLength?: number;
  } = {};
  if (obj.enabled !== undefined) {
    out.enabled = requireBoolean(obj.enabled, joinPointer(path, "enabled"));
  }
  for (const field of ["maxText", "maxOptions", "maxOptionLength"] as const) {
    if (obj[field] !== undefined)
      out[field] = requirePositiveInt(obj[field], joinPointer(path, field));
  }
  return out;
}

/** The §7.1 duration grammar in milliseconds — only for the cross-field check above. */
function parseDurationMs(text: string): number {
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(text);
  const units = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
  const [, amount = "0", unit = "ms"] = match ?? [];
  return Number(amount) * units[unit as keyof typeof units];
}

/** Grapheme clusters, not code units (§19.3) — Segmenter where the runtime has it. */
function graphemeCount(text: string): number {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Segmenter === undefined) return [...text].length; // conservative fallback
  return [...new Segmenter(undefined, { granularity: "grapheme" }).segment(text)].length;
}

function validateTopology(value: unknown, path: string): Record<string, string[]> {
  const obj = requireObject(value, path);
  const out: Record<string, string[]> = {};
  for (const [node, neighbors] of Object.entries(obj)) {
    const nodePath = joinPointer(path, node);
    out[node] = requireArray(neighbors, nodePath).map((n, i) =>
      requireNonEmptyString(n, joinPointer(nodePath, String(i))),
    );
  }
  return out;
}

// commandGrants: { <from>: { <to>: [<slash>, ...] } } — the directed agent→agent
// command ACL (FR-94/FR-95). Structural only here; §7.5 (validate.ts) checks that
// the nodes are known agents, the explicit pairs have a topology edge, and the
// named commands exist. "*" is legal as a sender key, a recipient key, and a
// command-list element (the wildcard, COMMAND_WILDCARD); list entries are unique.
function validateCommandGrants(value: unknown, path: string): CommandGrantsMap {
  const obj = requireObject(value, path);
  const out: Record<string, Record<string, string[]>> = {};
  for (const [from, recipients] of Object.entries(obj)) {
    const fromPath = joinPointer(path, from);
    const inner: Record<string, string[]> = {};
    for (const [to, slashes] of Object.entries(requireObject(recipients, fromPath))) {
      const toPath = joinPointer(fromPath, to);
      const seen = new Set<string>();
      inner[to] = requireArray(slashes, toPath).map((entry, i) => {
        const slash = requireNonEmptyString(entry, joinPointer(toPath, String(i)));
        if (seen.has(slash)) {
          throw new ConfigError(`duplicate command "${slash}" in grant ${from} → ${to}`, {
            path: joinPointer(toPath, String(i)),
          });
        }
        seen.add(slash);
        return slash;
      });
    }
    out[from] = inner;
  }
  return out;
}

// sessionGrants: { <from>: { <to>: [<action>, ...] } } — the directed agent→agent
// session-control ACL (FR-96/FR-97). Structural only here; §7.5 (validate.ts) checks
// that the nodes are known agents, the explicit pairs have a topology edge, and the
// actions are valid/applicable. "*" is legal as a sender key, a recipient key, and an
// action-list element (the wildcard, SESSION_WILDCARD); list entries are unique.
function validateSessionGrants(value: unknown, path: string): SessionGrantsMap {
  const obj = requireObject(value, path);
  const out: Record<string, Record<string, string[]>> = {};
  for (const [from, recipients] of Object.entries(obj)) {
    const fromPath = joinPointer(path, from);
    const inner: Record<string, string[]> = {};
    for (const [to, actions] of Object.entries(requireObject(recipients, fromPath))) {
      const toPath = joinPointer(fromPath, to);
      const seen = new Set<string>();
      inner[to] = requireArray(actions, toPath).map((entry, i) => {
        const action = requireNonEmptyString(entry, joinPointer(toPath, String(i)));
        if (seen.has(action)) {
          throw new ConfigError(`duplicate action "${action}" in grant ${from} → ${to}`, {
            path: joinPointer(toPath, String(i)),
          });
        }
        seen.add(action);
        return action;
      });
    }
    out[from] = inner;
  }
  return out;
}

function validateChannel(value: unknown, path: string): ChannelConfig {
  const obj = requireObject(value, path);
  const type = requireNonEmptyString(obj.type, joinPointer(path, "type"));
  // name (§17.2, FR-125): the binding key; absent ⇒ the type. bindOperator became
  // OPTIONAL with users mode (§17.2) — a channel either binds one legacy operator
  // or takes its identities from the users' bindings; §7.5 decides which.
  const name = optionalField(obj, "name", path, requireNonEmptyString);
  const bindOperator = optionalField(obj, "bindOperator", path, requireNonEmptyString);
  const defaultTarget = optionalField(obj, "defaultTarget", path, requireNonEmptyString);
  // Preserve channel-type-specific fields (e.g. the resolved token) verbatim.
  const channel: Record<string, unknown> = { ...obj, type };
  if (name !== undefined) channel.name = name;
  if (bindOperator !== undefined) channel.bindOperator = bindOperator;
  if (defaultTarget !== undefined) channel.defaultTarget = defaultTarget;
  return channel as ChannelConfig;
}

// users: [{ name, title?, color?, group?, tags?, role?, auth?, channels? }] —
// closed per entry (§17.2, FR-121). Shape only; the namespace/queue-key/binding
// rules are §7.5 (validate.ts).
const USER_FIELDS = [
  "name",
  "title",
  "color",
  "group",
  "tags",
  "role",
  "auth",
  "channels",
  "exported",
] as const;

function validateUsers(value: unknown, path: string): UserConfig[] {
  return requireArray(value, path).map((item, i) => {
    const itemPath = joinPointer(path, String(i));
    const obj = requireObject(item, itemPath);
    for (const key of Object.keys(obj)) {
      if (!(USER_FIELDS as readonly string[]).includes(key)) {
        throw new ConfigError(`unknown user field "${key}"`, { path: joinPointer(itemPath, key) });
      }
    }
    const name = requireNonEmptyString(obj.name, joinPointer(itemPath, "name"));
    const title = optionalField(obj, "title", itemPath, requireNonEmptyString);
    const color = optionalField(obj, "color", itemPath, validateColor);
    const group = optionalField(obj, "group", itemPath, requireNonEmptyString);
    const tags =
      obj.tags === undefined ? undefined : validateTags(obj.tags, joinPointer(itemPath, "tags"));
    const role = optionalField(obj, "role", itemPath, validateUserRole);
    const auth =
      obj.auth === undefined
        ? undefined
        : validateUserAuth(obj.auth, joinPointer(itemPath, "auth"));
    const channels =
      obj.channels === undefined
        ? undefined
        : validateUserChannels(obj.channels, joinPointer(itemPath, "channels"));
    const exported = optionalField(obj, "exported", itemPath, validateExported);
    return {
      name,
      ...(title !== undefined ? { title } : {}),
      ...(color !== undefined ? { color } : {}),
      ...(group !== undefined ? { group } : {}),
      ...(tags !== undefined ? { tags } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(auth !== undefined ? { auth } : {}),
      ...(channels !== undefined ? { channels } : {}),
      ...(exported !== undefined ? { exported } : {}),
    };
  });
}

function validateReplyVia(value: unknown, path: string): ReplyViaConfig {
  const text = requireNonEmptyString(value, path);
  if (!(REPLY_VIA_MODES as readonly string[]).includes(text)) {
    throw new ConfigError(`replyVia must be one of ${REPLY_VIA_MODES.join("/")}, got "${text}"`, {
      path,
    });
  }
  return text as ReplyViaConfig;
}

function validateUserRole(value: unknown, path: string): UserRole {
  const text = requireNonEmptyString(value, path);
  if (!(USER_ROLES as readonly string[]).includes(text)) {
    throw new ConfigError(`role must be one of ${USER_ROLES.join("/")}, got "${text}"`, { path });
  }
  return text as UserRole;
}

// auth: exactly one of password | passwordHash — closed (§17.2, FR-122). The
// password arrives here already $env-resolved (§7.3) when it was a reference; an
// inline literal is allowed (decision §17.10-1) and warned about at load.
function validateUserAuth(value: unknown, path: string): UserAuthConfig {
  const obj = requireObject(value, path);
  for (const key of Object.keys(obj)) {
    if (key !== "password" && key !== "passwordHash") {
      throw new ConfigError(`unknown auth field "${key}"`, { path: joinPointer(path, key) });
    }
  }
  const password = optionalField(obj, "password", path, requireNonEmptyString);
  const passwordHash = optionalField(obj, "passwordHash", path, requireNonEmptyString);
  if ((password === undefined) === (passwordHash === undefined)) {
    throw new ConfigError("auth requires exactly one of password | passwordHash (§17.2)", { path });
  }
  return {
    ...(password !== undefined ? { password } : {}),
    ...(passwordHash !== undefined ? { passwordHash } : {}),
  };
}

// channels: { "<channel name>": true | { alias } } — closed per binding (§17.2,
// FR-125). `true` is webchat (identity = the login); `{ alias }` is the identity
// inside telegram/slack. Which form a given channel requires is §7.5.
function validateUserChannels(value: unknown, path: string): Record<string, UserChannelBinding> {
  const obj = requireObject(value, path);
  const out: Record<string, UserChannelBinding> = {};
  for (const [channel, binding] of Object.entries(obj)) {
    const bindingPath = joinPointer(path, channel);
    if (binding === true) {
      out[channel] = true;
      continue;
    }
    const record = requireObject(binding, bindingPath);
    for (const key of Object.keys(record)) {
      if (key !== "alias") {
        throw new ConfigError(`unknown binding field "${key}"`, {
          path: joinPointer(bindingPath, key),
        });
      }
    }
    out[channel] = {
      alias: requireNonEmptyString(record.alias, joinPointer(bindingPath, "alias")),
    };
  }
  return out;
}

/** runtimeConfig: { file?, priority? } — closed (§26.2, FR-239). */
export function validateRuntimeConfig(value: unknown, path: string): RuntimeConfigBlock {
  const obj = requireObject(value, path);
  rejectUnknown(obj, ["file", "priority"], "runtimeConfig", path);
  const file = optionalField(obj, "file", path, requireNonEmptyString);
  const priority = CONFIG_PRIORITIES.find((known) => known === obj.priority);
  if (obj.priority !== undefined && priority === undefined) {
    throw new ConfigError(`expected one of ${CONFIG_PRIORITIES.join(", ")}`, {
      path: joinPointer(path, "priority"),
    });
  }
  return {
    ...(file !== undefined ? { file } : {}),
    ...(priority !== undefined ? { priority } : {}),
  };
}

function validateChannels(value: unknown, path: string): ChannelConfig[] {
  if (value === undefined) return [];
  return requireArray(value, path).map((item, i) =>
    validateChannel(item, joinPointer(path, String(i))),
  );
}

/** Validates the resolved config against the base schema (§7.1). Fail-fast. */
export function validateStructure(value: unknown): MuxeonConfig {
  const root = requireObject(value, "");
  const types = root.types === undefined ? undefined : validateTypes(root.types, "/types");
  const name = root.name === undefined ? undefined : requireNonEmptyString(root.name, "/name");
  const commandGrants =
    root.commandGrants === undefined
      ? undefined
      : validateCommandGrants(root.commandGrants, "/commandGrants");
  const sessionGrants =
    root.sessionGrants === undefined
      ? undefined
      : validateSessionGrants(root.sessionGrants, "/sessionGrants");
  const groups = root.groups === undefined ? undefined : validateGroups(root.groups, "/groups");
  const reactions =
    root.reactions === undefined ? undefined : validateReactions(root.reactions, "/reactions");
  const schedules =
    root.schedules === undefined ? undefined : validateSchedules(root.schedules, "/schedules");
  const alarms = root.alarms === undefined ? undefined : validateAlarms(root.alarms, "/alarms");
  const voice = root.voice === undefined ? undefined : validateVoice(root.voice, "/voice");
  const users = root.users === undefined ? undefined : validateUsers(root.users, "/users");
  const imports =
    root.imports === undefined ? undefined : validateImports(root.imports, "/imports");
  const federation =
    root.federation === undefined ? undefined : validateFederation(root.federation, "/federation");
  const runtimeConfig =
    root.runtimeConfig === undefined
      ? undefined
      : validateRuntimeConfig(root.runtimeConfig, "/runtimeConfig");
  return {
    ...(name !== undefined ? { name } : {}),
    ...(runtimeConfig !== undefined ? { runtimeConfig } : {}),
    server: validateServer(root.server, "/server"),
    agents: validateAgents(root.agents, "/agents"),
    topology: validateTopology(root.topology, "/topology"),
    channels: validateChannels(root.channels, "/channels"),
    ...(users !== undefined ? { users } : {}),
    ...(types !== undefined ? { types } : {}),
    ...(commandGrants !== undefined ? { commandGrants } : {}),
    ...(sessionGrants !== undefined ? { sessionGrants } : {}),
    ...(groups !== undefined ? { groups } : {}),
    ...(reactions !== undefined ? { reactions } : {}),
    ...(schedules !== undefined ? { schedules } : {}),
    ...(alarms !== undefined ? { alarms } : {}),
    ...(voice !== undefined ? { voice } : {}),
    ...(imports !== undefined ? { imports } : {}),
    ...(federation !== undefined ? { federation } : {}),
  };
}

/**
 * Enforces §7.3 on the PRE-$env tree: any channel secret field present must be an
 * `$env` reference, never an inline value (post-resolution the two are
 * indistinguishable, so this must run before resolveEnv).
 */
export function assertChannelSecretsAreEnvRefs(parsed: unknown): void {
  if (!isPlainObject(parsed) || !Array.isArray(parsed.channels)) return; // shape errors caught later
  for (const [i, channel] of parsed.channels.entries()) {
    if (!isPlainObject(channel)) continue;
    const basePath = joinPointer("/channels", String(i));
    for (const field of CHANNEL_SECRET_FIELDS) {
      if (Object.hasOwn(channel, field) && !hasEnvKey(channel[field])) {
        throw new ConfigError(
          `channel secret "${field}" must be an { "$env": ... } reference, not an inline value`,
          { path: joinPointer(basePath, field) },
        );
      }
    }
    // webchat nests its secret one level deeper: auth.password (§12.2) — legacy
    // mode only; in users mode the channel carries no password at all (§17.2).
    if (isPlainObject(channel.auth) && Object.hasOwn(channel.auth, "password")) {
      if (!hasEnvKey(channel.auth.password)) {
        throw new ConfigError(
          'channel secret "auth.password" must be an { "$env": ... } reference, not an inline value',
          { path: joinPointer(joinPointer(basePath, "auth"), "password") },
        );
      }
    }
  }
}

/**
 * Enforces §10.7 on the PRE-$env tree for federation tokens (§18.2, FR-137):
 * `imports[].token` and `federation.accept[].token` are channel-class secrets —
 * they MUST be `$env` references, never inline values (no §17.10-1-style
 * relaxation). Post-resolution a reference and a literal are indistinguishable,
 * so this must run before resolveEnv, like assertChannelSecretsAreEnvRefs.
 */
export function assertFederationTokensAreEnvRefs(parsed: unknown): void {
  if (!isPlainObject(parsed)) return; // shape errors caught later
  if (Array.isArray(parsed.imports)) {
    for (const [i, entry] of parsed.imports.entries()) {
      if (!isPlainObject(entry) || !Object.hasOwn(entry, "token")) continue;
      if (!hasEnvKey(entry.token)) {
        throw new ConfigError(
          'import token must be an { "$env": ... } reference, not an inline value (§10.7)',
          { path: joinPointer(joinPointer("/imports", String(i)), "token") },
        );
      }
    }
  }
  if (isPlainObject(parsed.federation) && Array.isArray(parsed.federation.accept)) {
    for (const [i, entry] of parsed.federation.accept.entries()) {
      if (!isPlainObject(entry) || !Object.hasOwn(entry, "token")) continue;
      if (!hasEnvKey(entry.token)) {
        throw new ConfigError(
          'federation token must be an { "$env": ... } reference, not an inline value (§10.7)',
          { path: joinPointer(joinPointer("/federation/accept", String(i)), "token") },
        );
      }
    }
  }
}

/**
 * Users whose password is an INLINE literal (§17.2, FR-122) — read from the
 * PRE-$env tree, where a reference is still distinguishable from a value. A
 * literal is legal here (the point relaxation of §10.7, decision §17.10-1), so
 * this is not an error: the loader turns each name into a boot warning.
 */
export function inlineUserPasswords(parsed: unknown): string[] {
  if (!isPlainObject(parsed) || !Array.isArray(parsed.users)) return [];
  const names: string[] = [];
  for (const user of parsed.users) {
    if (!isPlainObject(user) || !isPlainObject(user.auth)) continue;
    if (!Object.hasOwn(user.auth, "password")) continue;
    if (hasEnvKey(user.auth.password)) continue;
    names.push(typeof user.name === "string" ? user.name : "<unnamed>");
  }
  return names;
}
