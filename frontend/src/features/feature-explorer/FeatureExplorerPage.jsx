import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Compass, Sparkles, AlertTriangle } from 'lucide-react';
import { getRepositoryById } from '../../services/api';
import Button from '../../components/Button';
import PageHeader from '../../components/PageHeader';
import ConfirmDialog from '../../components/ConfirmDialog';
import SearchInput from '../../components/SearchInput';
import LoadingState from '../../components/LoadingState';
import ErrorState from '../../components/ErrorState';
import EmptyState from '../../components/EmptyState';
import { showToast } from '../../utils/toast';
import {
  generateWalkthrough,
  listWalkthroughs,
  WALKTHROUGH_PAGE_SIZE,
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
  return <FeatureExplorer key={repoId} repoId={repoId} />;
}

function FeatureExplorer({ repoId }) {
  const navigate = useNavigate();

  const [repo, setRepo] = useState(null);
  const [pageLoading, setPageLoading] = useState(true);
  const [pageError, setPageError] = useState(null);

  const [query, setQuery] = useState('');
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState(null);

  const [savedList, setSavedList] = useState([]);
  const [beforeId, setBeforeId] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [activeWalkthrough, setActiveWalkthrough] = useState(null);
  const [selectedStepId, setSelectedStepId] = useState(null);
  const [updatingWalkthroughId, setUpdatingWalkthroughId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const selectionRequest = useRef(0);

  // Step IDs are local to a walkthrough.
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
      setBeforeId(items.length === WALKTHROUGH_PAGE_SIZE ? items.at(-1).id : null);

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
    if (trimmed.length < 2 || generating || !repoReady) return;

    const selection = ++selectionRequest.current;
    setGenerating(true);
    setGenError(null);
    try {
      const created = await generateWalkthrough(repoId, trimmed);
      if (selectionRequest.current === selection) {
        setActiveWalkthrough(created);
        setSelectedStepId(created.steps?.[0]?.step_id || null);
      }
      setQuery('');
      setSavedList((prev) => [created, ...prev]);
      setRepo((prev) => ({ ...prev, commitSha: created.commit_sha }));
      showToast('Walkthrough generated and saved', 'success');
    } catch (err) {
      setGenError(err.message || 'Failed to generate feature walkthrough.');
    } finally {
      setGenerating(false);
    }
  };

  const handleSelectSaved = async (walkthroughId) => {
    const selection = ++selectionRequest.current;
    setGenError(null);
    try {
      const full = await getWalkthrough(repoId, walkthroughId);
      if (selectionRequest.current !== selection) return;
      setActiveWalkthrough(full);
      setSelectedStepId(full?.steps?.[0]?.step_id || null);
    } catch (err) {
      showToast(err.message || 'Could not load walkthrough', 'error');
    }
  };

  const handleLoadMore = async () => {
    if (!beforeId || loadingMore) return;
    setLoadingMore(true);
    try {
      const items = await listWalkthroughs(repoId, beforeId);
      setSavedList((prev) => [...prev, ...items]);
      setBeforeId(items.length === WALKTHROUGH_PAGE_SIZE ? items.at(-1).id : null);
    } catch (err) {
      showToast(err.message || 'Could not load more walkthroughs', 'error');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleDeleteSaved = async () => {
    if (!deleteTarget || deleting) return;
    const walkthroughId = deleteTarget.id;
    ++selectionRequest.current;
    setDeleting(true);
    try {
      await deleteWalkthrough(repoId, walkthroughId);
      setSavedList((prev) => prev.filter((w) => w.id !== walkthroughId));
      setActiveWalkthrough((prev) => prev?.id === walkthroughId ? null : prev);
      setDeleteTarget(null);
      showToast('Walkthrough deleted', 'info');
    } catch (err) {
      showToast(err.message || 'Failed to delete walkthrough', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleToggleStep = async (stepId, completed) => {
    if (!activeWalkthrough || updatingWalkthroughId !== null) return;
    setUpdatingWalkthroughId(activeWalkthrough.id);
    try {
      const updated = await updateStepCompletion(repoId, activeWalkthrough.id, stepId, completed);
      setActiveWalkthrough((prev) => prev?.id === updated.id ? updated : prev);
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
      setUpdatingWalkthroughId(null);
    }
  };

  const handleAskFollowUp = async (stepId, question) => {
    if (!sourceIsCurrent) return;
    const walkthroughId = activeWalkthrough.id;
    const key = `${walkthroughId}:${stepId}`;
    const updateFollowUp = (changes) => setFollowUps((prev) => ({
      ...prev, [key]: { items: [], ...prev[key], ...changes(prev[key]) },
    }));
    updateFollowUp(() => ({ loading: true, error: null, question }));
    try {
      const res = await askStepFollowUp(repoId, walkthroughId, stepId, question);
      updateFollowUp((prev) => ({ loading: false, question: '', items: [...(prev?.items || []), res] }));
      return true;
    } catch (err) {
      updateFollowUp(() => ({ loading: false, error: err.message || 'Follow-up request failed.' }));
    }
  };

  const handleOpenInExplorer = (filePath, startLine, endLine) => {
    if (!sourceIsCurrent) return;
    const params = new URLSearchParams({ file: filePath, commit: activeWalkthrough.commit_sha });
    if (startLine) params.set('line', String(startLine));
    if (endLine) params.set('end', String(endLine));
    navigate(`/explorer/${repoId}?${params.toString()}`);
  };

  if (pageLoading) {
    return <LoadingState message="Loading Feature Explorer…" fullPage />;
  }

  if (pageError) {
    return (
      <ErrorState
        title="Unable to load Feature Explorer"
        message={pageError}
        onAction={loadInitial}
      />
    );
  }

  const selectedStep =
    activeWalkthrough?.steps?.find((s) => s.step_id === selectedStepId) || null;
  const repoReady = repo?.rawStatus === 'ready';
  const sourceIsCurrent = Boolean(repoReady && activeWalkthrough?.commit_sha && activeWalkthrough.commit_sha === repo.commitSha);

  return (
    <div className="fe-page">
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete this walkthrough?"
        message="This permanently deletes the saved walkthrough and its progress."
        confirmLabel="Delete walkthrough"
        loading={deleting}
        onConfirm={handleDeleteSaved}
        onCancel={() => setDeleteTarget(null)}
      />
      <PageHeader
        eyebrow={
          <>
            <Compass size={13} /> Interactive Feature Explorer
          </>
        }
        titlePrefix={repo?.owner ? `${repo.owner} /` : undefined}
        title={repo?.name || `Repository #${repoId}`}
        subtitle="Trace how a feature works end-to-end across frontend, API routes, services, AI pipelines, and database models."
        onBack={() => navigate(`/repository/${repoId}`)}
        backLabel="Back to Repository Overview"
      />

      <section className="fe-search-panel">
        <form className="fe-search-form" onSubmit={handleGenerate}>
          <div className="fe-search-form__input">
            <SearchInput
              value={query}
              onChange={(value) => {
                setQuery(value);
                setGenError(null);
              }}
              placeholder="Ask how a feature works (e.g. How does repository indexing work?)"
              aria-label="Feature query"
              disabled={generating || !repoReady}
              maxLength={500}
            />
          </div>
          <Button
            type="submit"
            variant="primary"
            disabled={query.trim().length < 2 || generating || !repoReady}
          >
            <Sparkles size={16} />
            {generating ? 'Generating Walkthrough…' : genError ? 'Try again' : 'Generate Walkthrough'}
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
              onClick={() => {
                setQuery(example);
                setGenError(null);
              }}
              disabled={generating || !repoReady}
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
            onDelete={setDeleteTarget}
            hasMore={Boolean(beforeId)}
            loadingMore={loadingMore}
            onLoadMore={handleLoadMore}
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
              {activeWalkthrough.steps?.length > 0 && !sourceIsCurrent && (
                <p className="fe-banner fe-banner--warn">
                  Source links and follow-ups are unavailable. Generate a new walkthrough from the current index.
                </p>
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
                    updating={updatingWalkthroughId !== null}
                  />
                  <StepDetailPanel
                    step={selectedStep}
                    key={`${activeWalkthrough.id}:${selectedStepId}`}
                    sourceIsCurrent={sourceIsCurrent}
                    onOpenInExplorer={handleOpenInExplorer}
                    onToggleStep={handleToggleStep}
                    updating={updatingWalkthroughId !== null}
                    onAskFollowUp={handleAskFollowUp}
                    followUpState={followUps[`${activeWalkthrough.id}:${selectedStepId}`]}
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
