// The settings registry (§26.5, FR-242): one description per configuration field —
// its shape, default, label and what makes it special. Three readers live off it: the
// layer merge (which lists are keyed), the unknown-field check, and the panel's editor,
// whose form is BUILT from it. That is what makes "every future setting is editable"
// a property of the code rather than a promise: `objectOf<T>` demands an entry for
// every key of the config type, so a field nobody described does not compile.
//
// The registry is plain data (it travels to the browser as JSON): no functions, and
// patterns are strings. It does not replace the validators (schema.ts, validate.ts) —
// a test holds the two in agreement, field by field.

import {
  ALARMS_DEFAULT_MAX_OPTIONS,
  ALARMS_DEFAULT_MAX_OPTION_LENGTH,
  ALARMS_DEFAULT_MAX_TEXT,
  type AgentConfig,
  type AgentTypeConfig,
  type AlarmsConfig,
  CONFIG_PRIORITIES,
  type CadenceConfig,
  type CommandConfig,
  DEFAULT_ACCEPT_RELAY,
  DEFAULT_FEDERATION_BIND,
  DEFAULT_FEDERATION_PUBLISH_STATUS,
  DEFAULT_FEDERATION_STATUS_DEBOUNCE_MS,
  DEFAULT_IMPORT_PUBLISH,
  DEFAULT_IMPORT_TRANSIT,
  DEFAULT_PRESENCE_SWEEP_MS,
  DEFAULT_PRESENCE_TTL,
  DEFAULT_RENDEZVOUS_ENABLED,
  DEFAULT_RENDEZVOUS_MAX_ATTEMPTS,
  DEFAULT_RENDEZVOUS_SWEEP_MS,
  DEFAULT_RENDEZVOUS_WINDOW,
  DEFAULT_SERVER_PORT,
  DEFAULT_WIP_LIMIT,
  type FederationAcceptConfig,
  type FederationConfig,
  type GroupConfig,
  type ImportConfig,
  type MuxeonConfig,
  type ProvisionConfig,
  REACTIONS_DEFAULT_RECENT_LIMIT,
  REPLY_VIA_MODES,
  type RawModeConfig,
  type ReactionCategoryConfig,
  type ReactionItemConfig,
  type ReactionPickerConfig,
  type ReactionsConfig,
  type RendezvousConfig,
  type RetainConfig,
  type RuntimeConfigBlock,
  type SchedulesConfig,
  type ServerConfig,
  type TeardownConfig,
  type TokenTrackingConfig,
  USER_ROLES,
  type UserAuthConfig,
  type UserConfig,
  VOICE_DEFAULT_FORMAT,
  VOICE_DEFAULT_MAX_CHARS,
  VOICE_DEFAULT_TIMEOUT,
  VOICE_FORMATS,
  type VoiceConfig,
  type VoiceTtsConfig,
} from "./schema";

/** What a `ref` field may name; the editor offers the existing ones. */
export type RefTarget = "adapter" | "agent" | "channel" | "group" | "participant" | "category";

export interface ObjectShape {
  readonly kind: "object";
  readonly fields: Readonly<Record<string, Field>>;
  /** Replaced as a whole by the upper layer: its fields exclude one another. */
  readonly atomic?: true;
}

/** An object whose fields depend on its `type` — a channel. */
export interface TaggedShape {
  readonly kind: "tagged";
  readonly tag: string;
  readonly cases: Readonly<Record<string, ObjectShape>>;
}

/** A list of named records: layers meet record by record, not list against list. */
export interface KeyedShape {
  readonly kind: "keyed";
  readonly key: string;
  /** Used when a record has no `key` of its own (a channel without a name). */
  readonly fallback?: string;
  readonly item: ObjectShape | TaggedShape;
}

