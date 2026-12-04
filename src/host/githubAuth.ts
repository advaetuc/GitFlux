import * as vscode from "vscode";
import type { ProviderId, Result } from "../core/types";
import { redactSecrets } from "./githubClient";
import { runExecutable } from "./runner";

export const PAT_SECRET_KEY = "gitflux.github.pat";
const PAT_REGEX = /^(?:ghp_|github_pat_|gho_|ghu_)?[A-Za-z0-9_]{20,255}$/;
const GITHUB_SCOPES = ["read:user", "user:email"] as const;
const GH_STATUS_TTL_MS = 5 * 60 * 1000;

export type ProviderSetting = "auto" | "vscode" | "ghcli" | "pat" | "off";

export type ResolvedAuth =
  | { readonly provider: "vscode"; readonly token: string }
  | { readonly provider: "ghcli" }
  | { readonly provider: "pat"; readonly token: string }
  | { readonly provider: "none" };

export interface AuthHostFacade {
  getSession(
    providerId: string,
    scopes: readonly string[],
    options: vscode.AuthenticationGetSessionOptions,
  ): Promise<{ readonly accessToken: string } | undefined>;
  getSecret(key: string): Promise<string | undefined>;
  storeSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
  showInputBox(options: vscode.InputBoxOptions): Promise<string | undefined>;
  checkGhCliStatus(cwd: string): Promise<boolean>;
}

function createDefaultFacade(secrets: vscode.SecretStorage): AuthHostFacade {
  return {
    async getSession(providerId, scopes, options) {
      const session = await vscode.authentication.getSession(providerId, [...scopes], options);
      return session ? { accessToken: session.accessToken } : undefined;
    },
    getSecret(key) {
      return Promise.resolve(secrets.get(key));
    },
    storeSecret(key, value) {
      return Promise.resolve(secrets.store(key, value));
    },
    deleteSecret(key) {
      return Promise.resolve(secrets.delete(key));
    },
    showInputBox(options) {
      return Promise.resolve(vscode.window.showInputBox(options));
    },
    async checkGhCliStatus(cwd) {
      const res = await runExecutable("gh", ["auth", "status", "--hostname", "github.com"], {
        cwd,
        timeoutMs: 5_000,
      });
      return res.ok;
    },
  };
}

export function validatePatFormat(token: string): boolean {
  return PAT_REGEX.test(token.trim());
}

export function createGitHubAuthService(context: vscode.ExtensionContext): GitHubAuthService {
  return new GitHubAuthService(context.globalStorageUri.fsPath, context.secrets);
}

export class GitHubAuthService {
  private readonly facade: AuthHostFacade;
  private ghStatusCache: { ok: boolean; expiresAt: number } | undefined;
  private cachedVsCodeToken: string | undefined;

  constructor(
    private readonly globalStoragePath: string,
    secrets: vscode.SecretStorage,
    facadeOverride?: AuthHostFacade,
  ) {
    this.facade = facadeOverride ?? createDefaultFacade(secrets);
  }

  private async isGhCliAvailable(): Promise<boolean> {
    const now = Date.now();
    if (this.ghStatusCache && now < this.ghStatusCache.expiresAt) {
      return this.ghStatusCache.ok;
    }
    const ok = await this.facade.checkGhCliStatus(this.globalStoragePath);
    this.ghStatusCache = { ok, expiresAt: now + GH_STATUS_TTL_MS };
    return ok;
  }

  invalidateGhCache(): void {
    this.ghStatusCache = undefined;
  }

  /**
   * Resolves the active GitHub provider silently (never prompts the user).
   */
  async resolveSilent(setting: ProviderSetting): Promise<ResolvedAuth> {
    if (setting === "off") {
      return { provider: "none" };
    }

    if (setting === "auto" || setting === "vscode") {
      try {
        const session = await this.facade.getSession("github", GITHUB_SCOPES, { silent: true });
        if (session && session.accessToken.length > 0) {
          this.cachedVsCodeToken = session.accessToken;
          return { provider: "vscode", token: session.accessToken };
        }
      } catch {
        // Silent lookup failed; continue fallback in auto mode
      }
      if (this.cachedVsCodeToken) {
        return { provider: "vscode", token: this.cachedVsCodeToken };
      }
      if (setting === "vscode") {
        return { provider: "none" };
      }
    }

    if (setting === "auto" || setting === "ghcli") {
      if (await this.isGhCliAvailable()) {
        return { provider: "ghcli" };
      }
      if (setting === "ghcli") {
        return { provider: "none" };
      }
    }

    const pat = await this.facade.getSecret(PAT_SECRET_KEY);
    if (pat && validatePatFormat(pat)) {
      return { provider: "pat", token: pat.trim() };
    }

    return { provider: "none" };
  }

  /**
   * Explicit user-initiated interactive GitHub sign-in via VS Code authentication.
   */
  async signInInteractive(forceNewSession = false): Promise<Result<ResolvedAuth, string>> {
    try {
      if (forceNewSession) {
        this.cachedVsCodeToken = undefined;
      }
      const options: vscode.AuthenticationGetSessionOptions = forceNewSession
        ? { forceNewSession: true }
        : { createIfNone: true };
      const session = await this.facade.getSession("github", GITHUB_SCOPES, options);
      if (!session || session.accessToken.length === 0) {
        return { ok: false, error: "GitHub sign-in was cancelled." };
      }
      this.cachedVsCodeToken = session.accessToken;
      return { ok: true, value: { provider: "vscode", token: session.accessToken } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: redactSecrets(msg) };
    }
  }

  /**
   * Prompts the user for a Personal Access Token via VS Code's masked InputBox and stores it
   * in SecretStorage. Never returns or logs the token.
   */
  async promptAndStoreToken(): Promise<Result<ProviderId, "CANCELLED" | "INVALID_TOKEN">> {
    const raw = await this.facade.showInputBox({
      title: "GitFlux: GitHub Personal Access Token",
      prompt: "Enter a GitHub PAT (read:user, user:email). Stored only in VS Code SecretStorage.",
      password: true,
      ignoreFocusOut: true,
      validateInput: (val) =>
        validatePatFormat(val) ? undefined : "Invalid GitHub token format.",
    });

    if (raw === undefined) {
      return { ok: false, error: "CANCELLED" };
    }
    const trimmed = raw.trim();
    if (!validatePatFormat(trimmed)) {
      return { ok: false, error: "INVALID_TOKEN" };
    }

    await this.facade.storeSecret(PAT_SECRET_KEY, trimmed);
    return { ok: true, value: "pat" };
  }

  async clearToken(): Promise<void> {
    await this.facade.deleteSecret(PAT_SECRET_KEY);
  }

  async hasStoredToken(): Promise<boolean> {
    const pat = await this.facade.getSecret(PAT_SECRET_KEY);
    return typeof pat === "string" && pat.length > 0;
  }
}
