import { CheckCircle2, Circle, ArrowDown, ShieldCheck, Sparkles } from 'lucide-react';

const COMPONENT_LABELS = {
  frontend: 'Frontend',
  api: 'API Route',
  backend: 'Backend Service',
  ai_pipeline: 'AI Pipeline',
  database: 'Database',
  other: 'Module',
};

export default function StepFlow({
  steps,
  selectedStepId,
  onSelectStep,
  onToggleStep,
  updating,
}) {
  if (!steps || steps.length === 0) {
    return null;
  }

  return (
    <div className="fe-flow" role="list" aria-label="Feature execution steps">
      {steps.map((step, index) => {
        const isSelected = step.step_id === selectedStepId;
        const isLast = index === steps.length - 1;
        const compLabel = COMPONENT_LABELS[step.component_type] || 'Module';

        return (
          <div key={step.step_id} className="fe-flow__item" role="listitem">
            <div
              className={`fe-step-card ${isSelected ? 'fe-step-card--active' : ''} ${
                step.completed ? 'fe-step-card--completed' : ''
              }`}
            >
              <button
                type="button"
                className="fe-step-card__select"
                aria-current={isSelected || undefined}
                onClick={() => onSelectStep(step.step_id)}
              >
                <span className="fe-step-card__header">
                  <span className="fe-step-card__order">Step {step.order}</span>
                  <span className={`fe-badge fe-badge--${step.component_type}`}>{compLabel}</span>
                </span>
                <span className="fe-step-card__title">{step.title}</span>
                <span className="fe-step-card__meta">
                  <code className="fe-step-card__file">
                    {step.file_path}:{step.start_line}–{step.end_line}
                  </code>
                  {step.symbol_name && <span className="fe-step-card__symbol">{step.symbol_name}</span>}
                </span>
              </button>
              <button
                type="button"
                className="fe-step-card__check"
                aria-label={step.completed ? `Mark step ${step.order} incomplete` : `Mark step ${step.order} complete`}
                disabled={updating}
                onClick={() => onToggleStep(step.step_id, !step.completed)}
              >
                {step.completed ? (
                  <CheckCircle2 size={18} className="fe-check-icon fe-check-icon--done" />
                ) : (
                  <Circle size={18} className="fe-check-icon" />
                )}
              </button>
            </div>

            {!isLast && (
              <div className="fe-connector">
                <ArrowDown size={15} className="fe-connector__arrow" />
                <span
                  className={`fe-rel-pill fe-rel-pill--${step.relationship_type || 'inferred'}`}
                  title={step.evidence_note || ''}
                >
                  {step.relationship_type === 'verified' ? (
                    <>
                      <ShieldCheck size={12} /> Verified link
                    </>
                  ) : (
                    <>
                      <Sparkles size={12} /> Inferred flow
                    </>
                  )}
                </span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
