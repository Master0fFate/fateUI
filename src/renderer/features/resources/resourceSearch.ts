import { getFateApi, getFateApiOptional, getDesktopApi, getDesktopApiOptional, getDesktopConnectionState, getWebApiOptional } from '../../platform/api';
import { useDesktopHomeStore } from '../../platform/desktopHome';
import { useEffect, useMemo, useState } from 'react';
import type { FileEntry, RuntimeState } from '../../../shared/contracts/ipc';
import { useBrowserStore } from '../../stores/browserStore';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';

export type ResourceSurface = 'files' | 'browser' | 'pi-library' | 'terminal';

export type ResourceSearchItem =
  | { id: string; kind: 'surface'; surface: ResourceSurface; title: string; subtitle: string; disabledReason?: string }
  | { id: string; kind: 'file'; path: string; title: string; subtitle: string }
  | { id: string; kind: 'browser-tab'; tabId: string; title: string; subtitle: string }
  | { id: string; kind: 'pi'; commandName: string; source: 'extension' | 'prompt' | 'skill' | 'builtin'; title: string; subtitle: string }
  | { id: string; kind: 'session'; sessionId: string; title: string; subtitle: string };

interface ResourceSearchState {
  items: ResourceSearchItem[];
  searching: boolean;
  truncated: boolean;
  error: string | null;
}

const EMPTY_COMMANDS: NonNullable<RuntimeState['commands']> = [];
const EMPTY_SKILLS: NonNullable<RuntimeState['skills']> = [];
const EMPTY_SESSIONS: NonNullable<RuntimeState['sessions']> = [];

const surfaces: Array<Extract<ResourceSearchItem, { kind: 'surface' }>> = [
  { id: 'surface:files', kind: 'surface', surface: 'files', title: 'Files', subtitle: 'Browse and preview project files' },
  { id: 'surface:browser', kind: 'surface', surface: 'browser', title: 'Browser', subtitle: 'Open the built-in Chromium workspace' },
  { id: 'surface:pi-library', kind: 'surface', surface: 'pi-library', title: 'Pi Library', subtitle: 'Skills, prompts, and extension commands' },
  { id: 'surface:terminal', kind: 'surface', surface: 'terminal', title: 'Manual terminal', subtitle: 'Open the project terminal' },
];