export type Shape =
  | { readonly kind: "text"; readonly pattern?: string; readonly multiline?: true }
  | { readonly kind: "int"; readonly min: number; readonly max?: number; readonly unit?: string }
  | { readonly kind: "bool" }
  | { readonly kind: "duration" }
  | { readonly kind: "color" }
  | { readonly kind: "choice"; readonly options: readonly string[] }
  | { readonly kind: "ref"; readonly to: RefTarget }
  /** A program with its arguments; `text` also allows one plain string. */
  | { readonly kind: "argv"; readonly text?: true; readonly absolute?: true }
  /** The literal `true` — "on" for a field whose off is absence. */
  | { readonly kind: "yes" }
  | { readonly kind: "either"; readonly of: readonly Shape[] }
  | { readonly kind: "list"; readonly item: Shape }
  | { readonly kind: "map"; readonly keys?: RefTarget; readonly value: Shape }
  /** node → neighbours, undirected (§7.1). */
  | { readonly kind: "graph" }
  | ObjectShape
  | TaggedShape
  | KeyedShape;

export interface FieldMeta {
  readonly label: string;
  readonly help?: string;
  /** Shown in the simple mode too (§26.9); absent ⇒ expert only. */
  readonly simple?: true;
  readonly required?: true;
  readonly default?: string | number | boolean;
  /**
   * `reference`: only an `$env` reference may stand in the config (§10.7).
   * `masked`: a literal is legal, but its value never leaves the server (§26.8).
   */
  readonly secret?: "reference" | "masked";
  /** `exec`: starts a program on this machine. `access`: can lock people out of the panel. */
  readonly danger?: "exec" | "access";
  /** Takes effect with the agent's next session, not with the server's restart (§26.7). */
  readonly session?: true;
  /** Lives in the static file only (§26.2). */
  readonly staticOnly?: true;
  /** A running server takes it over, with everything inside it (§26.7, FR-252). */
  readonly live?: true;
}

export type Field = FieldMeta & { readonly shape: Shape };

/** Every key of `T`, described: a missing one is a compile error (FR-242). */
type FieldsOf<T> = { readonly [K in keyof T]-?: Field };

function objectOf<T>(fields: FieldsOf<T>): ObjectShape {
  return { kind: "object", fields };
}

const text: Shape = { kind: "text" };
const bool: Shape = { kind: "bool" };
const duration: Shape = { kind: "duration" };
const int = (min: number, max?: number, unit?: string): Shape => ({
  kind: "int",
  min,
  ...(max !== undefined ? { max } : {}),
  ...(unit !== undefined ? { unit } : {}),
});
const ms = int(1, undefined, "ms");
const env: Shape = { kind: "map", value: text };
const PORT_MAX = 65535;

const retain = objectOf<RetainConfig>({
  age: { label: "Keep for", help: "Older records are removed", shape: duration, default: "7d" },
  count: { label: "Keep at most", help: "Records per queue", shape: int(0), default: 1000 },
});

const teardown = objectOf<TeardownConfig>({
  slash: { label: "Exit command", help: "Slash command that asks the agent to quit", shape: text },
  keys: {
    label: "Exit keys",
    help: "tmux key names sent after the exit command, such as C-c",
    shape: { kind: "list", item: text },
  },
  graceMs: {
    label: "Wait before closing by force",
    shape: int(0, undefined, "ms"),
    default: 5000,
  },
  idle: {
    label: "Close when idle for",
    help: "Only sessions Muxeon started itself; new work starts the agent again",
    shape: { kind: "either", of: [bool, duration] },
    default: false,
  },
});

const commands: Shape = {
  kind: "keyed",
  key: "slash",
  item: objectOf<CommandConfig>({
    slash: { label: "Command", help: "Name without the slash", shape: text, required: true },
    keys: {
      label: "Keys",
      help: "Keystrokes and pauses around the capture, such as: capture Escape",
      shape: text,
    },
  }),
};

const raw = objectOf<RawModeConfig>({
  keys: { label: "Keys", help: "Keystrokes around the screen capture", shape: text },
});

const provision = objectOf<ProvisionConfig>({
  command: {
    label: "Start command",
    help: "Program and its arguments; it runs under the account of Muxeon",
    shape: { kind: "argv", text: true },
    required: true,
    simple: true,
    danger: "exec",
    session: true,
  },
  cwd: {
    label: "Start folder",
    help: "If it differs from the working folder",
    shape: text,
    session: true,
  },
  env: {
    label: "Environment variables",
    shape: env,
    secret: "masked",
    danger: "exec",
    session: true,
  },
  auto: {
    label: "Start with the server",
    shape: bool,
    default: false,
    simple: true,
  },
  teardown: { label: "How to close the session", shape: teardown },
});

