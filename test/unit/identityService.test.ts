import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { readEffectiveCommitIdentity } from "../../src/host/identityService";

describe("identityService (real git fixtures)", () => {
  it("resolves includeIf, local override, author.email, missing email, and ignores inherited GIT_AUTHOR_EMAIL", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitflux-idsvc-")));
    const repo = path.join(root, "repo");
    const incCfg = path.join(root, "included.gitconfig");
    fs.mkdirSync(repo);

    const origHome = process.env["HOME"];
    const origNoSys = process.env["GIT_CONFIG_NOSYSTEM"];
    const origAuthorEmail = process.env["GIT_AUTHOR_EMAIL"];

    try {
      process.env["HOME"] = root;
      process.env["GIT_CONFIG_NOSYSTEM"] = "1";
      process.env["GIT_AUTHOR_EMAIL"] = "leaked@parent.env";

      execFileSync("git", ["init"], { cwd: repo });

      // 1. Missing email (no config yet, inherited GIT_AUTHOR_EMAIL stripped by runner)
      const missing = await readEffectiveCommitIdentity("git", repo);
      expect(missing.source).toBe("unknown");

      // With user.useConfigOnly=true, git var refuses to synthesize user@host.local
      execFileSync("git", ["config", "--local", "user.useConfigOnly", "true"], { cwd: repo });
      const strictMissing = await readEffectiveCommitIdentity("git", repo);
      expect(strictMissing.email).toBe("");

      // 2. includeIf config
      fs.writeFileSync(
        incCfg,
        "[user]\n\tname = Included User\n\temail = included@example.com\n",
      );
      fs.writeFileSync(
        path.join(root, ".gitconfig"),
        `[includeIf "gitdir:${repo}/"]\n\tpath = ${incCfg}\n`,
      );
      const fromInclude = await readEffectiveCommitIdentity("git", repo);
      expect(fromInclude.name).toBe("Included User");
      expect(fromInclude.email).toBe("included@example.com");
      expect(fromInclude.source).toBe("global");

      // 3. Local user.email override
      execFileSync("git", ["config", "--local", "user.email", "local@example.com"], {
        cwd: repo,
      });
      const fromLocal = await readEffectiveCommitIdentity("git", repo);
      expect(fromLocal.email).toBe("local@example.com");
      expect(fromLocal.source).toBe("local");

      // 4. author.email precedence
      execFileSync("git", ["config", "--local", "author.email", "author@example.com"], {
        cwd: repo,
      });
      const fromAuthor = await readEffectiveCommitIdentity("git", repo);
      expect(fromAuthor.email).toBe("author@example.com");
      expect(fromAuthor.source).toBe("local");
    } finally {
      if (origHome === undefined) delete process.env["HOME"];
      else process.env["HOME"] = origHome;
      if (origNoSys === undefined) delete process.env["GIT_CONFIG_NOSYSTEM"];
      else process.env["GIT_CONFIG_NOSYSTEM"] = origNoSys;
      if (origAuthorEmail === undefined) delete process.env["GIT_AUTHOR_EMAIL"];
      else process.env["GIT_AUTHOR_EMAIL"] = origAuthorEmail;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
