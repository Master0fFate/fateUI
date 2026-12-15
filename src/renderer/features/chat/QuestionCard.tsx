import { SkinGlyph } from '../../skins/SkinProvider';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, SendHorizontal } from 'lucide-react';
import type { PendingQuestionnaire, QuestionnaireAnswerInput, QuestionnaireBackInput } from '../../../shared/contracts/ipc';

export interface QuestionCardProps {
  questionnaire: PendingQuestionnaire;
  onAnswer: (input: QuestionnaireAnswerInput) => Promise<unknown>;
  onBack: (input: QuestionnaireBackInput) => Promise<unknown>;
}

export function QuestionCard(props: QuestionCardProps) {
  const { id, sessionId, index } = props.questionnaire;
  return <CurrentQuestion key={JSON.stringify([sessionId, id, index])} {...props} />;
}

function CurrentQuestion({ questionnaire, onAnswer, onBack }: QuestionCardProps) {
  const headingId = useId();
  const progressId = useId();
  const bodyId = useId();
  const [collapsed, setCollapsed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const card = useRef<HTMLElement>(null);
  const locked = useRef(false);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const { given } = questionnaire;
  const [draft, setDraft] = useState(given?.source === 'custom' ? given.answer : '');
  const custom = draft.trim();
  const selected = given?.source === 'option' && !custom ? given.answer : null;
  const [error, setError] = useState(false);

  useLayoutEffect(() => {
    const element = card.current;
    const rails = element?.closest<HTMLElement>('.composer-rails');
    const wrap = rails?.closest<HTMLElement>('.composer-wrap');
    if (!element || !rails || !wrap) return;
    const viewport = window.visualViewport;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(rails).getPropertyValue('--composer-rail-gap')) || 4;
      const available = rails.getBoundingClientRect().top - (viewport?.offsetTop ?? 0) - gap - 12;
      element.style.setProperty('--question-available-height', `${Math.max(0, available)}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(wrap);
    observer?.observe(rails);
    window.addEventListener('resize', measure);
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
    };
  }, []);

  useEffect(() => {
    mounted.current = true;
    heading.current?.focus({ preventScroll: true });
    return () => { mounted.current = false; };
  }, []);

  const isFirst = questionnaire.index === 0;
  const isLast = questionnaire.index === questionnaire.total - 1;
  const forward = custom
    ? { text: custom, source: 'custom' as const }
    : selected ? { text: selected, source: 'option' as const } : null;
  const forwardLabel = isLast ? 'Submit answer' : 'Next question';

  function answer(value: string, source: 'option' | 'custom') {
    const text = source === 'custom' ? value.trim() : value;
    if (!text.trim()) return;
    void send(() => onAnswer({ id: questionnaire.id, index: questionnaire.index, answer: text, source }));
  }

  function goBack() {
    if (isFirst) return;
    void send(() => onBack({ id: questionnaire.id, index: questionnaire.index }));
  }

  function goForward() {
    if (forward) answer(forward.text, forward.source);
  }

  async function send(request: () => Promise<unknown>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(false);
    try {
      await request();
    } catch {
      if (!mounted.current) return;
      locked.current = false;
      setBusy(false);
      setError(true);
      setCollapsed(false);
    }
  }

  return (
    <section ref={card} className="question-card" data-collapsed={collapsed || undefined} aria-labelledby={collapsed ? progressId : headingId} aria-describedby={progressId} aria-busy={busy}>
      <div className="question-card-header">
        <p className="question-card-progress" id={progressId}>Question {questionnaire.index + 1} / {questionnaire.total}</p>
        {collapsed && <span className="question-card-preview" title={questionnaire.question}>{questionnaire.question}</span>}
        <div className="question-card-nav">
          {!collapsed && <>
            <button className="question-card-nav-button" type="button" aria-label="Previous question" title="Previous question" disabled={busy || isFirst} onClick={goBack}>
              <SkinGlyph text="<"><ChevronLeft size={14} aria-hidden="true" /></SkinGlyph>
            </button>
            <button className="question-card-nav-button" type="button" aria-label={forwardLabel} title={forwardLabel} disabled={busy || !forward} onClick={goForward}>
              {isLast ? <SkinGlyph text=">"><SendHorizontal size={14} aria-hidden="true" /></SkinGlyph> : <SkinGlyph text=">"><ChevronRight size={14} aria-hidden="true" /></SkinGlyph>}
            </button>
          </>}
          <button className="question-card-nav-button question-card-toggle" type="button" aria-expanded={!collapsed} aria-controls={bodyId}
            aria-label={collapsed ? 'Expand question' : 'Collapse question'} title={collapsed ? 'Expand question' : 'Collapse question'} onClick={() => setCollapsed(!collapsed)}>
            {collapsed ? <SkinGlyph text="^"><ChevronUp size={14} aria-hidden="true" /></SkinGlyph> : <SkinGlyph text="v"><ChevronDown size={14} aria-hidden="true" /></SkinGlyph>}
            <span>{collapsed ? 'Expand' : 'Collapse'}</span>
          </button>
        </div>
      </div>
      <div id={bodyId} hidden={collapsed}>
        <h3 className="question-card-question" id={headingId} ref={heading} tabIndex={-1}>{questionnaire.question}</h3>
        {questionnaire.preview && <pre className="question-card-action-preview" tabIndex={0} aria-label="Action to approve">{questionnaire.preview}</pre>}
        <div className="question-card-options">
          {questionnaire.options.map((option, index) => (
            <button className="question-card-option" type="button" key={index} aria-pressed={option.label === selected} disabled={busy} onClick={() => answer(option.label, 'option')}>
              <span>{option.label}</span>
              {option.label === selected && <Check className="question-card-check" size={14} aria-hidden="true" />}
              {option.description && <small>{option.description}</small>}
            </button>
          ))}
          <input
            className="question-card-custom"
            aria-label="Write your own answer..."
            value={draft}
            maxLength={2000}
            placeholder="Write your own answer..."
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.preventDefault();
              event.stopPropagation();
              answer(draft, 'custom');
            }}
          />
        </div>
        {error && <p className="question-card-error" role="alert">Could not send answer. Try again.</p>}
      </div>
    </section>
  );
}
