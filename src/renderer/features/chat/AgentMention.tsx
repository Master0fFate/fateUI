import { getFateApiOptional, getDesktopApi, getDesktopApiOptional, hasCapability } from '../../platform/api';
import { unavailableExplanation } from '../../platform/capabilityPolicy';
import { Fragment, type AnchorHTMLAttributes, type ClassAttributes, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { isLocalMarkdownLink } from '../../../shared/markdownLinks';
import { normalizeBrowserWebUrl } from '../../../shared/contracts/browser';
import { browserActionMessage } from '../../../shared/browserActionError';
import { childAgentDisplayName, childAgentHandle } from '../../lib/childAgentIdentity';
import { permissionLabels } from '../../lib/permissionLabels';
import { openBrowserLink } from '../browser/browserLink';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';

const agentUrlPrefix = 'fate-agent:';
const mentionPattern = /@([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)(?![a-z0-9-])/giu;

interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
}

function mentionNodes(value: string): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  let cursor = 0;
  for (const match of value.matchAll(mentionPattern)) {
    const index = match.index;
    const handle = match[1]?.toLocaleLowerCase();
    if (index === undefined || !handle || (index > 0 && /[\p{L}\p{N}_@]/u.test(value[index - 1] ?? ''))) continue;
    if (index > cursor) nodes.push({ type: 'text', value: value.slice(cursor, index) });
    nodes.push({ type: 'link', url: `${agentUrlPrefix}${handle}`, children: [{ type: 'text', value: `@${handle}` }] });
    cursor = index + match[0].length;
  }
  if (cursor < value.length) nodes.push({ type: 'text', value: value.slice(cursor) });
  return nodes.length ? nodes : [{ type: 'text', value }];
}

function transformMentions(node: MarkdownNode): void {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
  const children: MarkdownNode[] = [];
  for (const child of node.children) {
    if (child.type === 'text' && typeof child.value === 'string') children.push(...mentionNodes(child.value));
    else {
      transformMentions(child);
      children.push(child);
    }
  }
  node.children = children;
}

export function remarkAgentMentions() {
  return (tree: MarkdownNode) => transformMentions(tree);
}

export function AgentMentionChip({ handle, children }: { handle: string; children?: ReactNode }) {
  const runId = useRuntimeStore((state) => {
    for (const id of state.subagentOrder) {
      const run = state.subagentsById[id];
      if (run && childAgentHandle(run) === handle) return id;
    }
    for (const workflow of state.runtime.subagentWorkflows ?? []) {
      const node = workflow.nodes.find((candidate) => candidate.handle === handle && candidate.runId);
      if (node?.runId) return node.runId;
    }
    return null;
  });
  const identity = useRuntimeStore((state) => {
    const run = runId ? state.subagentsById[runId] : undefined;
    return run ? `${childAgentDisplayName(run)} · ${run.status} · ${permissionLabels[run.permissionLevel]}` : '';
  });
  if (!runId || !identity) return <span>{children ?? `@${handle}`}</span>;
  return (
    <button
      className="agent-mention"
      type="button"
      title={`Open ${identity}`}
      onClick={() => useUiStore.getState().openSubagent(runId)}
    >
      {children ?? `@${handle}`}
    </button>
  );
}

type AgentMentionLinkProps = ClassAttributes<HTMLAnchorElement> & AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown };

export function AgentMentionLink({ href, children, node: _node, onClick, onContextMenu, onAuxClick, target: _target, rel: _rel, ...props }: AgentMentionLinkProps) {
  if (href?.startsWith(agentUrlPrefix)) {
    const handle = href.slice(agentUrlPrefix.length).toLocaleLowerCase();
    return <AgentMentionChip handle={handle}>{children}</AgentMentionChip>;
  }
  const browserUrl = href ? normalizeBrowserWebUrl(href) : null;
  if (!browserUrl && href && isLocalMarkdownLink(href)) {
    const reveal = async () => {
      try {
        if (!hasCapability('localFileOpen') || !getFateApiOptional() || typeof getDesktopApiOptional()?.revealFileLink !== 'function') throw new Error(unavailableExplanation.localFileOpen);
        const result = await getDesktopApi().revealFileLink(href);
        if (!result.opened && result.error) throw new Error(result.error);
      } catch (error) {
        useUiStore.getState().showToast({ kind: 'error', title: 'Could not open file link', message: error instanceof Error ? error.message : String(error) });
      }
    };
    return <a {...props} href={href} title="Show file in folder" onClick={(event) => {
      onClick?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      void reveal();
    }} onContextMenu={(event) => {
      onContextMenu?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (hasCapability('localFileOpen') && typeof getDesktopApiOptional()?.showFileLinkContextMenu === 'function') {
        void getDesktopApi().showFileLinkContextMenu(href).then((selected) => { if (selected) void reveal(); }).catch((error: unknown) => {
          useUiStore.getState().showToast({ kind: 'error', title: 'Could not open file link', message: error instanceof Error ? error.message : String(error) });
        });
      }
    }} onAuxClick={(event) => {
      onAuxClick?.(event);
      if (event.defaultPrevented || event.button !== 1) return;
      event.preventDefault();
      void reveal();
    }}>{children}</a>;
  }
  if (!browserUrl) return <a {...props} href={href || undefined} onClick={onClick} onContextMenu={onContextMenu} onAuxClick={onAuxClick} target="_blank" rel="noreferrer">{children}</a>;

  const openInBrowser = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    void openBrowserLink(browserUrl);
  };
  const openMenu = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    onContextMenu?.(event);
    if (event.defaultPrevented) return;
    const desktop = getDesktopApiOptional();
    if (!hasCapability('nativeBrowser') || typeof desktop?.showBrowserLinkContextMenu !== 'function') return;
    event.preventDefault();
    void desktop.showBrowserLinkContextMenu(browserUrl).catch((error: unknown) => {
      useUiStore.getState().showToast({ kind: 'error', title: 'Link menu unavailable', message: browserActionMessage(error) });
    });
  };
  const openFromMiddleClick = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    onAuxClick?.(event);
    if (event.defaultPrevented || event.button !== 1) return;
    event.preventDefault();
    void openBrowserLink(browserUrl);
  };
  return <a {...props} href={browserUrl} onClick={openInBrowser} onContextMenu={openMenu} onAuxClick={openFromMiddleClick}>{children}</a>;
}

export function MentionText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(mentionPattern)) {
    const index = match.index;
    const handle = match[1]?.toLocaleLowerCase();
    if (index === undefined || !handle || (index > 0 && /[\p{L}\p{N}_@]/u.test(text[index - 1] ?? ''))) continue;
    if (index > cursor) parts.push(text.slice(cursor, index));
    parts.push(<AgentMentionChip key={`${index}:${handle}`} handle={handle} />);
    cursor = index + match[0].length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts.map((part, index) => <Fragment key={typeof part === 'string' ? `${index}:${part}` : index}>{part}</Fragment>)}</>;
}
