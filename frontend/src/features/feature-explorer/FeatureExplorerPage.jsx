import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Compass, Sparkles, AlertTriangle } from 'lucide-react';
import { getRepositoryById } from '../../services/api';
import Button from '../../components/Button';
import SearchInput from '../../components/SearchInput';
import LoadingState from '../../components/LoadingState';
import ErrorState from '../../components/ErrorState';
import EmptyState from '../../components/EmptyState';
import { showToast } from '../../utils/toast';
import {
  generateWalkthrough,
  listWalkthroughs,
  getWalkthrough,
  updateStepCompletion,
  askStepFollowUp,
  deleteWalkthrough,
} from './featureExplorerApi';
import StepFlow from './components/StepFlow';
import StepDetailPanel from './components/StepDetailPanel';
import SavedWalkthroughsList from './components/SavedWalkthroughsList';
import './FeatureExplorerPage.css';

const EXAMPLE_QUERIES = [
  'How does repository indexing work?',
  'How does authentication and session validation work?',
  'How does AI question answering retrieve code and generate citations?',
];

export default function FeatureExplorerPage() {
  const { repoId } = useParams();
  const navigate = useNavigate();

  const [repo, setRepo] = useState(null);
  const [pageLoading, setPageLoading] = useState(true);
  const [pageError, setPageError] = useState(null);

  const [query, setQuery] = useState('');
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState(null);

  const [savedList, setSavedList] = useState([]);
  const [activeWalkthrough, setActiveWalkthrough] = useState(null);
  const [selectedStepId, setSelectedStepId] = useState(null);
  const [updatingStepId, setUpdatingStepId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  // Per-step follow-up history & loading state: { [stepId]: { loading, error, items: [] } }
  const [followUps, setFollowUps] = useState({});

  const loadInitial = useCallback(async () => {
    setPageLoading(true);
    setPageError(null);
    try {
      const [repoRes, listRes] = await Promise.all([
        getRepositoryById(repoId),
        listWalkthroughs(repoId),
      ]);
      if (repoRes?.success) {
        setRepo(repoRes.repository);
      }
      const items = Array.isArray(listRes) ? listRes : [];
      setSavedList(items);

      if (items.length > 0) {
        const latest = await getWalkthrough(repoId, items[0].id);
        setActiveWalkthrough(latest);
        setSelectedStepId(latest?.steps?.[0]?.step_id || null);
      } else {
        setActiveWalkthrough(null);
        setSelectedStepId(null);
      }
    } catch (err) {
      setPageError(err.message || 'Failed to load Feature Explorer.');
    } finally {
      setPageLoading(false);
    }
  }, [repoId]);

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

  const handleGenerate = async (e) => {
    e?.preventDefault();
    const trimmed = query.trim();
    if (!trimmed || generating) return;

    setGenerating(true);
    setGenError(null);
    try {
      const created = await generateWalkthrough(repoId, trimmed);
      setActiveWalkthrough(created);
      setSelectedStepId(created?.steps?.[0]?.step_id || null);
      setFollowUps({});
      setQuery('');
      const updatedList = await listWalkthroughs(repoId);
      setSavedList(Array.isArray(updatedList) ? updatedList : []);
      showToast('Walkthrough generated and saved', 'success');
    } catch (err) {
      setGenError(err.message || 'Failed to generate feature walkthrough.');
    } finally {
      setGenerating(false);
    }
  };

  const handleSelectSaved = async (walkthroughId) => {
    setGenError(null);
    try {
      const full = await getWalkthrough(repoId, walkthroughId);
      setActiveWalkthrough(full);
      setSelectedStepId(full?.steps?.[0]?.step_id || null);
      setFollowUps({});
    } catch (err) {
      showToast(err.message || 'Could not load walkthrough', 'error');
    }
  };

  const handleDeleteSaved = async (walkthroughId) => {
    setDeletingId(walkthroughId);
    try {
      await deleteWalkthrough(repoId, walkthroughId);
      const remaining = savedList.filter((w) => w.id !== walkthroughId);
      setSavedList(remaining);
      if (activeWalkthrough?.id === walkthroughId) {
        if (remaining.length > 0) {
          const next = await getWalkthrough(repoId, remaining[0].id);
          setActiveWalkthrough(next);
          setSelectedStepId(next?.steps?.[0]?.step_id || null);
        } else {
          setActiveWalkthrough(null);
          setSelectedStepId(null);
        }
      }
      showToast('Walkthrough deleted', 'info');
    } catch (err) {
      showToast(err.message || 'Failed to delete walkthrough', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const handleToggleStep = async (stepId, completed) => {
    if (!activeWalkthrough) return;
    setUpdatingStepId(stepId);
    try {
      const updated = await updateStepCompletion(repoId, activeWalkthrough.id, stepId, completed);
      setActiveWalkthrough(updated);
      setSavedList((prev) =>
        prev.map((w) =>
          w.id === updated.id
            ? { ...w, completed_steps: updated.completed_steps, total_steps: updated.total_steps }
            : w
        )
      );
    } catch (err) {
      showToast(err.message || 'Could not update step progress', 'error');
    } finally {
      setUpdatingStepId(null);
    }
  };

  const handleAskFollowUp = async (stepId, question) => {
    if (!activeWalkthrough) return;
    setFollowUps((prev) => ({
      ...prev,
      [stepId]: { loading: true, error: null, items: prev[stepId]?.items || [] },
    }));
    try {
      const res = await askStepFollowUp(repoId, activeWalkthrough.id, stepId, question);
      setFollowUps((prev) => ({
        ...prev,
        [stepId]: {
          loading: false,
          error: null,
          items: [...(prev[stepId]?.items || []), res],
        },
      }));
    } catch (err) {
      setFollowUps((prev) => ({
        ...prev,
        [stepId]: {
          loading: false,
          error: err.message || 'Follow-up request failed.',
          items: prev[stepId]?.items || [],
        },
      }));
    }
  };

  const handleOpenInExplorer = (filePath, startLine, endLine) => {
    const params = new URLSearchParams({ file: filePath });
    if (startLine) params.set('line', String(startLine));
    if (endLine) params.set('end', String(endLine));
    navigate(`/explorer/${repoId}?${params.toString()}`);
  };

  if (pageLoading) {
    return <LoadingState message="Loading Feature Explorer…" />;
  }

  if (pageError) {
    return (
      <ErrorState
        title="Unable to load Feature Explorer"
        message={pageError}
        onRetry={loadInitial}
      />
    );
  }

  const selectedStep =
    activeWalkthrough?.steps?.find((s) => s.step_id === selectedStepId) || null;
  const repoReady = repo?.rawStatus === 'ready';

  return (
    <div className="fe-page">
      <header className="fe-header">
        <div>
          <div className="fe-header__eyebrow">
            <Compass size={15} /> Interactive Feature Explorer
          </div>
          <h1 className="fe-header__title">
            {repo?.name || `Repository #${repoId}`}
          </h1>
          <p className="fe-header__subtitle">
            Trace how a feature works end-to-end across frontend, API routes, services, AI pipelines, and database models.
          </p>
        </div>
      </header>

      <section className="fe-search-panel">
        <form className="fe-search-form" onSubmit={handleGenerate}>
          <div className="fe-search-form__input">
            <SearchInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Ask how a feature works (e.g. How does repository indexing work?)"
              aria-label="Feature query"
              disabled={generating || !repoReady}
            />
          </div>
          <Button
            type="submit"
            variant="primary"
            disabled={!query.trim() || generating || !repoReady}
          >
            <Sparkles size={16} />
            {generating ? 'Generating Walkthrough…' : 'Generate Walkthrough'}
          </Button>
        </form>

        {!repoReady && (
          <div className="fe-banner fe-banner--warn">
            <AlertTriangle size={16} />
            <span>
              Repository is currently <strong>{repo?.rawStatus || 'not ready'}</strong>. Wait for indexing to complete before generating new walkthroughs.
            </span>
          </div>
        )}

        <div className="fe-examples">
          <span className="fe-examples__label">Try:</span>
          {EXAMPLE_QUERIES.map((example) => (
            <button
              key={example}
              type="button"
              className="fe-example-chip"
              onClick={() => setQuery(example)}
              disabled={generating}
            >
              {example}
            </button>
          ))}
        </div>

        {genError && (
          <div className="fe-banner fe-banner--error" role="alert">
            <AlertTriangle size={16} />
            <span>{genError}</span>
          </div>
        )}
      </section>

      <div className="fe-layout">
        <aside className="fe-sidebar-col">
          <SavedWalkthroughsList
            walkthroughs={savedList}
            activeId={activeWalkthrough?.id}
            onSelect={handleSelectSaved}
            onDelete={handleDeleteSaved}
            deletingId={deletingId}
          />
        </aside>

        <main className="fe-main-col">
          {generating ? (
            <LoadingState message="Tracing code references and generating step-by-step walkthrough…" />
          ) : !activeWalkthrough ? (
            <EmptyState
              icon={<Compass size={32} />}
              title="No walkthrough selected"
              message="Enter a feature name or question above and click Generate Walkthrough to trace how it works in this repository."
            />
          ) : (
            <div className="fe-walkthrough">
              <div className="fe-walkthrough__header">
                <div>
                  <div className="fe-walkthrough__query">Query: {activeWalkthrough.feature_query}</div>
                  <h2 className="fe-walkthrough__title">{activeWalkthrough.title}</h2>
                  <p className="fe-walkthrough__summary">{activeWalkthrough.summary}</p>
                </div>
                <div className="fe-progress-pill">
                  {activeWalkthrough.completed_steps} / {activeWalkthrough.total_steps} completed
                </div>
              </div>

              {activeWalkthrough.limitations && (
                <div className="fe-banner fe-banner--warn">
                  <AlertTriangle size={16} />
                  <span>{activeWalkthrough.limitations}</span>
                </div>
              )}

              {activeWalkthrough.steps?.length === 0 ? (
                <EmptyState
                  title="Insufficient source evidence"
                  message={
                    activeWalkthrough.limitations ||
                    'No matching indexed code was found for this query.'
                  }
                />
              ) : (
                <div className="fe-workspace">
                  <StepFlow
                    steps={activeWalkthrough.steps}
                    selectedStepId={selectedStepId}
                    onSelectStep={setSelectedStepId}
                    onToggleStep={handleToggleStep}
                    updatingStepId={updatingStepId}
                  />
                  <StepDetailPanel
                    step={selectedStep}
                    onOpenInExplorer={handleOpenInExplorer}
                    onToggleStep={handleToggleStep}
                    updatingStepId={updatingStepId}
                    onAskFollowUp={handleAskFollowUp}
                    followUpState={selectedStep ? followUps[selectedStep.step_id] : null}
                  />
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
