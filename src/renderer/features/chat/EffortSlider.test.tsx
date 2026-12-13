import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { thinkingLabel } from '../../lib/thinkingLabel';
import { EffortSlider } from './EffortSlider';

afterEach(() => { vi.useRealTimers(); });

it('keeps the label, screen reader and pulse together without relying on motion or delayed callbacks', () => {
  vi.useFakeTimers();
  const levels = ['high', 'xhigh', 'max', 'persistence'] as const;
  const change = vi.fn();
  const view = (value: typeof levels[number]) => <EffortSlider levels={levels}
    value={value} disabled={false} label="Effort" onChange={change}
    format={thinkingLabel} />;
  const { rerender } = render(view('high'));
  const slider = screen.getByRole('slider');
  const current = (level: string) => {
    expect(slider).toHaveAttribute('aria-valuetext', level);
    expect(slider.textContent).toBe(level);
    expect(Boolean(slider.querySelector('.effort-pulse'))).toBe(level === 'Persistence');
  };
  current('High');
  fireEvent.keyDown(slider, { key: 'End' });
  current('Persistence');
  expect(change).toHaveBeenLastCalledWith('persistence');
  rerender(view('persistence'));
  fireEvent.keyDown(slider, { key: 'ArrowLeft' });
  current('Max');
  fireEvent.keyDown(slider, { key: 'ArrowLeft' });
  current('X High');
  // No acknowledgement from the runtime. Revert all three indications.
  act(() => vi.advanceTimersByTime(1_501));
  current('Persistence');
  rerender(view('max'));
  current('Max');
});
