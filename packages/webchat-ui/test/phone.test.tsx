// The phone's own pieces as they render (§25.6, §25.7).

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatView } from "../src/Chat";
import { SearchRow } from "../src/PhoneBar";
import { TouchActions, tapsBubble } from "../src/TouchActions";
import type { ChatRecord, PeerInfo } from "../src/types";

const agent: PeerInfo = { name: "dev", type: "agent", status: "idle", queueDepth: 0, unread: 0 };
const record: ChatRecord = {
  id: "m1",
  from: "dev",
  to: "alex",
  kind: "message",
  ts: 1_700_000_000_000,
  payload: "hi",
};
const nothing = (): void => undefined;

const actions = (over: Partial<Parameters<typeof TouchActions>[0]> = {}): string =>
  renderToStaticMarkup(
    <TouchActions
      peer="dev"
      messageId="m1"
      text="hi"
      hash="#/chat/dev/m/m1"
      onReply={nothing}
      speakable
      reactable
      source={{ on: false, set: nothing }}
      onReact={nothing}
      onClose={nothing}
      {...over}
    />,
  );

describe("phone pieces (§25.6, §25.7)", () => {
  test("the desk header prints no clock and no open search field", () => {
    const out = renderToStaticMarkup(
      <ChatView
        peer={agent}
        thread={{ records: [record], loaded: true }}
        phases={{}}
        isPeer={() => true}
        onLoadOlder={nothing}
      />,
    );
    expect(out).not.toContain("session-clock");
    expect(out).not.toContain("phone-search");
    expect(out).not.toContain("touch-actions"); // no finger — the hover buttons serve
  });

  test("the action row offers what the message can do, and nothing else", () => {
    expect(actions()).toContain("Reply");
    expect(actions()).toContain("Copy");
    expect(actions()).not.toContain("Aloud"); // this server has no voice
    const attachment = actions({ text: undefined, hash: undefined, onReply: undefined });
    expect(attachment).not.toContain("Copy");
    expect(attachment).not.toContain("Reply");
  });

  test("a selection is not a tap", () => {
    expect(tapsBubble(null, false)).toBe(false);
    expect(tapsBubble(null, true)).toBe(false);
  });

  test("the search field is there only while asked for", () => {
    const row = (open: boolean): string =>
      renderToStaticMarkup(
        <SearchRow search={{ query: "npm", onQuery: nothing, open, onOpen: nothing }} />,
      );
    expect(row(false)).toBe("");
    expect(row(true)).toContain('value="npm"');
  });
});
