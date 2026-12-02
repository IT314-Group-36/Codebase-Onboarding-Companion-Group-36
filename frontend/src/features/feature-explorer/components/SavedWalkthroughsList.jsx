import { Trash2, BookOpen } from 'lucide-react';
import Button from '../../../components/Button';

export default function SavedWalkthroughsList({
  walkthroughs,
  activeId,
  onSelect,
  onDelete,
  hasMore,
  loadingMore,
  onLoadMore,
}) {
  if (walkthroughs.length === 0 && !hasMore) {
    return (
      <div className="fe-saved fe-saved--empty">
        <BookOpen size={16} />
        <span>No saved walkthroughs yet for this repository.</span>
      </div>
    );
  }

  return (
    <div className="fe-saved">
      <div className="fe-saved__header">
        <h3>Saved Walkthroughs ({walkthroughs.length})</h3>
      </div>
      <div className="fe-saved__list">
        {walkthroughs.map((item) => {
          const isActive = item.id === activeId;
          const pct = item.total_steps > 0 ? Math.round((item.completed_steps / item.total_steps) * 100) : 0;
          return (
            <div
              key={item.id}
              className={`fe-saved__item ${isActive ? 'fe-saved__item--active' : ''}`}
              onClick={() => onSelect(item.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(item.id);
                }
              }}
            >
              <div className="fe-saved__item-main">
                <div className="fe-saved__item-title">{item.title}</div>
                <div className="fe-saved__item-meta">
                  <span>
                    {item.completed_steps}/{item.total_steps} steps ({pct}%)
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="fe-saved__delete"
                aria-label={`Delete walkthrough ${item.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                    onDelete(item);
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          );
        })}
      </div>
      {hasMore && (
        <Button variant="ghost" size="sm" onClick={onLoadMore} loading={loadingMore}>
          Load more walkthroughs
        </Button>
      )}
    </div>
  );
}
