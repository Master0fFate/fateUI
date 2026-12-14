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

function sliderFixture() {
  const levels = ['high', 'xhigh', 'max', 'persistence'] as const;
  const change = vi.fn();
  const view = (disabled = false, options: readonly typeof levels[number][] = levels) => (
    <EffortSlider levels={options} value="high" disabled={disabled} label="Effort"
      onChange={change} format={thinkingLabel} />
  );
  const { rerender } = render(view());
  const slider = screen.getByRole('slider');
  const rail = slider.querySelector<HTMLElement>('.effort-slider-rail')!;
  vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 300, 4));
  // The jsdom version in this project has no PointerEvent constructor.
  const pointer = (type: string, clientX: number, pointerId = 3) => {
    const event = new MouseEvent(type, { bubbles: true, clientX, button: 0 });
    fireEvent(slider, Object.assign(event, { pointerId }));
  };
  return { change, slider, pointer, view, rerender };
}

it('chooses the nearest stop and commits the release position even when a move was coalesced', () => {
  const { change, pointer, slider } = sliderFixture();
  pointer('pointerdown', 79);
  expect(slider).toHaveAttribute('aria-valuetext', 'X High');
  expect(change).not.toHaveBeenCalled();
  pointer('pointerup', 306);
  expect(change).toHaveBeenCalledWith('persistence');
  expect(slider.querySelector('.effort-pulse')).toBeInTheDocument();
});

it('ignores a second pointer and discards a drag on capture loss or focus loss', () => {
  const { change, pointer, slider } = sliderFixture();
  pointer('pointerdown', 310);
  pointer('pointerdown', 110, 4);
  pointer('pointermove', 210, 4);
  pointer('pointerup', 210, 4);
  expect(change).not.toHaveBeenCalled();
  expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
  pointer('lostpointercapture', 310);
  expect(slider).toHaveAttribute('aria-valuetext', 'High');
  pointer('pointerup', 310);
  pointer('pointerdown', 310);
  fireEvent.blur(slider);
  pointer('pointerup', 310);
  expect(change).not.toHaveBeenCalled();
  expect(slider).not.toHaveAttribute('data-dragging');
});

it('cancels the gesture if a refresh locks the picker or changes the supported levels', () => {
  const { change, pointer, slider, view, rerender } = sliderFixture();
  pointer('pointerdown', 310);
  rerender(view(true));
  pointer('pointerup', 310);
  expect(change).not.toHaveBeenCalled();
  rerender(view());
  pointer('pointerdown', 210);
  rerender(view(false, ['high', 'max', 'persistence']));
  pointer('pointerup', 210);
  expect(change).not.toHaveBeenCalled();
  expect(slider).toHaveAttribute('aria-valuetext', 'High');
});
