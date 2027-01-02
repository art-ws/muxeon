// Menus and cards that rise from the bottom edge of a phone (§25.6, FR-236). A menu that
// hangs off its button on a desk becomes one by CSS alone; what CSS cannot do is close it
// on "back" — that is `useDismiss`, shared by all of them together with Esc.

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { PHONE, matches } from "./media";
import { pushSheet } from "./nav";

/** While `open`: Esc closes — and, on a phone, so does "back". */
export function useDismiss(open: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") latest.current();
    };
    window.addEventListener("keydown", onKey);
    const release = matches(PHONE) ? pushSheet(() => latest.current()) : undefined;
    return () => {
      window.removeEventListener("keydown", onKey);
      release?.();
    };
  }, [open]);
}

/** A sheet of its own — content that has no button to hang off on a desk. */
export function Sheet(props: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  useDismiss(true, props.onClose);
  return createPortal(
    <div className="sheet-layer">
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: a click-away backdrop; Escape closes from the keyboard */}
      <span className="menu-backdrop" onClick={props.onClose} />
      <dialog open className="sheet" aria-label={props.label}>
        {props.children}
      </dialog>
    </div>,
    document.body,
  );
}
