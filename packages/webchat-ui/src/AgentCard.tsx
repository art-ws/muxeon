// The agent card of a phone (§25.6, FR-236): what the header of a wide screen shows, and
// what it keeps in tooltips, one tap away — the token spend, the session clock, the name.

import { usePeerClock } from "./SessionClock";
import { Sheet } from "./Sheet";
import { TokenCard } from "./TokenMeter";
import { useT } from "./i18n-context";
import { nameTooltip, peerLabel } from "./peer-surface";
import type { PeerInfo } from "./types";

export function AgentCard(props: {
  peer: PeerInfo;
  /** The token-usage switch (FR-72) rules the card as it rules the header. */
  showTokens: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const t = useT();
  const { peer } = props;
  const clock = usePeerClock(peer);
  const address = nameTooltip(peer);
  return (
    <Sheet label={peerLabel(peer)} onClose={props.onClose}>
      <h2 className="sheet-title">{peerLabel(peer)}</h2>
      {address !== undefined && <p className="agent-card-name">{address}</p>}
      {props.showTokens && <TokenCard peer={peer.name} />}
      {clock?.up !== undefined && (
        <p className="agent-card-row">
          <span>{t("Session is up")}</span>
          {clock.up}
        </p>
      )}
      {clock !== undefined && (
        <p className="agent-card-row">
          <span>{t("Last activity")}</span>
          {`${clock.quiet} ${t("ago")}`}
        </p>
      )}
    </Sheet>
  );
}
