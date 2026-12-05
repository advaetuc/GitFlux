import { Component, type ComponentChildren } from "preact";
import { useReducer, useEffect, useRef, useState } from "preact/hooks";
import { draftReducer, initialState } from "./draftReducer";
import { getVsCodeApi } from "./vscodeApi";
import { PROTOCOL_VERSION } from "../shared/protocol";
import type { HostToWebview, Tab } from "../shared/protocol";
import { dayDiff } from "../core/utcDay";
import { RepoPicker } from "./components/RepoPicker";
import { FileList } from "./components/FileList";
import { DateTimeFields } from "./components/DateTimeFields";
import { MessageFields } from "./components/MessageFields";
import { PushFields } from "./components/PushFields";
import { CommandPreview } from "./components/CommandPreview";
import { ActionBar } from "./components/ActionBar";
import { StreakGrid } from "./components/StreakGrid";
import { ReadinessChecklist } from "./components/ReadinessChecklist";
import { TabBar } from "./components/TabBar";
import { ConfirmPill } from "./components/ConfirmPill";
import { IdentityTab } from "./components/IdentityTab";
import { ActivityTab } from "./components/ActivityTab";
import { BulkTab } from "./components/BulkTab";

let nextRequestId = 1;

interface TabErrorBoundaryProps {
  readonly children: ComponentChildren;
}

interface TabErrorBoundaryState {
  readonly errorMessage: string | undefined;
}

class TabErrorBoundary extends Component<TabErrorBoundaryProps, TabErrorBoundaryState> {
  override state: TabErrorBoundaryState = { errorMessage: undefined };

  static override getDerivedStateFromError(err: unknown): TabErrorBoundaryState {
    const message = err instanceof Error ? err.message : String(err);
    return { errorMessage: message || "Unexpected render error" };
  }

