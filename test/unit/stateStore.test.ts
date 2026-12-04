import { describe, it, expect } from "vitest";
import type * as vscode from "vscode";
import { StateStore, STATE_KEYS } from "../../src/host/stateStore";

function createMockMemento(): vscode.Memento {
  const map = new Map<string, unknown>();
  return {
    keys: () => Array.from(map.keys()),
    get<T>(key: string, defaultValue?: T): T {
      return (map.has(key) ? map.get(key) : defaultValue) as T;
    },
    update(key: string, value: unknown): Promise<void> {
      if (value === undefined) {
        map.delete(key);
      } else {
        map.set(key, value);
      }
      return Promise.resolve();
    },
  };
}

describe("StateStore", () => {
  it("stores, reads, validates, and clears all v2 state keys", async () => {
    const memento = createMockMemento();
    const store = new StateStore(memento);

    expect(store.getPinnedRepos()).toEqual([]);
    expect(store.getTrustedRepos()).toEqual([]);
    expect(store.getConfirmedIdentities()).toEqual([]);
    expect(store.getClaimedLogin()).toBeUndefined();
    expect(store.getBulkRuns()).toEqual([]);

    await store.setPinnedRepos(["/repo/a"]);
    await store.setTrustedRepos(["/repo/b"]);
    await store.setIdentityConfirmed("advaetuc|a@example.com", true);
    await store.setClaimedLogin("advaetuc");
    await store.setBulkRuns([{ id: "run-1" }]);

    expect(store.getPinnedRepos()).toEqual(["/repo/a"]);
    expect(store.getTrustedRepos()).toEqual(["/repo/b"]);
    expect(store.isIdentityConfirmed("advaetuc|a@example.com")).toBe(true);
    expect(store.getClaimedLogin()).toBe("advaetuc");
    expect(store.getBulkRuns()).toEqual([{ id: "run-1" }]);

    await store.setIdentityConfirmed("advaetuc|a@example.com", false);
    expect(store.isIdentityConfirmed("advaetuc|a@example.com")).toBe(false);

    await store.clearAll();
    expect(store.getPinnedRepos()).toEqual([]);
    expect(store.getTrustedRepos()).toEqual([]);
    expect(store.getConfirmedIdentities()).toEqual([]);
    expect(store.getClaimedLogin()).toBeUndefined();
    expect(store.getBulkRuns()).toEqual([]);
  });

  it("ignores corrupted or wrong-schema state values on read", async () => {
    const memento = createMockMemento();
    await memento.update(STATE_KEYS.PINNED_REPOS, { v: 99, items: ["/bad"] });
    await memento.update(STATE_KEYS.IDENTITY_CLAIMED_LOGIN, { v: 1, value: "bad login!" });
    await memento.update(STATE_KEYS.BULK_RUNS, "not-an-object");

    const store = new StateStore(memento);
    expect(store.getPinnedRepos()).toEqual([]);
    expect(store.getClaimedLogin()).toBeUndefined();
    expect(store.getBulkRuns()).toEqual([]);
  });
});
