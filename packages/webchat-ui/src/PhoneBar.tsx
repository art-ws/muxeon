// The two things a phone screen's header needs and a desk has elsewhere (§25.6): the way
// back to the list, and the message filter the topbar holds on a wide screen (FR-71).

import { useEffect, useRef } from "react";
import { useT } from "./i18n-context";
import { IconBack, IconSearch } from "./icons";
import { toList } from "./nav";

/** ‹ — printed everywhere, shown by the phone layout only. */
export function BackButton(): React.JSX.Element {
  const t = useT();
  return (
    <button
      type="button"
      className="back-button"
      aria-label={t("Back to the list")}
      onClick={toList}
    >
      <IconBack size={22} />
    </button>
  );
}

export interface PhoneSearch {
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
}

/** The header button of the screens that have no actions menu to hold it. */
export function SearchButton({ search }: { search: PhoneSearch }): React.JSX.Element {
  const t = useT();
  const label = t("Search messages");
  return (
    <button
      type="button"
      className="kebab-button phone-only"
      title={label}
      aria-label={label}
      aria-expanded={search.open}
      onClick={() => search.onOpen(!search.open)}
    >
      <IconSearch size={18} />
    </button>
  );
}

/** The field itself, a row under the header. Closing it drops the filter. */
export function SearchRow({ search }: { search: PhoneSearch }): React.JSX.Element | null {
  const t = useT();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (search.open) field.current?.focus();
  }, [search.open]);
  if (!search.open) return null;
  return (
    <span className="topbar-search phone-search">
      <input
        ref={field}
        type="search"
        placeholder={t("Filter messages…")}
        aria-label={t("Search messages")}
        value={search.query}
        onChange={(event) => search.onQuery(event.target.value)}
      />
      <button
        type="button"
        className="search-clear"
        aria-label={t("Close the search")}
        onClick={() => search.onOpen(false)}
      >
        ×
      </button>
    </span>
  );
}
