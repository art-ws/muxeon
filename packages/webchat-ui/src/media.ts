// Which panel is this (§25.6, §25.7)? The WIDTH alone decides the layout — a narrow
// window on a desk is the phone layout too. The pointer only decides what a finger
// needs: bigger targets, actions on a tap instead of a hover, Enter as a new line.

import { useCallback, useSyncExternalStore } from "react";

/** The phone layout: one screen, one thing. Mirrors the media queries in styles.css. */
export const PHONE = "(max-width: 720px)";
/** No hover to count on: a phone layout, or a finger on a bigger screen. */
export const TOUCH = "(max-width: 720px), (pointer: coarse)";
/** A finger — and with it an on-screen keyboard. */
export const FINGER = "(pointer: coarse)";

export const matches = (query: string): boolean =>
  typeof matchMedia === "function" && matchMedia(query).matches;

export function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (changed: () => void): (() => void) => {
      if (typeof matchMedia !== "function") return () => undefined;
      const list = matchMedia(query);
      list.addEventListener("change", changed);
      return () => list.removeEventListener("change", changed);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => matches(query),
    () => false,
  );
}
