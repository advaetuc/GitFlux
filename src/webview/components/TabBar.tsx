import type { Tab } from "../../shared/protocol";

interface TabBarProps {
  readonly activeTab: Tab;
  readonly onSelectTab: (tab: Tab) => void;
}

const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: "commit", label: "Commit" },
  { id: "bulk", label: "Bulk" },
  { id: "identity", label: "Identity" },
  { id: "activity", label: "Activity" },
];

export function TabBar({ activeTab, onSelectTab }: TabBarProps) {
  const handleKeyDown = (e: KeyboardEvent, idx: number) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const nextIdx = (idx + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length;
      const next = TABS[nextIdx];
      if (next) {
        onSelectTab(next.id);
      }
    }
  };

  return (
    <div class="tab-bar" role="tablist" aria-label="GitFlux Views">
      {TABS.map((t, idx) => {
        const selected = activeTab === t.id;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            class={`tab-btn${selected ? " tab-btn--active" : ""}`}
            onClick={() => {
              onSelectTab(t.id);
            }}
            onKeyDown={(e) => {
              handleKeyDown(e as unknown as KeyboardEvent, idx);
            }}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
