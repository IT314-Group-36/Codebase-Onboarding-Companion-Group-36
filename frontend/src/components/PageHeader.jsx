import { ArrowLeft } from 'lucide-react';
import './PageHeader.css';

/**
 * Shared page header (same layout as the Git History page): a plain header on
 * the page background with a back button, a small eyebrow label, the title,
 * a subtitle and the page actions on the right. No surrounding card.
 *
 * Props
 *  - eyebrow      small uppercase label above the title (string or node)
 *  - title        page title (string)
 *  - titlePrefix  optional muted text before the title, e.g. "owner /"
 *  - badge        optional node shown right after the title (status, branch chip)
 *  - subtitle     text (or node) under the title
 *  - meta         optional node under the subtitle (small metadata row)
 *  - onBack       if given, shows the back button
 *  - backLabel    accessible label for the back button
 *  - actions      buttons shown on the right
 *  - className    extra class for page-specific tweaks
 */
export default function PageHeader({
  eyebrow,
  title,
  titlePrefix,
  badge,
  subtitle,
  meta,
  onBack,
  backLabel = 'Back',
  actions,
  className = '',
}) {
  return (
    <header className={`cv-page-header${className ? ` ${className}` : ''}`}>
      {onBack && (
        <button
          type="button"
          className="cv-page-header__back"
          onClick={onBack}
          aria-label={backLabel}
          title={backLabel}
        >
          <ArrowLeft size={18} />
        </button>
      )}

      <div className="cv-page-header__text">
        {eyebrow && <p className="cv-page-header__eyebrow">{eyebrow}</p>}
        <div className="cv-page-header__title-row">
          {titlePrefix && <span className="cv-page-header__prefix">{titlePrefix}</span>}
          <h1 className="cv-page-header__title">{title}</h1>
          {badge}
        </div>
        {subtitle && <p className="cv-page-header__subtitle">{subtitle}</p>}
        {meta && <div className="cv-page-header__meta">{meta}</div>}
      </div>

      {actions && <div className="cv-page-header__actions">{actions}</div>}
    </header>
  );
}
