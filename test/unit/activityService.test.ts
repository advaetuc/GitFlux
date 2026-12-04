import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import * as http from "node:http";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import type * as vscode from "vscode";

vi.mock("vscode", () => ({
  authentication: { getSession: vi.fn(() => Promise.resolve(undefined)) },
  window: { showInputBox: vi.fn(() => Promise.resolve(undefined)) },
}));

import {
  buildActivityData,
  checkReposEligibility,
  clearEligibilityCache,
} from "../../src/host/activityService";
import { clearActivityScannerCache } from "../../src/host/activityScanner";
import { GitHubAuthService, PAT_SECRET_KEY } from "../../src/host/githubAuth";
import { StateStore } from "../../src/host/stateStore";
import { parseUtcDay, dayStartEpoch } from "../../src/core/utcDay";
import type { UtcDay } from "../../src/core/types";

function mustDay(s: string): UtcDay {
  const res = parseUtcDay(s);
  if (!res.ok) throw new Error(`Invalid test day: ${s}`);
  return res.value;
}

function createMemoryMemento(): vscode.Memento {
  const map = new Map<string, unknown>();
  return {
    keys: () => Array.from(map.keys()),
    get: ((k: string) => map.get(k)) as vscode.Memento["get"],
    update: (k, v) => {
      if (v === undefined) map.delete(k);
      else map.set(k, v);
      return Promise.resolve();
    },
  };
}