const exported: Field = {
  label: "Visible to other servers",
  help: "On, or the name other servers see",
  shape: { kind: "either", of: [{ kind: "yes" }, text] },
};
const title: Field = {
  label: "Display name",
  help: "Shown instead of the name",
  shape: text,
  simple: true,
  live: true,
};
const color: Field = { label: "Color", shape: { kind: "color" }, simple: true, live: true };
const group: Field = {
  label: "Group",
  shape: { kind: "ref", to: "group" },
  simple: true,
  live: true,
};
const tags: Field = {
  label: "Tags",
  help: "A message to a tag reaches everyone who carries it",
  shape: { kind: "list", item: text },
  live: true,
};

const agent = objectOf<AgentConfig>({
  name: {
    label: "Name",
    help: "Address of the agent; it cannot be changed later",
    shape: text,
    required: true,
    simple: true,
  },
  title,
  type: {
    label: "Type",
    help: "Which CLI runs in the session",
    shape: { kind: "ref", to: "adapter" },
    required: true,
    simple: true,
    session: true,
  },
  tmux: {
    label: "tmux session",
    help: "Also names the queue of the agent",
    shape: text,
    required: true,
    session: true,
  },
  cwd: { label: "Working folder", shape: text, simple: true, session: true },
  exchangeDir: {
    label: "Exchange folder",
    help: "Default: .muxeon in the working folder",
    shape: text,
  },
  replyVia: {
    label: "How the agent replies",
    shape: { kind: "choice", options: REPLY_VIA_MODES },
    default: "auto",
  },
  provision: { label: "Start", help: "How to start the session", shape: provision, simple: true },
  retain: { label: "Queue history", shape: retain },
  commands: { label: "Slash commands", help: "Added to those of the type", shape: commands },
  raw: { label: "Raw mode", shape: raw },
  color,
  wipLimit: {
    label: "Messages waiting at most",
    help: "0 means no limit; default: the server's limit",
    shape: int(0),
    live: true,
  },
  group,
  tags,
  exported,
});

const agentType = objectOf<AgentTypeConfig>({
  teardown: { label: "How to close the session", shape: teardown },
  commands: { label: "Slash commands", shape: commands },
  raw: { label: "Raw mode", shape: raw },
  tokens: {
    label: "Token accounting",
    shape: objectOf<TokenTrackingConfig>({
      enabled: { label: "On", shape: bool, default: true },
      sampleEvery: { label: "Measure every", shape: duration, default: "60s" },
      minuteSpan: {
        label: "Per-minute detail for",
        help: "Older samples are kept per hour",
        shape: duration,
        default: "60m",
      },
      maxThreshold: { label: "Full context, tokens", shape: int(1), default: 1_000_000 },
    }),
  },
});

const user = objectOf<UserConfig>({
  name: {
    label: "Login",
    help: "Also the address; it cannot be changed later",
    shape: text,
    required: true,
    simple: true,
  },
  title,
  color,
  group,
  tags,
  role: {
    label: "Role",
    help: "An admin changes these settings and sees all traffic",
    shape: { kind: "choice", options: USER_ROLES },
    default: "user",
    simple: true,
    danger: "access",
  },
  auth: {
    label: "Password",
    simple: true,
    danger: "access",
    shape: {
      ...objectOf<UserAuthConfig>({
        password: { label: "Password", shape: text, secret: "masked" },
        passwordHash: { label: "Password hash", shape: text, secret: "masked" },
      }),
      atomic: true, // exactly one of the two (§17.2): layers must not add them up
    },
  },
  channels: {
    label: "Channels",
    help: "Where this person talks to agents",
    simple: true,
    danger: "access",
    shape: {
      kind: "map",
      keys: "channel",
      value: {
        kind: "either",
        of: [
          { kind: "yes" },
          objectOf<{ alias: string }>({
            alias: { label: "Name in the channel", shape: text, required: true, simple: true },
          }),
        ],
      },
    },
  },
  exported,
});

