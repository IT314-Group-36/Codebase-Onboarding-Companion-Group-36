import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, AlertCircle } from 'lucide-react';
import Button from './Button';
import './ConfirmDialog.css';

/**
 * Accessible modal confirmation dialog.
 */
export default function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'danger',
  loading = false,
  onConfirm,
  onCancel,
}) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const messageId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    const dialog = dialogRef.current;
    dialog?.querySelector('button:not(:disabled)')?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!loading) onCancel();
      } else if (e.key === 'Tab') {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const buttons = [...dialog.querySelectorAll('button:not(:disabled)')];
        const first = buttons[0];
        const last = buttons.at(-1);
        const active = document.activeElement;
        if (!buttons.includes(active) || (e.shiftKey ? active === first : active === last)) {
          e.preventDefault();
          (e.shiftKey ? last || dialog : first || dialog).focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, loading, onCancel]);

  if (!open) return null;

  return createPortal(
    <div className="cv-dialog-overlay" onClick={loading ? undefined : onCancel} role="presentation">
      <div
        className="cv-dialog"
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        aria-busy={loading}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={`cv-dialog__icon cv-dialog__icon--${variant}`} aria-hidden="true">
          {variant === 'danger' ? <AlertTriangle size={26} /> : <AlertCircle size={26} />}
        </div>
        <h3 id={titleId} className="cv-dialog__title">{title}</h3>
        <p id={messageId} className="cv-dialog__desc">{message}</p>
        <div className="cv-dialog__actions">
          <Button variant="ghost" onClick={onCancel} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button variant={variant} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
