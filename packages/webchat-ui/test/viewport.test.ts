// What the on-screen keyboard leaves visible (§25.7, FR-237).

import { describe, expect, test } from "bun:test";
import { coveredBy } from "../src/viewport";

describe("the covered part of the page", () => {
  test("nothing is covered — the styles use the whole screen", () => {
    expect(coveredBy(844, { height: 844, offsetTop: 0, scale: 1 })).toBeUndefined();
  });

  test("a collapsing address bar is not a keyboard", () => {
    expect(coveredBy(844, { height: 790, offsetTop: 0, scale: 1 })).toBeUndefined();
  });

  test("iOS: the keyboard lies over the page", () => {
    expect(coveredBy(844, { height: 508, offsetTop: 0, scale: 1 })).toEqual({
      height: 508,
      top: 0,
      bottom: 336,
    });
  });

  test("iOS has slid the page up — the panel follows it", () => {
    expect(coveredBy(844, { height: 508, offsetTop: 300, scale: 1 })).toEqual({
      height: 508,
      top: 300,
      bottom: 36,
    });
  });

  test("a pinch zoom is left alone", () => {
    expect(coveredBy(844, { height: 400, offsetTop: 100, scale: 2 })).toBeUndefined();
  });
});
