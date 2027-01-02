// "Back" on a phone (§25.6, FR-236) against a small model of a browser's history: the
// gesture, the ‹ button and the browser's own button must agree, whatever was open.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openHash, pushSheet, replaceHash, toList, watchHistory } from "../src/nav";

interface Entry {
  hash: string;
  state: unknown;
}

let entries: Entry[];
let at: number;
let phone: boolean;
let listeners: Map<string, () => void>;
let stop: () => void;
const saved: Record<string, unknown> = {};
const globals = globalThis as unknown as Record<string, unknown>;

const fire = (): void => listeners.get("popstate")?.();
const entry = (): Entry => entries[at] as Entry;
const walk = (by: number): void => {
  if (entries[at + by] === undefined) throw new Error("left the panel");
  at += by;
  fire();
};
/** What the person sees: where they are and what lies below. */
const trail = (): string[] => entries.slice(0, at + 1).map((e) => e.hash);

function start(hash: string): void {
  entries = [{ hash, state: null }];
  at = 0;
  stop = watchHistory();
}

beforeEach(() => {
  phone = true;
  listeners = new Map();
  for (const name of ["window", "location", "history", "matchMedia"]) saved[name] = globals[name];
  globals.window = {
    addEventListener: (name: string, run: () => void) => listeners.set(name, run),
    removeEventListener: (name: string) => listeners.delete(name),
  };
  globals.matchMedia = () => ({ matches: phone });
  globals.location = {
    get hash() {
      return entry().hash;
    },
    set hash(hash: string) {
      entries = [...entries.slice(0, at + 1), { hash, state: null }];
      at += 1;
      fire();
    },
    replace(hash: string) {
      entries[at] = { hash, state: null };
      fire();
    },
  };
  globals.history = {
    get state() {
      return entry().state;
    },
    replaceState: (state: unknown) => {
      entry().state = state;
    },
    pushState: (state: unknown) => {
      entries = [...entries.slice(0, at + 1), { hash: entry().hash, state }];
      at += 1;
    },
    back: () => walk(-1),
    go: walk,
  };
});

afterEach(() => {
  stop();
  Object.assign(globals, saved);
});

describe("back on a phone (§25.6)", () => {
  test("‹ goes back to the list instead of stacking another one", () => {
    start("#/");
    openHash("#/chat/dev");
    toList();
    expect(trail()).toEqual(["#/"]);
  });

  test("a screen opened from a screen takes its place: one step back is the list", () => {
    start("#/");
    openHash("#/chat/dev");
    replaceHash("#/chat/dev?topic=default"); // the panel's own correction
    openHash("#/chat/dev?topic=t2");
    openHash("#/chat/dev/m/m7?topic=t2");
    expect(trail()).toEqual(["#/", "#/chat/dev/m/m7?topic=t2"]);
    toList();
    expect(trail()).toEqual(["#/"]);
  });

  test("opened by a link there is no list below — ‹ puts it in place", () => {
    start("#/chat/dev");
    toList();
    expect(trail()).toEqual(["#/"]);
  });

  test("back closes an open sheet and stays on the screen", () => {
    start("#/");
    openHash("#/chat/dev");
    let open = true;
    const release = pushSheet(() => {
      open = false;
    });
    walk(-1);
    release(); // the component unmounts after that
    expect(open).toBe(false);
    expect(trail()).toEqual(["#/", "#/chat/dev"]);
  });

  test("a sheet closed by hand leaves no dead step behind", () => {
    start("#/");
    openHash("#/chat/dev");
    pushSheet(() => undefined)();
    expect(trail()).toEqual(["#/", "#/chat/dev"]);
    toList();
    expect(trail()).toEqual(["#/"]);
  });

  test("a link chosen in a sheet: the sheet goes, the screen changes, one step to the list", () => {
    start("#/");
    openHash("#/chat/dev");
    const release = pushSheet(() => undefined);
    openHash("#/chat/dev?topic=t2");
    release();
    expect(trail()).toEqual(["#/", "#/chat/dev?topic=t2"]);
  });

  test("the account sheet on the list: settings open above the list", () => {
    start("#/");
    const release = pushSheet(() => undefined);
    openHash("#/settings");
    release();
    expect(trail()).toEqual(["#/", "#/settings"]);
    toList();
    expect(trail()).toEqual(["#/"]);
  });

  test("a reload in the middle keeps the way back", () => {
    start("#/");
    openHash("#/chat/dev");
    stop();
    stop = watchHistory();
    toList();
    expect(trail()).toEqual(["#/"]);
  });

  test("on a desk the history is what it always was", () => {
    phone = false;
    start("#/");
    openHash("#/chat/dev");
    openHash("#/chat/ops");
    expect(trail()).toEqual(["#/", "#/chat/dev", "#/chat/ops"]);
  });
});
