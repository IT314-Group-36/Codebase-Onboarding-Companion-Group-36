import { Sparkles, Loader2 } from 'lucide-react';
import Button from './Button';
import ErrorState from './ErrorState';
import './QAStates.css';

/** Shown after a question is sent, until the first words of the answer arrive. */
export function TypingIndicator() {
  return (
    <div className="cv-qa-msg cv-qa-msg--assistant">
      <div className="cv-qa-msg__avatar">
        <Sparkles size={15} aria-hidden="true" />
      </div>
      <div className="cv-qa-msg__content">
        <div className="cv-qa-msg__bubble cv-qa-msg__bubble--typing">
          <span className="cv-qa-typing-dots" aria-hidden="true">
            <span className="cv-qa-typing-dot" />
            <span className="cv-qa-typing-dot" />
            <span className="cv-qa-typing-dot" />
          </span>
          <span className="cv-qa-typing-label">Searching the codebase…</span>
        </div>
      </div>
    </div>
  );
}

/** Small label under an answer that is still being written. */
export function StreamingLabel() {
  return <span className="cv-qa-streaming">Generating answer…</span>;
}

/** Failure inside an assistant bubble: plain words plus one clear next step. */
export function AnswerError({ kind, message, onRetry, onUseSearch, retryDisabled, retryAfter }) {
  if (kind === 'llm-unconfigured') {
    return (
      <>
        <ErrorState
          compact
          title="AI answers are not set up"
          message="The backend has no LLM key, so it cannot write answers. Code Search still works without it."
          actionLabel="Switch to Code Search"
          onAction={onUseSearch}
        />
        {onRetry && <Button variant="secondary" size="sm" onClick={onRetry} disabled={retryDisabled}>Try again</Button>}
      </>
    );
  }
  return (
    <ErrorState
      compact
      title="Couldn't get an answer"
      message={retryAfter ? `${message} The server asked you to wait ${retryAfter} seconds before retrying.` : message}
      actionLabel="Try again"
      onAction={onRetry}
      actionDisabled={retryDisabled}
    />
  );
}

/** Invisible status line for screen readers: announces start, finish and failure, not every word. */
export function QAAnnouncer({ text }) {
  return (
    <div className="cv-sr-only" role="status" aria-live="polite">
      {text}
    </div>
  );
}

/** Shown while a sleeping free-tier backend starts up and the question is being retried. */
export function WakingBanner({ attempt, maxAttempts }) {
  return (
    <div className="cv-qa-waking" role="status" aria-live="polite">
      <Loader2 size={15} className="cv-qa-waking__icon" aria-hidden="true" />
      <p className="cv-qa-waking__text">
        The backend server is waking up (takes ~30-45s on free hosting). Your question is queued and will be
        sent automatically
        {attempt && maxAttempts ? ` (attempt ${attempt} of ${maxAttempts})` : ''}.
      </p>
    </div>
  );
}
