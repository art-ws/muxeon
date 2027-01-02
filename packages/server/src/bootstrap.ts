// Composition root + minimal boot (§8.2). Start order: load/resolve/validate config
// (§7) → attach agents (attach-miss → down, NOT fatal, FR-7) → start the per-session
// dispatchers. Channel connectors (Phase 8) and the routine scheduler (Phase 7) are
// wired in later; this is the walking skeleton.
//
// The server reaches queue/tmux only through @muxeon/orchestrator helpers, so
// @muxeon/queue stays orchestrator-only (§8).

import { readdir } from "node:fs/promises";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import {
  type Adapter,
  type AdapterRegistry,
  type ReplyVia,
  createDefaultRegistry,
  renderAttribution,
  renderRaw,
} from "@muxeon/adapters";
import type { ChannelIdentity } from "@muxeon/channels";
import {
  ALARMS_DEFAULT_MAX_OPTIONS,
  ALARMS_DEFAULT_MAX_OPTION_LENGTH,
  ALARMS_DEFAULT_MAX_TEXT,
  type AgentConfig,
  type ConfigLayers,
  DEFAULT_PRESENCE_SWEEP_MS,
  DEFAULT_PRESENCE_TTL,
  DEFAULT_RENDEZVOUS_SWEEP_MS,
  type EnvSource,
  type MuxeonConfig,
  REACTIONS_DEFAULT_RECENT_LIMIT,
  type RuntimeOptions,
  type SchedulesConfig,
  type TeardownConfig,
  type UserConfig,
  VOICE_DEFAULT_FORMAT,
  VOICE_DEFAULT_MAX_CHARS,
  channelName,
  discoverConfig,
  loadConfigFile,
  resolveRendezvous,
  resolveWipLimit,
  secretValues,
  userRole,
} from "@muxeon/config";
import {
  type AgentStatus,
  CommandGrants,
  type Session,
  type SessionAction,
  SessionGrants,
  type Signal,
  Topology,
  isNotificationOnly,
} from "@muxeon/core";
import {
  type Reviver,
  type SessionControl,
  captureConsole,
  createReviver,
  isInternalCommand,
  reconcileLiveness,
  teardown,
  tmuxSessionControl,
} from "@muxeon/lifecycle";
import {
  AgentState,
  Dispatcher,
  type EgressDispatcher,
  type Exchange,
  IdleTeardownSweeper,
  LivenessProbeSweeper,
  PresenceTracker,
  QuiescenceTracker,
  RendezvousCoordinator,
  RendezvousStore,
  ReplyNudger,
  type ResolvedTokenConfig,
  type RetentionHandle,
  type RetentionPolicy,
  type RetentionTarget,
  Router,
  type SessionDriver,
  TmuxSessionDriver,
  type TokenSamplerHandle,
  TokenUsageStore,
  TransportLog,
  attachConsole,
  buildBroadcastResolver,
  capturePane,
  clockView,
  commandFanout,
  createBlobStore,
  createExchange,
  createFsPauseStore,
  createFsRendezvousStore,
  createRetention,
  ensureSessionQueue,
  fedQueueRoot,
  inFlightId,
  isQueuedById,
  loadSessionDoneIds,
  parseRetainAge,
  probeSession,
  sessionStartedAt as probeSessionStartedAt,
  resolveTokenConfig,
  seedPauseRegistry,
  sessionPaths,
  settleExchangeDir,
  startTokenSampler,
  waitForSessionDown,
} from "@muxeon/orchestrator";
import { type SchedulerHandle, createFsStateStore, startScheduler } from "@muxeon/routines";
import {
  DEFAULT_LIMITS as SCHEDULE_DEFAULTS,
  type ScheduleLimits,
  type SchedulerHandle as SchedulesHandle,
  createFsScheduleStore,
  parseDelay,
  startSchedules,
} from "@muxeon/schedules";
import { buildSignal } from "@muxeon/signals";
import {
  type AgentPairs,
  AlarmsHub,
  type HistoryStore,
  PromptStore,
  type ReactionCatalog,
  type ReactionOwner,
  ReactionStore,
  ReactionUsage,
  ReactionsHub,
  type SettingsGateway,
  SpeechHub,
  WebchatConnector,
  type WebchatLifecycle,
  type WebchatPorts,
  encodePeerName,
  voiceAssetsDir,
} from "@muxeon/webchat";
import { createBlobsAdmin } from "./admin/blobs";
import { createChannelsAdmin } from "./admin/channels";
import {
  type LifecycleRuntime,
  createLifecycleAdmin,
  resolveIdleTeardownMs,
  resolveRaw,
  resolveTeardown,
} from "./admin/lifecycle";
import { createAdminHandler } from "./admin/plane";
import { type QueueRuntime, createQueuesAdmin } from "./admin/queues";
import { createRoutinesAdmin } from "./admin/routines";
import { createRoutinesPanel } from "./admin/routines-panel";
import { createSchedulesAdmin } from "./admin/schedules";
import { createSignalsAdmin } from "./admin/signals";
import { ingestAttachments } from "./attach";
import { routeExchangeReply } from "./exchange-reply";
import {
  type AgentPlaneCore,
  type AgentPlaneHandle,
  type ReactionPlane,
  createAgentPlaneCore,
  createAgentServer,
} from "./mcp";
import { OutboxMonitor } from "./outbox";
import { routeRawReply } from "./raw-reply";
import { createTextRedactor } from "./redact";
import { SchedulePlane, chainView, scheduleExecutors } from "./schedules";
import { type ServerSurface, startSurface } from "./surface";
import { TTS_MIME, assertTtsCommand, runTts } from "./tts";
import { type ChannelRuntime, type ConnectorFactory, wireChannels } from "./wire-channels";
import { type FederationHandle, buildRouterFederation, wireFederation } from "./wire-federation";
import { type UserRuntime, wireUsers } from "./wire-users";

/** Where the settings are read from; the same for a start and for `reconfigure`. */
export interface SettingsSource {
  readonly env?: EnvSource;
  /** Reads the settings files; default fs. A return to earlier settings reads a snapshot. */
  readonly readFile?: (path: string) => string;
}

export interface BootstrapOptions extends SettingsSource {
  /** Explicit config path; otherwise convention discovery from startDir (§7.4). */
  readonly configFile?: string;
  readonly startDir?: string;
  /** Command-line ranking of the two settings files (§26.2). */
  readonly runtime?: RuntimeOptions;
  /** The settings editor behind the panel (§26.6); absent ⇒ no editor. */
  readonly settings?: SettingsGateway;
  /** Adapter registry; default the built-in (claude). Injectable for tests. */
  readonly registry?: AdapterRegistry;
  /** Attach probe; default tmux has-session. Injectable for tests. */
  readonly probe?: (name: string) => Promise<boolean>;
  /**
   * When an ALREADY-LIVE session was born (§5.5, FR-194); default tmux
   * `#{session_created}`. Only consulted where the session predates us (startup
   * attach, out-of-band come-up) — a provisioned session is stamped as it comes
   * up. Injectable for tests, which have no tmux.
   */
  readonly sessionStartedAt?: (name: string) => Promise<number | undefined>;
  /** Session driver factory; default TmuxSessionDriver. Injectable for tests. */
  readonly makeDriver?: (session: Session, adapter: Adapter) => SessionDriver;
  /** Start the dispatcher loops (default true). */
  readonly autoStart?: boolean;
  /** Start the agent-plane MCP listener (default config.server.mcp, §8.1). */
  readonly startMcp?: boolean;
  /** Start the routine scheduler loop (default true, §6/§8.2). */
  readonly startRoutines?: boolean;
  /** Channel connector factory; default the built-in (telegram). Injectable for tests. */
  readonly makeConnector?: ConnectorFactory;
  /** tmux control surface for lifecycle ops (§4); default tmux. Injectable for tests. */
  readonly sessionControl?: SessionControl;
  /** Start the retention sweep loop (default true, §5.4). */
  readonly startRetention?: boolean;
  /** Retention sweep cadence override; default server.cadence.retentionSweepMs ?? 60s (T41). */
  readonly retentionSweepMs?: number;
  /** Start the idle auto-teardown sweep loop (default true, §5.1/FR-92). */
  readonly startIdleTeardown?: boolean;
  /** Idle-teardown clock (test seam); default Date.now. */
  readonly idleTeardownNow?: () => number;
  /** Start the liveness-probe sweep loop (default true, §5.1/FR-93). */
  readonly startLivenessProbe?: boolean;
  /** Start the rendezvous safety-sweep loop (default true, §8.2/FR-105). */
  readonly startRendezvous?: boolean;
}

export interface AgentRuntime {
  readonly name: string;
  readonly session: string;
  readonly state: AgentState;
  readonly dispatcher: Dispatcher;
  /** Lifecycle target context (§4): config + adapter, for the operator-plane. */
  readonly agent: AgentConfig;
  readonly adapter: Adapter;
}

export interface MuxeonServer {
  readonly config: MuxeonConfig;
  /** The two settings files `config` was resolved from (§26.2). */
  readonly layers: ConfigLayers;
  readonly router: Router;
  readonly agents: ReadonlyMap<string, AgentRuntime>;
  /**
   * Channel runtimes keyed by their binding: the bound operator in legacy mode
   * (§7.5/FR-37), the channel instance name in users mode (§17.2).
   */
  readonly channels: ReadonlyMap<string, ChannelRuntime>;
  /** User runtimes (§17.5, FR-124): pseudo-session egress + history, by name. */
  readonly users: ReadonlyMap<string, UserRuntime>;
  /** User presence (§17.5, FR-133) — derived from outgoing traffic. */
  readonly presence: PresenceTracker;
  readonly warnings: readonly string[];
  /** The MCP agent-plane endpoint, when server.mcp is on (§8.1); else undefined. */
  readonly agentPlane?: AgentPlaneHandle;
  /** Operator-plane HTTP-admin endpoint (§8.5), loopback-only. */
  readonly adminUrl: string;
  /**
   * The operator-plane handler, callable in-process (tests; the network path goes
   * through the surface, which adds the loopback gate — surface.ts).
   */
  readonly adminFetch: (req: Request) => Promise<Response>;
  /** Retention sweep handle (§5.4); sweep() runs one prune+GC pass on demand. */
  readonly retention: RetentionHandle;
  /** Idle auto-teardown sweeper (§5.1/FR-92); present when any agent opts in. */
  readonly idleTeardown?: IdleTeardownSweeper;
  /** Liveness-probe sweeper (§5.1/FR-93); reconciles status vs live tmux, on demand via tick(). */
  readonly liveness?: LivenessProbeSweeper;
  /** Rendezvous coordinator (§8.2/FR-105); present unless disabled — sweep() on demand. */
  readonly rendezvous?: RendezvousCoordinator;
  /** Federation runtime (§18, FR-137…FR-146); present when the config federates. */
  readonly federation?: FederationHandle;
  status(name: string): AgentStatus | undefined;
  /** Start no new turns while on; the running ones finish (§26.7, FR-245). */
  hold(on: boolean): void;
  /** Agents in the middle of a turn. */
  busy(): readonly string[];
  /** Queue root <root> (§5.3). */
  readonly queueRoot: string;
  /**
   * Takes over other settings without a restart (§26.7, FR-252). The caller answers for
   * the difference being `live` ones only — anything else would be read and not applied.
   * Throws before anything is changed when they do not load.
   */
  reconfigure(source: SettingsSource): void;
  stop(): Promise<void>;
}

// §5.4 thresholds (T41-calibrated defaults — the §7.1 sample values).
const DEFAULT_RETAIN_AGE = "7d";
const DEFAULT_RETAIN_COUNT = 1000;

function retentionPolicy(retain: { age?: string; count?: number } | undefined): RetentionPolicy {
  return {
    ageMs: parseRetainAge(retain?.age ?? DEFAULT_RETAIN_AGE),
    count: retain?.count ?? DEFAULT_RETAIN_COUNT,
  };
}

/**
 * The §21.6 caps as the scheduler wants them — milliseconds. Absent fields keep
 * the package defaults, so a config that says nothing about schedules still gets
 * a sane, bounded subsystem rather than an unbounded one.
 */
