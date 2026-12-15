import { Activity, Bot, Building2, ChartNoAxesColumn, ChevronUp, LoaderCircle, MessagesSquare, PanelLeft, PanelsTopLeft, Radio, RefreshCw, Unplug, Users, Workflow } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { useConsoleSelection } from "./console-selection";
import { MenuButton } from "./menu-button";
import styles from "./desktop-navigation.module.css";

const destinations = [
  { id: "building", label: "Building", icon: Building2 },
  { id: "conversations", label: "Conversations", icon: MessagesSquare },
  { id: "activity", label: "Activity", icon: Activity },
  { id: "subagents", label: "Subagents", icon: Users },
  { id: "console", label: "Full Console", icon: PanelsTopLeft },
  { id: "flows", label: "Flows", icon: Workflow },
  { id: "agents", label: "Agents", icon: Bot },
  { id: "usage", label: "Usage", icon: ChartNoAxesColumn }
] as const;

export type DesktopDestination = typeof destinations[number]["id"] | "office";

export function isDesktopDestination(value: unknown): value is DesktopDestination {
  return value === "office" || destinations.some(destination => destination.id === value);
}

const connectionStates = {
  live: { label: "Connected", icon: Radio },
  connecting: { label: "Connecting", icon: LoaderCircle },
  offline: { label: "Offline", icon: Unplug }
};

function ConnectionMenu() {
  const { connection, refreshCurrentScreen } = useConsoleSelection();
  const { label, icon: Icon } = connectionStates[connection];
  const version = window.__AGENT_CONTROL_VERSION__;
  return <div className={styles.footer} data-state={connection}>
    <span className="sr-only" role="status">{label}</span>
    <MenuButton className={styles.connection} panelClassName={styles.connectionPanel}
      label={"Connection · " + label} trigger={<>
        <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
        <span>{label}</span>
        <ChevronUp size={14} aria-hidden="true" />
      </>}>
      <div className={styles.identity}>
        <strong>Agent Control</strong>
        {version && <small>v{version}</small>}
        <span>{label}</span>
      </div>
      <button type="button" onClick={refreshCurrentScreen}><RefreshCw size={14} aria-hidden="true" />Refresh view</button>
    </MenuButton>
  </div>;
}

export function DesktopNavigation({ screen, onNavigate }: {
  screen: string;
  onNavigate: (destination: DesktopDestination) => void;
}) {
  const windows = window.__AGENT_CONTROL_PLATFORM__ === "windows";
  const mac = window.__AGENT_CONTROL_PLATFORM__ === "macos";
  const [compact] = useState(() => window.matchMedia("(max-width: 1040px)"));
  const [collapsed, setCollapsed] = useState(() => compact.matches);
  useEffect(() => {
    const resize = () => setCollapsed(compact.matches);
    compact.addEventListener("change", resize);
    return () => compact.removeEventListener("change", resize);
  }, [compact]);
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  return <>
    <div className={styles.titlebar} data-collapsed={collapsed} data-tauri-drag-region={mac ? "" : undefined}>
      <button type="button" className="desktop-sidebar-toggle" aria-label={toggleLabel} title={toggleLabel} aria-expanded={!collapsed}
        aria-controls="desktop-navigation" onClick={() => setCollapsed(!collapsed)}>
        <PanelLeft size={20} aria-hidden="true" />
      </button>
      {screen !== "office" && <span data-tauri-drag-region={mac ? "" : undefined}>
        {destinations.find(item => item.id === screen)?.label}
      </span>}
    </div>
    <aside id="desktop-navigation" className={styles.rail} data-collapsed={collapsed} data-tauri-drag-region={mac ? "" : undefined}>
      <nav aria-label="Agent Control screens">
        {destinations.map(({ id, label, icon: Icon }, index) => {
          const shortcut = (windows ? "Ctrl+" : "⌘") + (index + 1);
          const ariaShortcut = (windows ? "Control+" : "Meta+") + (index + 1);
          const active = screen === id || (screen === "office" && id === "building");
          return <Fragment key={id}>
            {(index === 2 || index === 5) && <hr />}
            <button type="button" onClick={() => onNavigate(id)} aria-current={active ? "page" : undefined}
              aria-label={label} aria-keyshortcuts={ariaShortcut} title={label + " (" + shortcut + ")"}>
              <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
              <span>{label}</span>
              <kbd aria-hidden="true">{shortcut}</kbd>
            </button>
          </Fragment>;
        })}
      </nav>
      <ConnectionMenu />
    </aside>
  </>;
}