// The config type keeps a channel open (`[key: string]: unknown`), so its fields are
// spelled out here; a field read by a connector and missing below is reported as unknown.
interface ChannelBase {
  type: string;
  name?: string;
  bindOperator?: string;
}
interface TelegramChannel extends ChannelBase {
  token: string;
  defaultTarget?: string;
}
interface SlackChannel extends TelegramChannel {
  channel: string;
}
interface WebChannel extends ChannelBase {
  port: number;
  deliverUrl?: string;
  secret?: string;
  defaultTarget?: string;
}
interface WebchatChannel extends ChannelBase {
  port: number;
  bind?: string;
  basePath?: string;
  auth: { mode?: string; password?: string; session?: { ttl?: string; renew?: string } };
  upload?: { maxBytes?: number; mime?: readonly string[] };
  history?: { retain?: RetainConfig };
}

const channelBase: FieldsOf<ChannelBase> = {
  type: { label: "Kind", shape: text, required: true, simple: true },
  name: {
    label: "Name",
    help: "People are bound to a channel by it; default: its kind",
    shape: text,
    simple: true,
  },
  bindOperator: {
    label: "Single operator",
    help: "Old mode without user accounts",
    shape: text,
  },
};
const defaultTarget: Field = {
  label: "Default agent",
  help: "Receives messages without an address; single operator only",
  shape: { kind: "ref", to: "agent" },
};
const token: Field = {
  label: "Bot token",
  shape: text,
  required: true,
  simple: true,
  secret: "reference",
};

const channel: TaggedShape = {
  kind: "tagged",
  tag: "type",
  cases: {
    webchat: objectOf<WebchatChannel>({
      ...channelBase,
      port: {
        label: "Port",
        shape: int(1, PORT_MAX),
        required: true,
        simple: true,
        danger: "access",
      },
      bind: {
        label: "Listen on address",
        help: "Keep the default behind a reverse proxy",
        shape: text,
        default: "127.0.0.1",
        danger: "access",
      },
      basePath: {
        label: "Path prefix",
        help: "Such as /team",
        shape: { kind: "text", pattern: "^(?:/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+$" },
        danger: "access",
      },
      auth: {
        label: "Sign-in",
        required: true,
        danger: "access",
        shape: objectOf<WebchatChannel["auth"]>({
          mode: {
            label: "Who signs in",
            help: "users: everyone has an account; empty: one operator with one password",
            shape: { kind: "choice", options: ["users"] },
          },
          password: {
            label: "Password",
            help: "Single operator only",
            shape: text,
            secret: "reference",
          },
          session: {
            label: "Session",
            shape: objectOf<NonNullable<WebchatChannel["auth"]["session"]>>({
              ttl: { label: "Stay signed in for", shape: duration, default: "1d" },
              renew: {
                label: "Extend by",
                help: "While the panel is open; default: the same period",
                shape: duration,
              },
            }),
          },
        }),
      },
      upload: {
        label: "Uploads",
        shape: objectOf<NonNullable<WebchatChannel["upload"]>>({
          maxBytes: {
            label: "Largest file",
            shape: int(1, undefined, "bytes"),
            default: 26_214_400,
          },
          mime: {
            label: "Allowed types",
            help: "Such as image/*; empty: any",
            shape: { kind: "list", item: text },
          },
        }),
      },
      history: {
        label: "Chat history",
        shape: objectOf<NonNullable<WebchatChannel["history"]>>({
          retain: {
            label: "Keep",
            shape: objectOf<RetainConfig>({
              age: { label: "Keep for", shape: duration, default: "90d" },
              count: { label: "Messages per chat", shape: int(0), default: 10_000 },
            }),
          },
        }),
      },
    }),
    telegram: objectOf<TelegramChannel>({ ...channelBase, token, defaultTarget }),
    slack: objectOf<SlackChannel>({
      ...channelBase,
      token,
      channel: { label: "Slack channel id", shape: text, required: true, simple: true },
      defaultTarget,
    }),
    web: objectOf<WebChannel>({
      ...channelBase,
      port: { label: "Port", shape: int(0, PORT_MAX), required: true, simple: true },
      deliverUrl: { label: "Send replies to URL", shape: text },
      secret: { label: "Shared secret", shape: text, secret: "reference" },
      defaultTarget,
    }),
  },
};

