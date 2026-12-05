import * as vscode from "vscode";
import * as crypto from "node:crypto";
import { isWebviewToHost } from "./messages";
import { PROTOCOL_VERSION } from "../shared/protocol";
import type {
  WebviewToHost,
  HostToWebview,
  RepoSnapshot,
  RepoSummary,
  HostEnv,
  ActionResult,
} from "../shared/protocol";
import { getGitApi, isGitVersionSupported, openExternalRepository } from "./gitApi";
import { buildRepoSnapshot, buildHeadState } from "./repoState";
import { detectShell } from "./shell";
import { runGit, executePlan, executeAmendPlan, isHeadPublished } from "./runner";
import { getRepoActivity } from "./activity";
import { buildCommitPlan, buildAmendPlan } from "../core/plan";
import { renderShell } from "../core/shellRender";
import { sendCommandToTerminal, getEffectiveAutoRun } from "./terminal";
import { resolveSelection, extractUrisFromArgs } from "./resourceResolver";
import {
  CONFIG_SHELL,
  CONFIG_WORKING_HOURS_START,
  CONFIG_WORKING_HOURS_END,
  CONFIG_PUSH_DEFAULT_ENABLED,
  CONFIG_GITHUB_PROVIDER,
  CONFIG_IDENTITY_EXTRA_EMAILS,
  CONFIG_IDENTITY_REQUIRE_VERIFIED,
  CONFIG_REPOS_SCAN_ROOTS,
  CONFIG_REPOS_SCAN_MAX_DEPTH,
  CONFIG_BULK_MAX_COMMITS,
  COMMAND_REPOS_ADD,
  VIEW_ID,
} from "./ids";
import type { ActivityData, HeadState, ShellKind, ShellSetting } from "../core/types";
import type { API as GitAPI, Repository } from "./vendor/git";
import { buildConfirmationKey, inspectIdentity } from "./identityService";
import { buildActivityData, checkReposEligibility } from "./activityService";
import {
  executeBulkPlan,
  getUndoableRuns,
  listBulkRepoOptions,
  parseWorkingWindow,
  planBulkFromDraft,
  readBulkRunRecords,
  undoBulkRun,
} from "./bulkRunner";
import { discoverRepos, ensureRepoWriteConsent } from "./repoSet";
import type { BulkRepoOption } from "../shared/protocol";
import type { GitHubAuthService, ProviderSetting } from "./githubAuth";
import type { StateStore } from "./stateStore";

export function resolveEffectiveShell(
  draftShell: ShellSetting,
  configShell: ShellSetting,
  detected: string,
): ShellKind | "none" {
  if (draftShell !== "auto") return draftShell;
  if (configShell !== "auto") return configShell;
  if (detected !== "unsupported") return detected as ShellKind;
  return "none";
}