function limitsFromConfig(block: SchedulesConfig | undefined): ScheduleLimits {
  return {
    maxChainsPerAgent: block?.maxChainsPerAgent ?? SCHEDULE_DEFAULTS.maxChainsPerAgent,
    maxItems: block?.maxItems ?? SCHEDULE_DEFAULTS.maxItems,
    maxText: block?.maxText ?? SCHEDULE_DEFAULTS.maxText,
    minDelayMs:
      block?.minDelay === undefined ? SCHEDULE_DEFAULTS.minDelayMs : parseDelay(block.minDelay),
    maxDelayMs:
      block?.maxDelay === undefined ? SCHEDULE_DEFAULTS.maxDelayMs : parseDelay(block.maxDelay),
    idleWaitMs:
      block?.idleWait === undefined ? SCHEDULE_DEFAULTS.idleWaitMs : parseDelay(block.idleWait),
    quietWindowMs:
      block?.quietWindow === undefined
        ? SCHEDULE_DEFAULTS.quietWindowMs
        : parseDelay(block.quietWindow),
    quietTimeoutMs:
      block?.quietTimeout === undefined
        ? SCHEDULE_DEFAULTS.quietTimeoutMs
        : parseDelay(block.quietTimeout),
    catchUpGraceMs:
      block?.catchUpGrace === undefined
        ? SCHEDULE_DEFAULTS.catchUpGraceMs
        : parseDelay(block.catchUpGrace),
  };
}