const server = objectOf<ServerConfig>({
  port: {
    label: "Internal port",
    help: "Agents and the command line use it, on this machine only",
    shape: int(0, PORT_MAX),
    default: DEFAULT_SERVER_PORT,
  },
  mcp: { label: "Tools for agents (MCP)", shape: bool, default: true },
  queueDir: { label: "Queue folder", help: "Default: queue next to the config", shape: text },
  retain: { label: "Queue history", shape: retain, simple: true },
  cadence: {
    label: "Polling intervals",
    help: "Measured defaults; change them only to debug",
    shape: objectOf<CadenceConfig>({
      outputPollMs: { label: "Agent screen", shape: ms, default: 100 },
      downProbeMs: { label: "Session loss during a turn", shape: ms, default: 1000 },
      routineTickMs: { label: "Routine clock", shape: ms, default: 1000 },
      routineRescanMs: { label: "Routine files", shape: ms, default: 30_000 },
      retentionSweepMs: { label: "Queue cleanup", shape: ms, default: 60_000 },
      outboxPollMs: { label: "Agent outbox", shape: ms, default: 1000 },
      idleTeardownSweepMs: { label: "Idle sessions", shape: ms, default: 60_000 },
      livenessProbeMs: { label: "Session status", shape: ms, default: 2000 },
      rendezvousSweepMs: {
        label: "Return calls",
        shape: ms,
        default: DEFAULT_RENDEZVOUS_SWEEP_MS,
      },
      presenceSweepMs: { label: "People online", shape: ms, default: DEFAULT_PRESENCE_SWEEP_MS },
    }),
  },
  presenceTtl: {
    label: "A person is online for",
    help: "After their last message",
    shape: duration,
    default: DEFAULT_PRESENCE_TTL,
  },
  wipLimit: {
    label: "Messages waiting at most",
    help: "Per agent; 0 means no limit",
    shape: int(0),
    default: DEFAULT_WIP_LIMIT,
    live: true,
  },
  rendezvous: {
    label: "Return calls",
    help: "After a refusal over the limit, offer the sender again once free",
    shape: objectOf<RendezvousConfig>({
      enabled: { label: "On", shape: bool, default: DEFAULT_RENDEZVOUS_ENABLED },
      window: {
        label: "Wait for the message",
        shape: duration,
        default: DEFAULT_RENDEZVOUS_WINDOW,
      },
      maxAttempts: { label: "Attempts", shape: int(1), default: DEFAULT_RENDEZVOUS_MAX_ATTEMPTS },
    }),
  },
});

const reactions = objectOf<ReactionsConfig>({
  categories: {
    label: "Sections",
    shape: {
      kind: "keyed",
      key: "name",
      item: objectOf<ReactionCategoryConfig>({
        name: { label: "Name", shape: text, required: true },
        title,
      }),
    },
  },
  items: {
    label: "Reactions",
    required: true,
    simple: true,
    shape: {
      kind: "keyed",
      key: "key",
      item: objectOf<ReactionItemConfig>({
        key: { label: "Key", shape: text, required: true, simple: true },
        emoji: { label: "Emoji", help: "One character", shape: text, required: true, simple: true },
        label: { label: "Label", shape: text, simple: true },
        category: { label: "Section", shape: { kind: "ref", to: "category" } },
        agentMessage: {
          label: "What the agent is told",
          shape: { kind: "text", multiline: true },
          simple: true,
        },
        expectsReply: {
          label: "Ask the agent to answer",
          shape: bool,
          default: false,
          simple: true,
        },
      }),
    },
  },
  picker: {
    label: "Picker",
    shape: objectOf<ReactionPickerConfig>({
      recentLimit: {
        label: "Recent reactions",
        help: "0 hides the section",
        shape: int(0),
        default: REACTIONS_DEFAULT_RECENT_LIMIT,
      },
    }),
  },
});

