"use client";

import { ArrowLeft, Building2, Activity, ChartNoAxesColumn, Settings, Users, RefreshCw, Maximize2, LoaderCircle, ExternalLink } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ConsoleSelectionProvider, useConsoleSelection } from "./console-selection";
import { ConsoleShell } from "./console-shell";
import { FlowsShell } from "./flows-shell";
import { SubagentsShell } from "./subagents-shell";
import { AgentsShell } from "./agents-shell";
import { OfficeShell } from "./office-shell";
import { OfficeUsage } from "./office-usage";
import { ActivityShell } from "./activity-shell";
import type { SettingsSection } from "./settings-navigation";
import { getMcpAppClient, shouldTryMcpApp, subscribeMcpConsoleState } from "@/lib/mcp-app";
import { useBrowserOfficeControl } from "./browser-office-control";
import { desktopConversationHash, desktopWindow, readDesktopConversation, type DesktopConversation, type DesktopWindow } from "@/lib/desktop-console";
import { DesktopNavigation, isDesktopDestination, type DesktopDestination } from "./desktop-navigation";

type Screen = "office" | "conversations" | "activity" | "usage" | "console" | "subagents" | SettingsSection;

export function ScreenRouter() {
  const [screen, setScreen] = useState<Screen | null>(null);
  const [desktop, setDesktop] = useState<DesktopWindow>();
  const [desktopChat, setDesktopChat] = useState<DesktopConversation>();
  const [sceneRequest, setSceneRequest] = useState<{ outside: boolean }>();
  const finishSceneRequest = useCallback(() => setSceneRequest(undefined), []);
  const lastSettingsSection = useRef<SettingsSection>("agents");
  const selectScreen = useCallback((next: Screen) => {
    if (next === "agents" || next === "flows") lastSettingsSection.current = next;
    setScreen(next);
  }, []);
  const navigate = useCallback((next: Screen) => {
    selectScreen(next);
    try { window.location.hash = `/${next}`; } catch { /* Opaque host. */ }
  }, [selectScreen]);
  const openOffice = useCallback(() => navigate("office"), [navigate]);
  const browserOffice = useBrowserOfficeControl(screen, openOffice);
  const openDesktopChat = useCallback((target: DesktopConversation) => {
    setDesktopChat(target);
    selectScreen("conversations");
    window.location.hash = desktopConversationHash(target);
  }, [selectScreen]);
  const recordDesktopChat = useCallback((target: DesktopConversation) => {
    window.history.replaceState(window.history.state, "", desktopConversationHash(target));
  }, []);
  const navigateDesktop = useCallback((next: DesktopDestination) => {
    if (next === "building" || next === "office") {
      setSceneRequest({ outside: next === "building" });
      openOffice();
    } else if (next === "conversations") {
      if (window.location.hash.split("?")[0] !== "#/conversations") openDesktopChat({});
    } else navigate(next);
  }, [navigate, openOffice, openDesktopChat]);
  useEffect(() => {
    if (desktop !== "main") return;
    const onCommand = (event: Event) => {
      if (event instanceof CustomEvent && isDesktopDestination(event.detail)) navigateDesktop(event.detail);
    };
    window.addEventListener("agent-control:navigate", onCommand);
    return () => window.removeEventListener("agent-control:navigate", onCommand);
  }, [desktop, navigateDesktop]);
  useEffect(() => {
    const mode = desktopWindow();
    setDesktop(mode);
    const syncScreen = () => {
      const { hash, search } = window.location;
      const route = mode ? hash.slice(2).split("?")[0] : hash.slice(2);
      if (mode === "chat" || (mode === "main" && route === "conversations")) {
        setDesktopChat(readDesktopConversation(hash));
        selectScreen("conversations");
        return;
      }
      if (route === "flows" || route === "console" || route === "agents" || route === "subagents") selectScreen(route);
      else if (!shouldTryMcpApp() && (route === "office" || (!hash && !new URLSearchParams(search).has("run_id")))) selectScreen("office");
      else if (!shouldTryMcpApp() && (route === "activity" || route === "usage")) selectScreen(route);
      else selectScreen("subagents");
    };
    syncScreen();
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (mode === "main" && navigation?.type !== "reload" && window.location.hash === "#/office") {
      setSceneRequest({ outside: true });
    }
    let lastCommand: string | undefined;
    const unsubscribe = subscribeMcpConsoleState(state => {
      const selection = state.console;
      const key = selection?.command_id ?? selection?.panel_id;
      if (key && key !== lastCommand && selection?.screen) { lastCommand = key; selectScreen(selection.screen); }
    });
    window.addEventListener("hashchange", syncScreen);
    window.addEventListener("popstate", syncScreen);
    return () => {
      unsubscribe();
      window.removeEventListener("hashchange", syncScreen);
      window.removeEventListener("popstate", syncScreen);
    };
  }, [selectScreen]);

  if (!screen) return null;
  const fullConsole = screen === "console";
  const settings = screen === "agents" || screen === "flows";
  const navigation = screen === "usage" ? <nav className="screen-navigation usage-navigation" aria-label="Agent Control screens">
    <button className="screen-navigation-link" type="button" onClick={openOffice}><ArrowLeft size={16} />Offices</button>
    <ConnectionIndicator /><RefreshButton labeled={false} />
  </nav> : <nav aria-label="Agent Control screens" className={screen === "office" ? "office-view-picker" : "screen-navigation"}>
    <strong>{screen === "activity" || screen === "office" ? <span className="activity-brand"><Activity size={18} /> Agent Control</span> : settings ? "Settings" : fullConsole ? "Full Console" : "Subagents"}</strong>
    {/* Fragment routes keep the single embedded MCP resource loaded.
        Every screen is eagerly bundled, and only the active one mounts. */}
    <div className="screen-navigation-actions"><ConnectionIndicator /><RefreshButton labeled={screen === "office"} />
      <div className="screen-navigation-group" role="group" aria-label="Console views">
        {screen === "office" && <button className="screen-navigation-link" type="button" onClick={() => navigate("usage")}><ChartNoAxesColumn size={16} />Usage</button>}
        {screen !== "activity" && (shouldTryMcpApp() ? <BrowserConsoleButton screen="activity" /> :
          <button className="screen-navigation-link" type="button" onClick={() => navigate("activity")}><Activity size={16} />Activity</button>)}
        {screen !== "office" && (shouldTryMcpApp() ? <BrowserConsoleButton screen="office" /> :
          <button className="screen-navigation-link" type="button" onClick={() => navigate("office")}><Building2 size={16} />Offices</button>)}
        {screen !== "subagents" ? <button className="screen-navigation-link" onClick={() => navigate("subagents")} type="button"><Users className="size-4" />Subagents</button> : null}
        {!fullConsole ? <button className="screen-navigation-link" onClick={() => navigate("console")} type="button">Full Console</button> : null}
      </div>
      <button className="screen-navigation-link" aria-label="Settings" title="Settings" aria-current={settings ? "page" : undefined} onClick={() => navigate(lastSettingsSection.current)} type="button"><Settings className="size-4" />{screen === "office" && "Settings"}</button>
      <BrowserConsoleButton screen={screen} />
    </div>
  </nav>;
  const office = screen === "office" || screen === "conversations";
  return (
    <ConsoleSelectionProvider>
      <div className="agent-control-app" data-screen={screen} data-desktop={desktop}
        data-platform={desktop && window.__AGENT_CONTROL_PLATFORM__}>
        {desktop === "main" && <DesktopNavigation screen={screen} onNavigate={navigateDesktop} />}
        {!desktop && screen !== "office" && navigation}
        <div className="agent-control-screen">
          {screen === "usage" ? <OfficeUsage selection={{}} /> : office ? <OfficeShell navigation={!desktop && navigation}
            onOpenConversation={() => navigate("subagents")} browser={desktop === "chat" ? undefined : browserOffice}
            desktop={desktop ? { mode: desktop, chat: screen === "conversations" ? desktopChat ?? {} : undefined, sceneRequest,
              finishSceneRequest, openChat: openDesktopChat, recordChat: recordDesktopChat, openOffice } : undefined} /> : screen === "activity" ? <ActivityShell onOpenConversation={() => navigate("subagents")} /> : screen === "flows" ? <FlowsShell onNavigate={navigate} /> : screen === "agents" ? <AgentsShell onNavigate={navigate} /> : fullConsole ? <ConsoleShell onOpenConversation={() => navigate("subagents")} /> : <SubagentsShell />}
        </div>
      </div>
    </ConsoleSelectionProvider>
  );
}

