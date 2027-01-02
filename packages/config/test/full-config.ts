// One of everything, for the tests of the registry and of the forms built from it.

type Dict = Record<string, unknown>;

/** A configuration that uses every section, so each field has a place to be tried in. */
export const full = (): Dict => ({
  name: "full",
  runtimeConfig: { file: "r.json", priority: "runtime" },
  server: { port: 8080, retain: {}, cadence: {}, rendezvous: {} },
  agents: [
    {
      name: "a",
      type: "claude",
      tmux: "a",
      group: "g",
      raw: {},
      retain: {},
      commands: [{ slash: "x" }],
      provision: { command: "claude", teardown: { slash: "exit" } },
    },
    { name: "b", type: "claude", tmux: "b", provision: { command: ["claude"] } },
  ],
  groups: [{ name: "g", parent: "top" }, { name: "top" }],
  users: [
    { name: "u", auth: { password: "p" }, channels: { webchat: true, telegram: { alias: "u" } } },
  ],
  topology: { a: ["b", "op", "u"] },
  channels: [
    {
      type: "webchat",
      port: 8091,
      auth: { mode: "users", session: {} },
      upload: {},
      history: { retain: {} },
    },
    { type: "telegram", token: { $env: "T" } },
    { type: "slack", token: { $env: "T" }, channel: "C" },
    { type: "web", port: 8092, bindOperator: "op", secret: { $env: "T" } },
  ],
  types: {
    claude: { teardown: { slash: "exit" }, commands: [{ slash: "y" }], raw: {}, tokens: {} },
  },
  reactions: {
    categories: [{ name: "c" }],
    items: [{ key: "ok", emoji: "👍", category: "c" }],
    picker: {},
  },
  schedules: {},
  alarms: {},
  voice: { tts: { command: ["/bin/say"] } },
  commandGrants: { a: { b: ["y"] } },
  sessionGrants: { a: { b: ["stop"] } },
  imports: [{ name: "hq", url: "https://hq", token: { $env: "T" } }],
  federation: { port: 8093, accept: [{ name: "br", token: { $env: "T" } }] },
});
