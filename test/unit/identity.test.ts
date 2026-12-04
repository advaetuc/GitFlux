import { describe, it, expect } from "vitest";
import { parseNoreply, evaluateIdentity } from "../../src/core/identity";
import type { CommitIdentity, GhAccount, GhRepoFacts, GitHubRemote } from "../../src/core/types";

const baseIdentity: CommitIdentity = {
  name: "Advaet",
  email: "12345+advaetuc@users.noreply.github.com",
  source: "global",
};

const baseAccount: GhAccount = {
  login: "advaetuc",
  id: 12345,
  provider: "vscode",
};

const baseRemote: GitHubRemote = {
  owner: "advaetuc",
  name: "GitFlux",
  protocol: "https",
};

const baseRepo: GhRepoFacts = {
  owner: "advaetuc",
  name: "GitFlux",
  defaultBranch: "main",
  pushAccess: true,
  isFork: false,
  archived: false,
};

describe("identity", () => {
  describe("parseNoreply", () => {
    it("parses modern <id>+<login>@users.noreply.github.com and legacy <login> forms", () => {
      expect(parseNoreply("12345+advaetuc@users.noreply.github.com")).toEqual({
        id: 12345,
        login: "advaetuc",
      });
      expect(parseNoreply("ADVAETUC@USERS.NOREPLY.GITHUB.COM")).toEqual({
        login: "ADVAETUC",
      });
    });

    it("returns undefined for non-noreply or malformed addresses", () => {
      expect(parseNoreply("user@example.com")).toBeUndefined();
      expect(parseNoreply("@users.noreply.github.com")).toBeUndefined();
      expect(parseNoreply("a@b@users.noreply.github.com")).toBeUndefined();
      expect(parseNoreply("abc+login@users.noreply.github.com")).toBeUndefined();
      expect(parseNoreply("123+@users.noreply.github.com")).toBeUndefined();
    });
  });

  describe("evaluateIdentity", () => {
    it("returns VERIFIED and all 9 checklist items when everything matches", () => {
      const report = evaluateIdentity({
        commitIdentity: baseIdentity,
        account: baseAccount,
        remote: baseRemote,
        repoFacts: baseRepo,
        currentBranch: "main",
      });

      expect(report.verdict).toBe("VERIFIED");
      expect(report.checks).toHaveLength(9);
      expect(report.checks.every((c) => c.status === "pass")).toBe(true);
      expect(report.suggestedFix).toBeUndefined();
    });

    it("returns VERIFIED for verified regular email on account", () => {
      const report = evaluateIdentity({
        commitIdentity: { name: "Advaet", email: "me@example.com", source: "local" },
        account: baseAccount,
        emails: [{ email: "ME@EXAMPLE.COM", primary: true, verified: true }],
        remote: baseRemote,
        repoFacts: baseRepo,
        currentBranch: "main",
      });

      expect(report.verdict).toBe("VERIFIED");
      expect(report.checks.find((c) => c.id === "EMAIL_PRIVACY")?.status).toBe("info");
    });

    it("returns LIKELY when email is unverified, offline noreply, or on fork/non-default branch", () => {
      const offlineNoreply = evaluateIdentity({
        commitIdentity: baseIdentity,
        remote: baseRemote,
      });
      expect(offlineNoreply.verdict).toBe("LIKELY");

      const unverifiedEmail = evaluateIdentity({
        commitIdentity: { name: "A", email: "me@example.com", source: "local" },
        account: baseAccount,
        emails: [{ email: "me@example.com", primary: false, verified: false }],
      });
      expect(unverifiedEmail.verdict).toBe("LIKELY");

      const forkOrBranch = evaluateIdentity({
        commitIdentity: baseIdentity,
        account: baseAccount,
        remote: baseRemote,
        repoFacts: { ...baseRepo, isFork: true, pushAccess: false },
        currentBranch: "feat/x",
      });
      expect(forkOrBranch.verdict).toBe("LIKELY");
      expect(forkOrBranch.checks.find((c) => c.id === "REPO_IS_FORK")?.status).toBe("warn");
      expect(forkOrBranch.checks.find((c) => c.id === "REPO_PUSH_ACCESS")?.status).toBe("warn");
      expect(forkOrBranch.checks.find((c) => c.id === "BRANCH_IS_DEFAULT")?.status).toBe("warn");
    });

    it("returns UNVERIFIED when offline with regular email or generic email", () => {
      const offlineRegular = evaluateIdentity({
        commitIdentity: { name: "A", email: "me@example.com", source: "local" },
      });
      expect(offlineRegular.verdict).toBe("UNVERIFIED");

      const generic = evaluateIdentity({
        commitIdentity: { name: "A", email: "me@localhost", source: "default" },
      });
      expect(generic.verdict).toBe("UNVERIFIED");
      expect(generic.suggestedFix).toBe('git config user.email "you@example.com"');
    });

    it("returns VERIFIED offline when publicAttributionFound is true", () => {
      const pub = evaluateIdentity({
        commitIdentity: { name: "A", email: "me@example.com", source: "local" },
        publicAttributionFound: true,
      });
      expect(pub.verdict).toBe("VERIFIED");

      const pubNoreply = evaluateIdentity({
        commitIdentity: baseIdentity,
        publicAttributionFound: true,
      });
      expect(pubNoreply.verdict).toBe("VERIFIED");
    });

    it("returns MISMATCH for missing email, unlinked email, wrong noreply, or archived repo", () => {
      const missing = evaluateIdentity({
        commitIdentity: { name: "A", email: "", source: "unknown" },
        account: baseAccount,
      });
      expect(missing.verdict).toBe("MISMATCH");
      expect(missing.suggestedFix).toBe(
        'git config user.email "12345+advaetuc@users.noreply.github.com"',
      );

      const wrongNoreply = evaluateIdentity({
        commitIdentity: { name: "A", email: "999+other@users.noreply.github.com", source: "local" },
        account: baseAccount,
      });
      expect(wrongNoreply.verdict).toBe("MISMATCH");

      const unlinked = evaluateIdentity({
        commitIdentity: { name: "A", email: "other@example.com", source: "local" },
        account: baseAccount,
        emails: [{ email: "me@example.com", primary: true, verified: true }],
      });
      expect(unlinked.verdict).toBe("MISMATCH");

      const archived = evaluateIdentity({
        commitIdentity: baseIdentity,
        account: baseAccount,
        repoFacts: { ...baseRepo, archived: true },
      });
      expect(archived.verdict).toBe("MISMATCH");
    });
  });
});
