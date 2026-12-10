import { describe, expect, it } from "vitest";
import { triageCategory } from "./triage";

const now = new Date().toISOString();

describe("triageCategory", () => {
  it("puts pending items in new, even if somehow archived", () => {
    expect(triageCategory({ status: "PENDING", archivedAt: null, fulfilledAt: null })).toBe("new");
    expect(triageCategory({ status: "PENDING", archivedAt: now, fulfilledAt: null })).toBe("new");
  });

  it("splits available items by archive state", () => {
    expect(triageCategory({ status: "AVAILABLE", archivedAt: null, fulfilledAt: null })).toBe("available");
    expect(triageCategory({ status: "AVAILABLE", archivedAt: now, fulfilledAt: null })).toBe(
      "available-archived"
    );
  });

  it("files fulfilled items with the archived available ones", () => {
    expect(triageCategory({ status: "AVAILABLE", archivedAt: null, fulfilledAt: now })).toBe(
      "available-archived"
    );
  });

  it("splits not-available items by archive state", () => {
    expect(triageCategory({ status: "NOT_AVAILABLE", archivedAt: null, fulfilledAt: null })).toBe(
      "not-available"
    );
    expect(triageCategory({ status: "NOT_AVAILABLE", archivedAt: now, fulfilledAt: null })).toBe(
      "not-available-archived"
    );
  });
});
