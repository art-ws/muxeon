// "Back" on a phone (§25.6, FR-236): the ‹ button, the system gesture and the browser's
// own button all do the same thing — an open sheet closes, a screen returns to the list.
//
// The routes stay plain hashes (§12.7). What is added is a mark in `history.state`: how
// deep the entry is and where the list lies below it, so ‹ can really GO BACK to the list
// instead of stacking another one on top. On a phone a screen opened from a screen takes
// its place; on a desk the history works as it always did.

import { PHONE, matches } from "./media";
import { HOME, parseRoute, routeHash } from "./route";

export interface Mark {
  readonly depth: number;
  /** Depth of the nearest list entry below; absent ⇒ the panel was opened by a link. */
  readonly list?: number;
  /** An open sheet has an entry of its own — that is what "back" closes. */
  readonly sheet?: true;
}

/** The mark of an entry added on top of `here`. */
export function markAbove(here: Mark, onList: boolean): Mark {
  const list = onList ? here.depth : here.list;
  return { depth: here.depth + 1, ...(list !== undefined ? { list } : {}) };
}

const markOf = (state: unknown): Mark | undefined =>
  (state as { nav?: Mark } | null | undefined)?.nav;

let here: Mark = { depth: 0 };
let onList = true;
let replacing = false;
/** We asked the browser to drop the sheet's entry and it has not answered yet. */
let leavingSheet = false;
let after: string | undefined;
let sheet: { readonly close: () => void } | undefined;

const isList = (): boolean => parseRoute(location.hash).view === HOME.view;

function settle(): void {
  const saved = markOf(history.state);
  if (saved === undefined) {
    here = replacing ? { ...here } : markAbove(here, onList);
    history.replaceState({ nav: here }, "");
  } else {
    here = saved;
  }
  replacing = false;
  onList = isList();
  if (here.sheet === true) return;
  leavingSheet = false;
  const closed = sheet;
  sheet = undefined;
  closed?.close();
  const next = after;
  after = undefined;
  if (next !== undefined) openHash(next);
}

/** Starts the bookkeeping; call once, next to the router. */
export function watchHistory(): () => void {
  const saved = markOf(history.state);
  here =
    saved?.sheet === true ? { ...markAbove(saved, false), depth: saved.depth } : (saved ?? here);
  history.replaceState({ nav: here }, "");
  onList = isList();
  window.addEventListener("popstate", settle);
  window.addEventListener("hashchange", settle);
  return () => {
    window.removeEventListener("popstate", settle);
    window.removeEventListener("hashchange", settle);
  };
}

export function replaceHash(hash: string): void {
  if (hash === location.hash) return;
  replacing = true;
  location.replace(hash);
}

/** Every in-panel link goes through here. */
export function openHash(hash: string): void {
  if (here.sheet === true) {
    after = hash;
    dropSheetEntry();
  } else if (hash === location.hash) {
    return;
  } else if (!onList && matches(PHONE)) {
    replaceHash(hash);
  } else {
    location.hash = hash;
  }
}

/** ‹ — back to the list, wherever it is. */
export function toList(): void {
  if (here.list !== undefined) history.go(here.list - here.depth);
  else replaceHash(routeHash(HOME));
}

function dropSheetEntry(): void {
  if (leavingSheet) return;
  leavingSheet = true;
  history.back();
}

/** An open sheet, as the history sees it; the result takes it away again. */
export function pushSheet(close: () => void): () => void {
  // one sheet giving way to another in the same breath: the second goes without an entry
  if (here.sheet === true) return () => undefined;
  const mine = { close };
  here = { ...markAbove(here, onList), sheet: true };
  history.pushState({ nav: here }, "");
  sheet = mine;
  return () => {
    if (sheet !== mine) return;
    sheet = undefined;
    dropSheetEntry();
  };
}
