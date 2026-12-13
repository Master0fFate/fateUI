import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AssistantMarkdown } from './RichMessageContent';

const { parse } = vi.hoisted(() => ({ parse: vi.fn() }));
vi.mock('react-markdown', () => ({ default: ({ children }: { children: string }) => { parse(children); return <p>{children}</p>; } }));

describe('unchanged assistant markdown', () => {
  it('renders ordinary one-line replies as text without starting a Markdown parser', () => {
    parse.mockClear();
    const view = render(<AssistantMarkdown text="The shop closes at 18:00." />);
    expect(view.container.querySelector('.markdown-content > p')).toHaveTextContent('The shop closes at 18:00.');
    view.rerender(<AssistantMarkdown text="Café prêt – déjà ouvert!" images={[{ mimeType: 'image/png', data: 'aGVsbG8=', alt: 'Hours' }]} />);
    expect(screen.getByRole('button', { name: 'Expand image: Hours' })).toBeInTheDocument();
    expect(screen.getByText('Café prêt – déjà ouvert!')).toBeInTheDocument();
    expect(parse).not.toHaveBeenCalled();
  });

  it.each([
    'Contact dev@example.com', 'WWW.example.org', 'Read https://example.org/', 'Ask @designer',
    'A &amp; B', 'A <span>note</span>', '    indented', '1. item', 'First\n---', 'A *word*', 'Text with `code`',
  ])('leaves Markdown, mentions and link detection intact for %j', (text) => {
    parse.mockClear();
    render(<AssistantMarkdown text={text} interpretOpenUI />);
    expect(parse).toHaveBeenCalledWith(text);
  });

  it('does not parse again for unrelated parent renders, but updates changed text and images', () => {
    parse.mockClear();
    const view = render(<AssistantMarkdown text="**Original** answer" />);
    for (let index = 0; index < 20; index += 1) view.rerender(<AssistantMarkdown text="**Original** answer" />);
    expect(parse).toHaveBeenCalledTimes(1);
    view.rerender(<AssistantMarkdown text="**Updated** answer" />);
    expect(parse).toHaveBeenCalledTimes(2);
    expect(screen.getByText('**Updated** answer')).toBeInTheDocument();
    view.rerender(<AssistantMarkdown text="**Updated** answer" images={[{ mimeType: 'image/png', data: 'aGVsbG8=', alt: 'Preview' }]} />);
    expect(screen.getByRole('button', { name: 'Expand image: Preview' })).toBeInTheDocument();
  });
});