  override render() {
    if (this.state.errorMessage) {
      return (
        <div class="banner banner-error" role="alert">
          <div>Tab failed to render: {this.state.errorMessage}</div>
          <button
            type="button"
            class="btn-secondary"
            onClick={() => {
              this.setState({ errorMessage: undefined });
            }}
          >
            Retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  const [state, dispatch] = useReducer(draftReducer, initialState);
  const [bulkLookback, setBulkLookback] = useState<number | undefined>(undefined);
  const activeRequestIdRef = useRef<string | undefined>(undefined);
  const vscode = getVsCodeApi();

  useEffect(() => {
    const saved = vscode.getState() as { activeTab?: Tab } | undefined;
    const restoredTab =
      saved?.activeTab === "identity" ||
      saved?.activeTab === "commit" ||
      saved?.activeTab === "activity" ||
      saved?.activeTab === "bulk"
        ? saved.activeTab
        : undefined;
    if (restoredTab) {
      dispatch({ type: "SET_TAB", tab: restoredTab });
    }
    // Send ready handshake to host
    vscode.postMessage({ type: "ready", protocolVersion: PROTOCOL_VERSION });
    if (restoredTab === "activity" || restoredTab === "bulk") {
      vscode.postMessage({ type: "tab", tab: restoredTab });
    }

    const handleMessage = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (!data || typeof data !== "object") return;
      const msg = data as HostToWebview;

      switch (msg.type) {
        case "init":
          dispatch({
            type: "INIT",
            env: msg.env,
            repos: msg.repos,
            ...(msg.activeRepoId ? { activeRepoId: msg.activeRepoId } : {}),
            ...(msg.snapshot ? { snapshot: msg.snapshot } : {}),
          });
          break;
        case "snapshot":
          dispatch({ type: "SNAPSHOT", snapshot: msg.snapshot });
          break;
        case "preselect":
          dispatch({
            type: "PRESELECT",
            repoId: msg.repoId,
            paths: msg.paths,
            droppedCount: msg.droppedCount,
          });
          break;
        case "progress":
          if (msg.requestId === activeRequestIdRef.current) {
            dispatch({ type: "PROGRESS", step: msg.step, status: msg.status });
          }
          break;
        case "result":
          if (msg.requestId === activeRequestIdRef.current) {
            activeRequestIdRef.current = undefined;
            dispatch({ type: "RESULT", result: msg.result });
          }
          break;
        case "activity":
          dispatch({
            type: "ACTIVITY",
            repoId: msg.repoId,
            ...(msg.email !== undefined ? { email: msg.email } : {}),
            ...(msg.dayCounts !== undefined ? { dayCounts: msg.dayCounts } : {}),
          });
          break;
        case "identity.report":
          dispatch({
            type: "IDENTITY_REPORT",
            repoId: msg.repoId,
            report: msg.report,
          });
          break;
        case "activity.progress":
          dispatch({
            type: "ACTIVITY_PROGRESS",
            completed: msg.completed,
            total: msg.total,
            repoName: msg.repoName,
          });
          break;
        case "activity.data":
          dispatch({ type: "ACTIVITY_DATA", data: msg.data });
          break;
        case "activity.error":
          dispatch({ type: "ACTIVITY_ERROR", message: msg.message });
          break;
        case "bulk.options":
          dispatch({
            type: "BULK_OPTIONS",
            repos: msg.repos,
            maxCommits: msg.maxCommits,
            undoableRuns: msg.undoableRuns,
          });
          break;
        case "bulk.previewResult":
          dispatch({ type: "BULK_PREVIEW_RESULT", result: msg.result });
          break;
        case "bulk.progress":
          dispatch({
            type: "BULK_PROGRESS",
            requestId: msg.requestId,
            done: msg.done,
            total: msg.total,
            repoName: msg.repoName,
            file: msg.file,
          });
          break;
        case "bulk.result":
          dispatch({ type: "BULK_RESULT", result: msg.result });
          break;
        case "bulk.undoResult":
          dispatch({ type: "BULK_UNDO_RESULT", message: msg.message });
          break;
      }
    };

    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, []);

  // State persistence via vscode.setState
  useEffect(() => {
    vscode.setState({ draft: state.draft, activeTab: state.activeTab });
  }, [state.draft, state.activeTab, state.activeRepoId]);

  const handleSelectTab = (tab: Tab) => {
    dispatch({ type: "SET_TAB", tab });
    vscode.postMessage({ type: "tab", tab });
  };

  const handleCommit = () => {
    const requestId = `req-${String(nextRequestId++)}`;
    activeRequestIdRef.current = requestId;
    dispatch({ type: "START_RUN", step: "preflight" });
    vscode.postMessage({ type: "run", requestId, draft: state.draft });
  };

  const handleCopy = () => {
    const requestId = `req-${String(nextRequestId++)}`;
    activeRequestIdRef.current = requestId;
    vscode.postMessage({ type: "copy", requestId, draft: state.draft });
  };

  const handleSendToTerminal = () => {
    const requestId = `req-${String(nextRequestId++)}`;
    activeRequestIdRef.current = requestId;
    vscode.postMessage({ type: "sendToTerminal", requestId, draft: state.draft });
  };

  const handleAmendHead = () => {
    const requestId = `req-${String(nextRequestId++)}`;
    activeRequestIdRef.current = requestId;
    dispatch({ type: "START_RUN", step: "commit" });
    vscode.postMessage({ type: "amendHead", requestId, draft: state.draft });
  };

  const handleCancel = () => {
    if (activeRequestIdRef.current) {
      vscode.postMessage({ type: "cancel", requestId: activeRequestIdRef.current });
    }
  };

  const blockers = state.snapshot?.blockers ?? [];
  const isDetached = state.snapshot?.head.kind === "detached";

  return (
    <div class="app-container">
      <TabBar activeTab={state.activeTab} onSelectTab={handleSelectTab} />

      {/* Repo Picker (when > 1 repo) */}
      <RepoPicker
        repos={state.repos}
        activeRepoId={state.activeRepoId}
        onSelectRepo={(repoId) => {
          dispatch({ type: "SET_REPO", repoId });
          vscode.postMessage({ type: "selectRepo", repoId });
        }}
      />

      <TabErrorBoundary key={state.activeTab}>
        <div
          role="tabpanel"
          id={`panel-${state.activeTab}`}
          aria-labelledby={`tab-${state.activeTab}`}
        >
      {state.activeTab === "identity" ? (
        <IdentityTab report={state.identityReport} />
      ) : state.activeTab === "bulk" ? (
        <BulkTab
          repos={state.bulkRepos}
          maxCommits={state.bulkMaxCommits}
          undoableRuns={state.bulkUndoableRuns}
          preview={state.bulkPreview}
          progress={state.bulkProgress}
          runResult={state.bulkRunResult}
          undoNotice={state.bulkUndoNotice}
          {...(bulkLookback !== undefined ? { initialLookbackDays: bulkLookback } : {})}
        />
      ) : state.activeTab === "activity" ? (
        <ActivityTab
          data={state.activityData}
          progress={state.activityProgress}
          error={state.activityError}
          onUseDate={(day) => {
            dispatch({ type: "SET_DATE_FROM_HEAT", date: day });
            handleSelectTab("commit");
          }}
          onPlanBulk={(day) => {
            if (state.activityData) {
              const diff = Math.max(1, Math.min(366, dayDiff(state.activityData.today, day) + 1));
              setBulkLookback(diff);
            }
            handleSelectTab("bulk");
          }}
        />
      ) : (
        <>
          <ConfirmPill
            report={state.identityReport}
            onOpenIdentity={() => {
              handleSelectTab("identity");
            }}
          />

          {/* Stale Paths Notice */}
          {state.stalePathsNotice && (
            <div class="banner banner-info">
              <span class="banner-text">{state.stalePathsNotice}</span>
              <button
                type="button"
                class="banner-close"
                onClick={() => {
                  dispatch({ type: "DISMISS_STALE_NOTICE" });
                }}
              >
                ×
              </button>
            </div>
          )}

          {/* Blockers Banner */}
          {blockers.length > 0 && (
            <div class="banner banner-error">
              <span class="banner-text">
                Operation blocked: repository has active {blockers.join(", ")}.
              </span>
            </div>
          )}

          {/* Changed Files */}
      <FileList
        files={state.snapshot?.files ?? []}
        selectedPaths={state.draft.paths}
        filterText={state.filterText}
        onTogglePath={(path) => {
          dispatch({ type: "TOGGLE_PATH", path });
        }}
        onSelectAll={(select) => {
          dispatch({ type: "SELECT_ALL_PATHS", select });
        }}
        onFilterChange={(filterText) => {
          dispatch({ type: "SET_FILTER", filterText });
        }}
      />

      {/* GitHub Contribution Readiness Checklist */}
      <ReadinessChecklist email={state.activity?.email} />

      {/* Contribution Activity Streak Grid */}
      <StreakGrid
        dayCounts={state.activity?.dayCounts}
        local={state.draft.when.local}
        onSelectDate={(date) => {
          dispatch({ type: "SET_DATE_FROM_HEAT", date });
        }}
      />

      {/* Date & Time Fields */}
      <DateTimeFields
        local={state.draft.when.local}
        offsetMinutes={state.draft.when.offsetMinutes}
        offsetMode={state.offsetMode}
        workingHours={state.env.workingHours}
        onSetDate={(year, month, day) => {
          dispatch({ type: "SET_DATE", year, month, day });
        }}
        onSetTime={(hour, minute, second) => {
          dispatch({ type: "SET_TIME", hour, minute, second });
        }}
        onSetOffsetMode={(mode, offsetMinutes) => {
          dispatch({
            type: "SET_OFFSET_MODE",
            mode,
            ...(offsetMinutes !== undefined ? { offsetMinutes } : {}),
          });
        }}
        onSetOffsetMinutes={(offsetMinutes) => {
          dispatch({ type: "SET_OFFSET_MINUTES", offsetMinutes });
        }}
        onRandomWorkingHours={() => {
          dispatch({ type: "RANDOM_WORKING_HOURS" });
        }}
      />

      {/* Commit Message & Chips */}
      <MessageFields
        subject={state.draft.message.subject}
        body={state.draft.message.body}
        onSetSubject={(subject) => {
          dispatch({ type: "SET_SUBJECT", subject });
        }}
        onSetBody={(body) => {
          dispatch({ type: "SET_BODY", body });
        }}
        onApplyPrefixChip={(prefix) => {
          dispatch({ type: "APPLY_PREFIX_CHIP", prefix });
        }}
      />

      {/* Push options */}
      <PushFields
        enabled={state.draft.push.enabled}
        remote={state.draft.push.remote}
        remotes={state.snapshot?.remotes ?? []}
        disabled={isDetached}
        onSetPushEnabled={(enabled) => {
          dispatch({ type: "SET_PUSH_ENABLED", enabled });
        }}
        onSetPushRemote={(remote) => {
          dispatch({ type: "SET_PUSH_REMOTE", remote });
        }}
      />

      {/* Command Preview */}
      <CommandPreview
        shell={state.draft.shell}
        preview={state.preview}
        onSetShell={(shell) => {
          dispatch({ type: "SET_SHELL", shell });
        }}
      />

      {/* Action Bar */}
      <ActionBar
        plan={state.plan}
        warnings={state.warnings}
        selectedCount={state.draft.paths.length}
        isDetached={isDetached}
        detachedAck={state.detachedHeadAcknowledged}
        env={state.env}
        draftShell={state.draft.shell}
        inFlight={state.inFlight}
        currentStep={state.currentStep}
        lastResult={state.lastResult}
        snapshot={state.snapshot}
        when={state.draft.when}
        onCommit={handleCommit}
        onCopy={handleCopy}
        onSendToTerminal={handleSendToTerminal}
        onAmendHead={handleAmendHead}
        onCancel={handleCancel}
        onSetDetachedAck={(acknowledged) => {
          dispatch({ type: "SET_DETACHED_ACK", acknowledged });
        }}
      />
        </>
      )}
        </div>
      </TabErrorBoundary>
    </div>
  );
}
