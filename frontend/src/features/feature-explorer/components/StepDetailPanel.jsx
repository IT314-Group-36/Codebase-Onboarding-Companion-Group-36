import { useState } from 'react';
import {
  ExternalLink,
  CheckCircle2,
  Circle,
  Send,
  ShieldCheck,
  Sparkles,
  FileCode,
  ArrowRight,
} from 'lucide-react';
import Button from '../../../components/Button';
import AnswerMarkdown from '../../../components/AnswerMarkdown';

const COMPONENT_LABELS = {
  frontend: 'Frontend',
  api: 'API Route',
  backend: 'Backend Service',
  ai_pipeline: 'AI Pipeline',
  database: 'Database',
  other: 'Module',
};

export default function StepDetailPanel({
  step,
  onOpenInExplorer,
  onToggleStep,
  updating,
  sourceIsCurrent,
  onAskFollowUp,
  followUpState,
}) {
  const [draft, setDraft] = useState(null);
  const question = draft ?? followUpState?.question ?? '';

  if (!step) {
    return (
      <div className="fe-detail fe-detail--empty">
        <p>Select a step from the execution flow to inspect its details, source code reference, and ask follow-up questions.</p>
      </div>
    );
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!sourceIsCurrent || trimmed.length < 2 || followUpState?.loading) return;
    if (await onAskFollowUp(step.step_id, trimmed)) setDraft(null);
  };

  return (
    <div className="fe-detail">
      <div className="fe-detail__top">
        <div className="fe-detail__badges">
          <span className="fe-step-card__order">Step {step.order}</span>
          <span className={`fe-badge fe-badge--${step.component_type}`}>
            {COMPONENT_LABELS[step.component_type] || 'Module'}
          </span>
          {step.relationship_type !== 'none' && <span className={`fe-rel-pill fe-rel-pill--${step.relationship_type || 'inferred'}`}>
            {step.relationship_type === 'verified' ? (
              <>
                <ShieldCheck size={12} /> Verified relationship
              </>
            ) : (
              <>
                <Sparkles size={12} /> Inferred relationship
              </>
            )}
          </span>}
        </div>

        <Button
          variant={step.completed ? 'secondary' : 'primary'}
          size="sm"
          disabled={updating}
          onClick={() => onToggleStep(step.step_id, !step.completed)}
        >
          {step.completed ? (
            <>
              <CheckCircle2 size={15} /> Completed
            </>
          ) : (
            <>
              <Circle size={15} /> Mark Completed
            </>
          )}
        </Button>
      </div>

      <h2 className="fe-detail__title">{step.title}</h2>

      <div className="fe-source-box">
        <div className="fe-source-box__info">
          <FileCode size={16} />
          <div>
            <div className="fe-source-box__path">
              <code>{step.file_path}</code>
              <span className="fe-source-box__lines">
                Lines {step.start_line}–{step.end_line}
              </span>
            </div>
            {step.symbol_name && (
              <div className="fe-source-box__symbol">
                Symbol: <code>{step.symbol_name}</code>
              </div>
            )}
          </div>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={!sourceIsCurrent}
          onClick={() => onOpenInExplorer(step.file_path, step.start_line, step.end_line)}
        >
          <ExternalLink size={14} /> Open in Code Explorer
        </Button>
      </div>

      <section className="fe-detail__section">
        <h4>What happens</h4>
        <p>{step.what_happens}</p>
      </section>

      <section className="fe-detail__section">
        <h4>Why it is necessary</h4>
        <p>{step.why_necessary}</p>
      </section>

      {step.connection_to_next && (
        <section className="fe-detail__section fe-detail__connection">
          <h4>
            <ArrowRight size={14} /> Connection to next step
          </h4>
          <p>{step.connection_to_next}</p>
        </section>
      )}

      {step.evidence_note && (
        <p className="fe-detail__evidence">{step.evidence_note}</p>
      )}

      <div className="fe-followup">
        <h4>Ask a follow-up about this step</h4>
        <form className="fe-followup__form" onSubmit={handleSubmit}>
          <input
            type="text"
            className="fe-followup__input"
            value={question}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={`Ask about ${step.symbol_name || step.file_path}...`}
            aria-label="Follow-up question"
            maxLength={1000}
            disabled={!sourceIsCurrent || followUpState?.loading}
          />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={!sourceIsCurrent || question.trim().length < 2 || followUpState?.loading}
          >
            <Send size={14} /> {followUpState?.loading ? 'Asking…' : followUpState?.error ? 'Try again' : 'Ask'}
          </Button>
        </form>

        {followUpState?.error && (
          <div className="fe-followup__error" role="alert">
            {followUpState.error}
          </div>
        )}

        {followUpState?.items?.length > 0 && (
          <div className="fe-followup__list">
            {followUpState.items.map((item, idx) => (
              <div key={idx} className="fe-followup__item">
                <div className="fe-followup__q">Q: {item.question}</div>
                <div className="fe-followup__a">
                  <AnswerMarkdown text={item.answer} />
                </div>
                {item.citations?.length > 0 && (
                  <div className="fe-followup__citations">
                    {item.citations.map((c, cIdx) => (
                      <button
                        key={cIdx}
                        type="button"
                        className="fe-citation-chip"
                        disabled={!sourceIsCurrent}
                        onClick={() => onOpenInExplorer(c.path, c.start_line, c.end_line)}
                      >
                        {c.path}:{c.start_line}–{c.end_line}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
