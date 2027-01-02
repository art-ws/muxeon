// @muxeon/server — composition root + network surface. Boot order: config →
// attach → dispatchers → channel connectors → routines; MCP agent-plane /
// operator-plane. ONE binary (§7.4): `muxeon [config]` launches the server;
// `muxeon <subcommand> …` runs the operator CLI against the HTTP-admin (§8.5).
// — T18, T21–T23, T30–T33.

import { layersSummary, parseLaunchArgs } from "@muxeon/config";
import { CLI_COMMANDS, runCli } from "./cli/cli";
import { exposedToGit } from "./settings/files";
import { ServerHost } from "./settings/host";
import { createShutdownHandler } from "./shutdown";

export * from "./bootstrap";
export * from "./wire-channels";
export * from "./cli/cli";
export * from "./redact";
export * from "./settings/host";
export * from "./shutdown";

async function launch(argv: readonly string[]): Promise<void> {
  // Last-resort safety net (R2, §10): Muxeon is a transport for many agents — a stray
  // async fault touching ONE agent (e.g. a background dispatcher loop capturing a
  // vanished tmux session) must never terminate the whole coordinator and drop every
  // agent's transport with it. Under Bun an unhandled rejection is fatal by default;
  // log and survive instead (T145 — killing a busy agent crashed the stand). The
  // targeted fixes (driver capture guard, processOne race catch) prevent the known
  // path; this catches the unknown ones. Boot failures still exit 1 via the try/catch
  // below — those handlers are for the RUNNING server only.
  process.on("unhandledRejection", (reason) => {
    const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
    process.stderr.write(`muxeon: warning: unhandled rejection (survived): ${detail}\n`);
  });
  process.on("uncaughtException", (error) => {
    process.stderr.write(
      `muxeon: warning: uncaught exception (survived): ${error.stack ?? error.message}\n`,
    );
  });
  try {
    const host = await ServerHost.start({
      ...parseLaunchArgs(argv),
      onDead: () => process.exit(1),
      onCode: (code, url) =>
        process.stdout.write(`muxeon: open ${url} and enter the code  ${code}\n`),
    });
    const onSignal = createShutdownHandler({
      stop: () => host.stop(),
      exit: (code) => process.exit(code),
      warn: (message) => process.stderr.write(`muxeon: warning: ${message}\n`),
    });
    process.on("SIGINT", () => onSignal("SIGINT"));
    process.on("SIGTERM", () => onSignal("SIGTERM"));
    await host.configured; // the first run (§26.10) takes as long as a person needs
    const { server } = host;
    const summary = layersSummary(server.layers);
    if (summary !== undefined) process.stdout.write(`muxeon: ${summary}\n`);
    for (const warning of server.warnings) process.stderr.write(`muxeon: warning: ${warning}\n`);
    if (exposedToGit(host.location.stateDir)) {
      process.stderr.write(
        "muxeon: warning: state/secrets.json is not ignored by git — add it to .gitignore\n",
      );
    }
    process.stdout.write(`muxeon: booted; ${server.agents.size} agent(s)\n`);
    for (const agent of server.agents.values()) {
      process.stdout.write(`  - ${agent.name} (${agent.session}): ${agent.state.status}\n`);
    }
    if (server.agentPlane !== undefined) {
      process.stdout.write(`muxeon: agent-plane (MCP) on ${server.agentPlane.url}\n`);
    }
    process.stdout.write(`muxeon: operator-plane on ${server.adminUrl} (loopback)\n`);
    for (const channel of server.channels.values()) {
      // Legacy binds one operator; a users-mode channel (§17.2) serves the users
      // bound to it, so the line names the channel instance instead.
      const serves =
        channel.operator !== undefined
          ? `operator "${channel.operator}"`
          : `users of "${channel.name}"`;
      process.stdout.write(`muxeon: channel ${channel.type} → ${serves}\n`);
    }
    if (server.users.size > 0) {
      process.stdout.write(
        `muxeon: ${server.users.size} user(s): ${[...server.users.keys()].join(", ")}\n`,
      );
    }
  } catch (error) {
    process.stderr.write(`muxeon: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const first = argv[0];
  if (first !== undefined && CLI_COMMANDS.has(first)) {
    // operator subcommand (§7.4/§8.5) — thin client to the admin plane
    process.exit(
      await runCli(argv, {
        stdout: (line) => process.stdout.write(`${line}\n`),
        stderr: (line) => process.stderr.write(`${line}\n`),
      }),
    );
  } else {
    await launch(argv);
  }
}