export class CommitPanelProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView | undefined;
  private activeRepoId?: string | undefined;
  private pendingPreselect?: { repoId: string; paths: readonly string[]; droppedCount: number } | undefined;
  private readonly activeRuns = new Map<string, AbortController>();
  private gitVersionOk = true;
  private webviewReady = false;
  private gitApi?: GitAPI | undefined;
  private readonly gitSubscriptions: vscode.Disposable[] = [];
  private readonly repoSubscriptions = new Map<string, vscode.Disposable>();
  private readonly repoDebounceTimers = new Map<string, NodeJS.Timeout>();
  private lastActivityData?: ActivityData | undefined;
  private lastBulkOptions: readonly BulkRepoOption[] = [];
  private readonly bulkAborts = new Map<string, AbortController>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly outputChannel: vscode.OutputChannel,
    private readonly v2Deps?: {
      readonly stateStore?: StateStore;
      readonly authService?: GitHubAuthService;
      readonly globalStoragePath?: string;
    },
  ) {
    void this.initGit();
  }

  private async inspectRepoIdentity(repo: Repository, includeRemotes = true, runPublicProbe = false) {
    if (!this.v2Deps?.stateStore || !this.v2Deps.authService) {
      throw new Error("v2Deps missing");
    }
    const gitApi = this.gitApi ?? (await getGitApi());
    const cfg = vscode.workspace.getConfiguration();
    const providerSetting = cfg.get<ProviderSetting>(CONFIG_GITHUB_PROVIDER, "auto");
    const remoteUrls = includeRemotes
      ? repo.state.remotes
          .flatMap((r) => [r.fetchUrl, r.pushUrl])
          .filter((u): u is string => typeof u === "string" && u.length > 0)
      : [];
    const head = buildHeadState(repo);
    return inspectIdentity({
      gitPath: gitApi?.git.path ?? "git",
      repoRoot: repo.rootUri.fsPath,
      remoteUrls,
      ...(head.kind === "branch" ? { currentBranch: head.name } : {}),
      providerSetting,
      authService: this.v2Deps.authService,
      stateStore: this.v2Deps.stateStore,
      globalStoragePath: this.v2Deps.globalStoragePath ?? repo.rootUri.fsPath,
      runPublicProbe,
    });
  }

  public async refreshIdentity(runPublicProbe = false): Promise<void> {
    if (!this.webviewReady || !this.v2Deps?.stateStore || !this.v2Deps.authService) {
      return;
    }
    const gitApi = this.gitApi ?? (await getGitApi());
    const repo = this.getActiveRepository(gitApi);
    if (!repo) return;

    const report = await this.inspectRepoIdentity(repo, true, runPublicProbe);

    this.postMessage({
      type: "identity.report",
      repoId: repo.rootUri.fsPath,
      report,
    });
  }

  private getRepoInputs(gitApi: GitAPI | undefined | null) {
    const cfg = vscode.workspace.getConfiguration();
    return {
      cfg,
      maxCommits: cfg.get<number>(CONFIG_BULK_MAX_COMMITS, 60),
      window: parseWorkingWindow(
        cfg.get<string>(CONFIG_WORKING_HOURS_START, "09:30"),
        cfg.get<string>(CONFIG_WORKING_HOURS_END, "18:30"),
      ),
      gitPath: gitApi?.git.path ?? "git",
      workspaceRoots: (gitApi?.repositories ?? []).map((r) => r.rootUri.fsPath),
      scanRoots: cfg.get<readonly string[]>(CONFIG_REPOS_SCAN_ROOTS, []),
      scanMaxDepth: cfg.get<number>(CONFIG_REPOS_SCAN_MAX_DEPTH, 3),
      pinnedRoots: this.v2Deps?.stateStore?.getPinnedRepos() ?? [],
    };
  }

  public async refreshActivityMap(): Promise<void> {
    if (!this.webviewReady || !this.v2Deps?.stateStore || !this.v2Deps.authService) {
      return;
    }
    const gitApi = this.gitApi ?? (await getGitApi());
    const { cfg, gitPath, workspaceRoots, scanRoots, scanMaxDepth, pinnedRoots } = this.getRepoInputs(gitApi);

    try {
      const data = await buildActivityData({
        gitPath,
        workspaceRoots,
        scanRoots,
        pinnedRoots,
        scanMaxDepth,
        extraEmails: cfg.get<readonly string[]>(CONFIG_IDENTITY_EXTRA_EMAILS, []),
        providerSetting: cfg.get<ProviderSetting>(CONFIG_GITHUB_PROVIDER, "auto"),
        authService: this.v2Deps.authService,
        stateStore: this.v2Deps.stateStore,
        globalStoragePath: this.v2Deps.globalStoragePath ?? workspaceRoots[0] ?? "",
        onProgress: (completed, total, repoName) => {
          this.postMessage({ type: "activity.progress", completed, total, repoName });
        },
      });
      this.lastActivityData = data;
      this.postMessage({ type: "activity.data", data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.postMessage({ type: "activity.error", message: msg });
    }
  }

  public async initGit(): Promise<GitAPI | undefined> {
    if (this.gitApi) {
      return this.gitApi;
    }
    const gitApi = await getGitApi();
    if (!gitApi) return undefined;
    this.gitApi = gitApi;

    try {
      const vRes = await runGit(gitApi.git.path, ["--version"], { cwd: process.cwd() });
      this.gitVersionOk = isGitVersionSupported(vRes.stdout);
    } catch {
      this.gitVersionOk = false;
    }

    this.gitSubscriptions.push(
      gitApi.onDidChangeState(() => {
        void this.handleGitStateChanged();
      }),
      gitApi.onDidOpenRepository((repo) => {
        void this.handleRepoOpened(repo);
      }),
      gitApi.onDidCloseRepository((repo) => {
        void this.handleRepoClosed(repo);
      }),
    );

    for (const repo of gitApi.repositories) {
      this.subscribeToRepo(repo);
    }

    return gitApi;
  }

  private subscribeToRepo(repo: Repository): void {
    const repoId = repo.rootUri.fsPath;
    if (this.repoSubscriptions.has(repoId)) return;

    const sub = repo.state.onDidChange(() => {
      this.debounceRepoStateChange(repo);
    });
    this.repoSubscriptions.set(repoId, sub);
  }

  private unsubscribeFromRepo(repoId: string): void {
    const sub = this.repoSubscriptions.get(repoId);
    if (sub) {
      sub.dispose();
      this.repoSubscriptions.delete(repoId);
    }
    const timer = this.repoDebounceTimers.get(repoId);
    if (timer) {
      clearTimeout(timer);
      this.repoDebounceTimers.delete(repoId);
    }
  }

  private debounceRepoStateChange(repo: Repository): void {
    const repoId = repo.rootUri.fsPath;
    const existing = this.repoDebounceTimers.get(repoId);
    if (existing) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      this.repoDebounceTimers.delete(repoId);
      void this.handleRepoStateChanged(repo);
    }, 250);
    this.repoDebounceTimers.set(repoId, timer);
  }

  private async handleRepoStateChanged(repo: Repository): Promise<void> {
    const repoId = repo.rootUri.fsPath;
    if (!this.activeRepoId) {
      this.activeRepoId = repoId;
      if (this.view && this.webviewReady) await this.sendFullInit();
      return;
    }
    if (this.activeRepoId === repoId && this.view && this.webviewReady) {
      const snapshot = await buildRepoSnapshot(repo, repoId, undefined, this.gitApi?.git.path);
      this.postMessage({ type: "snapshot", snapshot });
      void this.pushActivity(repo, snapshot.head);
    }
  }

  private async handleRepoOpened(repo: Repository): Promise<void> {
    this.subscribeToRepo(repo);
    if (!this.activeRepoId) {
      this.activeRepoId = repo.rootUri.fsPath;
    }
    if (this.view && this.webviewReady) {
      await this.sendFullInit();
    }
  }

  private async handleRepoClosed(repo: Repository): Promise<void> {
    const repoId = repo.rootUri.fsPath;
    this.unsubscribeFromRepo(repoId);
    if (this.activeRepoId === repoId) {
      const nextRepo = this.gitApi?.repositories.find((r) => r.rootUri.fsPath !== repoId);
      this.activeRepoId = nextRepo ? nextRepo.rootUri.fsPath : undefined;
    }
    if (this.view && this.webviewReady) {
      await this.sendFullInit();
    }
  }

  private async handleGitStateChanged(): Promise<void> {
    if (this.view && this.webviewReady) {
      await this.sendFullInit();
    }
  }

  private async sendFullInit(): Promise<void> {
    const gitApi = await this.initGit();
    const { kind: detectedKind, wslStyle } = detectShell(vscode.env.shell);
    const env = this.getHostEnv(detectedKind, wslStyle);

    const repos: RepoSummary[] = (gitApi?.repositories ?? []).map((r) => ({
      repoId: r.rootUri.fsPath,
      name: r.rootUri.fsPath.split("/").pop() || r.rootUri.fsPath,
    }));

    const activeRepo = this.getActiveRepository(gitApi);
    let snapshot: RepoSnapshot | undefined;
    if (activeRepo) {
      snapshot = await buildRepoSnapshot(activeRepo, activeRepo.rootUri.fsPath);
      this.activeRepoId = activeRepo.rootUri.fsPath;
    } else {
      this.activeRepoId = undefined;
    }

    this.postMessage({
      type: "init",
      protocolVersion: PROTOCOL_VERSION,
      env,
      repos,
      ...(this.activeRepoId ? { activeRepoId: this.activeRepoId } : {}),
      ...(snapshot ? { snapshot } : {}),
    });
  }

  public async resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): Promise<void> {
    void _context;
    void _token;
    this.webviewReady = false;
    this.view = webviewView;

    if ("onDidDispose" in webviewView && typeof webviewView.onDidDispose === "function") {
      webviewView.onDidDispose(() => {
        this.webviewReady = false;
        this.view = undefined;
      });
    }

    webviewView.webview.options = {
      enableScripts: true,
      enableCommandUris: false,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "dist", "webview")],
    };

    const nonce = crypto.randomBytes(16).toString("base64");
    webviewView.webview.html = this.getHtmlForWebview(webviewView.webview, nonce);

    webviewView.webview.onDidReceiveMessage(async (data: unknown) => {
      if (!isWebviewToHost(data)) {
        this.outputChannel.appendLine("Rejected malformed webview message.");
        return;
      }
      try {
        await this.handleMessage(data);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.outputChannel.appendLine(`Error in ${data.type}: ${msg}`);
        void vscode.window.showErrorMessage(`GitFlux: ${msg}`);
      }
    });

    await this.initGit();
  }

  public async handleSelection(args: unknown[]): Promise<void> {
    const gitApi = await this.initGit();
    if (!gitApi) return;

    if (gitApi.repositories.length === 0) {
      const uris = extractUrisFromArgs(args);
      for (const uri of uris) {
        try {
          await gitApi.openRepository(uri);
        } catch {
          // ignore
        }
      }
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        try {
          await gitApi.openRepository(folder.uri);
        } catch {
          // ignore
        }
      }
    }

    const initialResolve = resolveSelection(gitApi, args);
    if (!initialResolve.repo) {
      await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
      return;
    }

    const repo = initialResolve.repo;
    const repoId = repo.rootUri.fsPath;
    this.activeRepoId = repoId;

    const snapshot = await buildRepoSnapshot(repo, repoId);
    const resolved = resolveSelection(gitApi, args, snapshot.files.map((f) => f.path));

    const mappedPaths = resolved.paths.map((p) => {
      const match = snapshot.files.find((f) => f.oldPath === p);
      return match ? match.path : p;
    });
    const finalPaths = Array.from(new Set(mappedPaths));

    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);

    if (this.view && this.webviewReady) {
      this.postMessage({ type: "snapshot", snapshot });
      this.postMessage({
        type: "preselect",
        repoId,
        paths: finalPaths,
        droppedCount: resolved.droppedCount,
      });
    } else {
      this.pendingPreselect = {
        repoId,
        paths: finalPaths,
        droppedCount: resolved.droppedCount,
      };
    }
  }

  public dispose(): void {
    for (const d of this.gitSubscriptions) {
      d.dispose();
    }
    this.gitSubscriptions.length = 0;
    for (const [, sub] of this.repoSubscriptions) {
      sub.dispose();
    }
    this.repoSubscriptions.clear();
    for (const [, timer] of this.repoDebounceTimers) {
      clearTimeout(timer);
    }
    this.repoDebounceTimers.clear();
  }

  private postMessage(msg: HostToWebview): void {
    if (this.view) {
      void this.view.webview.postMessage(msg);
    }
  }

  private async pushActivity(repo: Repository, head: HeadState, headSha?: string): Promise<void> {
    try {
      if (!this.view || !this.webviewReady) return;
      const gitApi = this.gitApi ?? (await getGitApi());
      const repoId = repo.rootUri.fsPath;
      const activity = await getRepoActivity({
        gitPath: gitApi?.git.path ?? "git",
        repoRoot: repoId,
        repoId,
        head,
        ...(headSha ? { headSha } : {}),
      });
      this.postMessage({
        type: "activity",
        repoId,
        ...(activity.email ? { email: activity.email } : {}),
        dayCounts: activity.dayCounts,
      });
    } catch {
      // ignore
    }
  }

  private getHostEnv(detectedKind: string, isWsl: boolean): HostEnv {
    const config = vscode.workspace.getConfiguration();
    const shellSetting = config.get<ShellSetting>(CONFIG_SHELL, "auto");
    const start = config.get<string>(CONFIG_WORKING_HOURS_START, "09:30");
    const end = config.get<string>(CONFIG_WORKING_HOURS_END, "18:30");
    const pushDefault = config.get<boolean>(CONFIG_PUSH_DEFAULT_ENABLED, false);
    const autoRun = getEffectiveAutoRun();

    const effective = resolveEffectiveShell(shellSetting, shellSetting, detectedKind);
    const sendToTerminalAvailable =
      detectedKind !== "unsupported" && effective === detectedKind;

    const platform =
      process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";

    return {
      platform,
      detectedShell: detectedKind as HostEnv["detectedShell"],
      shellSetting,
      includeRepoDirInCopy: !isWsl,
      sendToTerminalAvailable,
      workingHours: { start, end },
      pushDefaultEnabled: pushDefault,
      autoRun,
      gitVersionOk: this.gitVersionOk,
    };
  }

  private async handleMessage(msg: WebviewToHost): Promise<void> {
    const gitApi = await getGitApi();
    const { kind: detectedKind, wslStyle } = detectShell(vscode.env.shell);
    const env = this.getHostEnv(detectedKind, wslStyle);

    switch (msg.type) {
      case "ready": {
        this.webviewReady = true;
        if (msg.protocolVersion !== PROTOCOL_VERSION) {
          this.outputChannel.appendLine(`Protocol version mismatch: expected ${String(PROTOCOL_VERSION)}, got ${String(msg.protocolVersion)}`);
          void vscode.window.showErrorMessage(
            `GitFlux protocol error: expected version ${String(PROTOCOL_VERSION)}, got ${String(msg.protocolVersion)}. Please reload VS Code.`,
          );
          return;
        }

        if (this.pendingPreselect) {
          this.activeRepoId = this.pendingPreselect.repoId;
        }

        await this.sendFullInit();

        const activeRepo = this.getActiveRepository(gitApi);
        if (activeRepo) {
          void this.pushActivity(activeRepo, buildHeadState(activeRepo));
          void this.refreshIdentity();
        }

        if (this.pendingPreselect) {
          const pre = this.pendingPreselect;
          this.pendingPreselect = undefined;
          const preRepo = gitApi?.repositories.find((r) => r.rootUri.fsPath === pre.repoId);
          if (preRepo) {
            const preSnapshot = await buildRepoSnapshot(preRepo, pre.repoId);
            this.postMessage({ type: "snapshot", snapshot: preSnapshot });
            this.postMessage({
              type: "preselect",
              repoId: pre.repoId,
              paths: pre.paths,
              droppedCount: pre.droppedCount,
            });
          }
        }
        break;
      }

      case "selectRepo": {
        const repo = gitApi?.repositories.find((r) => r.rootUri.fsPath === msg.repoId);
        if (repo) {
          this.activeRepoId = msg.repoId;
          const snapshot = await buildRepoSnapshot(repo, msg.repoId);
          this.postMessage({ type: "snapshot", snapshot });
          void this.pushActivity(repo, snapshot.head);
          void this.refreshIdentity();
        }
        break;
      }

      case "initRepository": {
        await vscode.commands.executeCommand("git.init");
        await this.sendFullInit();
        break;
      }

      case "copy":
      case "sendToTerminal": {
        await this.handleShellAction(msg.type, msg.requestId, msg.draft, env, gitApi);
        break;
      }

      case "run": {
        const repo = gitApi?.repositories.find((r) => r.rootUri.fsPath === msg.draft.repoId);
        if (!repo) {
          this.postResultError(msg.requestId, "INTERNAL", "Repository not found");
          return;
        }

        const freshSnapshot = await buildRepoSnapshot(repo, msg.draft.repoId);
        const planRes = buildCommitPlan({
          repoRoot: freshSnapshot.repoRoot,
          head: freshSnapshot.head,
          remotes: freshSnapshot.remotes,
          blockers: freshSnapshot.blockers,
          files: freshSnapshot.files,
          selectedPaths: msg.draft.paths,
          message: msg.draft.message,
          when: msg.draft.when,
          push: msg.draft.push,
        });

        if (!planRes.ok) {
          this.postResultError(msg.requestId, planRes.error.code, planRes.error.detail);
          return;
        }

        if (!gitApi) {
          this.postResultError(msg.requestId, "INTERNAL", "Git API unavailable");
          return;
        }

        const requireVerified = vscode.workspace
          .getConfiguration()
          .get<boolean>(CONFIG_IDENTITY_REQUIRE_VERIFIED, false);
        if (requireVerified && this.v2Deps?.stateStore && this.v2Deps.authService) {
          const idReport = await this.inspectRepoIdentity(repo, true);
          if (idReport.verdict !== "VERIFIED" && !idReport.confirmed) {
            this.postResultError(
              msg.requestId,
              "IDENTITY_NOT_VERIFIED",
              "Commit identity is not verified or confirmed (gitflux.identity.requireVerified is enabled).",
            );
            return;
          }
        }

        const result = await this.runWithAbort(msg.requestId, (signal) =>
          executePlan(
            gitApi.git.path,
            repo,
            msg.draft.repoId,
            planRes.value,
            (step, status) => {
              this.postMessage({ type: "progress", requestId: msg.requestId, step, status });
            },
            signal,
          ),
        );
        await this.finishRepoRun(
          msg.requestId,
          repo,
          msg.draft.repoId,
          gitApi.git.path,
          result,
          (sha) => `Committed ${sha.slice(0, 7)} at ${planRes.value.timestamp.iso}`,
        );
        break;
      }

      case "amendHead": {
        const repo = gitApi?.repositories.find((r) => r.rootUri.fsPath === msg.draft.repoId);
        if (!repo) {
          this.postResultError(msg.requestId, "INTERNAL", "Repository not found");
          return;
        }

        if (!gitApi) {
          this.postResultError(msg.requestId, "INTERNAL", "Git API unavailable");
          return;
        }

        // Re-build fresh snapshot + re-run isHeadPublished at execution time (never trust cached state)
        const freshSnapshot = await buildRepoSnapshot(repo, msg.draft.repoId, undefined, gitApi.git.path);
        const isPublished = await isHeadPublished(gitApi.git.path, repo.rootUri.fsPath);

        const planRes = buildAmendPlan({
          repoRoot: freshSnapshot.repoRoot,
          head: freshSnapshot.head,
          blockers: freshSnapshot.blockers,
          when: msg.draft.when,
          isPublished,
        });

        if (!planRes.ok) {
          this.postResultError(msg.requestId, planRes.error.code, planRes.error.detail);
          return;
        }

        const result = await this.runWithAbort(msg.requestId, (signal) =>
          executeAmendPlan(
            gitApi.git.path,
            repo,
            msg.draft.repoId,
            planRes.value,
            (step, status) => {
              this.postMessage({ type: "progress", requestId: msg.requestId, step, status });
            },
            signal,
          ),
        );
        await this.finishRepoRun(
          msg.requestId,
          repo,
          msg.draft.repoId,
          gitApi.git.path,
          result,
          (sha) => `Rewrote the date of local commit ${sha.slice(0, 7)}.`,
        );
        break;
      }

      case "cancel": {
        const controller = this.activeRuns.get(msg.requestId);
        if (controller) {
          controller.abort();
        }
        break;
      }

      case "tab": {
        if (msg.tab === "identity") {
          void this.refreshIdentity();
        } else if (msg.tab === "activity") {
          void this.refreshActivityMap();
        } else if (msg.tab === "bulk") {
          void this.handleBulkLoad();
        }
        break;
      }

      case "bulk.load": {
        await this.handleBulkLoad();
        break;
      }

      case "bulk.preview": {
        const { maxCommits, window } = this.getRepoInputs(undefined);
        const res = planBulkFromDraft({
          draft: msg.draft,
          repoOptions: this.lastBulkOptions,
          activityData: this.lastActivityData,
          maxCommits,
          window,
        });
        if (!res.ok) {
          this.postMessage({
            type: "bulk.previewResult",
            result: { ok: false, code: res.error.code, message: res.error.message },
          });
          return;
        }
        const nameByKey = new Map(this.lastBulkOptions.map((r) => [r.repoKey, r.name]));
        this.postMessage({
          type: "bulk.previewResult",
          result: {
            ok: true,
            planHash: res.value.planHash,
            totalCommits: res.value.totalCommits,
            usedDays: res.value.usedDays,
            rows: res.value.commits.map((c) => ({
              repoKey: c.repoKey,
              repoName: nameByKey.get(c.repoKey) ?? c.repoKey,
              path: c.paths[c.paths.length - 1] ?? "",
              day: c.day,
              iso: c.timestamp.iso,
              subject: c.message.paragraphs[0],
            })),
            warnings: [],
          },
        });
        break;
      }

      case "bulk.run": {
        await this.handleBulkRun(msg.requestId, msg.draft, msg.expectedPlanHash);
        break;
      }

      case "bulk.undo": {
        if (!this.v2Deps?.stateStore) return;
        const records = readBulkRunRecords(this.v2Deps.stateStore);
        const target = records.find((r) => r.runId === msg.runId);
        if (!target) {
          this.postMessage({
            type: "bulk.undoResult",
            ok: false,
            runId: msg.runId,
            message: "Unknown bulk run ID.",
          });
          break;
        }
        const gitApiLocal = this.gitApi ?? (await getGitApi());
        const repoMap = new Map<string, Repository>();
        if (gitApiLocal) {
          for (const rec of target.repos) {
            const opened = await openExternalRepository(gitApiLocal, rec.repoRoot);
            if (opened) repoMap.set(rec.repoKey, opened);
          }
        }
        const undoRes = await undoBulkRun(
          gitApiLocal?.git.path ?? "git",
          repoMap,
          msg.runId,
          this.v2Deps.stateStore,
        );
        this.postMessage({
          type: "bulk.undoResult",
          ok: undoRes.ok,
          runId: msg.runId,
          message: undoRes.ok ? "Undid bulk commits." : undoRes.message,
        });
        if (undoRes.ok) this.refreshActivityAfterMutation(gitApiLocal);
        await this.handleBulkLoad();
        break;
      }

      case "bulk.cancel": {
        this.bulkAborts.get(msg.requestId)?.abort();
        break;
      }

      case "activity.refresh": {
        await this.refreshActivityMap();
        break;
      }

      case "activity.checkEligibility": {
        if (this.lastActivityData && this.v2Deps?.authService) {
          const cfg = vscode.workspace.getConfiguration();
          const providerSetting = cfg.get<ProviderSetting>(CONFIG_GITHUB_PROVIDER, "auto");
          const updatedRepos = await checkReposEligibility({
            repos: this.lastActivityData.repos,
            providerSetting,
            authService: this.v2Deps.authService,
            globalStoragePath: this.v2Deps.globalStoragePath ?? "",
          });
          const updated: ActivityData = { ...this.lastActivityData, repos: updatedRepos };
          this.lastActivityData = updated;
          this.postMessage({ type: "activity.data", data: updated });
        }
        break;
      }

      case "activity.addRepo": {
        await vscode.commands.executeCommand(COMMAND_REPOS_ADD);
        await this.refreshActivityMap();
        break;
      }

      case "activity.removeRepo": {
        if (this.v2Deps?.stateStore) {
          const target = this.lastActivityData?.repos.find((r) => r.repoKey === msg.repoKey);
          const existing = this.v2Deps.stateStore.getPinnedRepos();
          if (!target && !existing.includes(msg.repoKey)) {
            break;
          }
          const dropSet = new Set([msg.repoKey, ...(target ? [target.rootPath] : [])]);
          await this.v2Deps.stateStore.setPinnedRepos(
            existing.filter((p) => !dropSet.has(p)),
          );
          await this.refreshActivityMap();
        }
        break;
      }

      case "identity.refresh": {
        await this.refreshIdentity(false);
        break;
      }

      case "identity.publicProbe": {
        await this.refreshIdentity(true);
        break;
      }

      case "identity.signIn": {
        if (this.v2Deps?.authService) {
          const res = await this.v2Deps.authService.signInInteractive(msg.forceNew === true);
          if (res.ok) await this.setProvider("vscode");
          else void vscode.window.showErrorMessage(res.error);
          await this.refreshAuthViews();
        }
        break;
      }

      case "identity.useProvider": {
        if (msg.provider === "ghcli") this.v2Deps?.authService?.invalidateGhCache();
        await this.setProvider(msg.provider);
        await this.refreshAuthViews();
        break;
      }

      case "identity.setToken": {
        if (this.v2Deps?.authService) {
          const res = await this.v2Deps.authService.promptAndStoreToken();
          if (res.ok) {
            await this.setProvider("pat");
            await this.refreshAuthViews();
          }
        }
        break;
      }

      case "identity.clearToken": {
        if (this.v2Deps?.authService) {
          await this.v2Deps.authService.clearToken();
          if (vscode.workspace.getConfiguration().get<ProviderSetting>(CONFIG_GITHUB_PROVIDER, "auto") === "pat") {
            await this.setProvider("auto");
          }
          await this.refreshAuthViews();
        }
        break;
      }

      case "identity.confirm": {
        const repo = this.getActiveRepository(gitApi);
        if (repo && this.v2Deps?.stateStore && this.v2Deps.authService) {
          const current = await this.inspectRepoIdentity(repo, false);
          const login = msg.claimedLogin ?? current.account?.login;
          const key = buildConfirmationKey(login, current.commitIdentity.email);
          await this.v2Deps.stateStore.setIdentityConfirmed(key, msg.confirmed);
          if (msg.claimedLogin) {
            await this.v2Deps.stateStore.setClaimedLogin(msg.claimedLogin);
          }
          await this.refreshIdentity(false);
        }
        break;
      }
    }
  }

  private async handleBulkLoad(): Promise<void> {
    if (!this.webviewReady || !this.v2Deps?.stateStore) return;
    const gitApi = this.gitApi ?? (await getGitApi());
    const { maxCommits, gitPath, workspaceRoots, scanRoots, scanMaxDepth, pinnedRoots } = this.getRepoInputs(gitApi);
    const discovered = await discoverRepos({
      workspaceRoots,
      scanRoots,
      pinnedRoots,
      scanMaxDepth,
      gitPath,
      trustedRepos: new Set(this.v2Deps.stateStore.getTrustedRepos()),
    });
    const repos = await listBulkRepoOptions(gitPath, gitApi ?? undefined, discovered);
    this.lastBulkOptions = repos;
    this.postMessage({
      type: "bulk.options",
      repos,
      maxCommits,
      undoableRuns: getUndoableRuns(this.v2Deps.stateStore),
    });
  }

  private async handleShellAction(
    mode: "copy" | "sendToTerminal",
    requestId: string,
    draft: import("../shared/protocol").CommitDraft,
    env: HostEnv,
    gitApi: GitAPI | undefined,
  ): Promise<void> {
    const repo = gitApi?.repositories.find((r) => r.rootUri.fsPath === draft.repoId);
    if (!repo) {
      this.postResultError(requestId, "INTERNAL", "Repository not found");
      return;
    }

    const effective = resolveEffectiveShell(draft.shell, env.shellSetting, env.detectedShell);
    if (mode === "copy" && effective === "none") {
      this.postResultError(requestId, "UNSUPPORTED_SHELL", "Select a shell dialect");
      return;
    }
    if (mode === "sendToTerminal" && (env.detectedShell === "unsupported" || effective !== env.detectedShell)) {
      this.postResultError(
        requestId,
        "UNSUPPORTED_SHELL",
        `Shell dialect mismatch: terminal is '${env.detectedShell}' but selected is '${effective}'. Shell override applies to Copy only.`,
      );
      return;
    }

    const freshSnapshot = await buildRepoSnapshot(repo, draft.repoId);
    const planRes = buildCommitPlan({
      repoRoot: freshSnapshot.repoRoot,
      head: freshSnapshot.head,
      remotes: freshSnapshot.remotes,
      blockers: freshSnapshot.blockers,
      files: freshSnapshot.files,
      selectedPaths: draft.paths,
      message: draft.message,
      when: draft.when,
      push: draft.push,
    });
    if (!planRes.ok) {
      this.postResultError(requestId, planRes.error.code, planRes.error.detail);
      return;
    }

    const renderRes = renderShell(planRes.value, effective as ShellKind, {
      includeRepoDir: mode === "copy" ? env.includeRepoDirInCopy : false,
    });
    if (!renderRes.ok) {
      const detail =
        renderRes.error.code === "UNSAFE_CHARACTER"
          ? `Not allowed in ${effective} commands: ${renderRes.error.character}. Use Run Now or another shell.`
          : `Command too long (${String(renderRes.error.length)} / ${String(renderRes.error.limit)}).`;
      this.postResultError(requestId, renderRes.error.code, detail);
      return;
    }

    if (mode === "copy") {
      await vscode.env.clipboard.writeText(renderRes.value.singleLine);
    } else {
      sendCommandToTerminal(draft.repoId, freshSnapshot.name, freshSnapshot.repoRoot, renderRes.value.singleLine);
    }
    this.postMessage({ type: "result", requestId, result: { ok: true, action: mode } });
  }

  private async runWithAbort<T>(requestId: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ac = new AbortController();
    this.activeRuns.set(requestId, ac);
    try {
      return await fn(ac.signal);
    } finally {
      this.activeRuns.delete(requestId);
    }
  }

  private async refreshAuthViews(): Promise<void> {
    await this.refreshIdentity(false);
    if (this.lastActivityData) void this.refreshActivityMap();
  }

  private async setProvider(provider: ProviderSetting): Promise<void> {
    const cfg = vscode.workspace.getConfiguration();
    await cfg.update(CONFIG_GITHUB_PROVIDER, provider, vscode.ConfigurationTarget.Global);
  }

  private refreshActivityAfterMutation(gitApi?: GitAPI | null): void {
    const active = this.getActiveRepository(gitApi);
    if (active) void this.pushActivity(active, buildHeadState(active));
    if (this.lastActivityData) void this.refreshActivityMap();
  }

  private async finishRepoRun(
    requestId: string,
    repo: Repository,
    repoId: string,
    gitPath: string,
    result: ActionResult,
    formatSuccess: (sha: string) => string,
  ): Promise<void> {
    this.postMessage({ type: "result", requestId, result });
    try {
      const snap = await buildRepoSnapshot(repo, repoId, undefined, gitPath);
      this.postMessage({ type: "snapshot", snapshot: snap });
      if (result.ok) {
        const sha = result.action === "run" || result.action === "amendHead" ? result.commitSha : undefined;
        void this.pushActivity(repo, snap.head, sha);
        if (this.lastActivityData) void this.refreshActivityMap();
      }
    } catch {
      // ignore
    }
    if (!result.ok) {
      if (this.view && !this.view.visible) void vscode.window.showErrorMessage(result.message);
    } else if (result.action === "run" || result.action === "amendHead") {
      const sha = result.commitSha;
      void vscode.window.showInformationMessage(formatSuccess(sha), "Copy SHA").then((s) => {
        if (s === "Copy SHA") void vscode.env.clipboard.writeText(sha);
      });
    }
  }

  private postResultError(requestId: string, code: import("../core/types").ErrorCode, message: string): void {
    this.postMessage({
      type: "result",
      requestId,
      result: { ok: false, code, message, rolledBack: false },
    });
  }

  private postBulkError(
    requestId: string,
    code: import("../core/types").ErrorCode,
    message: string,
    total = 0,
  ): void {
    this.postMessage({
      type: "bulk.result",
      requestId,
      result: { ok: false, runId: "", code, message, completed: 0, total, remaining: total, pushErrors: [] },
    });
  }

  private async handleBulkRun(
    requestId: string,
    draft: import("../shared/protocol").BulkDraft,
    expectedPlanHash: string,
  ): Promise<void> {
    if (!this.v2Deps?.stateStore || !this.v2Deps.authService) return;
    const gitApi = this.gitApi ?? (await getGitApi());
    if (!gitApi) {
      this.postBulkError(requestId, "INTERNAL", "Git API unavailable.");
      return;
    }

    await this.refreshActivityMap();
    await this.handleBulkLoad();

    const { cfg, maxCommits, window } = this.getRepoInputs(gitApi);

    const planRes = planBulkFromDraft({
      draft,
      repoOptions: this.lastBulkOptions,
      activityData: this.lastActivityData,
      maxCommits,
      window,
    });

    if (!planRes.ok) {
      this.postBulkError(
        requestId,
        planRes.error.code === "TOO_MANY_COMMITS" ? "BULK_TOO_LARGE" : "INTERNAL",
        planRes.error.message,
      );
      return;
    }

    const total = planRes.value.totalCommits;
    if (planRes.value.planHash !== expectedPlanHash) {
      this.postBulkError(
        requestId,
        "BULK_PLAN_CHANGED",
        "Repository state or activity changed since preview. Please review and re-run.",
        total,
      );
      return;
    }

    const optByKey = new Map(this.lastBulkOptions.map((r) => [r.repoKey, r]));
    const selectedKeys = Array.from(new Set(planRes.value.commits.map((c) => c.repoKey)));
    const requireVerified = cfg.get<boolean>(CONFIG_IDENTITY_REQUIRE_VERIFIED, false);

    const identityLines: string[] = [];
    for (const key of selectedKeys) {
      const opt = optByKey.get(key);
      if (!opt) continue;
      const consented = await ensureRepoWriteConsent(key, opt.rootPath, opt.origin, this.v2Deps.stateStore);
      if (!consented) {
        this.postBulkError(requestId, "REPO_NOT_TRUSTED", `Write consent declined for ${opt.name}.`, total);
        return;
      }
      const idRep = await this.inspectRepoIdentity({ rootUri: vscode.Uri.file(opt.rootPath), state: { remotes: [], HEAD: undefined } } as unknown as Repository, false);
      if (requireVerified && idRep.verdict !== "VERIFIED" && !idRep.confirmed) {
        this.postBulkError(
          requestId,
          "IDENTITY_NOT_VERIFIED",
          `Commit identity for ${opt.name} is not verified or confirmed.`,
          total,
        );
        return;
      }
      identityLines.push(`${opt.name}: ${idRep.commitIdentity.email || "(unset)"} (${idRep.verdict})`);
    }

    const firstDay = planRes.value.commits[0]?.day ?? "";
    const lastDay = planRes.value.commits[planRes.value.commits.length - 1]?.day ?? "";
    const confirmMsg = `Create ${String(total)} commits across ${String(selectedKeys.length)} repo(s) (${firstDay}..${lastDay})?\n\n${identityLines.join("\n")}\n\nHooks will run.`;
    const choice = await vscode.window.showWarningMessage(confirmMsg, { modal: true }, "Create Commits");
    if (choice !== "Create Commits") {
      this.postBulkError(requestId, "CANCELLED", "Bulk run cancelled.", total);
      return;
    }

    const repoMap = new Map<string, { readonly repo: Repository; readonly name: string }>();
    for (const key of selectedKeys) {
      const opt = optByKey.get(key);
      if (!opt) continue;
      const opened = await openExternalRepository(gitApi, opt.rootPath);
      if (opened) repoMap.set(key, { repo: opened, name: opt.name });
    }

    const ac = new AbortController();
    this.bulkAborts.set(requestId, ac);
    try {
      const runResult = await executeBulkPlan({
        gitPath: gitApi.git.path,
        plan: planRes.value,
        repoMap,
        pushAfter: draft.pushAfter,
        stateStore: this.v2Deps.stateStore,
        signal: ac.signal,
        onProgress: (done, total, repoName, file) => {
          this.postMessage({ type: "bulk.progress", requestId, done, total, repoName, file });
        },
      });
      this.postMessage({ type: "bulk.result", requestId, result: runResult });
      if (runResult.completed > 0) this.refreshActivityAfterMutation(gitApi);
      await this.handleBulkLoad();
    } finally {
      this.bulkAborts.delete(requestId);
    }
  }

  private getActiveRepository(gitApi?: GitAPI | null): Repository | undefined {
    if (!gitApi || gitApi.repositories.length === 0) return undefined;
    if (this.activeRepoId) {
      const match = gitApi.repositories.find((r) => r.rootUri.fsPath === this.activeRepoId);
      if (match) return match;
    }
    return gitApi.repositories[0];
  }

  private getHtmlForWebview(webview: vscode.Webview, nonce: string): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "dist", "webview", "main.js"),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "dist", "webview", "main.css"),
    );
    const codiconUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "dist", "webview", "codicon.css"),
    );

    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';"><link rel="stylesheet" href="${codiconUri.toString()}"><link rel="stylesheet" href="${styleUri.toString()}"><title>Commit With Custom Date</title></head><body><div id="root"></div><script nonce="${nonce}" src="${scriptUri.toString()}"></script></body></html>`;
  }
}
