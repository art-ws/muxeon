// The server that can be started again with other settings (§26.7, FR-245/FR-246).
// `bootstrap` builds one server from one configuration; the host owns the process-long
// part: it replaces that server when an administrator applies a change, and brings the
// previous one back when the new one does not start or nobody confirms it.
//
// The order is what makes it safe: check → note how to undo → write → stop → start. A
// failure at any step leaves the previous files and the previous server; a crash between
// the steps is undone by the next start (PendingStore).

import { rmSync } from "node:fs";
import { join } from "node:path";
import { createDefaultRegistry } from "@muxeon/adapters";
import {
  type ConfigLocation,
  type EnvSource,
  HIDDEN,
  type LaunchArgs,
  type SettingChange,
  type Tree,
  diffTrees,
  discoverConfig,
  maskSecrets,
  processEnv,
  readLayers,
} from "@muxeon/config";
import type { SettingsGateway } from "@muxeon/webchat";
import { type BootstrapOptions, type MuxeonServer, bootstrap } from "../bootstrap";
import {
  type Draft,
  type Loaded,
  type Snapshot,
  accessMoves,
  changedLogins,
  prepareDraft,
  readSettings,
  snapshotReader,
  staleSessions,
} from "./draft";
import {
  ConfigHistory,
  PendingStore,
  jsonText,
  parseSecrets,
  secretSource,
  writeText,
} from "./files";
import { createSettingsGateway } from "./gateway";

export type ApplyPhase =
  /** Waiting for the agents in `waitingFor` to finish their turns. */
  | "waiting"
  | "restarting"
  /** Started, but somebody has to open the panel and confirm until `confirmBy`. */
  | "confirming"
  | "done"
  /** The new settings did not work; the previous ones are back. */
  | "rolled-back"
  /** Nothing was written. */
  | "cancelled";

export interface ApplyStatus {
  readonly id: number;
  readonly phase: ApplyPhase;
  readonly by: string;
  readonly waitingFor?: readonly string[];
  /** unix ms */
  readonly confirmBy?: number;
  readonly reason?: string;
  /** Agents that need a new session to notice the change. */
  readonly staleSessions: readonly string[];
}

export interface HostOptions extends LaunchArgs {
  readonly startDir?: string;
  readonly env?: EnvSource;
  /** More bootstrap options, for tests. */
  readonly boot?: Omit<
    BootstrapOptions,
    "configFile" | "startDir" | "runtime" | "env" | "settings"
  >;
  readonly log?: (line: string) => void;
  readonly confirmMs?: number;
  readonly stopTimeoutMs?: number;
  readonly pollMs?: number;
  /** The last resort: neither the new nor the previous settings start. */
  readonly onDead?: (error: unknown) => void;
}

interface Job {
  status: ApplyStatus;
  readonly changes: readonly SettingChange[];
  readonly revision: string;
  readonly user: string;
  /** Keeps the version — once the change is there to stay. */
  record?: () => void;
}

