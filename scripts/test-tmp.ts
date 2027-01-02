// Runs before every `bun test` (bunfig.toml): all temporary files of one run go into one
// folder, and the folder goes with the run. A test that forgets to clean up, or that fails
// halfway, leaves nothing in the system's temp folder.

import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Short on purpose: paths of unix sockets inside must stay under 104 characters.
const folder = mkdtempSync(join(tmpdir(), "mx-"));
process.env.TMPDIR = folder; // what tmpdir() reads from here on

// In a preload this is the end of the whole run, not of one file.
afterAll(() => rmSync(folder, { recursive: true, force: true }));
