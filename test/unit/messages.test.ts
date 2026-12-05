import { describe, it, expect } from "vitest";
import { isWebviewToHost } from "../../src/host/messages";

describe("isWebviewToHost (§7.2)", () => {
  const validDraft = {
    repoId: "repo-1",
    revision: 1,
    paths: ["src/a.ts", "src/b.ts"],
    message: { subject: "feat: do something", body: "Detailed body" },
    when: {
      local: { year: 2024, month: 6, day: 15, hour: 10, minute: 30, second: 0 },
      offsetMinutes: 330,
    },
    push: { enabled: false, remote: "origin" },
    shell: "bash",
  };

  it("accepts valid ready message", () => {
    expect(isWebviewToHost({ type: "ready", protocolVersion: 1 })).toBe(true);
  });

  it("accepts valid selectRepo message", () => {
    expect(isWebviewToHost({ type: "selectRepo", repoId: "repo-1" })).toBe(true);
  });

  it("accepts valid initRepository message", () => {
    expect(isWebviewToHost({ type: "initRepository" })).toBe(true);
  });

  it("accepts valid cancel message", () => {
    expect(isWebviewToHost({ type: "cancel", requestId: "req-123" })).toBe(true);
  });

  it("accepts valid copy, sendToTerminal, run, amendHead messages", () => {
    for (const t of ["copy", "sendToTerminal", "run", "amendHead"] as const) {
      expect(
        isWebviewToHost({
          type: t,
          requestId: "req-456",
          draft: validDraft,
        }),
      ).toBe(true);
    }
  });

  it("ignores unknown extra keys", () => {
    expect(
      isWebviewToHost({
        type: "ready",
        protocolVersion: 1,
        extraGarbage: "should be ignored",
        anotherUnknown: 12345,
      }),
    ).toBe(true);
  });

  describe("Rejections (never throws)", () => {
    const invalidInputs: Array<{ name: string; payload: unknown }> = [
      { name: "null", payload: null },
      { name: "undefined", payload: undefined },
      { name: "string", payload: "ready" },
      { name: "number", payload: 42 },
      { name: "boolean", payload: true },
      { name: "array", payload: [] },
      { name: "empty object", payload: {} },
      { name: "unknown type", payload: { type: "destroyEverything" } },
      { name: "ready with non-integer version", payload: { type: "ready", protocolVersion: 1.5 } },
      { name: "ready with string version", payload: { type: "ready", protocolVersion: "1" } },
      { name: "cancel with long requestId (>64)", payload: { type: "cancel", requestId: "a".repeat(65) } },
      { name: "selectRepo with non-string repoId", payload: { type: "selectRepo", repoId: 123 } },
      {
        name: "run with subject > 500",
        payload: {
          type: "run",
          requestId: "req-1",
          draft: { ...validDraft, message: { subject: "a".repeat(501), body: "" } },
        },
      },
      {
        name: "run with body > 8192",
        payload: {
          type: "run",
          requestId: "req-1",
          draft: { ...validDraft, message: { subject: "ok", body: "b".repeat(8193) } },
        },
      },
      {
        name: "run with paths > 20000",
        payload: {
          type: "run",
          requestId: "req-1",
          draft: { ...validDraft, paths: Array.from({ length: 20001 }, () => "file.ts") },
        },
      },
      {
        name: "run with path > 4096 chars",
        payload: {
          type: "run",
          requestId: "req-1",
          draft: { ...validDraft, paths: ["p".repeat(4097)] },
        },
      },
      {
        name: "run with non-integer revision",
        payload: {
          type: "run",
          requestId: "req-1",
          draft: { ...validDraft, revision: 1.2 },
        },
      },
      {
        name: "run with invalid shell enum",
        payload: {
          type: "run",
          requestId: "req-1",
          draft: { ...validDraft, shell: "zsh-invalid" },
        },
      },
      {
        name: "run with invalid local date",
        payload: {
          type: "run",
          requestId: "req-1",
          draft: {
            ...validDraft,
            when: {
              ...validDraft.when,
              local: { year: 2024, month: "6", day: 15, hour: 10, minute: 30, second: 0 },
            },
          },
        },
      },
    ];

    for (const testCase of invalidInputs) {
      it(`rejects ${testCase.name} without throwing`, () => {
        expect(() => isWebviewToHost(testCase.payload)).not.toThrow();
        expect(isWebviewToHost(testCase.payload)).toBe(false);
      });
    }
  });

  it("validates Protocol v2 tab and identity.* messages and rejects token fields", () => {
    expect(isWebviewToHost({ type: "tab", tab: "commit" })).toBe(true);
    expect(isWebviewToHost({ type: "tab", tab: "identity" })).toBe(true);
    expect(isWebviewToHost({ type: "tab", tab: "unknown" })).toBe(false);

    expect(isWebviewToHost({ type: "identity.refresh" })).toBe(true);
    expect(isWebviewToHost({ type: "identity.setToken" })).toBe(true);
    expect(isWebviewToHost({ type: "identity.clearToken" })).toBe(true);
    expect(isWebviewToHost({ type: "identity.publicProbe" })).toBe(true);
    expect(isWebviewToHost({ type: "identity.signIn", forceNew: true })).toBe(true);
    expect(isWebviewToHost({ type: "identity.useProvider", provider: "ghcli" })).toBe(true);
    expect(isWebviewToHost({ type: "identity.useProvider", provider: "bad" })).toBe(false);
    expect(isWebviewToHost({ type: "identity.confirm", confirmed: true, claimedLogin: "advaetuc" })).toBe(true);
    expect(isWebviewToHost({ type: "identity.confirm", confirmed: true, claimedLogin: "bad login!" })).toBe(false);

    expect(isWebviewToHost({ type: "identity.setToken", token: "ghp_secret" })).toBe(false);
    expect(isWebviewToHost({ type: "identity.refresh", token: "ghp_secret" })).toBe(false);
    expect(isWebviewToHost({ type: "identity.confirm", confirmed: true, token: "ghp_secret" })).toBe(false);
  });

  it("validates Protocol v2 bulk.* messages and enforces size/range caps", () => {
    const validBulkDraft = {
      selections: [{ repoKey: "repo-1", paths: ["a.ts"] }],
      lookbackDays: 30,
      maxPerDay: 2,
      skipWeekends: false,
      strategy: "newest-first",
      gapSource: "both",
      messageTemplate: "chore({repo}): {name}",
      offsetMode: "local",
      fixedOffsetMinutes: 0,
      offsetMinutesByUtcDay: { "2026-12-04": 330 },
      seed: 42,
      pushAfter: false,
    };

    expect(isWebviewToHost({ type: "tab", tab: "bulk" })).toBe(true);
    expect(isWebviewToHost({ type: "bulk.load" })).toBe(true);
    expect(isWebviewToHost({ type: "bulk.preview", draft: validBulkDraft })).toBe(true);
    expect(
      isWebviewToHost({
        type: "bulk.run",
        requestId: "b1",
        expectedPlanHash: "811c9dc5",
        draft: validBulkDraft,
      }),
    ).toBe(true);
    expect(isWebviewToHost({ type: "bulk.undo", runId: "run-1" })).toBe(true);
    expect(isWebviewToHost({ type: "bulk.cancel", requestId: "b1" })).toBe(true);

    // Invalid caps
    expect(
      isWebviewToHost({
        type: "bulk.preview",
        draft: { ...validBulkDraft, offsetMinutesByUtcDay: { "bad-day": 0 } },
      }),
    ).toBe(false);
    expect(
      isWebviewToHost({
        type: "bulk.preview",
        draft: { ...validBulkDraft, seed: -1 },
      }),
    ).toBe(false);
    expect(
      isWebviewToHost({
        type: "bulk.preview",
        draft: { ...validBulkDraft, maxPerDay: 4 },
      }),
    ).toBe(false);
    expect(
      isWebviewToHost({
        type: "bulk.preview",
        draft: { ...validBulkDraft, messageTemplate: "x".repeat(201) },
      }),
    ).toBe(false);
  });

  it("rejects hostile/malformed payloads across every WebviewToHost variant (AM-26 / S-1)", () => {
    const longStr = "x".repeat(500);
    const over4k = "x".repeat(4097);
    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    const hostilePayloads: unknown[] = [
      null,
      undefined,
      "ready",
      123,
      { type: "unknown.variant" },
      { type: "ready", protocolVersion: "2" },
      { type: "ready", protocolVersion: 2.5 },
      { type: "ready", token: "ghp_secret" },
      { type: "selectRepo", repoId: 123 },
      { type: "selectRepo", repoId: longStr },
      { type: "initRepository", token: "ghp_secret" },
      { type: "cancel", requestId: 123 },
      { type: "cancel", requestId: longStr },
      { type: "copy", requestId: "req-1", draft: null },
      { type: "sendToTerminal", requestId: "req-1", draft: protoObj },
      { type: "run", requestId: "", draft: {} },
      { type: "amendHead", requestId: "req-1", draft: "bad" },
      { type: "tab", tab: "admin" },
      { type: "identity.refresh", token: "ghp_secret" },
      { type: "identity.setToken", token: "ghp_secret" },
      { type: "identity.clearToken", token: "ghp_secret" },
      { type: "identity.publicProbe", token: "ghp_secret" },
      { type: "identity.signIn", forceNew: "yes" },
      { type: "identity.useProvider", provider: "evil" },
      { type: "identity.confirm", confirmed: "yes" },
      { type: "identity.confirm", confirmed: true, claimedLogin: "bad login!" },
      { type: "activity.refresh", token: "ghp_secret" },
      { type: "activity.checkEligibility", token: "ghp_secret" },
      { type: "activity.addRepo", token: "ghp_secret" },
      { type: "activity.removeRepo", repoKey: "" },
      { type: "activity.removeRepo", repoKey: over4k },
      { type: "bulk.load", token: "ghp_secret" },
      { type: "bulk.preview", draft: { type: "bad" } },
      { type: "bulk.preview", draft: protoObj },
      { type: "bulk.run", requestId: "req-1", draft: null, expectedPlanHash: "abc" },
      { type: "bulk.run", requestId: "req-1", draft: {}, expectedPlanHash: "" },
      { type: "bulk.undo", runId: "" },
      { type: "bulk.undo", runId: longStr },
      { type: "bulk.cancel", requestId: 123 },
      { type: "bulk.cancel", requestId: longStr },
    ];
    for (const payload of hostilePayloads) {
      expect(isWebviewToHost(payload)).toBe(false);
    }
  });
});