const CONFIRM_MS = 60_000;
const STOP_TIMEOUT_MS = 15_000;
/** The answer to "apply" travels over the connection the restart is about to close. */
const ANSWER_GRACE_MS = 150;
const RETRIES = 5;

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class ServerHost {
  readonly location: ConfigLocation;
  readonly history: ConfigHistory;
  readonly #options: HostOptions;
  readonly #pending: PendingStore;
  readonly #gateway: SettingsGateway;
  readonly #env: EnvSource;
  readonly #log: (line: string) => void;
  #server: MuxeonServer | undefined;
  #applied: Snapshot | undefined;
  #job: Job | undefined;
  #jobs = 0;
  #stopping = false;
  /** One restart at a time; `stop` waits for it. */
  #turn: Promise<void> = Promise.resolve();
  #confirmTimer: ReturnType<typeof setTimeout> | undefined;

  private constructor(options: HostOptions) {
    this.#options = options;
    this.#env = options.env ?? processEnv;
    this.#log = options.log ?? ((line) => process.stderr.write(`muxeon: ${line}\n`));
    this.location = discoverConfig({
      ...(options.configFile !== undefined ? { explicitPath: options.configFile } : {}),
      ...(options.startDir !== undefined ? { startDir: options.startDir } : {}),
    });
    this.history = new ConfigHistory(this.location.stateDir);
    this.#pending = new PendingStore(this.location.stateDir);
    this.#gateway = createSettingsGateway(this);
  }

  static async start(options: HostOptions): Promise<ServerHost> {
    const host = new ServerHost(options);
    if (host.#pending.undo()) {
      host.#log("the last settings change was not completed — the previous settings are back");
    }
    const { snapshot } = host.read();
    await host.#boot(snapshot);
    return host;
  }

  get server(): MuxeonServer {
    if (this.#server === undefined) throw new Error("the server is restarting");
    return this.#server;
  }

  get ready(): boolean {
    return this.#server !== undefined;
  }

  /** The gateway the panel talks to; in-process for tests. */
  get gateway(): SettingsGateway {
    return this.#gateway;
  }

  get status(): ApplyStatus | undefined {
    return this.#job?.status;
  }

  /** Both settings files as they are on disk now. */
  read(): Loaded {
    return readSettings(this.location, this.#options.runtime);
  }

  /** Files or secrets on disk are not what the server runs with. */
  isStale(snapshot: Snapshot): boolean {
    return (
      snapshot.revision !== this.#applied?.revision || snapshot.secrets !== this.#applied.secrets
    );
  }

  async draft(
    loaded: Loaded,
    changes: readonly SettingChange[],
    comingSecrets: readonly string[] = [],
  ): Promise<Draft> {
    const { config, layers, queueRoot } = this.server;
    return prepareDraft(loaded, changes, {
      location: this.location,
      env: (name) => this.#env(name) ?? (comingSecrets.includes(name) ? "to be stored" : undefined),
      adapterTypes: this.adapterTypes(),
      running: { config, merged: layers.merged.value },
      queueRoot,
    });
  }

  adapterTypes(): string[] {
    const registry =
      this.#options.boot?.registry ?? createDefaultRegistry({ stateDir: this.location.stateDir });
    return [...registry.types()];
  }

  /** The environment has this name — said, never shown. */
  hasEnv(name: string): boolean {
    return this.#env(name) !== undefined;
  }

  /** True while a change is on its way: a second one has to wait. */
  get applying(): boolean {
    const phase = this.#job?.status.phase;
    return phase === "waiting" || phase === "restarting" || phase === "confirming";
  }

  /**
   * Starts applying a draft that has no problems. `wait` lets the busy agents finish
   * first; without it their turns are interrupted and their messages sent again (§10.9).
   */
  apply(
    changes: readonly SettingChange[],
    draft: Draft,
    revision: string,
    user: string,
    wait: boolean,
  ): ApplyStatus {
    const busy = this.server.busy();
    const job: Job = {
      changes,
      revision,
      user,
      status: {
        id: ++this.#jobs,
        phase: wait && busy.length > 0 ? "waiting" : "restarting",
        by: user,
        ...(wait && busy.length > 0 ? { waitingFor: busy } : {}),
        staleSessions: this.staleSessions(draft),
      },
    };
    this.#job = job;
    this.#turn = this.#run(job).catch((error) => this.#dead(error));
    return job.status;
  }

  /** Agents whose running session keeps the old settings until it starts again. */
  staleSessions(draft: Draft): string[] {
    return staleSessions(draft.diff, draft.merged).filter(
      (name) => (this.server.status(name) ?? "down") !== "down",
    );
  }

  /** Do not wait for the busy agents any longer. */
  hurry(): boolean {
    if (this.#job?.status.phase !== "waiting") return false;
    this.#set(this.#job, { phase: "restarting" });
    return true;
  }

  cancel(): boolean {
    if (this.#job?.status.phase !== "waiting") return false;
    this.#set(this.#job, { phase: "cancelled" });
    return true;
  }

  confirm(): boolean {
    const job = this.#job;
    if (job?.status.phase !== "confirming") return false;
    clearTimeout(this.#confirmTimer);
    this.#finish(job);
    return true;
  }

  /** One agent's session: anew with its new command or folder, or ended with the agent. */
  async controlAgent(
    name: string,
    action: "restart" | "kill",
  ): Promise<{ readonly status: number; readonly body: unknown }> {
    const path = `/admin/agents/${encodeURIComponent(name)}/${action}`;
    const reply = await this.server.adminFetch(
      new Request(`http://127.0.0.1${path}`, { method: "POST" }),
    );
    return { status: reply.status, body: await reply.json() };
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    clearTimeout(this.#confirmTimer);
    this.cancel();
    await this.#turn;
    await this.#server?.stop();
    this.#server = undefined;
  }

  // ---- the change itself --------------------------------------------------------------

  async #run(job: Job): Promise<void> {
    if (job.status.phase === "waiting") await this.#waitForIdle(job);
    else await sleep(ANSWER_GRACE_MS);
    if (job.status.phase === "cancelled" || this.#stopping) {
      this.#server?.hold(false);
      return;
    }
    this.#set(job, { phase: "restarting" });
    const before = this.server;
    let prepared: { loaded: Loaded; draft: Draft };
    try {
      prepared = await this.#prepare(job);
    } catch (error) {
      before.hold(false);
      this.#set(job, { phase: "cancelled", reason: reasonOf(error) });
      return;
    }
    await this.#swap(job, prepared.loaded, prepared.draft, before);
  }

  /** Agents start nothing new; the change waits until the last running turn is over. */
  async #waitForIdle(job: Job): Promise<void> {
    this.server.hold(true);
    while (job.status.phase === "waiting" && !this.#stopping) {
      const busy = this.server.busy();
      if (busy.length === 0) return;
      this.#set(job, { phase: "waiting", waitingFor: busy });
      await sleep(this.#options.pollMs ?? 250);
    }
  }

  /** Reads the files again: while the change waited, somebody may have edited them. */
  async #prepare(job: Job): Promise<{ loaded: Loaded; draft: Draft }> {
    const loaded = this.read();
    if (loaded.snapshot.revision !== job.revision) {
      throw new Error("the settings files changed while the change was waiting");
    }
    const draft = await this.draft(loaded, job.changes);
    const problem = draft.problems[0];
    if (problem !== undefined) throw new Error(`${problem.address}: ${problem.message}`);
    return { loaded, draft };
  }

  async #swap(job: Job, loaded: Loaded, draft: Draft, before: MuxeonServer): Promise<void> {
    const previous = this.#applied as Snapshot;
    const { runtimeFile } = loaded.layers;
    const config = draft.config as NonNullable<Draft["config"]>;
    try {
      this.#pending.write({
        runtimeFile,
        runtime: previous.files.get(runtimeFile),
        secrets: previous.secrets,
      });
      if (job.changes.length > 0) writeText(runtimeFile, jsonText(draft.runtime));
    } catch (error) {
      // The disk is full or read-only: nothing was replaced, the server never stopped.
      this.#pending.clear();
      before.hold(false);
      this.#set(job, { phase: "cancelled", reason: reasonOf(error) });
      return;
    }
    await this.#stopServer(before);
    try {
      for (const name of changedLogins(before.config, config)) {
        rmSync(join(this.location.configDir, "webchat", "sessions", `${name}.json`), {
          force: true,
        });
      }
      await this.#boot(this.read().snapshot);
    } catch (error) {
      await this.#rollBack(job, previous, reasonOf(error));
      return;
    }
    job.record = () => this.#record(job, before, draft);
    if (accessMoves(before.config, config, job.user)) {
      const ms = this.#options.confirmMs ?? CONFIRM_MS;
      this.#set(job, { phase: "confirming", confirmBy: Date.now() + ms });
      this.#confirmTimer = setTimeout(() => {
        this.#turn = this.#unconfirmed(job, previous).catch((error) => this.#dead(error));
      }, ms);
      return;
    }
    this.#finish(job);
  }

  #finish(job: Job): void {
    this.#pending.clear();
    job.record?.();
    this.#set(job, { phase: "done" });
  }

  async #unconfirmed(job: Job, previous: Snapshot): Promise<void> {
    if (job.status.phase !== "confirming" || this.#stopping) return;
    this.#set(job, { phase: "restarting" });
    await this.#stopServer(this.server);
    await this.#rollBack(job, previous, "nobody confirmed the new access to the panel in time");
  }

  /** The previous files and the previous server, whatever lies on the disk by now. */
  async #rollBack(job: Job, previous: Snapshot, reason: string): Promise<void> {
    this.#log(`the new settings were undone: ${reason}`);
    this.#pending.undo();
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.#boot(previous);
        break;
      } catch (error) {
        // A port of the stopped server may be released a moment later.
        if (attempt >= RETRIES) throw error;
        await sleep(1000);
      }
    }
    this.#set(job, { phase: "rolled-back", reason });
  }

  #record(job: Job, before: MuxeonServer, draft: Draft): void {
    try {
      const own = before.layers.runtime;
      if (this.history.list().length === 0) {
        const at = Date.now() - 1;
        this.history.add({ at, changes: [], runtime: own === undefined ? null : hide(own) });
      }
      this.history.add({
        at: Date.now(),
        by: job.user,
        changes: diffTrees(before.layers.merged.value, draft.merged),
        runtime: hide(draft.runtime),
      });
    } catch (error) {
      // The change works and is applied; a version that could not be kept is a remark.
      this.#log(`warning: the settings version was not saved: ${reasonOf(error)}`);
    }
  }

  async #boot(snapshot: Snapshot): Promise<void> {
    const readFile = snapshotReader(snapshot);
    const { priority } = readLayers(this.location, this.#options.runtime, readFile);
    this.#server = await bootstrap({
      ...this.#options.boot,
      configFile: this.location.configFile,
      runtime: this.#options.runtime,
      env: secretSource(parseSecrets(snapshot.secrets), this.#env, priority),
      readFile,
      settings: this.#gateway,
    });
    this.#applied = snapshot;
  }

  /** A stop that hangs must not keep the new server from starting. */
  async #stopServer(server: MuxeonServer): Promise<void> {
    this.#server = undefined;
    const limit = this.#options.stopTimeoutMs ?? STOP_TIMEOUT_MS;
    const stopped = await Promise.race([
      server.stop().then(
        () => true,
        (error) => {
          this.#log(`warning: the stop failed: ${reasonOf(error)}`);
          return true;
        },
      ),
      sleep(limit).then(() => false),
    ]);
    if (!stopped) this.#log(`warning: the server did not stop in ${limit} ms — going on`);
  }

  #set(job: Job, next: Partial<ApplyStatus> & { readonly phase: ApplyPhase }): void {
    const { id, by, staleSessions: stale } = job.status;
    job.status = { id, by, staleSessions: stale, ...next };
  }

  #dead(error: unknown): void {
    this.#log(`neither the new nor the previous settings start: ${reasonOf(error)}`);
    this.#options.onDead?.(error);
  }
}

const hide = (tree: Tree): Tree => maskSecrets(tree, HIDDEN);
