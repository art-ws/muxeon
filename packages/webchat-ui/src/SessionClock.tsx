// The session clock (§5.5, FR-197). Since §25.4 (FR-234) it is not printed in the chat
// header: "session up for 3d · last sign of life 2h ago" is the tooltip of the dot, the
// name and the status, and two rows of the agent card on a phone. One case stays in
// sight — a `busy` agent that has shown no sign of life for a while is a turn that has
// probably stopped moving, and nobody hovers over a header to find that out.
//
// Polls GET /api/agents/:name/clock on the meter's cadence; no answer (a person, an
// unwired port) means no clock. The maths lives in session-clock.ts.

import { useEffect, useState } from "react";
import { fetchPeerClock } from "./api";
import { type ClockLabel, clockLabel, stalledFor } from "./session-clock";
import type { PeerClock, PeerInfo } from "./types";

/** Same cadence as the token meter: the spans move by the minute, 15s is ample. */
const REFRESH_MS = 15_000;

export interface PeerClockView extends ClockLabel {
  /** Set when a busy agent has been quiet too long (§25.4) — the span to print. */
  readonly stalled?: string;
}

/** The peer's clock, aged to now; `undefined` peer ⇒ nothing to ask about. */
export function usePeerClock(peer: PeerInfo | undefined): PeerClockView | undefined {
  const name = peer?.name;
  const [sample, setSample] = useState<{ clock: PeerClock; at: number } | undefined>(undefined);

  useEffect(() => {
    setSample(undefined); // drop the previous peer's spans so they can't flash
    if (name === undefined) return;
    let alive = true;
    const load = (): void => {
      void fetchPeerClock(name)
        .then((clock) => {
          if (alive) setSample(clock === undefined ? undefined : { clock, at: Date.now() });
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [name]);

  if (sample === undefined) return undefined;
  // A throttled background tab can hold a sample far longer than the cadence —
  // age it forward rather than render a span that is quietly behind the wall clock.
  const elapsed = Date.now() - sample.at;
  const stalled = peer?.status === "busy" ? stalledFor(sample.clock, elapsed) : undefined;
  return {
    ...clockLabel(sample.clock, elapsed),
    ...(stalled !== undefined ? { stalled } : {}),
  };
}