describe("activityService", () => {
  const servers: http.Server[] = [];

  beforeEach(() => {
    clearEligibilityCache();
    clearActivityScannerCache();
  });

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) {
        await new Promise<void>((resolve) => {
          s.close(() => {
            resolve();
          });
        });
      }
    }
  });

  it("merges local commits with GitHub GraphQL calendar and caches checkEligibility", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-actsvc-")));
    try {
      const repo = path.join(root, "repo");
      fs.mkdirSync(repo);
      execFileSync("git", ["init", "-q"], { cwd: repo });
      execFileSync("git", ["config", "user.name", "Advaet"], { cwd: repo });
      execFileSync("git", ["config", "user.email", "me@example.com"], { cwd: repo });
      execFileSync("git", ["remote", "add", "origin", "https://github.com/advaetuc/GitFlux.git"], {
        cwd: repo,
      });
      fs.writeFileSync(path.join(repo, "a.txt"), "1");
      execFileSync("git", ["add", "a.txt"], { cwd: repo });
      execFileSync("git", ["commit", "-q", "-m", "c1"], {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: "2026-12-03T12:00:00Z",
          GIT_COMMITTER_DATE: "2026-12-03T12:00:00Z",
        },
      });

      let repoCalls = 0;
      const server = http.createServer((req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/user") {
          res.end(JSON.stringify({ login: "advaetuc", id: 42 }));
          return;
        }
        if (req.url === "/user/emails") {
          res.end(JSON.stringify([{ email: "me@example.com", primary: true, verified: true }]));
          return;
        }
        if (req.url === "/graphql") {
          res.end(
            JSON.stringify({
              data: {
                user: {
                  contributionsCollection: {
                    contributionCalendar: {
                      totalContributions: 5,
                      weeks: [
                        {
                          contributionDays: [
                            { date: "2026-12-03", contributionCount: 2 },
                            { date: "2026-12-04", contributionCount: 3 },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            }),
          );
          return;
        }
        if (req.url === "/repos/advaetuc/GitFlux") {
          repoCalls++;
          res.end(
            JSON.stringify({
              name: "GitFlux",
              owner: { login: "advaetuc" },
              default_branch: "main",
              fork: true,
              archived: false,
              private: true,
              permissions: { push: true },
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          resolve();
        });
      });
      servers.push(server);
      const addr = server.address();
      const baseUrl = `http://127.0.0.1:${String(addr && typeof addr === "object" ? addr.port : 0)}`;

      const store = new StateStore(createMemoryMemento());
      const secrets = new Map<string, string>([[PAT_SECRET_KEY, "ghp_1234567890abcdefghij1234"]]);
      const auth = new GitHubAuthService(root, {} as vscode.SecretStorage, {
        getSession: () => Promise.resolve(undefined),
        getSecret: (k) => Promise.resolve(secrets.get(k)),
        storeSecret: () => Promise.resolve(),
        deleteSecret: () => Promise.resolve(),
        showInputBox: () => Promise.resolve(undefined),
        checkGhCliStatus: () => Promise.resolve(false),
      });

      const today = mustDay("2026-12-04");
      const data = await buildActivityData({
        workspaceRoots: [repo],
        scanRoots: [],
        pinnedRoots: [],
        extraEmails: ["extra@example.com"],
        providerSetting: "pat",
        authService: auth,
        stateStore: store,
        globalStoragePath: root,
        nowEpochSeconds: dayStartEpoch(today) + 3600,
        baseUrlOverride: baseUrl,
      });

      expect(data.githubAvailable).toBe(true);
      expect(data.githubLogin).toBe("advaetuc");
      expect(data.authorEmails).toContain("me@example.com");
      expect(data.authorEmails).toContain("extra@example.com");
      expect(data.days.find((d) => d.day === "2026-12-03")?.dayClass).toBe("BOTH");
      expect(data.days.find((d) => d.day === "2026-12-04")?.dayClass).toBe("GITHUB_ONLY");
      expect(data.streaks.current).toBe(2);

      // checkEligibility adds FORK & PRIVATE and caches for 10 min
      const elig1 = await checkReposEligibility({
        repos: data.repos,
        providerSetting: "pat",
        authService: auth,
        globalStoragePath: root,
        baseUrlOverride: baseUrl,
      });
      expect(elig1[0]?.hints).toContain("FORK");
      expect(elig1[0]?.hints).toContain("PRIVATE");
      expect(repoCalls).toBe(1);

      await checkReposEligibility({
        repos: data.repos,
        providerSetting: "pat",
        authService: auth,
        globalStoragePath: root,
        baseUrlOverride: baseUrl,
      });
      expect(repoCalls).toBe(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("makes zero fetch calls when providerSetting is off", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-actoff-")));
    let fetchCalled = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      fetchCalled = true;
      return Promise.reject(new Error("unexpected fetch"));
    }) as typeof fetch;

    try {
      const store = new StateStore(createMemoryMemento());
      const auth = new GitHubAuthService(root, {} as vscode.SecretStorage);
      const data = await buildActivityData({
        workspaceRoots: [],
        scanRoots: [],
        pinnedRoots: [],
        extraEmails: [],
        providerSetting: "off",
        authService: auth,
        stateStore: store,
        globalStoragePath: root,
      });
      expect(data.githubAvailable).toBe(false);
      expect(fetchCalled).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("clamps GraphQL calendar query to <= 365 days even when 53-week grid spans 370 days", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-actclamp-")));
    let capturedFrom = "";
    let capturedTo = "";

    const server = http.createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/user") {
        res.end(JSON.stringify({ login: "advaetuc", id: 42 }));
        return;
      }
      if (req.url === "/user/emails") {
        res.end(JSON.stringify([]));
        return;
      }
      if (req.url === "/graphql") {
        let body = "";
        req.on("data", (c: Buffer) => {
          body += c.toString("utf8");
        });
        req.on("end", () => {
          const parsed = JSON.parse(body) as { variables: { from: string; to: string } };
          capturedFrom = parsed.variables.from;
          capturedTo = parsed.variables.to;
          res.end(
            JSON.stringify({
              data: {
                user: {
                  contributionsCollection: {
                    contributionCalendar: { totalContributions: 0, weeks: [] },
                  },
                },
              },
            }),
          );
        });
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    servers.push(server);
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${String(addr && typeof addr === "object" ? addr.port : 0)}`;

    try {
      const store = new StateStore(createMemoryMemento());
      const secrets = new Map<string, string>([[PAT_SECRET_KEY, "ghp_1234567890abcdefghij1234"]]);
      const auth = new GitHubAuthService(root, {} as vscode.SecretStorage, {
        getSession: () => Promise.resolve(undefined),
        getSecret: (k) => Promise.resolve(secrets.get(k)),
        storeSecret: () => Promise.resolve(),
        deleteSecret: () => Promise.resolve(),
        showInputBox: () => Promise.resolve(undefined),
        checkGhCliStatus: () => Promise.resolve(false),
      });

      // 2026-12-05 is Saturday -> 53-week grid starts 2025-11-30 (370 days earlier)
      const saturday = mustDay("2026-12-05");
      const data = await buildActivityData({
        workspaceRoots: [],
        scanRoots: [],
        pinnedRoots: [],
        extraEmails: [],
        providerSetting: "pat",
        authService: auth,
        stateStore: store,
        globalStoragePath: root,
        nowEpochSeconds: dayStartEpoch(saturday) + 3600,
        baseUrlOverride: baseUrl,
      });

      expect(data.githubAvailable).toBe(true);
      expect(data.windowStart).toBe("2025-11-30");
      expect(capturedFrom).toBe("2025-12-06T00:00:00Z");
      expect(capturedTo).toBe("2026-12-05T23:59:59Z");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
