import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Profiler } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { COMPACT_UI_PROMPT, INTELLIGENT_UI_PROMPT } from '../../../shared/intelligentUiPrompt';
import { intelligentComponentNames, intelligentFunctionNames } from './intelligent-ui/library';
import { prepareProgram } from './intelligent-ui/safety';
import { AssistantMarkdown } from './RichMessageContent';
import { hasOpenUiFence } from './openUiFence';

const answer = 'root = Col([Slider($hours, 1, 24, 1, "Hours"), Metric("Total", $hours * 20)])\n$hours = 3';

describe('OpenUI chat integration', () => {
  const docs = readFileSync('docs/intelligent-answers.md', 'utf8').replaceAll('\r\n', '\n');

  it('keeps the public component and function catalogue in sync with the library', () => {
    const reference = docs.slice(docs.indexOf('## Component reference'));
    const components = Array.from(reference.matchAll(/^([A-Z]\w+)\(/gmu), (match) => match[1]);
    expect(components.sort()).toEqual([...intelligentComponentNames].sort());
    for (const name of intelligentFunctionNames) {
      if (!name.startsWith('Bounded')) expect(reference).toContain(`@${name}(`);
    }
  });

  it('keeps the slider thumb, accessible value and calculated total on the same ticks', async () => {
    const source = [
      '```openui',
      'root = Col([Slider($words, 100, 10000, 100, "Words"), Metric("Total", @Format($words * 0.04, "currency"))])',
      '$words = 3250',
      '```',
    ].join('\n');
    render(<AssistantMarkdown text={source} interpretOpenUI />);
    const slider = await screen.findByRole('slider', { name: 'Words' }, { timeout: 5000 });
    expect(slider).toHaveAttribute('step', '50');
    expect(slider).toHaveValue('3250');
    expect(await screen.findByText('$130.00')).toBeVisible();
    fireEvent.change(slider, { target: { value: '3300' } });
    expect(slider).toHaveAttribute('step', '50');
    expect(await screen.findByText('$132.00')).toBeVisible();
  });

  it('discards temporary ticks from partial streamed limits before accepting a keyboard edit', async () => {
    const first = [
      '```openui',
      'root = Col([fields, total])',
      '$rate = 0.35',
      '$builds = 24',
      '$minutes = 7',
      'fields = Row([',
      '  Slider($rate, 0.01, 2.00, 0.01, "Cost per minute"),',
      '  Slider($builds, 1, 1',
    ].join('\n');
    const end = [
      '00, 1, "Builds per day"),',
      '  Slider($minutes, 1, 30, 1, "Minutes")',
      '])',
      'total = Metric("Daily cost", @Format(@Round($rate * $builds * $minutes, 2), "currency"))',
      '```',
    ].join('\n');
    const { rerender } = render(<AssistantMarkdown text={first} interpretOpenUI isStreaming />);
    expect((await screen.findAllByRole('slider'))[1]).toBeDisabled();
    rerender(<AssistantMarkdown text={first + end} interpretOpenUI />);
    const slider = await screen.findByRole('slider', { name: 'Builds per day' });
    expect(await screen.findByText('$58.80')).toBeVisible();
    expect(slider).toHaveValue('24');
    expect(slider).toHaveAttribute('step', '1');
    fireEvent.change(slider, { target: { value: '25' } });
    expect(await screen.findByText('$61.25')).toBeVisible();
  });

  it('renders a compact model’s labeled inline number inputs with their exact defaults', async () => {
    const source = [
      '```openui',
      'root = Col([',
      '  Row([',
      '    Label("CI Cost per Minute ($):"),',
      '    Input($cost_per_minute, 0.35, 0.01, 10, "Cost per minute")',
      '  ]),',
      '  Row([',
      '    Label("Builds per Day:"),',
      '    Input($builds_per_day, 24, 1, 100, "Builds per day")',
      '  ]),',
      '  Row([',
      '    Label("Minutes per Build:"),',
      '    Input($minutes_per_build, 7, 1, 100, "Minutes per build")',
      '  ]),',
      '  Metric("Daily Cost ($)", @Format($cost_per_minute * $builds_per_day * $minutes_per_build, "currency"))',
      '])',
      '```',
    ].join('\n');
    const partial = source.slice(0, source.lastIndexOf('\n'));
    const { container, rerender } = render(<AssistantMarkdown text={partial} interpretOpenUI isStreaming />);
    const builds = await screen.findByRole('spinbutton', { name: 'Builds per Day' }, { timeout: 5_000 });
    expect(builds).toBeDisabled();
    rerender(<AssistantMarkdown text={source} interpretOpenUI />);
    expect(await screen.findByText('$58.80')).toBeVisible();
    expect(container.querySelectorAll('label')).toHaveLength(3);
    const rate = screen.getByRole('spinbutton', { name: 'CI Cost per Minute ($)' });
    expect(rate).toHaveValue(0.35);
    expect(rate).toHaveAttribute('min', '0.01');
    expect(rate).toHaveAttribute('max', '10');
    expect(screen.getByRole('spinbutton', { name: 'Minutes per Build' })).toHaveValue(7);
    const days = screen.getByRole('spinbutton', { name: 'Builds per Day' });
    expect(days).toHaveValue(24);
    fireEvent.change(days, { target: { value: '25' } });
    expect(await screen.findByText('$61.25')).toBeVisible();
    fireEvent.change(rate, { target: { value: '0.4' } });
    expect(await screen.findByText('$70.00')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(container.querySelector('.iui-source code')?.textContent).toContain('Label("Builds per Day:")');
  });

  it.each([
    ['a mismatched default', 'Input($n, 3, 1, 12, "Count")', '\n$n = 4'],
    ['an out-of-range default', 'Input($n, 13, 1, 12, "Count")', ''],
    ['a computed default', 'Input($n, 1 + 2, 1, 12, "Count")', ''],
    ['an action in the label', 'Input($n, 3, 1, 12, @ToAssistant("Hi"))', ''],
    ['an undeclared component', 'Unknown($n, 3, 1, 12, "Count")', ''],
  ])('does not silently repair %s', async (_case, field, extra) => {
    const source = '```openui\nroot = Col([Row([Label("Count"), ' + field + '])])' + extra + '\n```';
    const onFollowUp = vi.fn();
    render(<AssistantMarkdown text={source} interpretOpenUI onFollowUp={onFollowUp} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Interactive answer unavailable');
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(onFollowUp).not.toHaveBeenCalled();
  });

  it('counts inline numeric defaults against the program limit and rejects redefinitions', () => {
    const inspect = (source: string) => prepareProgram(source, intelligentComponentNames, intelligentFunctionNames);
    const row = 'Row([Label("Hours"), Input($h, 3, 1, 24, "Hours")])';
    const source = 'root = Col([' + row + '])';
    const withDefaults = (count: number) => source + Array.from({ length: count }, (_, i) => '\nv' + i + ' = 0').join('');
    expect(inspect(withDefaults(254)).issue).toBeNull();
    expect(inspect(withDefaults(255))).toEqual({ issue: 'This answer has too many statements.', response: '' });
    const matching = inspect(source + '\n$h = 3');
    expect(matching.issue).toBeNull();
    expect(matching.response.match(/\$h = 3/gu)).toHaveLength(1);
    expect(inspect(source + '\n$h = 3\n$h = 4').issue).toContain('single definition');
    expect(inspect('root = Col([Label("Hours")])').issue).toContain('Unsupported component');
    expect(inspect(source.replace('Label', '@Label')).issue).toContain('Unsupported component');
  });

  it('ignores repeated numeric defaults only when the declared state agrees', async () => {
    const source = [
      '```openui',
      'root = Col([',
      '  Row([',
      '    Slider($costPerMinute, 0.01, 1.0, 0.01, "Cost per minute ($)", 0.35),',
      '    Input($buildsPerDay, "Builds per day", "number", 24),',
      '    Input($minutesPerBuild, "Minutes per build", "number", 7)',
      '  ]),',
      '  Metric("Daily Cost", @Format(@Default($costPerMinute, 0.35) * $buildsPerDay * $minutesPerBuild, "currency"))',
      '])',
      '$costPerMinute = 0.35',
      '$buildsPerDay = 24',
      '$minutesPerBuild = 7',
      '```',
    ].join('\n');
    const { container, rerender } = render(<AssistantMarkdown text={source.slice(0, -4)} interpretOpenUI isStreaming />);
    const rate = await screen.findByRole('slider', { name: 'Cost per minute ($)' }, { timeout: 5_000 });
    expect(rate).toBeDisabled();
    rerender(<AssistantMarkdown text={source} interpretOpenUI />);
    expect(await screen.findByText('$58.80')).toBeVisible();
    const cost = screen.getByRole('slider', { name: 'Cost per minute ($)' });
    expect(cost).toHaveAttribute('step', '0.01');
    expect(cost).toHaveValue('0.35');
    expect(container.querySelector('output')?.textContent?.trim()).toBe('0.35');
    const days = screen.getByRole('spinbutton', { name: 'Builds per day' });
    expect(days).not.toHaveAttribute('placeholder');
    expect(days).toHaveValue(24);
    fireEvent.change(days, { target: { value: '25' } });
    expect(await screen.findByText('$61.25')).toBeVisible();
    fireEvent.change(cost, { target: { value: '0.36' } });
    expect(await screen.findByText('$63.00')).toBeVisible();
    expect(container.querySelector('.iui-source code')?.textContent).toContain('"number", 24');
  });

  it.each([
    ['Slider($n, 0, 24, 1, "Hours", 4)', '\n$n = 3'],
    ['Input($n, "Hours", "number", 4)', '\n$n = 3'],
    ['Input($n, "Hours", "number", 3)', ''],
    ['Slider($n, 0, 2, 1, "Hours", 3)', '\n$n = 3'],
  ])('rejects ambiguous defaults in %s', async (field, declaration) => {
    const source = '```openui\nroot = Col([' + field + '])' + declaration + '\n```';
    render(<AssistantMarkdown text={source} interpretOpenUI />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Interactive answer unavailable');
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
  });

  it('preserves declared units and placeholders on ordinary controls', async () => {
    const source = '```openui\nroot = Col([Slider($n, 0, 8, 1, "Weight", "kg"), Input($m, "Price", "number", "10")])\n$n = 3\n$m = 10\n```';
    const { container } = render(<AssistantMarkdown text={source} interpretOpenUI />);
    expect(await screen.findByRole('slider', { name: 'Weight' })).toBeEnabled();
    expect(container.querySelector('output')).toHaveTextContent('3 kg');
    expect(screen.getByPlaceholderText('10')).toBeEnabled();
  });

  it('keeps the public calculator and chart examples runnable', async () => {
    const examples = docs.match(/^```openui\n[\s\S]*?^```$/gmu) ?? [];
    expect(examples).toHaveLength(2);
    const onFollowUp = vi.fn();
    const totals: string[] = [];
    render(<Profiler id="calculator" onRender={() => {
      const total = document.querySelector('.iui-metric strong')?.textContent;
      if (total) totals.push(total);
    }}>
      <AssistantMarkdown text={examples.join('\n\n')} interpretOpenUI onFollowUp={onFollowUp} />
    </Profiler>);
    const usage = await screen.findByLabelText('Usage', { selector: 'input' }, { timeout: 5000 });
    expect(await screen.findByText('$50.40')).toBeVisible();
    expect(totals[0]).toBe('$50.40');
    fireEvent.change(usage, { target: { value: '100' } });
    expect(screen.getByText('$35.00')).toBeVisible();
    fireEvent.click(screen.getByLabelText('Confirm rate'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(await screen.findByText('$50.40')).toBeVisible();
    expect(screen.getByText('2 left')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Investigate'), { target: { value: 'v3' } });
    expect(onFollowUp).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Review build' }));
    expect(onFollowUp).toHaveBeenCalledWith(expect.stringMatching(/Review the build[\s\S]*v3/u));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('renders each small-window recipe and keeps its inputs interactive', async () => {
    const examples = COMPACT_UI_PROMPT.match(/^```openui\n[\s\S]*?^```$/gmu) ?? [];
    expect(examples).toHaveLength(4);
    const { container } = render(<AssistantMarkdown text={examples.join('\n\n')} interpretOpenUI />);
    expect(await screen.findByRole('figure', { name: 'Builds' }, { timeout: 5000 })).toBeVisible();
    expect(container.querySelectorAll('.intelligent-answer')).toHaveLength(4);
    expect(screen.getByRole('table')).toHaveTextContent('Plus');
    expect(screen.getByText('$180.00')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Hours'), { target: { value: '5' } });
    expect(await screen.findByText('$300.00')).toBeVisible();
    const rate = screen.getByRole('spinbutton', { name: 'Hourly rate' });
    expect(rate).toHaveValue(60);
    fireEvent.change(rate, { target: { value: '7.50' } });
    expect(await screen.findByText('$37.50')).toBeVisible();
    const check = screen.getByRole('checkbox', { name: 'Build' });
    fireEvent.click(check);
    expect(check).toBeChecked();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('renders the actual example blocks sent to Pi and wires every example to its inputs', async () => {
    const onFollowUp = vi.fn();
    const examples = INTELLIGENT_UI_PROMPT.match(/^```openui\n[\s\S]*?^```$/gmu) ?? [];
    expect(examples).toHaveLength(5);
    const { container } = render(<AssistantMarkdown text={examples.join('\n\n')} interpretOpenUI onFollowUp={onFollowUp} />);
    await screen.findByRole('figure', { name: 'Tests by day' }, { timeout: 5000 });
    expect(container.querySelectorAll('.intelligent-answer')).toHaveLength(5);
    expect(screen.queryByRole('alert')).toBeNull();

    const prices = screen.getByRole('table');
    const sort = within(prices).getByRole('button', { name: 'Seats' });
    fireEvent.click(sort);
    fireEvent.click(sort);
    expect(within(prices).getAllByRole('row')[1]).toHaveTextContent('Plus');
    fireEvent.click(sort);
    expect(within(prices).getAllByRole('row')[1]).toHaveTextContent('Basic');

    expect(screen.getByText('$180.00')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Hours'), { target: { value: '5' } });
    expect(screen.getByText('$300.00')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Hourly rate'), { target: { value: '10' } });
    expect(screen.getByText('$50.00')).toBeVisible();

    expect(screen.getByText('2 left')).toBeVisible();
    fireEvent.click(screen.getByLabelText('Run tests'));
    expect(screen.getByText('1 left')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Platform'), { target: { value: 'macOS' } });
    expect(onFollowUp).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Review plan' }));
    expect(onFollowUp).toHaveBeenCalledWith(expect.stringMatching(/Plan the build[\s\S]*macOS/u));
    expect(onFollowUp).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('adds a chosen value once when the follow-up repeats the form fields', async () => {
    const onFollowUp = vi.fn();
    const source = 'root = Col([Select($environment, ["staging", "production"], "Environment"), Button("Review plan", @ToAssistant("Review deployment plan", {environment: $environment}))])\n$environment = "staging"';
    render(<AssistantMarkdown text={'```openui\n' + source + '\n```'} interpretOpenUI onFollowUp={onFollowUp} />);
    fireEvent.change(await screen.findByLabelText('Environment'), { target: { value: 'production' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review plan' }));
    expect(onFollowUp).toHaveBeenCalledWith('Review deployment plan\n\n{"environment":"production"}');
    expect(onFollowUp).toHaveBeenCalledTimes(1);
  });

  it.each(['```openui', '``` OpenUI', '~~~OPENUI-LANG', '````openui title'])('recognizes %s during and after streaming', async (opening) => {
    const fence = /^[`~]+/u.exec(opening)![0]!;
    const content = 'Estimate\n\n' + opening + '\n' + answer;
    expect(hasOpenUiFence(content)).toBe(true);
    const { rerender, container } = render(<AssistantMarkdown text={content} interpretOpenUI isStreaming />);
    expect(await screen.findByRole('slider')).toBeDisabled();
    expect(container.querySelector('.code-block-shell')).toBeNull();
    rerender(<AssistantMarkdown text={content + '\n' + fence + '\n\n**Done**'} interpretOpenUI />);
    expect(await screen.findByRole('slider')).toBeEnabled();
    expect(screen.getByText('Done').tagName).toBe('STRONG');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps controls disabled until a matching fence closes', async () => {
    const content = '````openui\n' + answer + '\n```';
    const { rerender, container } = render(<AssistantMarkdown text={content} interpretOpenUI isStreaming />);
    await screen.findByLabelText('Interactive answer');
    expect(container.querySelector('.intelligent-answer')).toHaveAttribute('aria-busy', 'true');
    rerender(<AssistantMarkdown text={content + '`'} interpretOpenUI isStreaming />);
    expect(await screen.findByRole('slider')).toBeEnabled();
  });

  it('keeps untrusted messages, code samples and lookalike languages inert', () => {
    const sample = '```openui\n' + answer + '\n```';
    const { rerender, container } = render(<AssistantMarkdown text={sample} />);
    expect(container.querySelector('.code-block-shell')).toBeInTheDocument();
    for (const text of [answer, '````md\n' + sample + '\n````', sample.replace('openui', 'openui-js'), sample.replace('openui', 'js')]) {
      rerender(<AssistantMarkdown text={text} interpretOpenUI />);
      expect(container.querySelector('.intelligent-answer')).toBeNull();
    }
  });

  it('lets a keyboard user inspect trend points and reach the original table without reordering the plot', async () => {
    const text = '```openui\nroot = Col([Chart("area", [{day:"Mon",seconds:1.75},{day:"Tue",seconds:0.5}], "day", ["seconds"], "number", "Runtime")])\n```';
    render(<AssistantMarkdown text={text} interpretOpenUI />);
    const plot = await screen.findByRole('slider', { name: 'Inspect data point' });
    expect(plot).toHaveAttribute('aria-valuetext', 'Tue, seconds 0.5');
    fireEvent.change(plot, { target: { value: '0' } });
    expect(plot).toHaveAttribute('aria-valuetext', 'Mon, seconds 1.75');
    fireEvent.click(screen.getByRole('button', { name: 'Show data table' }));
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Mon1.75');
    fireEvent.click(screen.getByRole('button', { name: 'seconds' }));
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Tue0.5');
    fireEvent.click(screen.getByRole('button', { name: 'Show chart' }));
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', 'Tue, seconds 0.5');
  });

  it('plots both sides of zero, including exact zero, and leaves incomplete measurements as missing', async () => {
    const text = '```openui\nroot = Col([Chart("bar", [{p:"A",n:-2},{p:"B",n:0},{p:"C",n:2}], "p", ["n"])])\n```';
    const { container, rerender } = render(<AssistantMarkdown text={text} interpretOpenUI />);
    await screen.findByRole('figure');
    const bars = container.querySelectorAll('.iui-bar-track > span');
    expect(bars[0]).toHaveStyle({ marginLeft: '0%', width: '50%' });
    expect(bars[1]).toHaveStyle({ marginLeft: '50%', width: '0%' });
    expect(bars[2]).toHaveStyle({ marginLeft: '50%', width: '50%' });
    rerender(<AssistantMarkdown text={text.replace('n:0', 'n:null')} interpretOpenUI />);
    expect(await screen.findByRole('table')).toHaveTextContent('B—');
    expect(container.querySelector('.iui-bar-track')).toBeNull();
  });

  it('keeps tiny measurements, full totals and rounded percentages readable', async () => {
    const text = [
      '```openui',
      'root = Col([trend, spend, rate])',
      'trend = Chart("area", [{d:"A",n:0.000000045},{d:"B",n:0.0000004323}], "d", ["n"])',
      'spend = Chart("donut", [{p:"A",v:24000000000},{p:"B",v:14999999999}], "p", ["v"], "currency")',
      'rate = Chart("bar", [{p:"A",v:2.807018},{p:"B",v:0.0012}], "p", ["v"], "percent")',
      '```',
    ].join('\n');
    render(<AssistantMarkdown text={text} interpretOpenUI />);
    expect(await screen.findByRole('slider')).toHaveAttribute('aria-valuetext', 'B, n 4.323E-7');
    expect(screen.getByText('$39B')).toHaveAttribute('title', '$38,999,999,999.00');
    expect(screen.getByText('2.81%')).toBeVisible();
    expect(screen.getByText('0.0012%')).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: 'Show data table' })[2]!);
    expect(screen.getByRole('table')).toHaveTextContent('A2.807018B0.0012');
    fireEvent.click(screen.getByRole('button', { name: 'v (%)' }));
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('B0.0012');
    fireEvent.click(screen.getAllByRole('button', { name: 'Show data table' })[1]!);
    expect(screen.getByRole('button', { name: 'v (USD)' })).toBeVisible();
    expect(screen.getAllByRole('table')[0]).toHaveTextContent('A24000000000B14999999999');
  });

  it('persists checklist selections only for the same answer and fence', async () => {
    const block = '```openui\nroot = Col([Checklist($done, ["Compile", "Ship"])])\n$done = []\n```';
    const view = render(<AssistantMarkdown text={block + '\n\n' + block} stateKey="a" interpretOpenUI />);
    const [first, second] = await screen.findAllByLabelText('Compile');
    fireEvent.click(first!);
    expect(first).toBeChecked();
    expect(second).not.toBeChecked();
    view.rerender(<AssistantMarkdown text={block} stateKey="b" interpretOpenUI />);
    expect(await screen.findByLabelText('Compile')).not.toBeChecked();
    view.rerender(<AssistantMarkdown text={block} stateKey="a" interpretOpenUI />);
    expect(await screen.findByLabelText('Compile')).toBeChecked();
  });

  it('accepts a model supplying category labels and a value field, without guessing missing fields', async () => {
    const text = '```openui\nroot = Col([Chart("line", data, "release", ["v1","v2","v3","v4"], "time", "Build times in seconds")])\ndata = [{release:"v1", time:44},{release:"v2", time:38},{release:"v3", time:28},{release:"v4", time:29}]\n```';
    const { rerender } = render(<AssistantMarkdown text={text} interpretOpenUI />);
    expect(await screen.findByRole('slider')).toHaveAttribute('aria-valuetext', 'v4, time 29');
    rerender(<AssistantMarkdown text={text.replace('"time"', '"duration"')} interpretOpenUI />);
    expect(await screen.findByRole('table')).toHaveTextContent('v144v238v328v429');
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<AssistantMarkdown text={text.replace('["v1","v2","v3","v4"], "time"', '"time", "number"')} interpretOpenUI />);
    expect(await screen.findByRole('slider')).toHaveAttribute('aria-valuetext', 'v4, time 29');
  });

  it('sorts signed and decimal prices without changing the displayed values', async () => {
    const text = '```openui\nroot = Col([Table(["Plan","Monthly"], [["Solo","$6.25"],["Team","$6.5"],["Credit","-$1.50"]])])\n```';
    render(<AssistantMarkdown text={text} interpretOpenUI />);
    const button = await screen.findByRole('button', { name: 'Monthly' });
    fireEvent.click(button);
    expect(screen.getByRole('table')).toHaveTextContent('Credit-$1.50Solo$6.25Team$6.5');
    fireEvent.click(button);
    expect(screen.getByRole('table')).toHaveTextContent('Team$6.5Solo$6.25Credit-$1.50');
    fireEvent.click(button);
    expect(screen.getByRole('table')).toHaveTextContent('Solo$6.25Team$6.5Credit-$1.50');
  });

  it('lets older plain assistant tables switch views without interpreting Markdown as a program', async () => {
    const text = '| Plan | Monthly |\n| --- | --- |\n| Team | $30 |\n| Solo | $6 |';
    const { container, rerender } = render(<AssistantMarkdown text={text} interpretOpenUI isStreaming />);
    expect(screen.getByRole('table')).toHaveTextContent('Team$30Solo$6');
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<AssistantMarkdown text={text} interpretOpenUI />);
    const plot = await screen.findByRole('button', { name: 'Show bar chart' });
    expect(container.querySelector('.intelligent-answer')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Monthly' }));
    expect(screen.getByRole('table')).toHaveTextContent('Solo$6Team$30');
    fireEvent.click(plot);
    expect(screen.getByRole('figure')).toHaveTextContent('Team$30.00Solo$6.00');
    const back = screen.getByRole('button', { name: 'Show data table' });
    expect(back).toHaveFocus();
    fireEvent.click(back);
    expect(screen.getByRole('table')).toHaveTextContent('Solo$6Team$30');
    expect(plot).toHaveFocus();
  });

  it('preserves links, inline code, user tables, large tables and mixed units', async () => {
    const plain = '| Name | Value |\n| --- | --- |\n| North | 1 |\n| South | 2 |';
    const { rerender } = render(<AssistantMarkdown text={plain} />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<AssistantMarkdown text={plain.replace('North', '[North](https://example.com)').replace('South', '`South`')} interpretOpenUI />);
    expect(screen.getByRole('link')).toHaveTextContent('North');
    expect(screen.getByText('South').tagName).toBe('CODE');
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<AssistantMarkdown text={plain + '\n| Secondary | 0 |'.repeat(127)} interpretOpenUI />);
    expect(screen.getAllByRole('row')).toHaveLength(130);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<AssistantMarkdown text={plain.replace('1', '1%').replace('2', '$2')} interpretOpenUI />);
    expect(await screen.findByRole('button', { name: 'Value' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show bar chart' })).toBeNull();
  });

  it('renders the same optional bar projection for comparison tables supplied by a model', async () => {
    const text = '```openui\nroot = Col([Table(["Region", "Coverage"], [["North", "92.4%"], ["South", "85%"]])])\n```';
    render(<AssistantMarkdown text={text} interpretOpenUI />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show bar chart' }));
    expect(screen.getByRole('figure')).toHaveTextContent('North92.4%South85%');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('formats the percentage expression used in the model instructions', async () => {
    const rate = INTELLIGENT_UI_PROMPT.match(/@Format\(@Percent\([\d, ]+\), "percent", \d\)/u)?.[0];
    expect(rate).toBeTruthy();
    render(<AssistantMarkdown text={'```openui\nroot = Col([Metric("Rate", ' + rate + ')])\n```'} interpretOpenUI />);
    expect(await screen.findByText('12.5%')).toBeVisible();
  });

  it('keeps unsafe functions blocked for aliases too', async () => {
    render(<AssistantMarkdown text={'~~~ OpenUI-Lang\nroot = Col([@Run("example")])\n~~~'} interpretOpenUI />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Unsupported component or function');
  });
});
