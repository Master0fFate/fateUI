import { useLayoutEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { getDesktopApiOptional, getWebApiOptional } from '../platform/api';
import { ResizeHandle } from '../components/ResizeHandle';
import { WindowChrome } from '../components/WindowChrome';
import { Inspector } from '../features/shell/Inspector';
import { Sidebar } from '../features/shell/Sidebar';
import { Workspace } from '../features/shell/Workspace';
import { ExecutionHome } from '../features/home/ExecutionHome';
import { useDesktopHomeView } from '../platform/desktopHome';
import {
  LEFT_MAX,
  LEFT_MIN,
  RIGHT_MAX,
  RIGHT_MIN,
  useUiStore,
} from '../stores/uiStore';

const INSPECTOR_VIEWPORT_CAP = 31;

export function AppShell() {
  const state = useUiStore(useShallow((ui) => ({
    sidebarCollapsed: ui.sidebarCollapsed,
    inspectorCollapsed: ui.inspectorCollapsed,
    leftWidth: ui.leftWidth,
    rightWidth: ui.rightWidth,
    toggleSidebar: ui.toggleSidebar,
    toggleInspector: ui.toggleInspector,
    setLeftWidth: ui.setLeftWidth,
    setRightWidth: ui.setRightWidth,
  })));
  const desktop = getDesktopApiOptional();
  const pureBrowser = !desktop && Boolean(getWebApiOptional());
  const home = useDesktopHomeView() === 'home';
  const shell = useRef<HTMLDivElement>(null);
  const previousHome = useRef(home);
  useLayoutEffect(() => {
    const element = shell.current;
    if (!element || previousHome.current === home) return;
    previousHome.current = home;
    element.style.transitionProperty = 'none';
    element.getBoundingClientRect();
    element.style.removeProperty('transition-property');
  }, [home]);
  const inspectorCollapsed = home || state.inspectorCollapsed;
  const leftTrack = state.sidebarCollapsed ? '64px' : `min(${state.leftWidth}px, ${home ? 30 : 27}vw)`;
  const rightTrack = inspectorCollapsed ? '0px' : `min(${state.rightWidth}px, ${INSPECTOR_VIEWPORT_CAP}vw)`;

  return (
    <div
      ref={shell}
      className={`app-shell app-shell--sidebar-${state.sidebarCollapsed ? 'collapsed' : 'open'} app-shell--inspector-${inspectorCollapsed ? 'collapsed' : 'open'}${pureBrowser ? ' app-shell--web' : ''}${home ? ' app-shell--execution-home' : ''}`}
      style={{
        gridTemplateColumns: `${leftTrack} ${state.sidebarCollapsed ? 0 : 6}px minmax(${home ? '0' : 'min(340px, 40vw)'}, 1fr) ${inspectorCollapsed ? 0 : 6}px ${rightTrack}`,
      }}
    >
      {desktop && <WindowChrome />}
      <Sidebar collapsed={state.sidebarCollapsed} onToggle={state.toggleSidebar} />
      {!state.sidebarCollapsed && (
        <ResizeHandle
          label="Resize sidebar"
          value={state.leftWidth}
          minimum={LEFT_MIN}
          maximum={LEFT_MAX}
          direction={1}
          onChange={state.setLeftWidth}
          onReset={() => state.setLeftWidth(264)}
        />
      )}
      {home ? <ExecutionHome /> : <Workspace inspectorCollapsed={inspectorCollapsed} onToggleInspector={state.toggleInspector} />}
      {!inspectorCollapsed && (
        <ResizeHandle
          label="Resize inspector"
          value={state.rightWidth}
          minimum={RIGHT_MIN}
          maximum={RIGHT_MAX}
          direction={-1}
          viewportCapPercent={INSPECTOR_VIEWPORT_CAP}
          onChange={state.setRightWidth}
          onReset={() => state.setRightWidth(332)}
        />
      )}
      {!inspectorCollapsed && <Inspector />}
    </div>
  );
}
