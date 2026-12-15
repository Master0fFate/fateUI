import { SkinGlyph } from '../skins/SkinProvider';
import { useLayoutEffect, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { getDesktopApiOptional, getWebApiOptional } from '../platform/api';
import { ResizeHandle } from '../components/ResizeHandle';
import { restoreTriggerFocus } from '../components/AppTooltip';
import { WindowChrome } from '../components/WindowChrome';
import { Inspector } from '../features/shell/Inspector';
import { Sidebar } from '../features/shell/Sidebar';
import { Workspace } from '../features/shell/Workspace';
import { ExecutionHome } from '../features/home/ExecutionHome';
import { useDesktopHomeStore, useDesktopHomeView } from '../platform/desktopHome';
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
    expandedPreview: Boolean(ui.expandedPreview),
    rail: Boolean(ui.wideLayout),
    singlePane: ui.wideLayout?.mode === 'single',
    setPaneLayout: ui.setPaneLayout,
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
  const homeStore = useDesktopHomeStore();
  useLayoutEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    // The full navigation + inspector need 840px to leave the editor
    // about 340px. A rail keeps the inspector usable down to 600px.
    const rail = window.matchMedia('(max-width: 839px)');
    const single = window.matchMedia('(max-width: 599px)');
    const sync = () => state.setPaneLayout(single.matches ? 'single' : rail.matches ? 'rail' : 'wide');
    sync();
    rail.addEventListener('change', sync);
    single.addEventListener('change', sync);
    return () => {
      rail.removeEventListener('change', sync);
      single.removeEventListener('change', sync);
      state.setPaneLayout('wide');
    };
  }, [state.setPaneLayout]);
  useLayoutEffect(() => homeStore?.subscribe((next, prev) => {
    if (next.navigation === prev.navigation || !useUiStore.getState().wideLayout) return;
    useUiStore.setState({ sidebarCollapsed: true, ...(next.view === 'home' && useUiStore.getState().wideLayout?.mode === 'single' ? { inspectorCollapsed: true } : {}) });
  }), [homeStore]);
  const shell = useRef<HTMLDivElement>(null);
  const drawerNavigation = useRef<number | undefined>(undefined);
  const drawerTitle = useRef<HTMLHeadingElement>(null);
  const drawerSearch = useRef<HTMLInputElement | null>(null);
  const previousHome = useRef(home);
  useLayoutEffect(() => {
    const element = shell.current;
    if (!element || previousHome.current === home) return;
    previousHome.current = home;
    element.style.transitionProperty = 'none';
    element.getBoundingClientRect();
    element.style.removeProperty('transition-property');
  }, [home]);
  const sidebarCollapsed = state.rail || state.sidebarCollapsed;
  const inspectorCollapsed = home || state.singlePane || state.inspectorCollapsed;
  const leftTrack = state.rail ? '44px' : sidebarCollapsed ? '64px' : `min(${state.leftWidth}px, ${home ? 30 : 27}vw)`;
  const rightTrack = inspectorCollapsed ? '0px' : `min(${state.rightWidth}px, ${INSPECTOR_VIEWPORT_CAP}vw)`;
  const drawer = state.rail && !state.sidebarCollapsed ? 'sidebar'
    : state.singlePane && !home && !state.inspectorCollapsed ? 'inspector' : null;
  const closeDrawer = () => useUiStore.setState(drawer === 'sidebar' ? { sidebarCollapsed: true } : { inspectorCollapsed: true });

  return (
    <div
      ref={shell}
      data-expanded-preview={state.expandedPreview && !inspectorCollapsed || undefined}
      className={`app-shell app-shell--sidebar-${sidebarCollapsed ? 'collapsed' : 'open'} app-shell--inspector-${inspectorCollapsed ? 'collapsed' : 'open'}${pureBrowser ? ' app-shell--web' : ''}${home ? ' app-shell--execution-home' : ''}`}
      style={{
        gridTemplateColumns: `${leftTrack} ${sidebarCollapsed ? 0 : 6}px minmax(${home ? '0' : 'min(340px, 40vw)'}, 1fr) ${inspectorCollapsed ? 0 : 6}px ${rightTrack}`,
      }}
    >
      {desktop && <WindowChrome />}
      {drawer !== 'sidebar' && <Sidebar collapsed={sidebarCollapsed} onToggle={state.toggleSidebar} />}
      {!sidebarCollapsed && (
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
      {drawer && <Dialog.Root open onOpenChange={(open) => { if (!open) closeDrawer(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay pane-scrim" />
          <Dialog.Content className={`pane-drawer pane-drawer--${drawer}`} data-expanded-preview={drawer === 'inspector' && state.expandedPreview || undefined} aria-describedby={undefined}
            onEscapeKeyDown={(event) => {
              // Radix listens during capture. Let the nested editor or Find dismiss first.
              if (event.target instanceof HTMLElement && event.target.closest('.diff-note-form, .find-widget, .host-task-editor')) event.preventDefault();
            }}
            onKeyDown={(event) => {
              // Radix gives a focused icon's passive tooltip the first Escape.
              // Close its drawer too. Nested popovers and dialogs own their keys.
              const target = event.target;
              if (event.key === 'Escape' && target instanceof HTMLElement && target.closest('[role="dialog"]') === event.currentTarget
                && target.closest('[data-app-tooltip]') && !target.closest('[aria-expanded="true"]')) {
                event.preventDefault();
                closeDrawer();
              }
            }}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              drawerNavigation.current = homeStore?.getState().navigation;
              drawerSearch.current = shell.current?.querySelector<HTMLInputElement>('.chat-find input:focus') ?? null;
              drawerTitle.current?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const route = homeStore?.getState();
              if (route && drawerNavigation.current !== route.navigation) {
                if (route.view === 'home') shell.current?.querySelector<HTMLElement>('#pi-composer')?.focus({ preventScroll: true });
                return;
              }
              restoreTriggerFocus(drawerSearch.current?.isConnected ? drawerSearch.current
                : shell.current?.querySelector<HTMLElement>(drawer === 'sidebar' ? '.brand-row .icon-button' : '.workspace-inspector-toggle'));
            }}>
            <Dialog.Title ref={drawerTitle} tabIndex={-1} className="visually-hidden">{drawer === 'sidebar' ? 'Navigation' : 'Inspector'}</Dialog.Title>
            {drawer === 'sidebar' ? <Sidebar collapsed={false} onToggle={state.toggleSidebar} /> : <>
              <Dialog.Close className="icon-button pane-close" aria-label="Close inspector"><SkinGlyph text="x"><X size={16} /></SkinGlyph></Dialog.Close>
              <Inspector />
            </>}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>}
    </div>
  );
}