export function useResourceSearch(query: string, enabled = true): ResourceSearchState {
  const projectPath = useRuntimeStore((state) => state.runtime.project?.path ?? null);
  const projectTrusted = useRuntimeStore((state) => state.runtime.project?.trusted ?? false);
  const runtimeCommands = useRuntimeStore((state) => state.runtime.commands);
  const runtimeSkills = useRuntimeStore((state) => state.runtime.skills);
  const runtimeSessions = useRuntimeStore((state) => state.runtime.sessions);
  const commands = runtimeCommands ?? EMPTY_COMMANDS;
  const skills = runtimeSkills ?? EMPTY_SKILLS;
  const sessions = runtimeSessions ?? EMPTY_SESSIONS;
  const browserTabs = useBrowserStore((state) => state.state.tabs);
  const term = query.trim();
  const needle = term.toLocaleLowerCase();
  const request = useMemo(() => enabled && term && projectPath && projectTrusted
    ? { projectPath, term } : null, [enabled, term, projectPath, projectTrusted]);
  const [response, setResponse] = useState<{
    request: NonNullable<typeof request>; entries: FileEntry[]; truncated: boolean; error: string | null;
  } | null>(null);
  // Invalidate before paint. A changed query, project or trust grant cannot
  // inherit file actions, even if a previous search finishes between renders.
  const files = response?.request === request ? response : null;

  useEffect(() => {
    if (!request) {
      setResponse(null);
      return;
    }
    const api = getFateApiOptional();
    if (!api?.searchFiles) {
      setResponse({ request, entries: [], truncated: false, error: null });
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void api.searchFiles(request.term, 40).then((result) => {
        const current = useRuntimeStore.getState().runtime.project;
        if (active && current?.trusted && current.path === request.projectPath) {
          setResponse({ request, entries: result.entries, truncated: result.truncated, error: null });
        }
      }).catch((error: unknown) => {
        if (active) setResponse({ request, entries: [], truncated: false, error: messageOf(error) });
      });
    }, 140);
    return () => { active = false; window.clearTimeout(timer); };
  }, [request]);

  const staticSearchItems = useMemo(() => {
    const staticItems: ResourceSearchItem[] = [
      ...surfaces.map((surface) => surface.surface === 'files' && !projectTrusted
        ? { ...surface, disabledReason: projectPath ? 'Files require project trust.' : 'Open a project to browse files.' }
        : surface.surface === 'browser' && !projectTrusted
          ? { ...surface, disabledReason: 'Open and trust a project to use Browser.' }
          : surface.surface === 'terminal' && !projectTrusted
            ? { ...surface, disabledReason: 'Open and trust a project to use Terminal.' }
            : surface),
      ...sessions.map((session) => ({
        id: `session:${session.id}`,
        kind: 'session' as const,
        sessionId: session.id,
        title: session.title,
        subtitle: `${session.messageCount} messages${session.active ? ' · Active session' : ''}`,
      })),
      ...browserTabs.map((tab) => {
        const urlLabel = safeUrlLabel(tab.url);
        return {
          id: `browser-tab:${tab.id}`,
          kind: 'browser-tab' as const,
          tabId: tab.id,
          title: tab.title || (tab.url === 'about:blank' ? 'New tab' : urlLabel),
          subtitle: urlLabel,
        };
      }),
      ...piSearchItems(commands, skills),
    ];
    return staticItems.map((item) => {
      const normalizedTitle = item.title.toLocaleLowerCase();
      return { item, normalizedTitle, titleParts: normalizedTitle.split(/[^a-z0-9]+/u) };
    });
  }, [browserTabs, commands, projectPath, projectTrusted, sessions, skills]);

  const ranked = useMemo(() => {
    if (!enabled || !needle) return [];
    const pattern = fuzzyPattern(needle);
    return staticSearchItems
      .map(({ item, normalizedTitle, titleParts }) => ({ item, score: matchScore(needle, normalizedTitle, titleParts, item.subtitle, pattern) }))
      .filter((entry): entry is { item: ResourceSearchItem; score: number } => entry.score !== null)
      .sort((left, right) => left.score - right.score || left.item.title.localeCompare(right.item.title))
      .slice(0, 40)
      .map(({ item }) => item);
  }, [enabled, needle, staticSearchItems]);

  const items = useMemo(() => {
    if (!files?.entries.length) return ranked;
    const results: ResourceSearchItem[] = files.entries
      .filter((entry) => entry.kind === 'file')
      .map((entry) => ({
        id: `file:${entry.path}`,
        kind: 'file',
        path: entry.path,
        title: entry.name,
        subtitle: entry.path,
      }));
    return [...ranked, ...results].slice(0, 60);
  }, [files, ranked]);

  return { items, searching: !!request && !files, truncated: files?.truncated ?? false, error: files?.error ?? null };
}

type OpenDialog = (show: () => void) => void;

export function useOpenResource(openDialog: OpenDialog = (show) => show()) {
  const home = useDesktopHomeStore();
  return (item: ResourceSearchItem) => openResource(item, home, openDialog);
}

async function openResource(item: ResourceSearchItem, home: ReturnType<typeof useDesktopHomeStore>, openDialog: OpenDialog): Promise<void> {
  const ui = useUiStore.getState();
  const runtime = useRuntimeStore.getState().runtime;
  const draft = home?.getState();
  const revealWorkspace = () => {
    if (draft?.view === 'home') draft.openSession(draft.navigation);
  };
  try {
    if (item.kind === 'surface') {
      if (item.disabledReason) {
        ui.showToast({ kind: 'info', title: item.title, message: item.disabledReason });
        return;
      }
      revealWorkspace();
      if (item.surface === 'files') {
        if (!runtime.project) throw new Error('Open a project before browsing files.');
        ui.openInspectorTab('files');
        await useWorkspaceStore.getState().initialize(runtime.project.path, 'files');
      } else if (item.surface === 'browser') {
        ui.setBrowserOpen(true);
      } else if (item.surface === 'pi-library') {
        ui.openInspectorTab('resources');
      } else if (item.surface === 'terminal') {
        ui.setTerminalOpen(true);
      }
      return;
    }
    if (item.kind === 'file') {
      if (!runtime.project) throw new Error('Open a project before browsing files.');
      revealWorkspace();
      ui.openInspectorTab('files');
      await useWorkspaceStore.getState().initialize(runtime.project.path, 'files');
      await useWorkspaceStore.getState().selectFile(item.path);
      return;
    }
    if (item.kind === 'browser-tab') {
      if (!getFateApiOptional()) throw new Error('The Browser bridge is unavailable.');
      const state = await getDesktopApi().activateBrowserTab(item.tabId);
      revealWorkspace();
      useBrowserStore.getState().hydrate(state, runtime.project?.path ?? null);
      ui.setBrowserOpen(true);
      return;
    }
    if (item.kind === 'pi') {
      const connection = getDesktopConnectionState();
      // Home is a prompt-only draft. A queued insertion there would be
      // consumed by the next mounted session, possibly in another project.
      if (draft?.view === 'home') {
        if (item.commandName === 'login' && connection?.kind === 'local' && !getWebApiOptional()
          && getDesktopApiOptional()?.initializeProviderLogin && !draft.attempt) {
          openDialog(() => {
            const current = home?.getState();
            if (current?.view !== 'home' || current.navigation !== draft.navigation || current.attempt
              || getDesktopConnectionState()?.generation !== connection.generation) return;
            home?.setState({ providerGeneration: connection.generation, picker: null });
          });
        } else {
          ui.showToast({ kind: 'info', title: item.title, message: 'Open a chat to use this command.' });
        }
        return;
      }
      ui.requestComposerInsertion(`/${item.commandName} `, {
        generation: connection?.generation, path: runtime.project?.path, sessionId: runtime.sessionId,
      });
      return;
    }
    if (!await switchSession(item.sessionId) || home?.getState().navigation !== draft?.navigation) return;
    revealWorkspace();
    if (!ui.wideLayout) ui.setSidebarCollapsed(false);
    ui.setSidebarTab('sessions');
  } catch (error) {
    ui.showToast({ kind: 'error', title: `Could not open ${item.title}`, message: messageOf(error) });
  }
}