export async function bootstrap(options: BootstrapOptions = {}): Promise<MuxeonServer> {
  // The floor of the activity clock (§5.5, FR-194): everything it reports is what
  // THIS coordinator witnessed, so a reader must be able to tell "quiet for two
  // days" from "we have only been watching for two minutes" (§10.34).
  const observedSince = Date.now();
  // 1. config (§7): discover → load → validate with the registry's known types.
  const discoverOptions: { explicitPath?: string; startDir?: string } = {};
  if (options.configFile !== undefined) discoverOptions.explicitPath = options.configFile;
  if (options.startDir !== undefined) discoverOptions.startDir = options.startDir;
  const location = discoverConfig(discoverOptions);
  // The validation-time registry only contributes its type names; the render-time
  // one (below) additionally knows the blob dir, which needs the queue root —
  // which needs the validated config. Same types either way.
  const probeRegistry = options.registry ?? createDefaultRegistry({ stateDir: location.stateDir });
  const load = ({ env, readFile }: SettingsSource) =>
    loadConfigFile(location.configFile, {
      ...(options.runtime !== undefined ? { runtime: options.runtime } : {}),
      knownAdapterTypes: probeRegistry.types(),
      ...(env !== undefined ? { env } : {}),
      ...(readFile !== undefined ? { readFile } : {}),
    });
  // Replaced by `reconfigure`: whoever needs a `live` setting reads it from here at the
  // moment of use, and everything built once holds only what a restart applies (§26.7).
  let loaded = load(options);
  let config = loaded.config;

  // 2. queue root (§5.3): server.queueDir overrides the default, resolved vs config_dir.
  const root =
    config.server.queueDir !== undefined
      ? resolve(location.configDir, config.server.queueDir)
      : location.queueDir;
  // Blob refs render to agents as local paths under <root>/blobs/ (FR-43, §12.5).
  const registry =
    options.registry ??
    createDefaultRegistry({ stateDir: location.stateDir, blobsDir: join(root, "blobs") });

  // 3. participants → queue keys (§7.5): agent→tmux, operator→name, user→name
  //    (§17.2 — one pseudo-session per user whatever the number of channels).
  const operatorNames = [
    ...new Set(
      config.channels.flatMap((channel) =>
        channel.bindOperator !== undefined ? [channel.bindOperator] : [],
      ),
    ),
  ];
  const userConfigs: readonly UserConfig[] = config.users ?? [];
  let userByName = new Map(userConfigs.map((user) => [user.name, user]));
  let agentByName = new Map(config.agents.map((agent) => [agent.name, agent]));
  const isUser = (name: string): boolean => userByName.has(name);
  /** The routine with a recipient an agent is at now (§27.3): its answer names it. */
  const routineTurns = new Map<string, Signal>();
  const agentTmuxByName = new Map(config.agents.map((agent) => [agent.name, agent.tmux]));
  const queueKeyOf = (name: string): string | null => {
    const tmux = agentTmuxByName.get(name);
    if (tmux !== undefined) return tmux;
    if (userByName.has(name)) return name;
    return operatorNames.includes(name) ? name : null;
  };
  // WIP limits (§8.2 backpressure, FR-104): resolve each agent's effective cap
  // (agent → server → default 3); `0` means unlimited. wipLimitOf returns the cap
  // for a gated agent, or null (EXEMPT) for a `0`-limit agent (a hub set to 0),
  // an operator, or an unknown name — reachability of operators/hub is never
  // throttled. Only agents with a positive cap are gated at route time.
  const wipLimitOf = (name: string): number | null => {
    const agent = agentByName.get(name);
    const limit = agent === undefined ? 0 : resolveWipLimit(agent, config.server);
    return limit > 0 ? limit : null;
  };
  // Agent pause (§16, FR-116): rehydrate the operator-declared do-not-disturb set
  // from state/paused.json — a declared refusal must not be silently undone by a
  // restart (§16.4). A name that is no longer a configured agent is dropped with a
  // warning; only agents can be paused (operators/groups/tags never are, §16.1), so
  // the predicate below answers false for every non-agent name by construction.
  // A USER can be paused too (§17.8, FR-134 — DND), and the registry is shared:
  // the namespace is disjoint (§10.17), so one file holds both kinds (§16.4).
  const pauseStore = createFsPauseStore(location.stateDir);
  const isPausableNode = (name: string): boolean => agentTmuxByName.has(name) || isUser(name);
  const { registry: pauseRegistry, dropped: droppedPauses } = seedPauseRegistry(
    await pauseStore.read(),
    isPausableNode,
  );
  for (const name of droppedPauses) {
    process.stderr.write(
      `muxeon: warning: dropping the persisted pause of "${name}" — no such agent or user in the config (§16.4)\n`,
    );
  }
  const isPaused = (name: string): boolean => pauseRegistry.has(name);
  const pausePort = {
    has: isPaused,
    set: (name: string, paused: boolean): boolean => pauseRegistry.set(name, paused),
    persist: (): Promise<void> => pauseStore.write(pauseRegistry.snapshot()),
  };

  // 4. ensure every participant's queue exists (routing to a down agent / not-yet-
  //    connected operator just accumulates, NFR-4).
  for (const agent of config.agents) await ensureSessionQueue(root, agent.tmux);
  for (const operator of operatorNames) await ensureSessionQueue(root, operator);
  for (const user of userConfigs) await ensureSessionQueue(root, user.name); // §17.2
  // Shared blob store <root>/blobs/ (§5.3): exchange replies (FR-54), operator
  // uploads (FR-46) and channels all write through the same tmp+rename path.
  const blobs = await createBlobStore(root);

  // 5. router (§8.2) — the single delivery point — plus the reply-nudge ledger
  //    (FR-45, T58): the router reports every routed send, agent dispatchers mark
  //    turn windows, and a reply-less operator message earns one nudge. The
  //    `router` reference inside the nudger's closure resolves at call time.
  const operatorSet = new Set(operatorNames);
  const topology = new Topology(config.topology);
  // Broadcast resolver (§15.4, FR-110): classifies a `to` as a group/tag and resolves
  // its member agents (hierarchical for groups, carriers for tags). Fed to the router
  // so a broadcast fans out in the single delivery point.
  // Users are equal members of a group/tag (§17.5, FR-130) — they join the same
  // resolver, so a broadcast reaches them as a copy into their pseudo-session.
  const broadcastResolver = ({ groups, agents, users }: MuxeonConfig) =>
    buildBroadcastResolver(groups ?? [], [...agents, ...(users ?? [])]);
  let broadcast = broadcastResolver(config);
  const resolveBroadcast: typeof broadcast = (to) => broadcast(to);
  // Presence (§17.5, FR-133): derived from the router's outgoing traffic.
  const presence = new PresenceTracker({
    ttlMs: parseRetainAge(config.server.presenceTtl ?? DEFAULT_PRESENCE_TTL),
  });
  const nudger = new ReplyNudger({
    isOperator: (name) => operatorSet.has(name),
    route: (message) => router.route(message),
  });
  // Transport log (FR-48, §8.2): the router is the single delivery point, so
  // EVERY routed signal lands in <root>/observe/transport.jsonl. Off the hot
  // path: append never throws and is not awaited by route(). History-style
  // defaults (§12.3 spirit) — the log outlives the done/ window.
  const transportLog = new TransportLog({ root });
  // Token accounting (§12.8, FR-103): one in-memory store; per-agent resolved
  // config (durations→ms, defaults) for the types that opt in. The sampler is
  // started after the agents map + peerStatus exist (step 7).
  const tokenStore = new TokenUsageStore();
  // Stillness observer (§21.10, FR-200): the evidence behind `after: "quiet"` —
  // built here because it reads the same pane the console does and the same gauge
  // the meter does; the scheduler asks it only while a conditional item waits.
  const quiescence = new QuiescenceTracker({
    capture: (session) => capturePane(session),
    status: (name) => peerStatus(name),
    tokens: (name) => {
      const current = tokenStore.current(name);
      return current === 0 ? undefined : current;
    },
  });
  const tokenConfigs = new Map<string, ResolvedTokenConfig>();
  for (const agent of config.agents) {
    const resolved = resolveTokenConfig(config.types?.[agent.type]?.tokens);
    if (resolved !== undefined) tokenConfigs.set(agent.name, resolved);
  }
  let tokenSampler: TokenSamplerHandle | undefined;
  // Idle auto-teardown (FR-92, §5.1): assigned after the agents loop (it needs the
  // runtimes); the router's onRouted feeds it the activity clock — a routed
  // message to/from an eligible agent resets its inactivity window (§8.2).
  let idleSweeper: IdleTeardownSweeper | undefined;
  // Liveness probe (FR-93, §5.1): assigned after the agents loop — reconciles every
  // agent's status with its live tmux session so a hand start/kill is reflected
  // without a restart. Always wired (universal reconcile), unlike idle-teardown.
  let livenessSweeper: LivenessProbeSweeper | undefined;
  // Rendezvous coordinator (§8.2, FR-105): a WIP strike (onRefused) registers an
  // intent; the sweep later notifies the idle sender's TARGET past its WIP gate
  // (direction S). Built BEFORE the router so its hooks can reference the coordinator;
  // its own `route`/`statusOf` closures resolve `router`/`agents` at call time (like
  // the nudger). Skipped entirely when `server.rendezvous.enabled` is false.
  const resolvedRendezvous = resolveRendezvous(config.server);
  let rendezvous: RendezvousCoordinator | undefined;
  if (resolvedRendezvous.enabled) {
    rendezvous = new RendezvousCoordinator({
      store: new RendezvousStore(),
      persist: createFsRendezvousStore(location.stateDir),
      route: (message, opts) => router.route(message, opts),
      statusOf: (name) => agents.get(name)?.state.status, // agents only (operators ⇒ undefined)
      // One pending nudge per pair (§10.15, T374): the coordinator asks whether its
      // last notice still waits in the target's queue before it opens a new round.
      noticePending: async (to, id) => {
        const runtime = agents.get(to);
        return runtime !== undefined && isQueuedById(sessionPaths(root, runtime.session), id);
      },
      windowMs: parseRetainAge(resolvedRendezvous.window),
      maxAttempts: resolvedRendezvous.maxAttempts,
      sweepIntervalMs: config.server.cadence?.rendezvousSweepMs ?? DEFAULT_RENDEZVOUS_SWEEP_MS,
    });
  }
  // Federation ports (§18.5, §10.26): config + journal knowledge, built BEFORE
  // the router so an FQN `to` routes into a link queue and link ingress passes
  // the owner's gates in the same single point. Undefined without federation.
  const routerFederation = buildRouterFederation(config, transportLog);
  const router = new Router({
    topology,
    root,
    queueKeyOf,
    wipLimitOf,
    // Pause gate (§16.2, FR-117) — checked after the edge, before the WIP cap.
    isPaused,
    // DND (§17.8, FR-134): a paused USER still receives their own notes.
    isUser,
    resolveBroadcast,
    ...(routerFederation !== undefined ? { federation: routerFederation } : {}),
    onRouted: (message) => {
      // Presence (§17.5, FR-133): the single delivery point sees every producer,
      // so one hook covers the panel, the channels and self-delivery alike.
      if (isUser(message.from)) presence.note(message.from);
      nudger.recordSend(message.from, message.to);
      void transportLog.append(message);
      idleSweeper?.noteActivity(message.from);
      idleSweeper?.noteActivity(message.to);
      // Session clock (§5.5, FR-195): the same single delivery point feeds the
      // REPORTED activity of both ends. Deliberately a different clock from the
      // sweeper's above — that one decides who gets reaped (FR-92), this one only
      // answers "how long has this agent been quiet".
      agents.get(message.from)?.state.noteActivity("transport");
      agents.get(message.to)?.state.noteActivity("transport");
      rendezvous?.onRouted(message); // accepted counter-send B→A resolves an intent (FR-105)
    },
    onRefused: (message, info) => rendezvous?.onRefused(message, info), // WIP strike → intent (FR-105)
  });

  // 6. attach agents + start dispatchers (one per session).
  const probe = options.probe ?? probeSession;
  const startedAtProbe = options.sessionStartedAt ?? probeSessionStartedAt;
  const autoStart = options.autoStart ?? true;
  let held = false; // a restart with new settings is waiting (§26.7)
  const abort = new AbortController();
  const runs: Promise<void>[] = [];
  const agents = new Map<string, AgentRuntime>();
  // Auto-revive (FR-50/FR-51, §5.1): one Reviver per provision-configured agent —
  // it owns the "once per down-episode, with a stop" budget. Shared by the startup
  // attempt (auto: true), the dispatcher's lazy reviveDown, and the operator-plane
  // onUp reset, so all three see the same budget.
  const sessionControl = options.sessionControl ?? tmuxSessionControl;
  const revivers = new Map<string, Reviver>();
  // File exchange (§13, FR-52): one per agent — the universal agent-side protocol.
  const exchanges = new Map<string, Exchange>();
  // Reply-contract selection (§13.6, FR-156). The agent plane comes up in step 7,
  // AFTER these dispatchers are built, so the liveness probe is forward-wired the
  // way commandPort/sessionPort are: a closure that reads `mcpCore` lazily. Before
  // the plane exists (and with server.mcp off) it answers false — the file
  // contract, which needs no agent cooperation, is the right thing to fall back to.
  let mcpCore: AgentPlaneCore | undefined;
  const hasAgentPlane = (name: string): boolean => mcpCore?.hasLiveSession(name) === true;
  /**
   * Turns closed by the agent's own `send` this tick (§13.6, FR-157): agent name →
   * the message id whose turn it closed. Set by the closeTurn hook, read once at
   * turn end to suppress THAT turn's file collection and clean its dir, then
   * dropped. One dispatcher per session (§10.8) ⇒ turns are sequential ⇒ a single
   * entry per agent is race-free, exactly like the collectedThisTurn flag below.
   */
  const mcpClosedTurn = new Map<string, string>();
  /**
   * Per-agent attachment containment (§8.7, FR-159): the roots a `files` path may
   * resolve inside, and the base relative paths resolve from. Filled from the SAME
   * expressions the outbox monitor is built with, so the two attachment paths can
   * never drift apart on what an agent is allowed to read.
   */
  const attachCtx = new Map<string, { containRoots: string[]; filesBase: string }>();

  // NFR-10 cadences (T41-calibrated defaults, overridable via server.cadence §7.1).
  const cadence = config.server.cadence ?? {};

  for (const agent of config.agents) {
    const session: Session = { name: agent.tmux };
    const adapter = registry.get(agent.type);
    const up = await probe(agent.tmux); // attach: live → idle, miss → down (not fatal, FR-7)
    const state = new AgentState(up ? "idle" : "down");
    // Session clock (§5.5, FR-194): a session we ATTACH to is older than we are —
    // its birth time comes from tmux, not from this moment. Unreadable ⇒ the clock
    // simply has no `startedAt` (§10.34), which is what an unknown one looks like.
    if (up) state.markStarted(await startedAtProbe(agent.tmux));
    const reviver =
      agent.provision !== undefined
        ? createReviver(
            { agent, adapter, state },
            {
              control: sessionControl,
              configDir: location.configDir,
              onError: (error) =>
                process.stderr.write(
                  `muxeon: warning: auto-provision of "${agent.name}" failed: ${
                    error instanceof Error ? error.message : String(error)
                  }\n`,
                ),
            },
          )
        : undefined;
    if (reviver !== undefined) revivers.set(agent.name, reviver);
    // FR-50: provision.auto → ONE startup attempt on attach-miss. Failure is a
    // warning (onError above), never fatal — exactly like the attach-miss itself.
    if (!up && agent.provision?.auto === true && reviver !== undefined) {
      await reviver.revive();
    }
    // File exchange (§13.1): explicit exchangeDir → <cwd>/.muxeon → <root>/<session>/exchange,
    // settled to its realpath (FR-83) — the §13.2 hint must match the agent's view.
    const exchange = createExchange({
      dir: await settleExchangeDir({
        ...(agent.exchangeDir !== undefined ? { exchangeDir: agent.exchangeDir } : {}),
        ...(agent.cwd !== undefined ? { cwd: agent.cwd } : {}),
        configDir: location.configDir,
        root,
        session: agent.tmux,
      }),
      // file-detect (FR-53) polls on the same cadence as output detection (NFR-10)
      ...(cadence.outputPollMs !== undefined ? { pollIntervalMs: cadence.outputPollMs } : {}),
      // T239: the sweep's "an undelivered answer just died" line, named by agent.
      warn: (text) => void process.stderr.write(`muxeon: warning: ${agent.name}: ${text}\n`),
    });
    exchanges.set(agent.name, exchange);
    // Cleanup discipline (T75, live finding): the turn dir is removed only after
    // a SUCCESSFUL collection. An agent that breaks the contract order (deletes
    // message.json before writing reply.md) keeps working in that dir after the
    // turn ends — destroying it mid-flight loses the late files without a trace.
    // Uncollected dirs go to the orphan sweep instead (§5.4). One dispatcher per
    // session (§10.8) → turns are sequential → a plain flag is race-free.
    let collectedThisTurn = false;
    // Which reply contract this agent's next injection states (§13.6, FR-156): the
    // config pin when set, otherwise the live agent-plane signal. Evaluated per
    // message — never cached — because the signal is only true at that instant.
    const resolveReplyVia = (): ReplyVia => {
      const mode = agent.replyVia ?? "auto";
      if (mode === "auto") return hasAgentPlane(agent.name) ? "mcp" : "exchange";
      return mode;
    };
    // Raw mode (FR-88, §14): the resolved capture rule (agent.raw ?? type.raw,
    // default stabilize-and-capture) and the lifecycle target captureConsole
    // needs. A raw turn skips the exchange and the nudge entirely (below).
    const rawRule = resolveRaw(agent, config.types);
    const rawTarget = { agent, adapter, state };
    const driver = options.makeDriver
      ? options.makeDriver(session, adapter)
      : new TmuxSessionDriver({
          session,
          adapter,
          ...(cadence.outputPollMs !== undefined ? { pollIntervalMs: cadence.outputPollMs } : {}),
        });
    const dispatcher = new Dispatcher({
      paths: sessionPaths(root, agent.tmux),
      driver,
      // The pause hold (§16.3, FR-118): while paused this loop injects nothing —
      // no dequeue, no cur/ re-send, no lazy revive. A running turn still finishes,
      // and the control lane keeps draining (commands/lifecycle stay available).
      isPaused: () => isPaused(agent.name),
      isHeld: () => held,
      // Raw mode (FR-88, §14.1): the operator's text reaches the terminal
      // verbatim — no attribution/exchange wrapping; otherwise the normal render.
      // The reply contract is resolved per message (§13.6, FR-156): `auto` follows
      // the agent plane as it is RIGHT NOW, so unplugging a shim changes the next
      // injection with no config edit and no restart.
      render: (message, ctx) =>
        message.raw === true
          ? renderRaw(message)
          : adapter.render(
              message,
              ctx === undefined ? ctx : { ...ctx, replyVia: resolveReplyVia() },
            ),
      state,
      doneIds: await loadSessionDoneIds(root, agent.tmux),
      ...(cadence.outputPollMs !== undefined ? { pollIntervalMs: cadence.outputPollMs } : {}),
      awaitDown: (signal) =>
        waitForSessionDown(agent.tmux, signal, {
          hasSession: probe,
          ...(cadence.downProbeMs !== undefined ? { intervalMs: cadence.downProbeMs } : {}),
        }),
      // Reply-nudge window (FR-45) + console-fallback scrape (FR-47): agent
      // dispatchers only — the operator egress pseudo-session never nudges (§8.2).
      // A raw turn opens no window (its reply is the captured console, FR-88).
      beforeInject: (message) => {
        if (message.raw === true) return;
        nudger.beginTurn(agent.name, message);
        if (message.answerTo === undefined) routineTurns.delete(agent.name);
        else routineTurns.set(agent.name, message);
      },
      afterTurn: async (message) => {
        reviver?.noteDone(); // a done/ turn — proof of progress re-arms auto-revive (FR-51)
        // Raw mode (FR-88, §14.2): the reply IS the console — capture it as-is by
        // the configured rule and route it back; no exchange/scrape/nudge chain.
        if (message.raw === true) {
          await routeRawReply(message, {
            agent: agent.name,
            capture: () =>
              captureConsole(rawTarget, {
                control: sessionControl,
                ...(rawRule !== undefined ? { raw: rawRule } : {}),
              }),
            route: (reply) => router.route(reply),
          });
          return;
        }
        // A turn the agent closed with its own `send` has ALREADY answered
        // (§13.6, FR-157) — skip the file collection entirely. This is the
        // structural half of "exactly one answer per turn" (§10.29): the compact
        // contract forbids reply.md, but an agent that writes one anyway (T239
        // showed they do, when they suspect the first path failed) would otherwise
        // have BOTH delivered. The dir is cleaned here because nothing in it is
        // wanted — the T75 hold applies to answers we still owe a collection, and
        // this turn's answer already went out through the router.
        const mcpClosed = mcpClosedTurn.get(agent.name) === message.id;
        mcpClosedTurn.delete(agent.name);
        if (mcpClosed) {
          await exchange.cleanup(message).catch(() => undefined);
        } else {
          // File-borne reply FIRST (FR-54, §13.3): a routed reply closes the
          // nudge window, so the scrape/nudge chain below stays silent.
          collectedThisTurn = await routeExchangeReply(message, {
            agent: agent.name,
            exchange,
            blobs,
            route: (reply) => router.route(reply),
          });
        }
        // The nudge chain runs either way (FR-45/FR-47) — and needs no special
        // case for an MCP-closed turn: the `send` went through the router, which
        // records it, so the window is already satisfied and this resolves to a
        // silent no-op. A send aimed at someone OTHER than the sender still earns
        // the scrape/nudge it would have earned before, which is correct.
        return nudger.afterTurn(
          agent.name,
          message,
          adapter.extractReply === undefined
            ? undefined
            : async () => {
                // Scrape needs scrollback — a long answer leaves the visible screen.
                const pane = await capturePane(agent.tmux, { historyLines: 500 });
                return adapter.extractReply?.(pane, renderAttribution(message)) ?? null;
              },
        );
      },
      // Lazy auto-revive (FR-51): a down session with queued work gets one
      // budget-gated attempt from its own dispatcher loop.
      ...(reviver !== undefined
        ? {
            reviveDown: async (): Promise<void> => {
              await reviver.revive();
            },
          }
        : {}),
      // File exchange (§13, FR-52): inbox materialization at claim + turn
      // cleanup — gated on a successful collection (T75, see flag above).
      exchange: {
        materialize: (message) => {
          collectedThisTurn = false; // a fresh turn
          mcpClosedTurn.delete(agent.name); // …which nothing has closed yet (FR-157)
          // Raw mode (FR-88): no inbox projection — the dispatcher renders
          // verbatim and skips file-detect (null ⇒ no message.json this turn).
          if (message.raw === true) return Promise.resolve(null);
          // A notification-only reaction (§19.6, FR-164): nothing to answer, so
          // there is no folder to answer in — and the render names no reply path
          // either (§10.29/T267). The operator's opt-in (`expectsReply`) turns the
          // very same kind back into an ordinary turn with a contract.
          if (isNotificationOnly(message)) return Promise.resolve(null);
          return exchange.materialize(message);
        },
        awaitDone: (message, signal) => exchange.awaitDone(message, signal),
        cleanup: async (message) => {
          if (!collectedThisTurn) return; // uncollected → the orphan sweep's (§5.4)
          await exchange.cleanup(message);
        },
      },
    });
    agents.set(agent.name, {
      name: agent.name,
      session: agent.tmux,
      state,
      dispatcher,
      get agent() {
        return agentByName.get(agent.name) ?? agent;
      },
      adapter,
    });
    if (autoStart) runs.push(dispatcher.run(abort.signal));

    // Outbox monitor (FR-55, §13.4): agent initiative without MCP — one pickup
    // loop per agent over <exchange>/outbox/, routed as the folder's owner.
    const containment = {
      containRoots: [exchange.dir, ...(agent.cwd !== undefined ? [agent.cwd] : [])],
      filesBase: agent.cwd ?? exchange.dir,
    };
    attachCtx.set(agent.name, containment); // the MCP `send` path uses the same (FR-159)
    const outbox = new OutboxMonitor({
      agent: agent.name,
      outboxDir: exchange.outboxDir,
      ...containment,
      blobs,
      // Agent initiative with no recipient (§17.11, FR-135): fan out to the users
      // with `role:"admin"` — the humans who work the consoles directly.
      admins: () =>
        userConfigs.filter((user) => userRole(user) === "admin").map((user) => user.name),
      route: (message) => router.route(message),
      // The reaction door for an agent with no plane (§19.13, Q2). Read LAZILY: the
      // hub is built further down (it needs the channels' histories), and a drop is
      // picked up long after boot.
      react: async (input) => {
        if (reactionsHub === undefined) {
          return { ok: false, code: "REACTIONS_DISABLED", message: "no reaction catalog" };
        }
        // The same gate as the tool (§19.7): the EDGE and nothing else. A reaction is
        // a mark in a conversation the agent is already allowed to have — but only in
        // one it IS allowed to have.
        if (!topology.hasEdge(agent.name, input.peer)) {
          return { ok: false, code: "UNKNOWN_PEER", message: `not a neighbour: ${input.peer}` };
        }
        const outcome = await reactionsHub.react({
          owner: input.peer, // the peer's side of the pair (§19.4/§19.13)
          peer: agent.name,
          actor: agent.name,
          messageId: input.messageId,
          key: input.key,
          ...(input.remove === true ? { remove: true } : {}),
        });
        return outcome.ok
          ? { ok: true }
          : { ok: false, code: outcome.code, message: outcome.message };
      },
      // The schedule door for an agent with no plane (§21.4, Q6). No recipient
      // is possible here: the plan belongs to the agent that owns this outbox,
      // which is exactly the property the tool has structurally (§10.33).
      schedule: async (input) => {
        if (schedulePlane === undefined) {
          return { ok: false, code: "SCHEDULES_DISABLED", message: "schedules are not wired" };
        }
        const outcome = await schedulePlane.create(agent.name, input as never);
        if (outcome.ok) return { ok: true };
        return {
          ok: false,
          ...(outcome.code !== undefined ? { code: outcome.code } : {}),
          ...(outcome.message !== undefined ? { message: outcome.message } : {}),
        };
      },
      // The alarm door for an agent with no plane (§22.3). Read LAZILY like the
      // two doors above: the hub is built with the channels, and the slot always
      // belongs to the agent that owns this outbox.
      alarm: async (input) => {
        if (alarmsHub === undefined) {
          return { ok: false, code: "ALARMS_DISABLED", message: "alarms are not wired" };
        }
        const outcome = await alarmsHub.call(agent.name, input);
        return outcome.ok
          ? { ok: true }
          : { ok: false, code: outcome.code, message: outcome.message };
      },
      ...(cadence.outboxPollMs !== undefined ? { pollIntervalMs: cadence.outboxPollMs } : {}),
    });
    if (autoStart) runs.push(outbox.run(abort.signal));
  }

  // 7. agent-plane (§8.1): MCP on server.port, identity-bound (§8.6). Gated by
  //    server.mcp; mcp:false → no external listener, only operator-plane/channels.
  // A user has no session, so no status (§17.5) — presence answers "are they
  // around" instead (FR-133); `list_peers` reports it separately.
  const peerStatus = (name: string): AgentStatus | undefined =>
    agents.get(name)?.state.status ?? (operatorSet.has(name) ? "idle" : undefined);
  const isKnownIdentity = (name: string): boolean =>
    agents.has(name) || operatorSet.has(name) || isUser(name);

  // Token sampler (§12.8, FR-103): drives tokenStore for the opted-in agents. Reads
  // the agents map each tick (picks up provisioning), skips down agents, persists
  // under <configDir>/state/tokens. Tied to the shutdown abort; stopped explicitly
  // for a final flush.
  if (tokenConfigs.size > 0) {
    tokenSampler = startTokenSampler({
      store: tokenStore,
      agents: () =>
        [...tokenConfigs.entries()].flatMap(([name, cfg]) => {
          const runtime = agents.get(name);
          return runtime === undefined ? [] : [{ name, session: runtime.session, config: cfg }];
        }),
      status: peerStatus,
      capture: (session) => capturePane(session),
      stateDir: join(location.configDir, "state", "tokens"),
      signal: abort.signal,
      // A moved gauge is a sign of life the transport cannot see (§5.5, FR-195):
      // an agent grinding on its own local task sends nothing and receives
      // nothing, yet its context fills. Sampling cadence bounds the resolution
      // (`tokens.sampleEvery`, §12.8) — this is a "was alive within the last
      // sample" signal, not a keystroke feed.
      onChange: (name, _tokens, _previous, at) =>
        agents.get(name)?.state.noteActivity("tokens", at),
    });
  }

  // Agent→agent command ACL (FR-94/FR-95, §7.1). The command runner is forward-wired
  // once lifecycleAdmin exists (step 8); MCP connections only open after the surface
  // starts (step 9), so it is always set before send_command/list_commands run.
  const commandGrants = new CommandGrants(config.commandGrants ?? {});
  let commandPort:
    | { list(name: string): readonly string[]; run(name: string, slash: string): Promise<string> }
    | undefined;
  // Agent→agent session-control ACL (FR-96/FR-97, §7.1). The control runner is
  // forward-wired the same way commandPort is — once lifecycleAdmin exists (step 8).
  const sessionGrants = new SessionGrants(config.sessionGrants ?? {});
  let sessionPort:
    | {
        catalog(name: string): readonly SessionAction[];
        run(name: string, action: SessionAction): Promise<AgentStatus>;
      }
    | undefined;

  // Steps 7–10 run with the dispatcher loops already live: a throw here (e.g. an
  // unknown channel type, a busy port) must abort them, or a failed boot leaks
  // running loops.
  let surface: ServerSurface | undefined;
  let adminHandler: ((req: Request) => Promise<Response>) | undefined;
  let channelsHandle: Awaited<ReturnType<typeof wireChannels>> | undefined;
  let usersHandle: Awaited<ReturnType<typeof wireUsers>> | undefined;
  // Federation (§18): wired in step 8c, but the MCP/webchat closures below read it
  // lazily — the same forward-wiring pattern commandPort/sessionPort use.
  let federationHandle: FederationHandle | undefined;
  let scheduler: SchedulerHandle | undefined;
  // Deferred self-chains (§21): the plane answers the three MCP tools, the outbox
  // drop and the admin surface; the tick fires what they planned. Both are built
  // in step 11b, after the ports the executors reach through exist.
  let schedulePlane: SchedulePlane | undefined;
  let scheduleTick: SchedulesHandle | undefined;
  let retention: RetentionHandle | undefined;
  // Reactions (§19): built with the channels in step 8b, read by the MCP closures
  // above (lazily, like the federation handle) and flushed on shutdown (§19.8).
  let reactionsHub: ReactionsHub | undefined;
  let reactionUsage: ReactionUsage | undefined;
  // Alarms (§22): built with the channels in step 8b (the panel registers its
  // sockets into it), read lazily by the MCP tool and the outbox drop above.
  let alarmsHub: AlarmsHub | undefined;
  // The voice mode's speech (§24.6): built with the channels in step 8b, stopped first
  // on shutdown — a running synthesis is a child process.
  let speechHub: SpeechHub | undefined;
  try {
    // 7. agent-plane core (§8.1): MCP, identity-bound (§8.6). Gated by server.mcp;
    //    mcp:false → no /mcp mount, only operator-plane/channels. No listener yet —
    //    both planes share the surface started in step 9 (§8.1).
    mcpCore =
      (options.startMcp ?? config.server.mcp)
        ? createAgentPlaneCore({
            isKnownIdentity,
            makeServer: (caller) =>
              createAgentServer(caller, {
                topology,
                router,
                peerStatus,
                // Pause, read-only for agents (§16.5, FR-119): a caller sees that a
                // neighbour is paused; setting it stays operator-only (§10.10).
                peerPaused: isPaused,
                // Peer kind (§15.5, FR-111): a group/tag is derived from the same
                // resolver the router fans out with; a configured human is a "user"
                // (§17.5) and anything else — the legacy operator included — an "agent".
                peerType: (name) =>
                  resolveBroadcast(name)?.kind ?? (isUser(name) ? "user" : "agent"),
                // Presence of a user peer (§17.5, FR-133) — instead of a status.
                peerPresence: (name) => (isUser(name) ? presence.presence(name) : undefined),
                // Session clock (§5.5, FR-196): stamps and their durations, folded
                // here against the server's clock so every reader gets the same
                // "how long" without owning one. Agents only — a user has no session.
                peerClock: (name) => {
                  const runtime = agents.get(name);
                  return runtime === undefined
                    ? undefined
                    : clockView(runtime.state, observedSince, Date.now());
                },
                // get_history (T126, FR-87): the pair's dialogue out of the
                // transport log (§8.2) — read-only, neighbor-scoped in the tool.
                pairHistory: (me, peer, limit, around) =>
                  transportLog.pair(me, peer, limit, around),
                // get_screen (T214, FR-147): a NEIGHBOUR's console as text — the
                // same capture that primes the panel's console (FR-102), through the
                // same read-only path (no lane, no injection — §10.8). The edge is
                // re-checked here as well as in the tool: the port must not be a
                // wider capability than the tool that fronts it. The text is
                // scrubbed of resolved $env secrets (§8.7/NFR-6) — a console can
                // have echoed one, and this hands it to ANOTHER agent.
                screen: async (name, historyLines) => {
                  const runtime = agents.get(name);
                  if (runtime === undefined || !topology.neighbors(caller).includes(name)) {
                    throw new Error(`unknown agent "${name}"`);
                  }
                  const text = await capturePane(
                    runtime.session,
                    historyLines !== undefined && historyLines > 0 ? { historyLines } : {},
                  );
                  return redactText(text);
                },
                // Agent→agent commands (FR-94/FR-95): the ACL gates, the runner is
                // the same control-lane path the operator uses (lifecycleAdmin).
                commandGrants,
                listCommands: (name) => commandPort?.list(name) ?? [],
                runCommand: (name, slash) => {
                  if (commandPort === undefined) throw new Error("command port not wired");
                  return commandPort.run(name, slash);
                },
                // Agent→agent session control (FR-96/FR-97): the ACL gates, the
                // runner is the same lifecycle path the operator uses (lifecycleAdmin).
                sessionGrants,
                listControls: (name) => sessionPort?.catalog(name) ?? [],
                controlSession: (name, action) => {
                  if (sessionPort === undefined) throw new Error("session port not wired");
                  return sessionPort.run(name, action);
                },
                // Federated peers (§18.4, FR-140/FR-150): an edge on an import
                // node opens ALL its actors (§18.10-6); the projection comes from
                // the registry — read-only, `unknown` when the source is dark.
                remotePeers: () =>
                  federationHandle === undefined
                    ? []
                    : topology
                        .neighbors(caller)
                        .flatMap((node) => federationHandle?.peersOf(node) ?? []),
                // The compact reply contract's other half (§13.6, FR-157): a
                // delivered `send` that answers the caller's OWN running turn also
                // ends it — the server deletes the message.json the file contract
                // would have had the agent delete, so file-detect (FR-53) closes
                // the turn at once. Scoped to the caller's own exchange: an agent
                // can only ever close its own turn, never a peer's (§10.10).
                // Attachments on `send` (FR-159): the compact reply contract has no
                // folder to leave artifacts in, so the tool carries them — through
                // the outbox's containment, not a second copy of the rules.
                attach: async (callerName, files) => {
                  const ctx = attachCtx.get(callerName);
                  if (ctx === undefined) {
                    return `"${callerName}" has no exchange to attach files from`;
                  }
                  const refs = await ingestAttachments(files, { ...ctx, blobs });
                  return typeof refs === "string" ? refs : [...refs];
                },
                answerOrigin: (callerName, replyTo) => {
                  const turn = routineTurns.get(callerName);
                  return turn?.id === replyTo ? turn.origin : undefined;
                },
                closeTurn: async (callerName, replyTo) => {
                  const closed = (await exchanges.get(callerName)?.declareDone(replyTo)) === true;
                  if (closed) mcpClosedTurn.set(callerName, replyTo);
                  return closed;
                },
                // Reactions (§19.7, FR-167): the SAME hub the panel goes through, so a
                // badge placed by an agent and one placed by a human are one event with
                // one set of rules (idempotency, mirroring, notification). Read lazily —
                // the hub is assembled with the channels, below.
                get reactions() {
                  return reactionsHub?.enabled === true
                    ? agentReactionPlane(reactionsHub)
                    : undefined;
                },
                // Alarms (§22.3, FR-202): the caller's own slot, through the same
                // hub the panel and the outbox drop use. Read lazily — the hub is
                // assembled with the channels, below.
                alarms: {
                  call: (agent, input) =>
                    alarmsHub === undefined
                      ? Promise.resolve({
                          ok: false as const,
                          code: "ALARMS_DISABLED",
                          message: "alarms are not wired",
                        })
                      : alarmsHub.call(agent, input),
                },
                // Deferred self-chains (§21.4, FR-190/FR-192). Read lazily like
                // the reaction hub: the plane exists from step 11b, and MCP
                // connections only open after the surface starts (step 9).
                schedules: {
                  create: async (agent, input) => {
                    if (schedulePlane === undefined) {
                      return { ok: false, code: "SCHEDULES_DISABLED", message: "not wired" };
                    }
                    const outcome = await schedulePlane.create(agent, input as never);
                    return outcome.ok && outcome.value !== undefined
                      ? { ok: true, value: chainView(outcome.value) }
                      : outcome;
                  },
                  list: async (agent) => {
                    if (schedulePlane === undefined) {
                      return { ok: false, code: "SCHEDULES_DISABLED", message: "not wired" };
                    }
                    const outcome = await schedulePlane.list(agent);
                    return outcome.ok && outcome.value !== undefined
                      ? { ok: true, value: outcome.value.map(chainView) }
                      : outcome;
                  },
                  cancel: async (agent, id, index) =>
                    schedulePlane === undefined
                      ? { ok: false, code: "SCHEDULES_DISABLED", message: "not wired" }
                      : schedulePlane.cancel(agent, id, index),
                },
              }),
            // Takeover (FR-44b) is normal after an agent restart but also the trace
            // of a duplicate-name misconfiguration — always surfaced.
            onEviction: (name, oldSession) =>
              process.stderr.write(
                `muxeon: warning: identity "${name}" taken over by a new session (evicted ${oldSession}, FR-44b)\n`,
              ),
          })
        : undefined;

    // 8. channels (§8.2 start order: dispatchers → connectors → routines, FR-37):
    //    one egress dispatcher per operator pseudo-session, the connector's deliver
    //    port injected on its start; pre-registration pending/ drains then (NFR-4).
    // Webchat read-only dynamics ports (§12.4, FR-40): neighbor-scoped peer list
    // (§10.2), live status, and queue OBSERVATION via readdir — never mutation
    // (§10.8). Injected like deliver/router.route, so the §8 graph stays acyclic.
    const countJson = async (dir: string): Promise<number> => {
      try {
        return (await readdir(dir)).filter((f) => f.endsWith(".json")).length;
      } catch {
        return 0;
      }
    };
    const makePorts = (operator: string): WebchatPorts => ({
      // Peers with a chat (§10.2): agents and — since §17.7 (FR-129) — user peers.
      listPeers: () =>
        topology.neighbors(operator).filter((name) => agents.has(name) || isUser(name)),
      peerStatus,
      // Pause marker (§16.6, FR-119/FR-120) — beside the status, not inside it.
      peerPaused: isPaused,
      // Broadcast surface (§15, FR-112): a peer's kind + an agent's group/tags for the
      // sidebar tree, and the operator's group/tag neighbors with resolved members.
      // A user peer reports "user" (§17.7): no console, no lifecycle, presence dot.
      peerType: (name) => resolveBroadcast(name)?.kind ?? (isUser(name) ? "user" : "agent"),
      peerPresence: (name) => (isUser(name) ? presence.presence(name) : undefined),
      // Configured display label (§12.7, FR-156): agents and users alike — the
      // panel shows it instead of the name, with the name in the tooltip.
      peerTitle: (name) => agents.get(name)?.agent.title ?? userByName.get(name)?.title,
      agentGroup: (name) => agents.get(name)?.agent.group ?? userByName.get(name)?.group,
      agentTags: (name) => agents.get(name)?.agent.tags ?? userByName.get(name)?.tags ?? [],
      broadcastPeers: () => {
        const neighbors = new Set(topology.neighbors(operator));
        const groups = (config.groups ?? [])
          .filter((g) => neighbors.has(g.name))
          .map(({ name, parent }) => ({
            name,
            type: "group" as const,
            ...(parent !== undefined ? { parent } : {}),
            members: resolveBroadcast(name)?.members ?? [],
          }));
        const tags = [...new Set(config.agents.flatMap((a) => a.tags ?? []))]
          .filter((t) => neighbors.has(t))
          .map((t) => ({
            name: t,
            type: "tag" as const,
            members: resolveBroadcast(t)?.members ?? [],
          }));
        return [...groups, ...tags];
      },
      // configured UI accent (FR-73, §7.1); absent ⇒ the panel picks from its palette
      peerColor: (name) => agents.get(name)?.agent.color ?? userByName.get(name)?.color,
      queueDepth: async (name) => {
        const runtime = agents.get(name);
        if (runtime === undefined) return 0;
        const paths = sessionPaths(root, runtime.session);
        return (await countJson(paths.pending)) + (await countJson(paths.cur));
      },
      messagePhase: async (name, id) => {
        const runtime = agents.get(name);
        if (runtime === undefined) return undefined;
        const paths = sessionPaths(root, runtime.session);
        const suffix = `-${id}.json`; // file name <unix_ms>-<seq>-<id>.json (§5.3)
        for (const phase of ["cur", "pending", "done", "failed"] as const) {
          try {
            if ((await readdir(paths[phase])).some((f) => f.endsWith(suffix))) return phase;
          } catch {
            // session queue not created yet
          }
        }
        return undefined;
      },
      // token-usage series (§12.8, FR-103); undefined for a type without accounting
      tokenSeries: (name) => {
        const cfg = tokenConfigs.get(name);
        if (cfg === undefined || !agents.has(name)) return undefined;
        return {
          ...tokenStore.series(name, Date.now()),
          maxThreshold: cfg.maxThreshold,
          minuteSpanMs: cfg.minuteSpanMs, // fixed width of the panel's minute zone (T344)
        };
      },
      // Session clock (§5.5, FR-197) — the SAME clock the agent plane serves,
      // rendered as durations: the panel runs on the viewer's browser clock, and
      // a stamp would be read against a clock that need not agree with ours.
      peerClock: (name) => {
        const runtime = agents.get(name);
        if (runtime === undefined) return undefined; // a user has no session (§17.5)
        const now = Date.now();
        const view = clockView(runtime.state, observedSince, now);
        return {
          ...(view.uptimeMs !== undefined ? { uptimeMs: view.uptimeMs } : {}),
          ...(view.quietForMs !== undefined ? { quietForMs: view.quietForMs } : {}),
          ...(view.lastActivity !== undefined ? { lastActivity: view.lastActivity } : {}),
          observedForMs: Math.max(0, now - observedSince),
        };
      },
      // WIP cap (§8.2, FR-104) + rendezvous view (FR-105) for the panel markers.
      wipLimitOf,
      rendezvousState: () => rendezvous?.rendezvousState() ?? { waiting: [], awaited: [] },
      // Federated peers (§18.4, FR-144/FR-150): same edge rule as agents — the
      // viewer needs an edge on the import node; rows are read-only projections.
      remotePeers: () =>
        federationHandle === undefined
          ? []
          : topology.neighbors(operator).flatMap((node) => federationHandle?.peersOf(node) ?? []),
    });

    // Lifecycle runtimes + admin BEFORE the channels: the webchat panel gets a
    // NARROW lifecycle port (T85, FR-65) — shutdown/reload of the operator's
    // topology neighbors only, a deliberate §10.12 capability extension; the
    // full operator-plane (§8.5) stays unreachable from the panel.
    const lifecycleRuntimes = new Map<string, LifecycleRuntime>(
      [...agents.values()].map((runtime) => {
        const reviver = revivers.get(runtime.name);
        return [
          runtime.name,
          {
            name: runtime.name,
            target: { agent: runtime.agent, adapter: runtime.adapter, state: runtime.state },
            lane: runtime.dispatcher.control,
            // Operator provision/restart re-arms the auto-revive budget (FR-51).
            ...(reviver !== undefined ? { onUp: () => reviver.reset() } : {}),
          },
        ];
      }),
    );
    const lifecycleAdmin = createLifecycleAdmin({
      agents: lifecycleRuntimes,
      control: sessionControl,
      configDir: location.configDir,
      ...(config.types !== undefined ? { types: config.types } : {}),
      // Pause (§16.5, FR-119): the operator's mutation surface over the same
      // registry the router and the dispatchers read. Users join it as DND
      // (§17.8, FR-134) — same registry, same file, no session involved.
      pausableUsers: new Set(userConfigs.map((user) => user.name)),
      pause: pausePort,
    });
    // Forward-wire the agent-plane command port (FR-94/FR-95) now that the runner
    // exists — the SAME control-lane path the operator/webchat use, the catalog IS
    // the allowlist (FR-66/FR-67), the commandGrants ACL gates the caller upstream.
    // A "*" recipient grant can make an operator a list_commands target (operators
    // are topology neighbors too); they have no console/catalog, so answer empty
    // rather than throwing UNKNOWN_AGENT. send_command's own try/catch turns the
    // same case into COMMAND_FAILED for a non-agent recipient.
    commandPort = {
      list: (name) =>
        agents.has(name) ? lifecycleAdmin.commands(name).map((command) => command.slash) : [],
      run: (name, slash) => lifecycleAdmin.command(name, slash),
    };
    // Forward-wire the agent-plane session-control port (FR-96/FR-97) — the SAME
    // lifecycle path the operator/webchat use, the sessionGrants ACL gates the caller
    // upstream. The applicable catalog mirrors the webchat actions() logic: stop and
    // shutdown work on any session; start/restart/reload need a provision command to
    // come back up. A non-agent recipient (e.g. an operator reached via a "*" grant)
    // has no session → empty catalog; control_session's own try/catch turns the run
    // into CONTROL_FAILED for that case.
    sessionPort = {
      catalog: (name) => {
        const runtime = agents.get(name);
        if (runtime === undefined) return [];
        return runtime.agent.provision?.command !== undefined
          ? (["start", "stop", "shutdown", "restart", "reload"] as const)
          : (["stop", "shutdown"] as const);
      },
      run: (name, action) => {
        switch (action) {
          case "start":
            return lifecycleAdmin.provision(name);
          case "stop":
            return lifecycleAdmin.kill(name);
          case "shutdown":
            return lifecycleAdmin.shutdown(name);
          case "restart":
            return lifecycleAdmin.restart(name);
          case "reload":
            return lifecycleAdmin.reload(name);
        }
      },
    };
    // §8.7/NFR-6: scrub every operator-facing error of resolved $env secrets.
    // Built here (before the webchat lifecycle port) so the panel command-fanout
    // can redact per-agent failure text too; reused by the admin plane below.
    const redactText = createTextRedactor(secretValues(config, loaded.secretPaths));
    const makeLifecycle = (operator: string): WebchatLifecycle => ({
      actions: (name) => {
        // A user peer (§17.7): no session to shut down or reload — the only action
        // is DND, and only for oneself or for an admin (§17.8, FR-134). The panel
        // gates the admin case; here the capability is simply "pause is possible".
        if (isUser(name)) {
          const viewer = userByName.get(operator);
          const mayPause =
            name === operator || (viewer !== undefined && userRole(viewer) === "admin");
          return { shutdown: false, reload: false, pause: mayPause };
        }
        const runtime = agents.get(name);
        if (runtime === undefined || !topology.neighbors(operator).includes(name)) {
          return { shutdown: false, reload: false, pause: false };
        }
        return {
          // a live session to tear down; reload additionally needs a way back up
          shutdown: runtime.state.status !== "down",
          reload: runtime.agent.provision?.command !== undefined,
          // Pause needs no session (§16.6, FR-120) — a transport flag, available on
          // an idle, busy or down neighbour alike.
          pause: true,
        };
      },
      shutdown: (name) => lifecycleAdmin.shutdown(name),
      reload: (name) => lifecycleAdmin.reload(name),
      // Pause / resume of a NEIGHBOUR (§16.5, FR-119): the §10.12 capability set
      // grows by a strictly weaker action than the shutdown it already had.
      pause: (name, paused) => lifecycleAdmin.pause(name, paused),
      // slash commands: merged type ∪ agent config list (FR-66) + internal
      // commands (FR-67, e.g. /screenshot — every agent); the list IS the
      // allowlist — runCommand refuses anything outside it
      // A user peer (§17.7) has no console at all, so it has no command catalog —
      // asking the lifecycle admin for one would (rightly) raise UNKNOWN_AGENT.
      commands: (name) =>
        agents.has(name) && topology.neighbors(operator).includes(name)
          ? lifecycleAdmin.commands(name).map((command) => command.slash)
          : [],
      runCommand: (name, slash) => lifecycleAdmin.command(name, slash),
      // Slash-command to a selector INTERSECTION (§15.8, FR-115): resolve against
      // the full config, but dispatch ONLY to agents that are this operator's
      // topology neighbours (§10.2) — a non-neighbour in the intersection comes
      // back COMMAND_DENIED rather than being reached. Per-agent failure text is
      // scrubbed (§8.7); a failure never sinks the fan-out (§10.18).
      commandFanout: (slash, selectors) =>
        commandFanout(slash, selectors, {
          resolveBroadcast,
          isAgent: (name) => agents.has(name),
          dispatchOne: async (agent, command) => {
            if (!topology.neighbors(operator).includes(agent)) {
              return {
                to: agent,
                ok: false,
                code: "COMMAND_DENIED",
                output: "not a topology neighbour",
              };
            }
            try {
              return { to: agent, ok: true, output: await lifecycleAdmin.command(agent, command) };
            } catch (error) {
              const reason = error instanceof Error ? error.message : String(error);
              return { to: agent, ok: false, code: "COMMAND_FAILED", output: redactText(reason) };
            }
          },
        }),
      // Live console snapshot (FR-102): the neighbor's VISIBLE pane as-is —
      // read-only, no lane/mutation. Same neighbor gate as commands (§10.2).
      screen: (name) => {
        const runtime = agents.get(name);
        if (runtime === undefined || !topology.neighbors(operator).includes(name)) {
          throw new Error(`unknown agent "${name}"`);
        }
        return capturePane(runtime.session);
      },
      // Interactive console (§12.9, FR-160): the neighbour's pane attached live,
      // both ways. The edge is re-checked here as well as at the socket — the
      // port must not be a wider capability than the surface that fronts it.
      // Injection stays the dispatcher's own `send-keys` path (§4, §5.2): the
      // console adds a place to type from, not a new way into the pane.
      console: (name, handlers) => {
        const runtime = agents.get(name);
        if (runtime === undefined || !topology.neighbors(operator).includes(name)) {
          throw new Error(`unknown agent "${name}"`);
        }
        return attachConsole(runtime.session, handlers);
      },
    });

    // 8a. users (§17.5, FR-124): one pseudo-session egress each, its sink writing
    //     the user's history and fanning a best-effort push out over every bound
    //     channel. Wired BEFORE the channels so a connector can register itself as
    //     a push target the moment it starts (§8.2 start order).
    const webchatChannel = config.channels.find((channel) => channel.type === "webchat");
    const historyRetain = (
      webchatChannel?.history as { retain?: { age?: string; count?: number } } | undefined
    )?.retain;
    usersHandle = await wireUsers({
      users: userConfigs,
      root,
      configDir: location.configDir,
      ...(historyRetain !== undefined ? { historyRetain } : {}),
      signal: abort.signal,
      start: autoStart,
    });
    runs.push(...usersHandle.runs);
    const userRuntimes = usersHandle.users;
    // Channel bindings (§17.2, FR-125): which users a channel serves, and the
    // alias↔user maps that give an inbound event its sender (§17.6).
    const bindingsOf = (channel: MuxeonConfig["channels"][number]): UserRuntime[] => {
      const key = channelName(channel);
      return userConfigs.flatMap((user) => {
        const runtime = userRuntimes.get(user.name);
        return runtime !== undefined && Object.hasOwn(user.channels ?? {}, key) ? [runtime] : [];
      });
    };
    const identityOf = (channel: MuxeonConfig["channels"][number]): ChannelIdentity | undefined => {
      const key = channelName(channel);
      if (channel.type === "webchat") return undefined; // identity IS the login (§17.6)
      const userByAlias = new Map<string, string>();
      const aliasByUser = new Map<string, string>();
      for (const user of userConfigs) {
        const binding = user.channels?.[key];
        if (binding === undefined || binding === true) continue;
        userByAlias.set(binding.alias, user.name);
        aliasByUser.set(user.name, binding.alias);
      }
      return {
        userOf: (alias) => userByAlias.get(alias),
        aliasOf: (user) => aliasByUser.get(user),
        // What this user may address (§17.6-2): their topology neighbours — the
        // router re-checks the edge, this only bounds the @token scan.
        peersOf: (user) => topology.neighbors(user),
      };
    };

    // 8b. reactions (§19, FR-161…FR-168): the catalog, the per-owner sidecars, the
    //     global frequency counters and the ONE hub both the panel surface and the
    //     agent-plane `react` tool go through. Built here, before the channels, so
    //     the connector can register its socket push into it (§19.6).
    //     Without a catalog the hub is there and switched off: one may come later (§26.7).
    reactionUsage = new ReactionUsage({
      file: join(location.configDir, "webchat", "reactions-usage.json"),
    });
    const reactionStores = new Map<string, ReactionStore>();
    // One sidecar dir per OWNER (§19.4) — the same per-owner layout the history
    // uses next door, so a pair's two files always sit under the same name.
    const reactionStoreOf = (owner: string): ReactionStore => {
      const existing = reactionStores.get(owner);
      if (existing !== undefined) return existing;
      const store = new ReactionStore({
        dir: join(location.configDir, "webchat", "reactions", owner),
      });
      reactionStores.set(owner, store);
      return store;
    };
    // The agent↔agent carrier (§19.13, FR-181): ONE sidecar per pair, named by the
    // two agents in canonical order, under a root of its own — `webchat/` belongs to
    // users, and the owner of this record is not one. The journal (FR-48) says
    // whether there is a record to mark: the router is the single delivery point, so
    // it is the only place that traffic is durable.
    const agentPairStores = new Map<string, ReactionStore>();
    const agentPairs: AgentPairs = {
      pair: (a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        const existing = agentPairStores.get(lo);
        const store =
          existing ??
          new ReactionStore({
            dir: join(location.configDir, "reactions", "agents", encodePeerName(lo)),
          });
        if (existing === undefined) agentPairStores.set(lo, store);
        return { store, key: hi };
      },
      record: (a, b, id) => transportLog.record(a, b, id),
    };
    // The owner's log: a user's own (§17.7) or — in legacy mode (§12.1) — the
    // panel connector's. Resolved LAZILY: a reaction is placed long after boot, and
    // the legacy history is built inside the connector factory.
    const panelHistoryOf = (owner: string): HistoryStore | undefined => {
      const user = usersHandle?.users.get(owner);
      if (user !== undefined) return user.history;
      for (const channel of channelsHandle?.channels.values() ?? []) {
        if (channel.connector instanceof WebchatConnector && channel.operator === owner) {
          return channel.connector.history;
        }
      }
      return undefined;
    };
    const usage = reactionUsage;
    reactionsHub = new ReactionsHub({
      get catalog(): ReactionCatalog {
        return {
          categories: config.reactions?.categories ?? [],
          items: config.reactions?.items ?? [],
          recentLimit: config.reactions?.picker?.recentLimit ?? REACTIONS_DEFAULT_RECENT_LIMIT,
        };
      },
      usage,
      ownerOf: (owner): ReactionOwner | undefined => {
        const history = panelHistoryOf(owner);
        return history === undefined ? undefined : { history, reactions: reactionStoreOf(owner) };
      },
      // An agent takes turns and keeps no panel log: that is what decides
      // whether a reaction notifies through the router or through a socket —
      // and, when BOTH ends are agents, that the journal carries it (§19.13).
      isAgent: (name) => agents.has(name),
      agentPairs,
      route: async (signal) => {
        const result = await router.route(signal);
        return result.ok
          ? { ok: true }
          : { ok: false, ...(result.code !== undefined ? { code: result.code } : {}) };
      },
    });
    await usage.load();

    // 8b'. alarms (§22, FR-202…FR-207): ONE slot per agent, ON unless the config
    //      says `enabled: false`. The audience is every human neighbour of the
    //      agent (§22.4) — a user, or in legacy mode a webchat-bound operator —
    //      read from the topology each time, never stored. Built before the
    //      channels so the panel can attach its sockets (the "watching" count).
    const panelOperators = new Set(
      config.channels.flatMap((channel) =>
        channel.type === "webchat" && channel.bindOperator !== undefined
          ? [channel.bindOperator]
          : [],
      ),
    );
    alarmsHub = new AlarmsHub({
      enabled: config.alarms?.enabled ?? true,
      get limits() {
        return {
          maxText: config.alarms?.maxText ?? ALARMS_DEFAULT_MAX_TEXT,
          maxOptions: config.alarms?.maxOptions ?? ALARMS_DEFAULT_MAX_OPTIONS,
          maxOptionLength: config.alarms?.maxOptionLength ?? ALARMS_DEFAULT_MAX_OPTION_LENGTH,
        };
      },
      dir: join(location.configDir, "state", "alarms"),
      isAgent: (name) => agents.has(name),
      audienceOf: (agent) =>
        topology.neighbors(agent).filter((name) => isUser(name) || panelOperators.has(name)),
      // DND (FR-134): such a user gets the quiet part only (§22.11-Q3), and the
      // agent's `watching` does not count them.
      isPaused,
      route: async (signal) => {
        const result = await router.route(signal);
        return result.ok
          ? { ok: true }
          : { ok: false, ...(result.code !== undefined ? { code: result.code } : {}) };
      },
      warn: (text) => void process.stderr.write(`muxeon: warning: ${text}\n`),
      log: (line) => void process.stderr.write(`muxeon: ${line}\n`),
    });
    await alarmsHub.load();

    // The prompt library (§20, FR-183/FR-184): ONE store for the whole instance,
    // keyed by owner — the rack a request touches is the one its session names, so
    // there is nothing per-user to build at boot (§10.32).
    const promptStore = new PromptStore({
      dir: join(location.configDir, "webchat", "prompts"),
    });

    // The voice mode (§24, FR-224/FR-227): only with a `voice` block. The command is
    // checked NOW — an answer that stays mute is a bad place to learn about a typo.
    const voice = config.voice;
    if (voice !== undefined) {
      assertTtsCommand(voice.tts);
      const format = voice.tts.format ?? VOICE_DEFAULT_FORMAT;
      speechHub = new SpeechHub({
        synthesize: (text, lang, agent, signal) => runTts(voice.tts, text, lang, { agent, signal }),
        format,
        mime: TTS_MIME[format],
        maxChars: voice.tts.maxChars ?? VOICE_DEFAULT_MAX_CHARS,
        store: (bytes, hint) => blobs.write(bytes, hint),
        warn: (text) => void process.stderr.write(`muxeon: warning: ${redactText(text)}\n`),
      });
    }

    // Routines for the operator (§8.5) and for the panel (§27.5): one set of rules.
    const routineState = createFsStateStore(location.stateDir);
    const routineUnfinished = async (target: string, id: string): Promise<boolean> => {
      const runtime = agents.get(target);
      return runtime !== undefined && isQueuedById(sessionPaths(root, runtime.session), id);
    };
    const routinesAdmin = createRoutinesAdmin({
      routinesDir: location.routinesDir,
      agents: () => config.agents,
      canDeliver: (from, to) => topology.canDeliver(from, to),
      isBroadcast: (name) => resolveBroadcast(name) !== null,
      state: routineState,
      router,
      unfinished: routineUnfinished,
      changed: () => scheduler?.rescan(),
    });

    channelsHandle = await wireChannels({
      routines: createRoutinesPanel(routinesAdmin),
      channels: config.channels,
      router,
      root,
      configDir: location.configDir,
      prompts: promptStore,
      ...(options.settings !== undefined ? { settings: options.settings } : {}),
      reactions: reactionsHub,
      alarms: alarmsHub,
      ...(speechHub !== undefined
        ? {
            voice: {
              speech: speechHub,
              assetsDir: voiceAssetsDir(location.configDir),
              vocabulary: voice?.vocabulary ?? [],
            },
          }
        : {}),
      usersOf: (channel) =>
        bindingsOf(channel).map((runtime) => ({
          name: runtime.name,
          ...(runtime.config.title !== undefined ? { title: runtime.config.title } : {}),
          ...(runtime.config.color !== undefined ? { color: runtime.config.color } : {}),
          role: userRole(runtime.config),
          ...(runtime.config.auth?.password !== undefined
            ? { password: runtime.config.auth.password }
            : {}),
          ...(runtime.config.auth?.passwordHash !== undefined
            ? { passwordHash: runtime.config.auth.passwordHash }
            : {}),
          history: runtime.history,
          ports: makePorts(runtime.name),
          lifecycle: makeLifecycle(runtime.name),
        })),
      identityOf,
      registerPush: (user, channel, push) => {
        userRuntimes.get(user)?.targets.push({ channel, push });
      },
      // Instance label for the panel (FR-90, §12.7): the configured `name`, or the
      // host's hostname() when omitted — resolved here because the default is
      // environment-derived, not a config value.
      instanceName: config.name ?? hostname(),
      makePorts,
      makeLifecycle,
      // Read-only transport observability (FR-48, §12.4): page + live feed,
      // never mutation — the panel watches the whole transport, it cannot
      // write the log.
      transport: {
        page: (opts) => transportLog.page(opts),
        subscribe: (listener) => transportLog.subscribe(listener),
      },
      knownAgents: config.agents.map((agent) => agent.name),
      signal: abort.signal,
      ...(options.makeConnector !== undefined ? { makeConnector: options.makeConnector } : {}),
    });
    runs.push(...channelsHandle.runs);

    // 8c. federation (§18, FR-137…FR-146): link queues + egress dispatchers,
    //     link clients, the listener and the status publisher. The router's
    //     federation ports were built in step 5; this is the runtime around them.
    federationHandle = await wireFederation({
      config,
      root,
      router,
      signal: abort.signal,
      start: autoStart,
      agentStatusOf: (name) => agents.get(name)?.state.status,
      presenceOf: (name) => presence.presence(name),
      isPaused,
    });
    if (federationHandle !== undefined) runs.push(...federationHandle.runs);

    // 9. network surface (§8.1): one port, two planes — /mcp (when on) and the
    //    loopback-only /admin operator-plane (§8.5, §10.10).
    // Queue edits resolve a participant name to its queue runtime: the agent's
    // dispatcher or the operator's egress dispatcher — each the single owner of
    // its pending/cur (§10.8); mutations go through its control lane (§8.5).
    const liveChannels = channelsHandle.channels;
    const resolveQueue = (name: string): QueueRuntime | undefined => {
      const agentRuntime = agents.get(name);
      if (agentRuntime !== undefined) {
        return {
          paths: sessionPaths(root, agentRuntime.session),
          lane: agentRuntime.dispatcher.control,
          doneIds: agentRuntime.dispatcher.doneIds,
        };
      }
      const channel = liveChannels.get(name);
      if (channel?.egress !== undefined) {
        return {
          paths: sessionPaths(root, name),
          lane: channel.egress.control,
          doneIds: channel.egress.doneIds,
        };
      }
      // A user's pseudo-session (§17.5) is edited exactly like an operator's.
      const user = usersHandle?.users.get(name);
      if (user !== undefined) {
        return {
          paths: sessionPaths(root, name),
          lane: user.egress.control,
          doneIds: user.egress.doneIds,
        };
      }
      // A federation link queue (§18.5) is observable/editable like any other —
      // its egress dispatcher owns pending/cur (§10.8 generalized to links).
      const linkEgress = federationHandle?.egresses.get(name);
      if (linkEgress !== undefined) {
        return {
          paths: sessionPaths(fedQueueRoot(root), name),
          lane: linkEgress.control,
          doneIds: linkEgress.doneIds,
        };
      }
      return undefined;
    };

    // Operator command-fanout (§15.8, FR-115): the admin plane is fully trusted
    // (no neighbour gate) — dispatch the slash to every agent in the selector
    // intersection via the SAME control-lane path as a single command; a
    // per-agent failure (busy/down/no command) becomes COMMAND_FAILED without
    // sinking the fan-out (§10.18). Error text scrubbed like every other (§8.7).
    const adminCommandFanout = (slash: string, selectors: readonly string[]) =>
      commandFanout(slash, selectors, {
        resolveBroadcast,
        isAgent: (name) => agents.has(name),
        dispatchOne: async (agent, command) => {
          try {
            return { to: agent, ok: true, output: await lifecycleAdmin.command(agent, command) };
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return { to: agent, ok: false, code: "COMMAND_FAILED", output: redactText(reason) };
          }
        },
      });
    adminHandler = createAdminHandler({
      redactText,
      lifecycle: lifecycleAdmin,
      commandFanout: adminCommandFanout,
      channels: createChannelsAdmin(channelsHandle.channels),
      signals: createSignalsAdmin({ router, isNode: isKnownIdentity }),
      // Blob intake for signal attachments (FR-46) — the shared <root>/blobs/ store.
      blobs: createBlobsAdmin({ blobs }),
      queues: createQueuesAdmin({ resolve: resolveQueue, stamp: () => router.stamp() }),
      // §21.7: read-and-revoke over what agents armed for themselves. The plane
      // is read lazily — it is built in step 11b, admin requests arrive later.
      schedules: createSchedulesAdmin({ plane: () => schedulePlane }),
      routines: routinesAdmin,
    });
    // Captured into a const: mcpCore is forward-declared (`let`, see FR-156's
    // liveness probe), so the closure below cannot narrow it on its own.
    const mcp = mcpCore;
    surface = startSurface({
      port: config.server.port,
      admin: adminHandler,
      ...(mcp !== undefined ? { mcp: (req) => mcp.fetch(req) } : {}),
    });

    // 10. retention sweep (§5.4, FR-34): per-session double cap on done/ +
    //     independent failed/ pruning + blob GC; the per-agent retain override
    //     falls back to server.retain (§7.1); the live dedup window shrinks with
    //     done/ (§10.9). The egress dispatcher already runs per operator, so its
    //     pseudo-session prunes with the server-level policy.
    const targets: RetentionTarget[] = [
      ...[...agents.values()].map((runtime) => ({
        session: runtime.session,
        policy: retentionPolicy(runtime.agent.retain ?? config.server.retain),
        forgetDone: (ids: Iterable<string>) => runtime.dispatcher.forgetDone(ids),
      })),
      ...[...channelsHandle.channels.values()].flatMap((channel) =>
        channel.operator !== undefined && channel.egress !== undefined
          ? [
              {
                session: channel.operator,
                policy: retentionPolicy(config.server.retain),
                forgetDone: (ids: Iterable<string>) => channel.egress?.forgetDone(ids),
              },
            ]
          : [],
      ),
      // Every user's pseudo-session prunes on the same server-level policy (§17.5).
      ...[...(usersHandle?.users.values() ?? [])].map((user) => ({
        session: user.name,
        policy: retentionPolicy(config.server.retain),
        forgetDone: (ids: Iterable<string>) => user.egress.forgetDone(ids),
      })),
      // Link queues (§18.5) prune like every maildir — under their own root; the
      // dedup window that guards cross-server redelivery shrinks with done/ (§10.9).
      ...[...(federationHandle?.egresses ?? new Map<string, EgressDispatcher>())].map(
        ([link, egress]) => ({
          session: link,
          root: fedQueueRoot(root),
          policy: retentionPolicy(config.server.retain),
          forgetDone: (ids: Iterable<string>) => egress.forgetDone(ids),
        }),
      ),
    ];
    // Webchat history (§12.3) joins the sweep: its own double cap prunes BEFORE
    // blob GC, and its live records keep their blobs referenced past the queue
    // window (FR-39).
    // Every panel log joins the sweep: the legacy operator's one, and — in users
    // mode — each user's own (§17.7). The user histories come from their runtimes,
    // which own them (the connector only reads them).
    const histories = [
      ...[...channelsHandle.channels.values()].flatMap((channel) =>
        channel.connector instanceof WebchatConnector && channel.connector.history !== undefined
          ? [channel.connector.history]
          : [],
      ),
      ...[...(usersHandle?.users.values() ?? [])].map((user) => user.history),
    ];
    const sweepMs = options.retentionSweepMs ?? cadence.retentionSweepMs;
    // Exchange orphan sweeps (§13.3): inbox dirs left by a crash between turn end
    // and cleanup; the in-flight cur/ message (and anything fresh) is kept.
    // Late-reply harvest (FR-74): a reply.md written AFTER the agent deleted
    // message.json (broken contract order — the turn closed empty) is collected
    // by the sweep and routed with the SAME deterministic id `<id>:reply`, so a
    // normally-collected duplicate collapses in the dedup window (§10.9).
    const exchangeSweeps = [...agents.values()].flatMap((runtime) => {
      const exchange = exchanges.get(runtime.name);
      if (exchange === undefined) return [];
      return [
        async (): Promise<void> => {
          const active = await inFlightId(root, runtime.session);
          await exchange.sweepOrphans(new Set(active !== null ? [active] : []), (late) =>
            routeExchangeReply(late, {
              agent: runtime.name,
              exchange,
              blobs,
              route: (reply) => router.route(reply),
            }),
          );
        },
      ];
    });
    // The transport log (FR-48) sweeps and pins blobs like the histories: its
    // records may reference blobs past the queue window.
    retention = createRetention({
      root,
      targets,
      blobAgeMs: retentionPolicy(config.server.retain).ageMs,
      extraSweeps: [
        ...histories.map((history) => () => history.prune()),
        () => transportLog.prune(),
        // Reaction sidecars compact WITH the logs they annotate (§19.4): events of
        // pruned messages go, and surviving state collapses to one `add` each — so a
        // long-lived pair cannot accumulate an unbounded event tail. Runs after the
        // history prune above (same sweep, in order), which is what makes the
        // "still in the log" test meaningful.
        ...(reactionsHub === undefined
          ? []
          : [
              async (): Promise<void> => {
                for (const [owner, store] of reactionStores) {
                  const history = panelHistoryOf(owner);
                  if (history === undefined) continue;
                  for (const peer of await store.peers()) {
                    const live = new Set((await history.all(peer)).map((record) => record.id));
                    await store.compact(peer, live);
                  }
                }
                // The agent↔agent sidecars compact against the JOURNAL (§19.13) —
                // the log that carries those records, pruned by the sweep just above.
                for (const [lo, store] of agentPairStores) {
                  for (const hi of await store.peers()) {
                    await store.compact(hi, await transportLog.pairIds(lo, hi));
                  }
                }
              },
            ]),
        // Speech of pruned messages goes with them (§24.6.3) — after the history prune
        // above, before the blob GC that then drops the audio.
        ...histories.map((history) => async (): Promise<void> => {
          for (const peer of await history.peers()) await speechHub?.compact(history, peer);
        }),
        ...exchangeSweeps,
      ],
      extraRefFiles: async () =>
        (
          await Promise.all([
            ...histories.map((history) => history.listFiles()),
            ...histories.map((history) => speechHub?.listFiles(history) ?? []),
            transportLog.listFiles(),
          ])
        ).flat(),
      ...(sweepMs !== undefined ? { intervalMs: sweepMs } : {}),
    });
    if (options.startRetention ?? true) runs.push(retention.run(abort.signal));

    // 10.5. idle auto-teardown (§5.1, FR-92): a SYSTEM-RAISED agent (provisioned
    //   by us — AgentState.origin) with a resolved teardown.idle window is
    //   gracefully retired after that much transport inactivity. The sweep fires
    //   through the session's control lane (§8.5) so it never interrupts a turn;
    //   the lane op re-validates (idle + empty queue + still-stale) before tearing
    //   down, and the resolved teardown strategy does the graceful close (an
    //   idle-only block ⇒ hard kill). Attach-only / hand-started sessions are left
    //   alone (origin "external"). New queued work later lazy-revives the agent
    //   (FR-51) — a bring-up/idle-down cycle, not a permanent shutdown.
    const idleTargets = [...agents.values()].flatMap((runtime) => {
      const strategy = resolveTeardown(runtime.agent, config.types);
      const idleMs = resolveIdleTeardownMs(strategy);
      if (idleMs === undefined) return [];
      const paths = sessionPaths(root, runtime.session);
      const target = { agent: runtime.agent, adapter: runtime.adapter, state: runtime.state };
      const reviver = revivers.get(runtime.name);
      const teardownDeps = (s?: TeardownConfig) => ({
        control: sessionControl,
        ...(s !== undefined ? { strategy: s } : {}),
      });
      return [
        {
          name: runtime.name,
          idleMs,
          status: () => runtime.state.status,
          isSystemRaised: () => runtime.state.origin === "system",
          // A paused agent is not reaped (§16.3, FR-118): the pause is what stopped
          // its transport, so counting that as idleness would make the pause kill it.
          isPaused: () => isPaused(runtime.name),
          teardown: () =>
            runtime.dispatcher.control.submit(async () => {
              // The lane drains between turns (§8.5): status is idle or down here,
              // never busy. Re-validate against fresh state before retiring.
              if (runtime.state.status !== "idle") return; // gone / mid-resolution
              if (idleSweeper?.isStale(runtime.name) !== true) return; // activity since the tick
              // Don't reap an agent with queued work — let the loop drain it (else
              // a fresh message would just lazy-revive it right back, FR-51).
              if ((await countJson(paths.pending)) + (await countJson(paths.cur)) > 0) return;
              await teardown(target, teardownDeps(strategy));
              // A clean retirement (not a crash) — re-arm the auto-revive budget so
              // the next message lazy-revives the agent (FR-51): the bring-up/idle-
              // down cycle, not a one-way shutdown.
              reviver?.reset();
              process.stderr.write(
                `muxeon: "${runtime.name}" idle with no transport activity (${idleMs}ms) — auto-teardown (FR-92)\n`,
              );
            }),
        },
      ];
    });
    if (idleTargets.length > 0) {
      const idleSweepMs = cadence.idleTeardownSweepMs;
      idleSweeper = new IdleTeardownSweeper({
        targets: idleTargets,
        ...(idleSweepMs !== undefined ? { intervalMs: idleSweepMs } : {}),
        ...(options.idleTeardownNow !== undefined ? { now: options.idleTeardownNow } : {}),
      });
      // The lane is drained by the dispatcher loops (autoStart) — only start the
      // sweep where those are live, else its teardown op would never run.
      if ((options.startIdleTeardown ?? true) && autoStart) {
        runs.push(idleSweeper.run(abort.signal));
      }
    }

    // 10.6. liveness probe (§5.1, FR-93): the mirror of idle-teardown — periodically
    //   reconcile every agent's status with its live tmux session so a hand-started
    //   or hand-killed session is reflected WITHOUT a server restart (the per-turn
    //   down-probe FR-16b only catches busy→down). The reconcile runs on the
    //   session's control lane (§8.5): busy is skipped (and re-checked there), so it
    //   never races a turn (§10.1/§10.8). Attach-only — it never provisions (a down
    //   agent with no session stays down; bring-up is FR-50/FR-51/operator).
    livenessSweeper = new LivenessProbeSweeper({
      targets: [...agents.values()].map((runtime) => ({
        name: runtime.name,
        status: () => runtime.state.status,
        reconcile: () =>
          runtime.dispatcher.control.submit(async () => {
            // The lane drains between turns (§8.5): a turn may have started since the
            // tick, so reconcileLiveness re-checks busy (FR-16b) before probing.
            const before = runtime.state.status;
            await reconcileLiveness(
              { agent: runtime.agent, adapter: runtime.adapter, state: runtime.state },
              sessionControl,
            );
            const after = runtime.state.status;
            // An out-of-band transition is the one thing in the park nobody announces:
            // a session killed by a script, a crash or a hand, and the agent simply
            // BECOMES `down`. "Half the park is down" then reads as a mystery — it cost
            // a wrong diagnosis on 2026-08-18, where the silence was read as an idle
            // auto-teardown (FR-92, which does log) that had never fired. The probe
            // found the change, so the probe says it (T285).
            if (after !== before) {
              process.stderr.write(
                after === "down"
                  ? `muxeon: "${runtime.name}" went down out-of-band — tmux session "${runtime.agent.tmux}" is gone (FR-93)\n`
                  : `muxeon: "${runtime.name}" came up out-of-band — attached to tmux session "${runtime.agent.tmux}" (FR-93)\n`,
              );
              // Started by a hand, found by the sweep: the session is as old as
              // tmux says, not as old as this tick (§5.5, FR-194) — the probe
              // cadence is minutes, and a start noticed late is still a start.
              if (after !== "down")
                runtime.state.markStarted(await startedAtProbe(runtime.agent.tmux));
            }
          }),
      })),
      ...(cadence.livenessProbeMs !== undefined ? { intervalMs: cadence.livenessProbeMs } : {}),
    });
    // The lane is drained by the dispatcher loops (autoStart) — only start the sweep
    // where those are live, else its reconcile op would never run.
    if ((options.startLivenessProbe ?? true) && autoStart) {
      runs.push(livenessSweeper.run(abort.signal));
    }

    // 10.7. rendezvous coordinator (§8.2, FR-105): rehydrate persisted intents (the
    //   guarantee survives a restart, §5.3/§10.9), then run the safety sweep that
    //   notifies an idle sender's blocked TARGET on the rendezvousSweepMs cadence.
    //   Gated on autoStart: without dispatchers the statuses never change, so the
    //   sweep would be inert anyway (and tests drive sweep() directly).
    if (rendezvous !== undefined) {
      await rendezvous.rehydrate();
      if ((options.startRendezvous ?? true) && autoStart) {
        runs.push(rendezvous.run(abort.signal));
      }
    }

    // 10.8. presence fade-out sweep (§17.5, FR-133): appearing is instant (the
    //   router hook), fading out is this cadence. Only started when there are
    //   users at all — presence is a users-mode concept.
    if (userConfigs.length > 0 && autoStart) {
      runs.push(
        presence.run(
          abort.signal,
          config.server.cadence?.presenceSweepMs ?? DEFAULT_PRESENCE_SWEEP_MS,
        ),
      );
    }

    // 11. routine scheduler (§6, §8.2 start order): discover central routines, prime
    //     skip-missed, then tick/re-scan. from = the owning agent; delivery goes through
    //     the same router (edge check §10.2). Off-loop sends accumulate in the recipient's
    //     queue and drain when it is up (§5.1).
    if (options.startRoutines ?? true) {
      // cwd-side discovery (FR-21b, §6.2): agents with a declared cwd also load
      // <cwd>/.muxeon/routines/*.md; central overrides by id.
      const agentCwds = new Map<string, string>(
        config.agents.flatMap((agent) =>
          agent.cwd !== undefined ? [[agent.name, agent.cwd] as const] : [],
        ),
      );
      scheduler = startScheduler({
        router,
        state: routineState,
        unfinished: routineUnfinished,
        log: (text) => void process.stderr.write(`muxeon: warning: ${redactText(text)}\n`),
        routinesDir: location.routinesDir,
        knownAgents: config.agents.map((agent) => agent.name),
        ...(agentCwds.size > 0 ? { agentCwds } : {}),
        ...(cadence.routineTickMs !== undefined ? { tickIntervalMs: cadence.routineTickMs } : {}),
        ...(cadence.routineRescanMs !== undefined
          ? { rescanIntervalMs: cadence.routineRescanMs }
          : {}),
      });
    }

    // 11b. deferred self-chains (§21). The plane accepts plans; the tick fires
    //      them through paths that already exist — the router for a note, the
    //      command port for a slash, the session port for a lifecycle action.
    //      Authority is NOT the scheduler's: every item is checked against the
    //      self grants at the moment it fires (§10.33, schedules.ts).
    const schedulesEnabled = config.schedules?.enabled !== false;
    schedulePlane = new SchedulePlane({
      store: createFsScheduleStore(location.stateDir),
      get limits() {
        return limitsFromConfig(config.schedules);
      },
      enabled: schedulesEnabled,
      isKnownAgent: (name) => config.agents.some((agent) => agent.name === name),
    });
    if (schedulesEnabled && (options.startRoutines ?? true)) {
      scheduleTick = startSchedules({
        store: createFsScheduleStore(location.stateDir),
        get limits() {
          return limitsFromConfig(config.schedules);
        },
        log: (line) => process.stderr.write(`muxeon: ${line}\n`),
        // An internal slash (§16.5, FR-198) is executed by Muxeon and types
        // nothing, so it needs neither the control lane nor an idle session —
        // which is what lets a chain close its own `unpause` while the agent is
        // still busy instead of expiring against the idle wait (FR-191).
        isLaneless: (item) => item.kind === "command" && isInternalCommand(item.command ?? ""),
        executors: scheduleExecutors({
          commandGrants,
          sessionGrants,
          isKnownAgent: (name) => config.agents.some((agent) => agent.name === name),
          statusOf: async (name) => peerStatus(name) ?? "down",
          // The `after: "quiet"` evidence (§21.10, FR-200): the agent's own pane,
          // its token gauge where accounting is on, and a status that is not busy.
          quietMs: async (name) => {
            const runtime = agents.get(name);
            return runtime === undefined ? undefined : quiescence.quietMs(name, runtime.session);
          },
          // A note from the agent to ITSELF (§10.2 lets self-delivery through
          // without an edge) and a NOTICE (§21.3): a reminder one wrote oneself
          // must not print a reply contract back at its author.
          deliver: async ({ agent, text, id }) => {
            await router.route(
              buildSignal({
                from: agent,
                to: agent,
                payload: text,
                origin: "schedule",
                expectsReply: false,
                id,
              }),
            );
          },
          runCommand: async ({ agent, slash }) => {
            if (commandPort === undefined)
              throw new Error("COMMAND_FAILED: command port not wired");
            return commandPort.run(agent, slash);
          },
          control: async ({ agent, action }) => {
            if (sessionPort === undefined)
              throw new Error("CONTROL_FAILED: session port not wired");
            await sessionPort.run(agent, action);
          },
        }),
      });
    }
  } catch (error) {
    abort.abort(); // stop the dispatcher/egress loops started above
    await speechHub?.stop();
    if (channelsHandle !== undefined) await channelsHandle.stop();
    if (federationHandle !== undefined) await federationHandle.stop();
    if (scheduler !== undefined) await scheduler.stop();
    if (scheduleTick !== undefined) await scheduleTick.stop();
    if (surface !== undefined) await surface.stop();
    await Promise.allSettled(runs);
    throw error;
  }

  const channels = channelsHandle;
  const liveSurface = surface;
  const adminFetch = adminHandler;
  if (adminFetch === undefined || retention === undefined) {
    throw new Error("unreachable: admin/retention not built");
  }
  const liveRetention = retention;
  // The agent-plane view keeps the T21 handle shape; stopping it stops the shared
  // surface (idempotent — bootstrap.stop calls it too).
  const agentPlane: AgentPlaneHandle | undefined =
    liveSurface.mcpUrl !== undefined
      ? { port: liveSurface.port, url: liveSurface.mcpUrl, stop: () => liveSurface.stop() }
      : undefined;

  return {
    get config() {
      return config;
    },
    get layers() {
      return loaded.layers;
    },
    router,
    agents,
    channels: channels.channels,
    users: usersHandle?.users ?? new Map(),
    presence,
    get warnings() {
      return loaded.warnings;
    },
    ...(agentPlane !== undefined ? { agentPlane } : {}),
    adminUrl: liveSurface.adminUrl,
    adminFetch,
    retention: liveRetention,
    ...(idleSweeper !== undefined ? { idleTeardown: idleSweeper } : {}),
    ...(livenessSweeper !== undefined ? { liveness: livenessSweeper } : {}),
    ...(rendezvous !== undefined ? { rendezvous } : {}),
    ...(federationHandle !== undefined ? { federation: federationHandle } : {}),
    status: (name) => agents.get(name)?.state.status,
    hold: (on) => {
      held = on;
    },
    busy: () =>
      [...agents.values()]
        .filter((agent) => agent.state.status === "busy")
        .map((agent) => agent.name),
    queueRoot: root,
    reconfigure: (source) => {
      const next = load(source);
      const nextBroadcast = broadcastResolver(next.config);
      // Nothing below fails or waits: nobody sees half of the change (§10.38).
      loaded = next;
      config = next.config;
      agentByName = new Map(config.agents.map((agent) => [agent.name, agent]));
      userByName = new Map((config.users ?? []).map((user) => [user.name, user]));
      broadcast = nextBroadcast;
      topology.replace(config.topology);
      commandGrants.replace(config.commandGrants);
      sessionGrants.replace(config.sessionGrants);
      for (const { connector } of channels.channels.values()) {
        if (connector instanceof WebchatConnector) connector.settingsChanged();
      }
    },
    stop: async () => {
      abort.abort();
      await speechHub?.stop(); // a running synthesis is a child process (§24.6.1)
      if (tokenSampler !== undefined) await tokenSampler.stop(); // final token flush (§12.8)
      if (reactionUsage !== undefined) await reactionUsage.flush(); // Recent order (§19.8)
      await channels.stop();
      if (federationHandle !== undefined) await federationHandle.stop();
      if (scheduler !== undefined) await scheduler.stop();
      if (scheduleTick !== undefined) await scheduleTick.stop(); // §21 tick
      await liveSurface.stop();
      await Promise.allSettled(runs);
    },
  };
}

/**
 * The agent-plane view of the reaction hub (§19.7, FR-167). A named adapter rather
 * than an inline literal for a plain reason: the tools see a NARROWER surface than
 * the panel — the palette without the picker's Recent order (a human affordance,
 * §19.8) and counts without the actor list (who reacted is the marked pair's
 * business, and the caller already knows its own placement succeeded).
 */
function agentReactionPlane(hub: ReactionsHub): ReactionPlane {
  return {
    catalog: () => {
      const { categories, items } = hub.catalog();
      return {
        categories,
        items: items.map((item) => ({
          key: item.key,
          emoji: item.emoji,
          ...(item.label !== undefined ? { label: item.label } : {}),
          ...(item.category !== undefined ? { category: item.category } : {}),
        })),
      };
    },
    react: async (input) => {
      const outcome = await hub.react(input);
      return outcome.ok
        ? {
            ok: true,
            reactions: outcome.reactions.map((view) => ({ key: view.key, count: view.count })),
          }
        : { ok: false, code: outcome.code, message: outcome.message };
    },
  };
}
