// The streaming fast path only decides when to switch to Markdown. The parser
// still determines whether this is an actual fenced block, never inline text.
export function hasOpenUiFence(text: string): boolean {
  return /(?:`{3}|~{3})[ \t]*openui(?:-lang)?(?=\s|$)/iu.test(text);
}

export function isOpenUiCode(className?: string): boolean {
  return /(?:^|\s)language-openui(?:-lang)?(?=\s|$)/iu.test(className ?? '');
}

export function isUnclosedFence(text: string, start: number, end: number): boolean {
  // A shorter fence or a different marker inside a program is not a close.
  const source = text.slice(start, end).trimEnd();
  const opener = /^[ \t]*(`{3,}|~{3,})/u.exec(source)?.[1];
  if (!opener) return true;
  const last = source.slice(source.lastIndexOf('\n') + 1).trimStart();
  return last.length < opener.length || !last.startsWith(opener) || !/^(?:`+|~+)$/u.test(last);
}
