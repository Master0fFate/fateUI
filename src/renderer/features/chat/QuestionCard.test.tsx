import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { QuestionCard, type QuestionCardProps } from './QuestionCard';

const questionnaire: QuestionCardProps['questionnaire'] = {
  id: 'q1', sessionId: 's1', index: 0, total: 3,
  question: 'Which approach should we use?',
  options: [{ label: 'Small change', description: 'Keep the current design.' }, { label: 'New design' }, { label: 'Compare both' }],
};

describe('QuestionCard', () => {
  it('shows and focuses one original question with progress and option descriptions', () => {
    render(<QuestionCard questionnaire={questionnaire} onAnswer={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText('Question 1 / 3')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: questionnaire.question })).toHaveFocus();
    expect(screen.getByText('Keep the current design.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /submit/i })).not.toBeInTheDocument();
  });

  it('limits the overlay to space above the rails and updates on viewport resize', () => {
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 180 } as DOMRect);
    const { container, unmount } = render(
      <div className="composer-wrap">
        <div className="composer-rails"><QuestionCard questionnaire={questionnaire} onAnswer={vi.fn()} onBack={vi.fn()} /></div>
        <textarea aria-label="Composer" />
      </div>,
    );
    try {
      const card = container.querySelector<HTMLElement>('.question-card')!;
      expect(card.style.getPropertyValue('--question-available-height')).toBe('164px');
      bounds.mockReturnValue({ top: 280 } as DOMRect);
      fireEvent(window, new Event('resize'));
      expect(card.style.getPropertyValue('--question-available-height')).toBe('264px');
      bounds.mockReturnValue({ top: 10 } as DOMRect);
      fireEvent(window, new Event('resize'));
      expect(card.style.getPropertyValue('--question-available-height')).toBe('0px');
    } finally {
      unmount();
      bounds.mockRestore();
    }
  });

  it('places three options and the custom field in one aligned list without a visible label', () => {
    render(<QuestionCard questionnaire={questionnaire} onAnswer={vi.fn()} onBack={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: 'Write your own answer...' });
    expect(input).toHaveAttribute('placeholder', 'Write your own answer...');
    expect(screen.queryByText('Write your own answer...')).not.toBeInTheDocument();
    const options = screen.getAllByRole('button').filter((button) => button.classList.contains('question-card-option'));
    expect(options).toHaveLength(3);
    expect(input.parentElement).toHaveClass('question-card-options');
    expect(Array.from(input.parentElement!.children)).toEqual([...options, input]);
  });

  it('submits an option immediately and locks repeated clicks until the question changes', async () => {
    const onAnswer = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<QuestionCard questionnaire={questionnaire} onAnswer={onAnswer} onBack={vi.fn()} />);
    const option = screen.getByRole('button', { name: 'New design' });
    fireEvent.click(option);
    fireEvent.click(option);
    await act(async () => {});
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ id: 'q1', index: 0, answer: 'New design', source: 'option' });
    expect(option).toBeDisabled();
    rerender(<QuestionCard questionnaire={{ ...questionnaire, index: 1, question: 'Next question?' }} onAnswer={onAnswer} onBack={vi.fn()} />);
    expect(screen.getByText('Question 2 / 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New design' })).toBeEnabled();
    expect(screen.queryByText(questionnaire.question)).not.toBeInTheDocument();
  });

  it('does not submit a clicked or blank custom field and trims Enter submissions', async () => {
    const user = userEvent.setup();
    const onAnswer = vi.fn().mockResolvedValue(undefined);
    render(<QuestionCard questionnaire={questionnaire} onAnswer={onAnswer} onBack={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: 'Write your own answer...' });
    expect(input).toHaveAttribute('maxlength', '2000');
    await user.click(input);
    expect(input).toHaveFocus();
    expect(onAnswer).not.toHaveBeenCalled();
    await user.type(input, '   {Enter}');
    expect(onAnswer).not.toHaveBeenCalled();
    await user.type(input, 'Something else  {Enter}');
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ id: 'q1', index: 0, answer: 'Something else', source: 'custom' });
  });

  it('marks only the answer that Next will use when revisiting a question', async () => {
    const onAnswer = vi.fn().mockResolvedValue(undefined);
    const given = { answer: 'New design', source: 'option' as const };
    render(<QuestionCard questionnaire={{ ...questionnaire, given }} onAnswer={onAnswer} onBack={vi.fn()} />);
    const chosen = screen.getByRole('button', { name: 'New design', pressed: true });
    const custom = screen.getByRole('textbox');
    fireEvent.change(custom, { target: { value: 'Another approach' } });
    expect(chosen).toHaveAttribute('aria-pressed', 'false');
    fireEvent.change(custom, { target: { value: ' ' } });
    expect(chosen).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    await act(async () => {});
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ id: 'q1', index: 0, ...given });
  });

  it('lets a pointer user submit a custom answer to the last question exactly once', async () => {
    const onAnswer = vi.fn().mockResolvedValue(undefined);
    render(<QuestionCard questionnaire={{ ...questionnaire, index: 2 }} onAnswer={onAnswer} onBack={vi.fn()} />);
    const submit = screen.getByRole('button', { name: 'Submit answer' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  The last choice  ' } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    fireEvent.click(submit);
    await act(async () => {});
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ id: 'q1', index: 2, answer: 'The last choice', source: 'custom' });
  });

  it('supports keyboard options and unlocks after a failed submission', async () => {
    const user = userEvent.setup();
    const onAnswer = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(undefined);
    render(<QuestionCard questionnaire={questionnaire} onAnswer={onAnswer} onBack={vi.fn()} />);
    await user.tab();
    expect(screen.getByRole('button', { name: /Small change/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not send answer. Try again.');
    await user.click(screen.getByRole('button', { name: 'New design' }));
    expect(onAnswer).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('ignores IME Enter, preserves long option labels, and clears drafts across sessions', () => {
    const onAnswer = vi.fn();
    const label = 'Long option '.repeat(40);
    const question = 'Long question '.repeat(40);
    const description = 'Long description '.repeat(40);
    const { rerender } = render(<QuestionCard questionnaire={{ ...questionnaire, question, options: [{ label, description }] }} onAnswer={onAnswer} onBack={vi.fn()} />);
    expect(screen.getByRole('heading')).toHaveTextContent(question.trim());
    expect(document.querySelector('.question-card-option')).toHaveTextContent(label.trim());
    expect(document.querySelector('.question-card-option')).toHaveTextContent(description.trim());
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Draft' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onAnswer).not.toHaveBeenCalled();
    rerender(<QuestionCard questionnaire={{ ...questionnaire, sessionId: 's2' }} onAnswer={onAnswer} onBack={vi.fn()} />);
    expect(screen.getByRole('textbox')).toHaveValue('');
  });
});
