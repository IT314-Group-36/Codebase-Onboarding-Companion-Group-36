
import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import './SearchInput.css';

/**
 * Reusable search input component.
 *
 * @param {Object} props
 * @param {string} props.value
 * @param {Function} props.onChange
 * @param {string} [props.placeholder='Search...']
 * @param {string} [props.className='']
 * @param {number} [props.debounceMs=0] Delay onChange notifications; zero preserves immediate updates.
 */
export default function SearchInput({
  value,
  onChange,
  placeholder = 'Search...',
  className = '',
  disabled = false,
  maxLength,
  debounceMs = 0,
  'aria-label': label = placeholder,
}) {
  const [draft, setDraft] = useState(value);
  const [previousValue, setPreviousValue] = useState(value);
  const timerRef = useRef(null);

  if (value !== previousValue) {
    setPreviousValue(value);
    setDraft(value);
  }

  useEffect(() => {
    clearTimeout(timerRef.current);
  }, [value]);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const updateValue = (nextValue) => {
    setDraft(nextValue);
    clearTimeout(timerRef.current);
    if (debounceMs > 0) {
      timerRef.current = setTimeout(() => onChange(nextValue), debounceMs);
    } else {
      onChange(nextValue);
    }
  };

  const clearValue = () => {
    clearTimeout(timerRef.current);
    setDraft('');
    onChange('');
  };

  return (
    <div className={`cv-search ${className}`}>
      <Search size={16} className="cv-search__icon" aria-hidden="true" />
      <input
        type="search"
        className="cv-search__input"
        placeholder={placeholder}
        value={draft}
        onChange={(e) => updateValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && draft) {
            e.preventDefault();
            clearValue();
          }
        }}
        aria-label={label}
        disabled={disabled}
        maxLength={maxLength}
      />
      {draft && (
        <button
          type="button"
          className="cv-search__clear"
          onClick={clearValue}
          aria-label="Clear search query"
          disabled={disabled}
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}
