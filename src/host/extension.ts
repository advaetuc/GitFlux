import * as vscode from "vscode";
import {
  COMMAND_OPEN,
  COMMAND_OPEN_FOR_SELECTION,
  COMMAND_SET_TOKEN,
  COMMAND_CLEAR_TOKEN,
  COMMAND_CLEAR_DATA,
  COMMAND_REPOS_ADD,
  REGISTERED_COMMANDS,
  VIEW_ID,
  OUTPUT_CHANNEL_NAME,
} from "./ids";
import { CommitPanelProvider } from "./panelProvider";
import { handleTerminalClosed } from "./terminal";
import { logDiag } from "./diag";
import { StateStore } from "./stateStore";
import { createGitHubAuthService } from "./githubAuth";
import { addPinnedRepo } from "./repoSet";
import { getGitApi } from "./gitApi";

export function activate(context: vscode.ExtensionContext): void {
  const outputChannel = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME);
  context.subscriptions.push(outputChannel);

  const globalStoragePath = context.globalStorageUri.fsPath;
  const stateStore = new StateStore(context.globalState);
  const authService = createGitHubAuthService(context);

  const provider = new CommitPanelProvider(context.extensionUri, outputChannel, {
    stateStore,
    authService,
    globalStoragePath,
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider),
  );

  context.subscriptions.push(
    vscode.window.onDidCloseTerminal((term) => {
      handleTerminalClosed(term);
    }),
  );

  const commandHandlers: Record<(typeof REGISTERED_COMMANDS)[number], (...args: unknown[]) => Promise<void>> = {
    [COMMAND_OPEN]: async () => {
      await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
    },
    [COMMAND_OPEN_FOR_SELECTION]: async (...args: unknown[]) => {
      if (process.env.GITFLUX_SPIKE_LOG === "1") {
        logDiag("openForSelection raw arguments", args);
      }
      await provider.handleSelection(args);
    },
    [COMMAND_SET_TOKEN]: async () => {
      const res = await authService.promptAndStoreToken();
      if (res.ok) {
        await provider.refreshIdentity();
      }
    },
    [COMMAND_CLEAR_TOKEN]: async () => {
      await authService.clearToken();
      await provider.refreshIdentity();
      await provider.refreshActivityMap();
    },
    [COMMAND_CLEAR_DATA]: async () => {
      await authService.clearToken();
      await stateStore.clearAll();
      await provider.refreshIdentity();
      await provider.refreshActivityMap();
    },
    [COMMAND_REPOS_ADD]: async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: "Add Git Repository",
      });
      const uri = picked?.[0];
      if (!uri) return;
      const gitApi = await getGitApi();
      const res = await addPinnedRepo(gitApi?.git.path ?? "git", uri.fsPath, stateStore);
      if (!res.ok) {
        void vscode.window.showErrorMessage(
          res.error === "UNSAFE_OWNERSHIP"
            ? "Repository has dubious ownership (Git safe.directory). GitFlux will not modify global Git config."
            : "Selected folder is not a Git repository.",
        );
        return;
      }
      await provider.refreshIdentity();
      await provider.refreshActivityMap();
    },
  };

  for (const cmd of REGISTERED_COMMANDS) {
    context.subscriptions.push(vscode.commands.registerCommand(cmd, commandHandlers[cmd]));
  }
}

export function deactivate(): void {}

// Export list for tests
export { REGISTERED_COMMANDS };
