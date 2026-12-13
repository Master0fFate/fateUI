import type { ReactNode } from 'react';
import type { ExtraProps } from 'react-markdown';
import { InteractiveTable } from './InteractiveTable';
import './intelligent-ui.css';

type Element = NonNullable<ExtraProps['node']>;

function childrenOf(node: Element, tag: string) {
  return node.children.filter((child): child is Element => child.type === 'element' && child.tagName === tag);
}

function cells(row: Element, tag: string) {
  const values: string[] = [];
  for (const cell of childrenOf(row, tag)) {
    // Keep links, mentions, inline markup and explicit column alignment in Markdown.
    if (cell.properties.align || cell.properties.style || cell.children.some((node) => node.type !== 'text')) return;
    values.push(cell.children.map((node) => node.type === 'text' ? node.value : '').join(''));
  }
  return values;
}

export function MarkdownTable({ node, fallback }: { node: Element; fallback: ReactNode }) {
  const head = childrenOf(node, 'thead')[0];
  const body = childrenOf(node, 'tbody')[0];
  const labels = head && childrenOf(head, 'tr')[0];
  const headers = labels && cells(labels, 'th');
  if (!body || !headers?.length || headers.length > 16 || headers.some((value) => !value.trim())) return fallback;
  const lines = childrenOf(body, 'tr');
  if (lines.length < 2 || lines.length > 128) return fallback;
  const rows: string[][] = [];
  for (const entry of lines) {
    const row = cells(entry, 'td');
    if (!row || row.length !== headers.length) return fallback;
    rows.push(row);
  }
  return <div className="iui-surface iui-markdown-table">
    <InteractiveTable headers={headers} rows={rows} renderCell={String} disabled={false} />
  </div>;
}