const schedules = objectOf<SchedulesConfig>({
  enabled: { label: "On", shape: bool, default: true },
  maxChainsPerAgent: { label: "Plans per agent", shape: int(1), default: 8, live: true },
  maxItems: { label: "Steps per plan", shape: int(1), default: 16, live: true },
  minDelay: { label: "Shortest delay", shape: duration, default: "5s", live: true },
  maxDelay: { label: "Longest plan", shape: duration, default: "24h", live: true },
  maxText: { label: "Text size", shape: int(1, undefined, "bytes"), default: 32_768, live: true },
  idleWait: { label: "Wait for a free agent", shape: duration, default: "60s", live: true },
  quietWindow: {
    label: "Silence that counts as done",
    shape: duration,
    default: "45s",
    live: true,
  },
  quietTimeout: { label: "Wait for silence at most", shape: duration, default: "30m", live: true },
  catchUpGrace: { label: "Run late steps up to", shape: duration, default: "10m", live: true },
});

const alarms = objectOf<AlarmsConfig>({
  enabled: { label: "On", shape: bool, default: true },
  maxText: {
    label: "Text size",
    shape: int(1, undefined, "bytes"),
    default: ALARMS_DEFAULT_MAX_TEXT,
    live: true,
  },
  maxOptions: {
    label: "Answer options",
    shape: int(1),
    default: ALARMS_DEFAULT_MAX_OPTIONS,
    live: true,
  },
  maxOptionLength: {
    label: "Option length",
    shape: int(1, undefined, "characters"),
    default: ALARMS_DEFAULT_MAX_OPTION_LENGTH,
    live: true,
  },
});

const voice = objectOf<VoiceConfig>({
  tts: {
    label: "Reading aloud",
    required: true,
    simple: true,
    shape: objectOf<VoiceTtsConfig>({
      command: {
        label: "Speech command",
        help: "Full path of the program and its arguments",
        shape: { kind: "argv", absolute: true },
        required: true,
        simple: true,
        danger: "exec",
      },
      format: {
        label: "Audio format",
        shape: { kind: "choice", options: VOICE_FORMATS },
        default: VOICE_DEFAULT_FORMAT,
      },
      voices: {
        label: "Voices",
        help: "Language tag and the voice of the program",
        shape: { kind: "map", value: text },
      },
      env: { label: "Environment variables", shape: env, secret: "masked", danger: "exec" },
      timeout: { label: "Wait at most", shape: duration, default: VOICE_DEFAULT_TIMEOUT },
      maxChars: {
        label: "Read at most",
        shape: int(1, undefined, "characters"),
        default: VOICE_DEFAULT_MAX_CHARS,
      },
    }),
  },
  vocabulary: {
    label: "Words to recognize",
    help: "Names and terms speech recognition should expect",
    shape: { kind: "list", item: text },
    simple: true,
  },
});

const linkToken: Field = { label: "Token", shape: text, required: true, secret: "reference" };

/** An agent-to-agent grant: from → to → what is allowed ("*" stands for any). */
const grants: Shape = {
  kind: "map",
  keys: "agent",
  value: { kind: "map", keys: "agent", value: { kind: "list", item: text } },
};

