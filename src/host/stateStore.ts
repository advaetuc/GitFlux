import type * as vscode from "vscode";

export const STATE_KEYS = {
  PINNED_REPOS: "gitflux.repos.pinned",
  TRUSTED_REPOS: "gitflux.repos.trusted",
  IDENTITY_CONFIRMED: "gitflux.identity.confirmed",
  IDENTITY_CLAIMED_LOGIN: "gitflux.identity.claimedLogin",
  BULK_RUNS: "gitflux.bulk.runs",
} as const;

const SCHEMA_VERSION = 1;
const LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

interface VersionedArray<T> {
  readonly v: number;
  readonly items: readonly T[];
}

interface VersionedString {
  readonly v: number;
  readonly value: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readStringArray(memento: vscode.Memento, key: string): readonly string[] {
  const raw = memento.get<unknown>(key);
  if (!isRecord(raw) || raw["v"] !== SCHEMA_VERSION || !Array.isArray(raw["items"])) {
    return [];
  }
  return raw["items"].filter((item): item is string => typeof item === "string");
}

function readUnknownArray(memento: vscode.Memento, key: string): readonly unknown[] {
  const raw = memento.get<unknown>(key);
  if (!isRecord(raw) || raw["v"] !== SCHEMA_VERSION || !Array.isArray(raw["items"])) {
    return [];
  }
  return raw["items"];
}

export class StateStore {
  constructor(private readonly globalState: vscode.Memento) {}

  getPinnedRepos(): readonly string[] {
    return readStringArray(this.globalState, STATE_KEYS.PINNED_REPOS);
  }

  async setPinnedRepos(repos: readonly string[]): Promise<void> {
    const payload: VersionedArray<string> = { v: SCHEMA_VERSION, items: [...repos] };
    await this.globalState.update(STATE_KEYS.PINNED_REPOS, payload);
  }

  getTrustedRepos(): readonly string[] {
    return readStringArray(this.globalState, STATE_KEYS.TRUSTED_REPOS);
  }

  async setTrustedRepos(repos: readonly string[]): Promise<void> {
    const payload: VersionedArray<string> = { v: SCHEMA_VERSION, items: [...repos] };
    await this.globalState.update(STATE_KEYS.TRUSTED_REPOS, payload);
  }

  getConfirmedIdentities(): readonly string[] {
    return readStringArray(this.globalState, STATE_KEYS.IDENTITY_CONFIRMED);
  }

  isIdentityConfirmed(key: string): boolean {
    return this.getConfirmedIdentities().includes(key);
  }

  async setIdentityConfirmed(key: string, confirmed: boolean): Promise<void> {
    const current = new Set(this.getConfirmedIdentities());
    if (confirmed) {
      current.add(key);
    } else {
      current.delete(key);
    }
    const payload: VersionedArray<string> = { v: SCHEMA_VERSION, items: Array.from(current) };
    await this.globalState.update(STATE_KEYS.IDENTITY_CONFIRMED, payload);
  }

  getClaimedLogin(): string | undefined {
    const raw = this.globalState.get<unknown>(STATE_KEYS.IDENTITY_CLAIMED_LOGIN);
    if (!isRecord(raw) || raw["v"] !== SCHEMA_VERSION || typeof raw["value"] !== "string") {
      return undefined;
    }
    return LOGIN_RE.test(raw["value"]) ? raw["value"] : undefined;
  }

  async setClaimedLogin(login: string | undefined): Promise<void> {
    if (login === undefined || !LOGIN_RE.test(login)) {
      await this.globalState.update(STATE_KEYS.IDENTITY_CLAIMED_LOGIN, undefined);
      return;
    }
    const payload: VersionedString = { v: SCHEMA_VERSION, value: login };
    await this.globalState.update(STATE_KEYS.IDENTITY_CLAIMED_LOGIN, payload);
  }

  getBulkRuns(): readonly unknown[] {
    return readUnknownArray(this.globalState, STATE_KEYS.BULK_RUNS);
  }

  async setBulkRuns(runs: readonly unknown[]): Promise<void> {
    const payload: VersionedArray<unknown> = { v: SCHEMA_VERSION, items: [...runs] };
    await this.globalState.update(STATE_KEYS.BULK_RUNS, payload);
  }

  async clearAll(): Promise<void> {
    await Promise.all([
      this.globalState.update(STATE_KEYS.PINNED_REPOS, undefined),
      this.globalState.update(STATE_KEYS.TRUSTED_REPOS, undefined),
      this.globalState.update(STATE_KEYS.IDENTITY_CONFIRMED, undefined),
      this.globalState.update(STATE_KEYS.IDENTITY_CLAIMED_LOGIN, undefined),
      this.globalState.update(STATE_KEYS.BULK_RUNS, undefined),
    ]);
  }
}
