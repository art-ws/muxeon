// The on-screen keyboard (§25.7, FR-237). Android shrinks the page for it (the viewport
// meta asks so); iOS lays the keyboard OVER the page and slides the page up instead, and
// the composer ends up under it. Here the visible part is measured and handed to CSS:
//   --vvh  height of what is visible — set only while something covers the page,
//   --vvt  how far iOS has slid the page,
//   --kb   how much is covered at the bottom (the sheets stand on it).

export interface Covered {
  readonly height: number;
  readonly top: number;
  readonly bottom: number;
}

/** A pinch zoom shrinks the visible part as well — that is not a keyboard. */
export function coveredBy(
  page: number,
  seen: { readonly height: number; readonly offsetTop: number; readonly scale: number },
): Covered | undefined {
  if (seen.scale > 1.01 || page - seen.height < 80) return undefined;
  const top = Math.max(0, Math.round(seen.offsetTop));
  const height = Math.round(seen.height);
  return { height, top, bottom: Math.max(0, Math.round(page) - height - top) };
}

export function watchViewport(): () => void {
  const seen = window.visualViewport;
  if (seen === null || seen === undefined) return () => undefined;
  const root = document.documentElement;
  const apply = (): void => {
    const covered = coveredBy(window.innerHeight, seen);
    root.toggleAttribute("data-keyboard", covered !== undefined);
    for (const [name, value] of [
      ["--vvh", covered?.height],
      ["--vvt", covered?.top],
      ["--kb", covered?.bottom],
    ] as const) {
      if (value === undefined) root.style.removeProperty(name);
      else root.style.setProperty(name, `${value}px`);
    }
  };
  apply();
  seen.addEventListener("resize", apply);
  seen.addEventListener("scroll", apply);
  return () => {
    seen.removeEventListener("resize", apply);
    seen.removeEventListener("scroll", apply);
  };
}