/** The whole configuration (§7.1), described. */
export const CONFIG_REGISTRY: ObjectShape = objectOf<MuxeonConfig>({
  name: {
    label: "Instance name",
    help: "Shown in the panel; default: the host name",
    shape: text,
    simple: true,
  },
  agents: {
    label: "Agents",
    simple: true,
    shape: { kind: "keyed", key: "name", item: agent },
  },
  users: {
    label: "People",
    simple: true,
    shape: { kind: "keyed", key: "name", item: user },
  },
  topology: {
    label: "Connections",
    help: "Who may write to whom",
    simple: true,
    live: true,
    shape: { kind: "graph" },
  },
  channels: {
    label: "Channels",
    simple: true,
    shape: { kind: "keyed", key: "name", fallback: "type", item: channel },
  },
  groups: {
    label: "Groups",
    simple: true,
    live: true,
    shape: {
      kind: "keyed",
      key: "name",
      item: objectOf<GroupConfig>({
        name: { label: "Name", shape: text, required: true, simple: true },
        parent: { label: "Parent group", shape: { kind: "ref", to: "group" }, simple: true },
      }),
    },
  },
  types: {
    label: "Agent types",
    help: "Defaults for all agents of a type",
    shape: { kind: "map", keys: "adapter", value: agentType },
  },
  commandGrants: {
    label: "Commands between agents",
    help: "Who may run which slash commands of whom",
    shape: grants,
    live: true,
  },
  sessionGrants: {
    label: "Sessions between agents",
    help: "Who may start, stop or restart whom",
    shape: grants,
    live: true,
  },
  reactions: { label: "Reactions", shape: reactions, simple: true, live: true },
  schedules: {
    label: "Plans of agents",
    help: "What agents schedule for themselves",
    shape: schedules,
  },
  alarms: { label: "Alarms", shape: alarms },
  voice: { label: "Voice mode", shape: voice, simple: true },
  imports: {
    label: "Connected servers",
    help: "Other Muxeon servers this one connects to",
    shape: {
      kind: "keyed",
      key: "name",
      item: objectOf<ImportConfig>({
        name: { label: "Name", help: "Your name for that server", shape: text, required: true },
        url: {
          label: "Address",
          shape: { kind: "text", pattern: "^https?://" },
          required: true,
        },
        token: linkToken,
        transit: {
          label: "Pass its agents on",
          shape: bool,
          default: DEFAULT_IMPORT_TRANSIT,
        },
        publish: {
          label: "Show our agents to it",
          shape: bool,
          default: DEFAULT_IMPORT_PUBLISH,
        },
      }),
    },
  },
  federation: {
    label: "Access for other servers",
    shape: objectOf<FederationConfig>({
      port: { label: "Port", shape: int(0, PORT_MAX), required: true },
      bind: { label: "Listen on address", shape: text, default: DEFAULT_FEDERATION_BIND },
      publishStatus: {
        label: "Share agent status",
        shape: bool,
        default: DEFAULT_FEDERATION_PUBLISH_STATUS,
      },
      statusDebounceMs: {
        label: "Status updates at most every",
        shape: ms,
        default: DEFAULT_FEDERATION_STATUS_DEBOUNCE_MS,
      },
      accept: {
        label: "Issued tokens",
        required: true,
        shape: {
          kind: "keyed",
          key: "name",
          item: objectOf<FederationAcceptConfig>({
            name: { label: "Name", help: "Your name for that server", shape: text, required: true },
            token: linkToken,
            relay: {
              label: "Pass its agents on",
              shape: bool,
              default: DEFAULT_ACCEPT_RELAY,
            },
          }),
        },
      },
    }),
  },
  server: { label: "Server", shape: server, simple: true },
  runtimeConfig: {
    label: "Settings files",
    help: "Set in the static file or on the command line",
    staticOnly: true,
    shape: objectOf<RuntimeConfigBlock>({
      file: { label: "Runtime file", shape: text, default: "muxeon.runtime.json" },
      priority: {
        label: "Which file wins",
        shape: { kind: "choice", options: CONFIG_PRIORITIES },
        default: "runtime",
      },
    }),
  },
});

/** The record's key inside a keyed list; undefined when it has none (a broken record). */
export function keyOf(shape: KeyedShape, item: unknown): string | undefined {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
  const record = item as Record<string, unknown>;
  const own = record[shape.key];
  const key = own === undefined && shape.fallback !== undefined ? record[shape.fallback] : own;
  return typeof key === "string" && key.length > 0 ? key : undefined;
}

/** The object shape of a record — for a tagged one, by its tag; undefined when unknown. */
export function recordShape(
  shape: ObjectShape | TaggedShape,
  record: Readonly<Record<string, unknown>>,
): ObjectShape | undefined {
  if (shape.kind === "object") return shape;
  const tag = record[shape.tag];
  return typeof tag === "string" ? shape.cases[tag] : undefined;
}
