import { describe, it, expect, afterEach } from "vitest";
import * as http from "node:http";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  HttpGitHubClient,
  GhCliGitHubClient,
  redactSecrets,
} from "../../src/host/githubClient";

function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        resolve({ server, baseUrl: `http://127.0.0.1:${String(addr.port)}` });
      }
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}

describe("githubClient", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) await closeServer(s);
    }
  });

  it("redacts all GitHub token patterns and Bearer headers", () => {
    const raw =
      "Error: Bearer ghp_1234567890abcdefghij failed with github_pat_1234567890_abcdefghij and gho_abc1234567890";
    const cleaned = redactSecrets(raw);
    expect(cleaned).not.toContain("ghp_1234567890abcdefghij");
    expect(cleaned).not.toContain("github_pat_1234567890_abcdefghij");
    expect(cleaned).not.toContain("gho_abc1234567890");
    expect(cleaned).toContain("Bearer [REDACTED]");
    expect(cleaned).toContain("[REDACTED]");
  });

  it("parses getViewer, getViewerEmails, getRepo, getContributionCalendar, and PublicProbe", async () => {
    const { server, baseUrl } = await startServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/user") {
        expect(req.headers["authorization"]).toBe("Bearer ghp_secret12345678901234");
        expect(req.headers["x-github-api-version"]).toBe("2022-11-28");
        res.end(JSON.stringify({ login: "advaetuc", id: 42, name: "Advaet" }));
        return;
      }
      if (req.url === "/user/emails") {
        res.end(
          JSON.stringify([
            { email: "a@example.com", primary: true, verified: true, visibility: "public" },
          ]),
        );
        return;
      }
      if (req.url === "/repos/advaetuc/GitFlux") {
        res.end(
          JSON.stringify({
            name: "GitFlux",
            owner: { login: "advaetuc" },
            default_branch: "main",
            fork: false,
            archived: false,
            private: false,
            permissions: { push: true },
          }),
        );
        return;
      }
      if (req.url === "/graphql") {
        res.end(
          JSON.stringify({
            data: {
              user: {
                contributionsCollection: {
                  contributionCalendar: {
                    totalContributions: 3,
                    weeks: [
                      {
                        contributionDays: [
                          { date: "2026-12-03", contributionCount: 1 },
                          { date: "2026-12-04", contributionCount: 2 },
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
      if (req.url === "/users/octocat") {
        expect(req.headers["authorization"]).toBeUndefined();
        res.end(JSON.stringify({ login: "octocat", id: 1 }));
        return;
      }
      if (req.url?.startsWith("/search/commits")) {
        expect(req.headers["authorization"]).toBeUndefined();
        res.end(JSON.stringify({ total_count: 1, items: [] }));
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
    servers.push(server);

    const client = new HttpGitHubClient({
      token: "ghp_secret12345678901234",
      provider: "pat",
      baseUrl,
    });

    expect(await client.getViewer()).toEqual({
      ok: true,
      value: { login: "advaetuc", id: 42, name: "Advaet", provider: "pat" },
    });
    expect(await client.getViewerEmails()).toEqual({
      ok: true,
      value: [{ email: "a@example.com", primary: true, verified: true, visibility: "public" }],
    });
    expect(await client.getRepo("advaetuc", "GitFlux")).toEqual({
      ok: true,
      value: {
        owner: "advaetuc",
        name: "GitFlux",
        defaultBranch: "main",
        pushAccess: true,
        isFork: false,
        archived: false,
        isPrivate: false,
      },
    });
    expect(
      await client.getContributionCalendar("advaetuc", "2026-12-01T00:00:00Z", "2026-12-05T00:00:00Z"),
    ).toEqual({
      ok: true,
      value: {
        totalContributions: 3,
        days: { "2026-12-03": 1, "2026-12-04": 2 },
      },
    });
    expect(await client.getUser("octocat")).toEqual({
      ok: true,
      value: { login: "octocat", id: 1, provider: "none" },
    });
    expect(await client.commitAuthorByEmail("advaetuc", "GitFlux", "a@example.com")).toEqual({
      ok: true,
      value: true,
    });
  });

  it("maps 401, 403 SSO, 403/429 rate limit, 403 scope/forbidden, and 404 errors", async () => {
    let mode = "401";
    const { server, baseUrl } = await startServer((_req, res) => {
      if (mode === "401") {
        res.statusCode = 401;
        res.end("{}");
      } else if (mode === "sso") {
        res.statusCode = 403;
        res.setHeader("x-github-sso", "required; url=https://github.com/sso");
        res.end("{}");
      } else if (mode === "ratelimit") {
        res.statusCode = 429;
        res.setHeader("x-ratelimit-remaining", "0");
        res.setHeader("retry-after", "120");
        res.end("{}");
      } else if (mode === "scope") {
        res.statusCode = 403;
        res.setHeader("x-accepted-oauth-scopes", "read:user");
        res.end(JSON.stringify({ message: "insufficient scope" }));
      } else if (mode === "forbidden") {
        res.statusCode = 403;
        res.end(JSON.stringify({ message: "forbidden" }));
      } else {
        res.statusCode = 404;
        res.end("{}");
      }
    });
    servers.push(server);

    const client = new HttpGitHubClient({ baseUrl });

    mode = "401";
    expect(await client.getViewer()).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    mode = "sso";
    expect(await client.getViewer()).toMatchObject({ ok: false, error: { code: "SSO_REQUIRED" } });

    mode = "ratelimit";
    expect(await client.getViewer()).toMatchObject({
      ok: false,
      error: { code: "RATE_LIMITED", retryAfterSeconds: 120 },
    });

    mode = "scope";
    expect(await client.getViewer()).toMatchObject({ ok: false, error: { code: "SCOPE_MISSING" } });

    mode = "forbidden";
    expect(await client.getViewer()).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });

    mode = "404";
    expect(await client.getRepo("a", "b")).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("follows same-origin redirect once and rejects cross-origin redirects", async () => {
    let redirectTarget = "/user-v2";
    const { server, baseUrl } = await startServer((req, res) => {
      if (req.url === "/user") {
        res.statusCode = 302;
        res.setHeader("location", redirectTarget);
        res.end();
        return;
      }
      if (req.url === "/user-v2") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ login: "redirected", id: 7 }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    servers.push(server);

    const client = new HttpGitHubClient({ baseUrl });
    expect(await client.getViewer()).toEqual({
      ok: true,
      value: { login: "redirected", id: 7, provider: "none" },
    });

    redirectTarget = "https://evil.example.com/steal";
    expect(await client.getViewer()).toMatchObject({
      ok: false,
      error: { code: "BAD_RESPONSE" },
    });
  });

  it("enforces 2 MB response body cap and timeout", async () => {
    let mode: "big" | "slow" = "big";
    const { server, baseUrl } = await startServer((_req, res) => {
      if (mode === "big") {
        res.setHeader("content-type", "application/json");
        res.end("x".repeat(2 * 1024 * 1024 + 10));
        return;
      }
      setTimeout(() => {
        res.end("{}");
      }, 300);
    });
    servers.push(server);

    const client = new HttpGitHubClient({ baseUrl, timeoutMs: 80 });
    mode = "big";
    expect(await client.getViewer()).toMatchObject({ ok: false, error: { code: "BAD_RESPONSE" } });

    mode = "slow";
    expect(await client.getViewer()).toMatchObject({ ok: false, error: { code: "TIMEOUT" } });
  });

  it("GhCliGitHubClient pins --hostname github.com on every gh api invocation", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-ghcli-"));
    try {
      const fakeGh = path.join(dir, "gh");
      fs.writeFileSync(
        fakeGh,
        `#!/bin/sh
if [ "$1" != "api" ] || [ "$2" != "--hostname" ] || [ "$3" != "github.com" ]; then
  echo "missing --hostname github.com: $*" >&2
  exit 1
fi
if [ "$4" = "user" ]; then
  echo '{"login":"cliuser","id":99}'
  exit 0
fi
if [ "$4" = "user/emails" ]; then
  echo '[{"email":"cli@example.com","primary":true,"verified":true}]'
  exit 0
fi
echo '{"name":"GitFlux","owner":{"login":"advaetuc"},"default_branch":"main","fork":false,"archived":false,"permissions":{"push":true}}'
`,
        "utf8",
      );
      fs.chmodSync(fakeGh, 0o755);

      const client = new GhCliGitHubClient(dir, {
        PATH: `${dir}:${process.env["PATH"] ?? ""}`,
        GH_HOST: "evil.ghe.com",
      });

      expect(await client.getViewer()).toEqual({
        ok: true,
        value: { login: "cliuser", id: 99, provider: "ghcli" },
      });
      expect(await client.getViewerEmails()).toEqual({
        ok: true,
        value: [{ email: "cli@example.com", primary: true, verified: true }],
      });
      expect(await client.getRepo("advaetuc", "GitFlux")).toMatchObject({
        ok: true,
        value: { owner: "advaetuc", name: "GitFlux", defaultBranch: "main" },
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("surfaces GraphQL errors[] messages on 200 responses instead of generic payload error", async () => {
    const { server, baseUrl } = await startServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          data: { user: { contributionsCollection: null } },
          errors: [{ message: "contributionsCollection can only be queried for a 1 year period" }],
        }),
      );
    });
    servers.push(server);

    const client = new HttpGitHubClient({ token: "ghp_secret12345678901234", baseUrl });
    const res = await client.getContributionCalendar("advaetuc", "2025-11-30T00:00:00Z", "2026-12-05T23:59:59Z");
    expect(res).toEqual({
      ok: false,
      error: {
        code: "BAD_RESPONSE",
        message: "contributionsCollection can only be queried for a 1 year period",
      },
    });
  });

  it("redacts Authorization headers and URL-embedded credentials in redactSecrets, GraphQL errors, and gh stderr (S-6)", async () => {
    expect(redactSecrets("Authorization: token secret123456")).toBe("Authorization: [REDACTED]");
    expect(redactSecrets("authorization: Bearer jwt.tok.en")).toBe("authorization: [REDACTED]");
    expect(redactSecrets("https://alice:s3cr3t@github.com/org/repo.git")).toBe(
      "https://[REDACTED]@github.com/org/repo.git",
    );

    const { server, baseUrl } = await startServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          data: null,
          errors: [
            {
              message:
                "Failed against https://bot:topsecret@github.com/x with Authorization: token tok_abc",
            },
          ],
        }),
      );
    });
    servers.push(server);

    const client = new HttpGitHubClient({ token: "ghp_secret12345678901234", baseUrl });
    const res = await client.getContributionCalendar("advaetuc", "2025-11-30T00:00:00Z", "2026-12-05T23:59:59Z");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.message).not.toContain("topsecret");
      expect(res.error.message).not.toContain("tok_abc");
      expect(res.error.message).toContain("[REDACTED]");
    }
  });

  it("aborts chunked responses without Content-Length when streaming past 2 MB (S-7)", async () => {
    const { server, baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const chunk = Buffer.alloc(512 * 1024, 97);
      for (let i = 0; i < 6; i++) {
        res.write(chunk);
      }
      res.end();
    });
    servers.push(server);

    const client = new HttpGitHubClient({ baseUrl });
    const res = await client.getViewer();
    expect(res).toEqual({
      ok: false,
      error: { code: "BAD_RESPONSE", message: "Response exceeded 2 MB size limit." },
    });
  });
});