function ConnectionIndicator() {
  const { connection } = useConsoleSelection();
  const label = connection === "live" ? "Live" : connection === "connecting" ? "Connecting" : "Offline";
  return <span role="status" className="screen-connection" data-state={connection} title={label}>
    <span aria-hidden="true" className="connection-dot" />
    <span className="connection-label">{label}</span>
  </span>;
}

function RefreshButton({ labeled }: { labeled: boolean }) {
  const { refreshCurrentScreen } = useConsoleSelection();
  return <button type="button" className="screen-navigation-link" aria-label="Refresh" title="Refresh" onClick={refreshCurrentScreen}><RefreshCw className="size-4" />{labeled && "Refresh"}</button>;
}

function BrowserConsoleButton({ screen }: { screen: string }) {
  const { selectedRunId, selectedFlowId } = useConsoleSelection();
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!shouldTryMcpApp()) return null;
  const global = screen === "activity" || screen === "office";
  const label = screen === "office" ? "Offices" : "Activity";
  const title = screen === "office" ? "Open offices in browser" : "Open global activity in browser";
  const open = async () => {
    setOpening(true);
    setFailed(false);
    try {
      const client = await getMcpAppClient();
      if (!client) throw new Error("Console unavailable");
      await client.callTool("agent_control_console_open_browser", { screen, ...(!global && screen !== "agents" && selectedRunId ? { run_id: selectedRunId } : {}), ...(screen === "flows" && selectedFlowId ? { flow_id: selectedFlowId } : {}) });
    } catch {
      setFailed(true);
    } finally { setOpening(false); }
  };
  return <>
    {failed ? <span role="status" className="text-xs text-ink-400">Could not open browser. Try again.</span> : null}
    <button type="button" className="screen-navigation-link" aria-label={global ? title : "Full screen"} title={global ? title : "Open all runs in your browser"} disabled={opening} onClick={() => void open()}>
      {opening ? <LoaderCircle className="size-4 animate-spin" /> : global ? <><ExternalLink size={14} />{label}</> : <Maximize2 className="size-4" />}
    </button>
  </>;
}