export function piSearchItems(
  commands: NonNullable<RuntimeState['commands']>,
  skills: NonNullable<RuntimeState['skills']>,
): ResourceSearchItem[] {
  const result = new Map<string, ResourceSearchItem>();
  for (const command of commands) {
    const source = command.source ?? 'prompt';
    const title = source === 'skill' ? command.name.replace(/^skill:/u, '') : `/${command.name}`;
    result.set(command.name, {
      id: `pi:${source}:${command.name}`,
      kind: 'pi',
      commandName: command.name,
      source,
      title,
      subtitle: command.description || piFallback(source),
    });
  }
  for (const skill of skills) {
    const commandName = `skill:${skill.name}`;
    if (result.has(commandName)) continue;
    result.set(commandName, {
      id: `pi:skill:${skill.name}`,
      kind: 'pi',
      commandName,
      source: 'skill',
      title: skill.name,
      subtitle: skill.description || 'Project skill',
    });
  }
  return [...result.values()];
}

async function switchSession(sessionId: string): Promise<boolean> {
  if (!getFateApiOptional()) throw new Error('The session bridge is unavailable.');
  const store = useRuntimeStore.getState();
  const origin = store.runtime;
  if (store.source !== 'network' && !store.pendingSessionSwitch && origin.sessionId === sessionId
    && origin.sessions?.some((session) => session.active && session.id === sessionId)) return true;
  const generation = store.beginSessionSwitch(sessionId);
  if (generation === null) return false;
  try {
    const state = await getFateApi().switchSession(sessionId);
    const latest = useRuntimeStore.getState();
    if (latest.completeSessionSwitch(generation, state, origin, sessionId)) return true;
    latest.cancelSessionSwitch(generation, state);
    return false;
  } catch (error) {
    useRuntimeStore.getState().cancelSessionSwitch(generation, origin);
    throw error;
  }
}

function matchScore(needle: string, normalizedTitle: string, titleParts: readonly string[], subtitle: string, pattern: RegExp): number | null {
  if (normalizedTitle === needle) return 0;
  if (normalizedTitle.startsWith(needle)) return 1;
  if (titleParts.some((part) => part.startsWith(needle))) return 2;
  if (normalizedTitle.includes(needle)) return 3;
  if (pattern.test(subtitle)) return 4;
  return null;
}

function fuzzyPattern(query: string): RegExp {
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(escaped, 'iu');
}

function safeUrlLabel(value: string): string {
  if (value === 'about:blank') return 'Blank page';
  try {
    const url = new URL(value);
    if (url.protocol === 'file:') return decodeURIComponent(url.pathname.split('/').filter(Boolean).at(-1) ?? 'Local page');
    return `${url.host}${url.pathname === '/' ? '' : url.pathname}`;
  } catch {
    return value.slice(0, 160);
  }
}

function piFallback(source: 'extension' | 'prompt' | 'skill' | 'builtin'): string {
  if (source === 'extension') return 'Pi extension command';
  if (source === 'skill') return 'Project skill';
  if (source === 'builtin') return 'Built-in Pi command';
  return 'Reusable Pi prompt';
}

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return 'The resource could not be opened.';
  try {
    const parsed = JSON.parse(error.message) as { message?: unknown };
    return typeof parsed.message === 'string' ? parsed.message : error.message;
  } catch {
    return error.message;
  }
}
