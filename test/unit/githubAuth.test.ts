import { describe, it, expect, vi } from "vitest";

vi.mock("vscode", () => ({
  authentication: { getSession: vi.fn(() => Promise.resolve(undefined)) },
  window: { showInputBox: vi.fn(() => Promise.resolve(undefined)) },
}));
import type * as vscode from "vscode";
import {
  GitHubAuthService,
  PAT_SECRET_KEY,
  validatePatFormat,
  type AuthHostFacade,
} from "../../src/host/githubAuth";

function createTestAuth(overrides: Partial<AuthHostFacade> = {}) {
  const secretMap = new Map<string, string>();
  const getSessionCalls: Array<{ options: vscode.AuthenticationGetSessionOptions }> = [];
  let ghChecks = 0;

  const getSessionSpy = vi.fn<AuthHostFacade["getSession"]>((_providerId, _scopes, options) => {
    getSessionCalls.push({ options });
    return Promise.resolve(undefined);
  });

  const facade: AuthHostFacade = {
    getSession: getSessionSpy,
    getSecret: vi.fn<AuthHostFacade["getSecret"]>((key) => Promise.resolve(secretMap.get(key))),
    storeSecret: vi.fn<AuthHostFacade["storeSecret"]>((key, val) => {
      secretMap.set(key, val);
      return Promise.resolve();
    }),
    deleteSecret: vi.fn<AuthHostFacade["deleteSecret"]>((key) => {
      secretMap.delete(key);
      return Promise.resolve();
    }),
    showInputBox: vi.fn<AuthHostFacade["showInputBox"]>(() => Promise.resolve(undefined)),
    checkGhCliStatus: vi.fn<AuthHostFacade["checkGhCliStatus"]>(() => {
      ghChecks++;
      return Promise.resolve(false);
    }),
    ...overrides,
  };

  const mockSecrets = {} as vscode.SecretStorage;
  const auth = new GitHubAuthService("/tmp/globalStorage", mockSecrets, facade);

  return { auth, facade, getSessionSpy, secretMap, getSessionCalls, getGhChecks: () => ghChecks };
}

describe("GitHubAuthService", () => {
  it("never prompts during silent resolution and follows auto fallback order", async () => {
    const validPat = "ghp_1234567890abcdefghij1234";

    // 1. All unavailable -> none
    const { auth: a1, getSessionCalls: calls1 } = createTestAuth();
    expect(await a1.resolveSilent("auto")).toEqual({ provider: "none" });
    expect(calls1.every((c) => c.options.silent === true)).toBe(true);

    // 2. off -> none without calling anything
    const { auth: aOff, getSessionSpy: offSpy } = createTestAuth();
    expect(await aOff.resolveSilent("off")).toEqual({ provider: "none" });
    expect(offSpy).not.toHaveBeenCalled();

    // 3. PAT fallback when vscode and ghcli are unavailable
    const { auth: aPat, secretMap } = createTestAuth();
    secretMap.set(PAT_SECRET_KEY, validPat);
    expect(await aPat.resolveSilent("auto")).toEqual({ provider: "pat", token: validPat });

    // 4. ghcli beats PAT, and caches for 5 minutes
    const ghMock = vi.fn<AuthHostFacade["checkGhCliStatus"]>(() => Promise.resolve(true));
    const { auth: aGh, secretMap: smGh } = createTestAuth({
      checkGhCliStatus: ghMock,
    });
    smGh.set(PAT_SECRET_KEY, validPat);
    expect(await aGh.resolveSilent("auto")).toEqual({ provider: "ghcli" });
    expect(await aGh.resolveSilent("auto")).toEqual({ provider: "ghcli" });
    expect(ghMock).toHaveBeenCalledTimes(1);

    // 5. vscode beats ghcli and PAT
    const { auth: aVs } = createTestAuth({
      getSession: vi.fn<AuthHostFacade["getSession"]>(() =>
        Promise.resolve({ accessToken: "gho_sessiontoken1234567890" }),
      ),
      checkGhCliStatus: vi.fn<AuthHostFacade["checkGhCliStatus"]>(() => Promise.resolve(true)),
    });
    expect(await aVs.resolveSilent("auto")).toEqual({
      provider: "vscode",
      token: "gho_sessiontoken1234567890",
    });
  });

  it("validates, stores, and clears PAT tokens without exposing them", async () => {
    const validPat = "github_pat_1234567890abcdefghij1234";
    expect(validatePatFormat(validPat)).toBe(true);
    expect(validatePatFormat("short")).toBe(false);

    const { auth, secretMap } = createTestAuth({
      showInputBox: vi.fn<AuthHostFacade["showInputBox"]>(() => Promise.resolve(validPat)),
    });

    expect(await auth.promptAndStoreToken()).toEqual({ ok: true, value: "pat" });
    expect(secretMap.get(PAT_SECRET_KEY)).toBe(validPat);
    expect(await auth.hasStoredToken()).toBe(true);

    await auth.clearToken();
    expect(secretMap.has(PAT_SECRET_KEY)).toBe(false);
    expect(await auth.hasStoredToken()).toBe(false);
  });

  it("handles interactive signIn only when explicitly requested", async () => {
    const signInSpy = vi.fn<AuthHostFacade["getSession"]>((_id, _scopes, options) => {
      if (options.createIfNone) {
        return Promise.resolve({ accessToken: "gho_interactive1234567890" });
      }
      return Promise.resolve(undefined);
    });
    const { auth } = createTestAuth({
      getSession: signInSpy,
    });

    const res = await auth.signInInteractive(false);
    expect(res).toEqual({
      ok: true,
      value: { provider: "vscode", token: "gho_interactive1234567890" },
    });
    expect(signInSpy).toHaveBeenCalledWith("github", ["read:user", "user:email"], {
      createIfNone: true,
    });

    // Cached token is returned by resolveSilent("vscode") even if silent getSession returns undefined
    expect(await auth.resolveSilent("vscode")).toEqual({
      provider: "vscode",
      token: "gho_interactive1234567890",
    });
  });
});
