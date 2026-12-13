import { thinkingLevelSchema, type ThinkingLevel } from './contracts/ipc';

/** Persistence is an execution choice. Only native thinking levels go to Pi. */
export type Effort = ThinkingLevel | 'persistence';

export function availableEfforts(reasoning: boolean, supported?: readonly ThinkingLevel[]): Effort[] {
  const levels = reasoning && supported?.length ? thinkingLevelSchema.options.filter((level) => supported.includes(level)) : [];
  return [...(levels.length ? levels : ['off'] as const), 'persistence'];
}

/** Prefer a lower supported step over increasing a user's requested effort. */
export function providerEffort(effort: Effort, supported: readonly ThinkingLevel[]): ThinkingLevel {
  const ordered = thinkingLevelSchema.options;
  const ceiling = effort === 'persistence' ? ordered.length - 1 : ordered.indexOf(effort);
  return ordered.slice(0, ceiling + 1).reverse().find((level) => supported.includes(level))
    ?? ordered.find((level) => supported.includes(level)) ?? 'off';
}
