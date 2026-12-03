import { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Circle,
  Clock,
  ArrowLeft,
  GitBranch,
  FolderTree,
  RefreshCw,
  FileCode,
  CheckCheck,
  ChevronDown,
  ExternalLink,
  CircleDot,
  Info,
  AlertTriangle,
  LifeBuoy,
  Plus,
  Sparkles,
  Timer,
  ListChecks,
  Trash2,
} from 'lucide-react';
import {
  getOnboardingTasks,
  getManagedTasks,
  generateManagedTasks,
  addManagedTask,
  editManagedTask,
  deleteManagedTask,
  getSyncedIssues,
  updateIssueTodo,
  getFileTree,
  setTaskChecklistItem,
  getRepositoryById,
  syncRepositoryIssues,
  getIssueSyncStatus,
} from '../services/api';
import LoadingState from '../components/LoadingState';
import Button from '../components/Button';
import FilePicker from '../components/FilePicker';
import SyncedIssuesPanel from '../components/SyncedIssuesPanel';
const DimensionalProgressRing = lazy(() => import('../components/3d/DimensionalProgressRing'));
import { showToast } from '../utils/toast';
import './OnboardingPage.css';

const SYNC_POLL_MS = 2000;
const SYNC_POLL_MAX = 45; // about 90 seconds
const EMPTY_TASK = { title: '', description: '', difficulty: 'easy', related_files: [] }; // files are optional
const FOCUS_MAX = 1000; // longest description the server accepts for AI generation

function presentTask(task) {
  return { ...task, id: task.key, description: task.summary || '',
    targetFiles: (task.related_files || []).map((file) => typeof file === 'string' ? file : file.path),
    labels: task.labels || [], reasons: task.reasons?.length ? task.reasons :
      task.source === 'generated' ? ['Repository-specific learning task generated from available project context.'] : [],
    suggestedDay: task.suggested_day, };
}


const NEXT_STATUS = { pending: 'in-progress', 'in-progress': 'completed', completed: 'pending' };
const NEXT_LABEL = {
  pending: 'Mark as in progress',
  'in-progress': 'Mark as complete',
  completed: 'Mark as not started',
};

const SOURCE_FILTERS = [
  { id: 'ALL', label: 'All' },
  { id: 'issue', label: 'GitHub issues' },
  { id: 'generated', label: 'AI / Orientation' },
  { id: 'manual', label: 'Manual' },
];

/** What went wrong with the issue sync, and what the person can do about it. */
function troubleshootingFor(sync, hasIssueTasks) {
  const tips = [];
  if (sync.status === 'failed') {
    tips.push(
      `The last issue sync failed${sync.message ? `: ${sync.message}` : '.'}`,
      'Private repository? Sign out and sign in with GitHub again so the app has a valid token, then press "Sync issues".',
      'GitHub rate limits: if the message mentions a limit, wait a few minutes and try again.',
      'Check that the repository still exists and that issues are enabled in its GitHub settings.'
    );
  } else if (sync.status === 'never') {
    tips.push('Issues have not been fetched yet. Press "Sync issues" to look for beginner-friendly ones.');
  } else if (sync.status === 'ok' && !hasIssueTasks) {
    tips.push(
      'No eligible beginner issues were found. Use Generate AI Tasks or Add Task to continue.'
    );
  }
  return tips;
}

/**
 * Page: your ongoing Tasks list. Beginner-friendly GitHub issues for this repository (easiest first) plus orientation
 * tasks built from the repository's own analysis, with progress saved on the server.
 */
function OnboardingJourney({ repoId }) {
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [repo, setRepo] = useState(null);
  const [plan, setPlan] = useState(null); // { tasks, sync, notes, fallbackUsed, eligibleIssues }
  const [tasks, setTasks] = useState([]);
  const [issues, setIssues] = useState([]); // synced GitHub issues, kept apart from the task list
  const [issueBusy, setIssueBusy] = useState(false);
  const [repoFiles, setRepoFiles] = useState(null); // indexed, non-sensitive paths for the file picker (loaded on first use)
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState(null);
  const [statusFilter, setStatusFilter] = useState('ALL'); // 'ALL' | 'PENDING' | 'COMPLETED'
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [expandedTaskId, setExpandedTaskId] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [guiding, setGuiding] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [genOpen, setGenOpen] = useState(false); // the "describe what you want" panel
  const [generationError, setGenerationError] = useState('');
  const [genText, setGenText] = useState('');
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(EMPTY_TASK);
  const [difficultyFilter, setDifficultyFilter] = useState('ALL');
  const savingRef = useRef(new Set()); // task ids with a save in flight (ignore double clicks)
  const [savingTaskIds, setSavingTaskIds] = useState(() => new Set());
  const checkRef = useRef(new Set()); // `${taskId}:${index}` checklist saves in flight
  const [checkSaving, setCheckSaving] = useState(() => new Set());
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    async function loadData() {
      try {
        const [repoRes, managed, legacyResult, issueRes] = await Promise.all([
          getRepositoryById(repoId), getManagedTasks(repoId),
          getOnboardingTasks(repoId).catch(() => null),
          getSyncedIssues(repoId).catch(() => null), // the task list still works if this fails
        ]);
        if (!isMounted) return;
        setIssues(issueRes?.issues || []);
        if (repoRes.success) setRepo(repoRes.repository);
        setPlan({ sync: managed.sync || { status: 'never', fetched: 0 }, notes: legacyResult?.notes || [] });
        // Preserve all original issue-ranking reasons, labels and relevant files when
        // there is a matching legacy plan entry. The durable managed-task records
        // remain authoritative for identities and progress.
        const oldByKey = new Map((legacyResult?.tasks || []).map((t) => [
          t.source === 'issue' ? `issue-${t.number}` : t.title.toLowerCase().trim(), t,
        ]));
        setTasks((managed.tasks || []).map((task) => {
          const old = oldByKey.get(task.source === 'issue' ? task.key : task.title.toLowerCase().trim());
          const current = presentTask(task);
          if (!old) return current;
          return { ...current, reasons: old.reasons || [], labels: old.labels || [],
            guide: old.guide || null,
            // A manual task keeps exactly the files the user picked, including none.
            targetFiles: current.targetFiles.length || task.source === 'manual' ? current.targetFiles : old.targetFiles || [],
          };
        }));
        setLoadError(null);
      } catch (err) {
        if (isMounted) setLoadError(err.message || 'Could not load tasks.');
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    loadData();
    return () => {
      isMounted = false;
    };
  }, [repoId, reloadKey]);

  // The picker needs the repository's files only once the form is opened.
  const loadFiles = async () => {
    setFilesLoading(true);
    setFilesError(null);
    try {
      const res = await getFileTree(repoId);
      if (!aliveRef.current) return;
      setRepoFiles((res.files || []).filter((file) => !file.sensitive).map((file) => file.path));
    } catch (err) {
      if (aliveRef.current) setFilesError(err.message || 'Could not load the repository files.');
    } finally {
      if (aliveRef.current) setFilesLoading(false);
    }
  };
  const openForm = (taskId, values) => {
    setForm(values);
    setEditing(taskId);
    if (repoFiles === null && !filesLoading) loadFiles();
  };

  // Fetch issues from GitHub in the background, then reload the plan when the sync finishes
  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      let sync = await syncRepositoryIssues(repoId).catch(async (err) => {
        if (err.status === 409) return getIssueSyncStatus(repoId); // already running: just wait for it
        throw err;
      });
      for (let i = 0; i < SYNC_POLL_MAX && aliveRef.current && ['queued', 'syncing'].includes(sync.status); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, SYNC_POLL_MS));
        sync = await getIssueSyncStatus(repoId);
      }
      if (!aliveRef.current) return;
      if (sync.status === 'ok') {
        showToast(sync.fetched ? `Fetched ${sync.fetched} open issues.` : 'Sync finished. No open issues found.', 'success');
      } else if (sync.status === 'failed') {
        showToast(`Issue sync failed: ${sync.message || 'unknown error'}`, 'error');
      } else {
        showToast('The sync is still running. Refresh in a moment.', 'info');
      }
      setReloadKey((k) => k + 1);
    } catch (err) {
      if (aliveRef.current) showToast(err.message || 'Could not start the issue sync.', 'error');
    } finally {
      if (aliveRef.current) setSyncing(false);
    }
  };

  // Sends the developer's description to the AI; the server adds exactly 3 new tasks and keeps every existing one.
  const handleGenerate = async (event) => {
    event?.preventDefault?.();
    if (generating) return;
    setGenerating(true);
    setGenerationError('');
    try {
      const result = await generateManagedTasks(repoId, genText);
      if (!aliveRef.current) return;
      const added = result.tasks || [];
      setGenText('');
      setGenOpen(false);
      setReloadKey((key) => key + 1);
      const mix = ['easy', 'medium', 'hard']
        .map((level) => [level, added.filter((task) => task.difficulty === level).length])
        .filter(([, count]) => count > 0)
        .map(([level, count]) => `${count} ${level}`)
        .join(', ');
      showToast(`${added.length} new tasks added${mix ? ` (${mix})` : ''}. Existing progress preserved.`, 'success');
    } catch (err) {
      if (aliveRef.current) setGenerationError(err.message || 'Could not generate tasks. Please try again.');
    } finally {
      if (aliveRef.current) setGenerating(false);
    }
  };

  const handleSave = async (event) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const values = { title: form.title.trim(), description: form.description.trim(),
      difficulty: form.difficulty, related_files: form.related_files };
    try {
      if (editing === 'new') await addManagedTask(repoId, values);
      else await editManagedTask(repoId, editing, values);
      setEditing(null);
      setForm(EMPTY_TASK);
      setReloadKey((key) => key + 1);
      showToast('Task saved', 'success');
    } catch (err) { showToast(err.message || 'Unable to save task', 'error'); }
    finally { setSaving(false); }
  };

  // Any task can be removed. A GitHub issue task only leaves the list: the issue itself is untouched.
  const handleRemove = async (task) => {
    const note = task.source === 'issue'
      ? ' The GitHub issue itself is not deleted and stays in the synced issues below.'
      : task.source === 'generated' ? ' It will not be suggested again.' : '';
    if (!window.confirm(`Remove "${task.title}" from your list?${note}`)) return;
    try {
      await deleteManagedTask(repoId, task.id);
      setExpandedTaskId((id) => (id === task.id ? null : id));
      setReloadKey((key) => key + 1);
      showToast('Task removed from your list', 'success');
    } catch (err) { showToast(err.message || 'Unable to remove task', 'error'); }
  };

  // Add / remove synced issues on the to-do list. Resolves true when the server confirmed the change.
  const handleIssueTodo = async (numbers, action) => {
    if (issueBusy) return false;
    setIssueBusy(true);
    try {
      const res = await updateIssueTodo(repoId, numbers, action);
      if (!aliveRef.current) return false;
      const count = action === 'add' ? (res.tasks || []).length : (res.removed || []).length;
      setReloadKey((key) => key + 1);
      showToast(
        action === 'add'
          ? `${count} issue${count === 1 ? '' : 's'} added to your to-do list.`
          : `${count} issue${count === 1 ? '' : 's'} removed from your to-do list. The issues themselves are untouched.`,
        'success'
      );
      return true;
    } catch (err) {
      if (aliveRef.current) showToast(err.message || 'Could not update your to-do list.', 'error');
      return false;
    } finally {
      if (aliveRef.current) setIssueBusy(false);
    }
  };

  // Ask the LLM for a short guide per issue task (the plan itself works without it). Keeps the saved statuses as they are.
  const handleWriteGuides = async () => {
    if (guiding) return;
    setGuiding(true);
    try {
      const res = await getOnboardingTasks(repoId, { explain: true });
      if (!aliveRef.current) return;
      const guides = new Map(res.tasks.filter((t) => t.guide).map((t) => [t.id, t.guide]));
      setTasks((prev) => prev.map((t) => (guides.has(t.id) ? { ...t, guide: guides.get(t.id) } : t)));
      showToast(guides.size ? 'Guides added. Expand a task to read it.' : 'No guides were written for these tasks.', 'info');
    } catch (err) {
      if (aliveRef.current) {
        showToast(
          err.status === 503 ? 'Guides need an LLM key on the server (LLM_API_KEY).' : err.message || 'Could not write guides.',
          'error'
        );
      }
    } finally {
      if (aliveRef.current) setGuiding(false);
    }
  };

  // pending -> in progress -> completed -> pending. Reflect a change only after the server confirms it.
  const handleCycleTask = async (taskId) => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task || savingRef.current.has(taskId)) return;
    const next = NEXT_STATUS[task.status] || 'pending';

    savingRef.current.add(taskId);
    setSavingTaskIds((prev) => new Set(prev).add(taskId));
    try {
      const saved = await editManagedTask(repoId, taskId, { status: next });
      if (saved.key !== taskId || saved.status !== next) {
        throw new Error('The server did not confirm the requested task status. Please try again.');
      }
      if (aliveRef.current) {
        setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, status: saved.status } : t)));
      }
    } catch (err) {
      if (aliveRef.current) {
        showToast(err.message || 'Could not save your progress. Please try again.', 'error');
      }
    } finally {
      savingRef.current.delete(taskId);
      if (aliveRef.current) {
        setSavingTaskIds((prev) => {
          const nextSaving = new Set(prev);
          nextSaving.delete(taskId);
          return nextSaving;
        });
      }
    }
  };

  // Tick or untick one checklist step. Saved on the server; the box changes only once the server confirms it.
  const handleToggleCheck = async (taskId, index, done) => {
    const id = `${taskId}:${index}`;
    if (checkRef.current.has(id)) return;
    checkRef.current.add(id);
    setCheckSaving((prev) => new Set(prev).add(id));
    try {
      const saved = await setTaskChecklistItem(repoId, taskId, index, done);
      if (saved.key !== taskId || saved.checklist?.[index]?.done !== done) {
        throw new Error('The server did not confirm the checklist change. Please try again.');
      }
      if (aliveRef.current) {
        setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, checklist: saved.checklist } : t)));
      }
    } catch (err) {
      if (aliveRef.current) showToast(err.message || 'Could not save the checklist. Please try again.', 'error');
    } finally {
      checkRef.current.delete(id);
      if (aliveRef.current) {
        setCheckSaving((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  };

  const totalTasks = tasks.length;
  const completedCount = tasks.filter((t) => t.status === 'completed').length;
  const inProgressCount = tasks.filter((t) => t.status === 'in-progress').length;
  const pendingCount = totalTasks - completedCount - inProgressCount;
  const progressPercent = totalTasks > 0 ? Math.round((completedCount / totalTasks) * 100) : 0;

  const filteredTasks = useMemo(
    () =>
      tasks.filter((task) => {
        const matchesStatus =
          statusFilter === 'ALL' ||
          (statusFilter === 'COMPLETED' && task.status === 'completed') ||
          (statusFilter === 'PENDING' && task.status !== 'completed');
        const matchesSource = sourceFilter === 'ALL' || task.source === sourceFilter;
        return matchesStatus && matchesSource && (difficultyFilter === 'ALL' || task.difficulty === difficultyFilter);
      }),
    [tasks, statusFilter, sourceFilter, difficultyFilter]
  );

  if (loading) {
    return <LoadingState message="Loading your repository tasks..." fullPage />;
  }

  const effectiveRepo = repo || { id: repoId, name: `Repository ${repoId}`, owner: 'GitHub', branch: 'main' };
  const sync = plan?.sync || { status: 'never', message: null, fetched: 0 };
  const hasIssueTasks = tasks.some((t) => t.source === 'issue');
  const tips = troubleshootingFor(sync, hasIssueTasks);
  const howToRun = repo?.summary?.how_to_run && repo.summary.how_to_run !== 'n/a' ? repo.summary.how_to_run : null;
  const syncBusy = syncing || ['queued', 'syncing'].includes(sync.status);

  return (
    <div className="cv-onboarding-page">
      {/* Page Header */}
      <header className="cv-onboarding-header">
        <div className="cv-onboarding-header__main">
          <button
            type="button"
            className="cv-onboarding-back-btn"
            onClick={() => navigate(`/repository/${repoId}`)}
            title="Back to Repository Overview"
          >
            <ArrowLeft size={16} />
          </button>
          <div>
            <div className="cv-onboarding-title-row">
              <span className="cv-onboarding-owner">{effectiveRepo.owner} /</span>
              <h1 className="cv-onboarding-name">{effectiveRepo.name}</h1>
              <span className="cv-onboarding-branch-chip">
                <GitBranch size={12} /> {effectiveRepo.branch}
              </span>
            </div>
            <p className="cv-onboarding-subtitle">Tasks — ongoing learning and contributions for this repository</p>
          </div>
        </div>

        <div className="cv-onboarding-header__actions">
          <Button
            variant="secondary"
            size="md"
            icon={<FolderTree size={15} />}
            onClick={() => navigate(`/explorer/${repoId}`)}
          >
            Code Explorer
          </Button>

          <Button
            variant="primary"
            size="md"
            icon={<RefreshCw size={15} />}
            onClick={handleSync}
            disabled={syncBusy}
          >
            {syncBusy ? 'Syncing issues...' : 'Sync issues'}
          </Button>
        </div>
      </header>

      {loadError && (
        <div className="cv-onboarding-notice cv-onboarding-notice--error" role="alert">
          <AlertTriangle size={16} />
          <div>
            <strong>Could not load your tasks.</strong> {loadError}
            <div>
              <Button variant="secondary" size="sm" onClick={() => { setLoading(true); setReloadKey((k) => k + 1); }}>
                Try again
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Progress & Milestone Overview Banner */}
      <section className="cv-onboarding-summary-strip">
        <div className="cv-onboarding-progress-card">
          <div className="cv-onboarding-progress-header">
            <div className="cv-onboarding-progress-info">
              <span className="cv-onboarding-progress-label">TASK PROGRESS</span>
              <h3 className="cv-onboarding-progress-headline">
                {completedCount} of {totalTasks} tasks completed
              </h3>
              <p className="cv-onboarding-progress-sub">
                {hasIssueTasks
                  ? 'Repository tasks and GitHub issues. Your progress is saved to your account.'
                  : 'Your AI, manual and GitHub tasks are saved to your account.'}
              </p>
            </div>
            <div className="cv-onboarding-progress-3d-wrap">
              <Suspense fallback={<div style={{ width: 114, height: 114 }} />}>
                <DimensionalProgressRing
                  progressPercent={progressPercent}
                  totalTasks={totalTasks}
                  completedCount={completedCount}
                  size={114}
                />
              </Suspense>
            </div>
          </div>

          <div className="cv-onboarding-bar-track">
            <div
              className="cv-onboarding-bar-fill"
              style={{ width: `${progressPercent}%` }}
              role="progressbar"
              aria-label="Task progress"
              aria-valuenow={progressPercent}
              aria-valuemin="0"
              aria-valuemax="100"
            />
          </div>

          <div className="cv-onboarding-stat-pills">
            <span className="cv-onboarding-pill">
              <CheckCheck size={14} style={{ color: 'var(--status-success)' }} />
              <span>{completedCount} Completed</span>
            </span>
            <span className="cv-onboarding-pill">
              <Clock size={14} style={{ color: 'var(--status-warning)' }} />
              <span>{inProgressCount} In Progress</span>
            </span>
            <span className="cv-onboarding-pill">
              <Circle size={14} style={{ color: 'var(--text-muted)' }} />
              <span>{pendingCount} Not started</span>
            </span>
            <span className="cv-onboarding-pill cv-onboarding-pill--time">
              <CircleDot size={14} />
              <span>
                {sync.status === 'ok' && (sync.synced_at || sync.syncedAt)
                  ? `Issues synced ${new Date((sync.synced_at || sync.syncedAt)).toLocaleDateString()}`
                  : sync.status === 'failed'
                  ? 'Last issue sync failed'
                  : sync.status === 'never'
                  ? 'Issues not synced yet'
                  : 'Syncing issues...'}
              </span>
            </span>
          </div>
        </div>
      </section>

      {plan?.notes?.length > 0 && (
        <section
          className={`cv-onboarding-about ${plan.notes.some((n) => n.toLowerCase().includes('failed')) ? 'cv-onboarding-about--warn' : ''}`}
          aria-label="About these tasks"
        >
          <Info size={18} aria-hidden="true" />
          <div>
            <strong>About these tasks</strong>
            <ul>{plan.notes.map((note) => <li key={note}>{note}</li>)}</ul>
          </div>
        </section>
      )}

      {/* Setup & troubleshooting */}
      <section className="cv-onboarding-help">
        <button
          type="button"
          className="cv-onboarding-help__toggle"
          onClick={() => setHelpOpen((o) => !o)}
          aria-expanded={helpOpen}
        >
          <LifeBuoy size={16} />
          <span>Setup &amp; troubleshooting</span>
          {tips.length > 0 && <span className="cv-onboarding-help__badge">{tips.length}</span>}
          <ChevronDown
            size={16}
            style={{ marginLeft: 'auto', transform: helpOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease' }}
          />
        </button>
        {helpOpen && (
          <div className="cv-onboarding-help__body">
            <h4>Getting set up</h4>
            <ol>
              <li>Clone the repository and open it in your editor.</li>
              {howToRun ? (
                <li>
                  Run it as the project describes: <em>{howToRun}</em>
                </li>
              ) : (
                <li>Read the README for the install and run steps (this repository has no run summary yet).</li>
              )}
              <li>Pick a task below. Open its related files in the Code Explorer to see where to start.</li>
              <li>
                Create a branch for your change (<code>git checkout -b my-first-change</code>), push it, and open a pull
                request. Never push straight to the main branch.
              </li>
            </ol>
            {tips.length > 0 && (
              <>
                <h4>Something not working?</h4>
                <ul>
                  {tips.map((tip) => (
                    <li key={tip}>{tip}</li>
                  ))}
                </ul>
              </>
            )}
            <p className="cv-onboarding-help__foot">
              GitHub issue difficulty is based on labels and issue details. Every batch of AI tasks has one easy, one medium and one hard task.
            </p>
          </div>
        )}
      </section>

      {/* New actions use the persistent Tasks API; original onboarding layout is preserved. */}
      <div className="cv-task-actions">
        <div><strong>Generate AI Tasks</strong>
          <p>Analyze README, files, dependencies and issues and get 3 tasks. Describe what you want to work on and what you already know. Each batch has one easy, one medium and one hard task.</p>
          <Button variant="primary" icon={<Sparkles size={15}/>} disabled={generating}
            onClick={() => setGenOpen((open) => !open)} aria-expanded={genOpen}>
            {tasks.length ? 'Generate More Tasks' : 'Generate AI Tasks'}
          </Button>
        </div>
        <div><strong>Add Task</strong><p>Create, edit and track your own repository tasks whenever you want.</p>
          <Button variant="secondary" icon={<Plus size={15}/>} onClick={() => openForm('new', EMPTY_TASK)}>Add Task</Button>
        </div>
      </div>
      {genOpen && <form className="cv-task-form cv-gen-form" onSubmit={handleGenerate} aria-label="Generate AI tasks">
        <h3>Generate 3 AI tasks</h3>
        <label htmlFor="cv-gen-description">What do you want to work on, and what do you already know? (optional)
          <textarea id="cv-gen-description" rows={4} maxLength={FOCUS_MAX} value={genText} disabled={generating}
            placeholder="e.g. I know Python and Git but I have never used FastAPI. I want to understand the API layer and write my first test."
            onChange={(e) => setGenText(e.target.value)} />
          <span className="cv-gen-count">{genText.length}/{FOCUS_MAX}</span>
        </label>
        {generationError && <p role="alert" className="cv-onboarding-notice cv-onboarding-notice--error">{generationError}</p>}
        <div className="cv-task-form-actions">
          <Button variant="primary" type="submit" icon={<Sparkles size={15}/>} disabled={generating}>
            {generating ? 'Generating...' : generationError ? 'Try again' : 'Generate 3 tasks'}
          </Button>
          <Button variant="secondary" type="button" disabled={generating} onClick={() => setGenOpen(false)}>Cancel</Button>
        </div>
      </form>}
      {editing && <form className="cv-task-form" onSubmit={handleSave}>
        <h3>{editing === 'new' ? 'Add Task' : 'Edit Task'}</h3>
        <label>Title<input required minLength={5} maxLength={200} value={form.title} onChange={(e) => setForm((v) => ({...v, title: e.target.value}))}/></label>
        <label>Description<textarea required rows={3} value={form.description} onChange={(e) => setForm((v) => ({...v, description: e.target.value}))}/></label>
        <label>Difficulty<select value={form.difficulty} onChange={(e) => setForm((v) => ({...v, difficulty: e.target.value}))}>
          <option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option>
        </select></label>
        <div className="cv-task-field">
          <label htmlFor="cv-task-files">Related files (optional)</label>
          <FilePicker id="cv-task-files" files={repoFiles || []} value={form.related_files} loading={filesLoading}
            error={filesError} onRetry={loadFiles} disabled={saving}
            onChange={(next) => setForm((v) => ({ ...v, related_files: next }))} />
        </div>
        <div className="cv-task-form-actions">
          <Button variant="primary" type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Task'}</Button>
          <Button variant="secondary" type="button" onClick={() => setEditing(null)}>Cancel</Button>
        </div>
      </form>}

      <section className="cv-onboarding-tasks-head">
        <div>
          <h2 className="cv-onboarding-section-title">All Tasks</h2>
          <p className="cv-onboarding-section-help">
            AI-generated, manual and GitHub issue tasks in one list. Click the circle to move a task from Pending to In
            Progress to Completed, expand it for details, or remove any task you no longer want.
          </p>
        </div>
        <div className="cv-onboarding-sync">
          <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={handleSync} disabled={syncBusy}>
            {syncBusy ? 'Checking GitHub…' : 'Check GitHub for new tasks'}
          </Button>
          <span className="cv-onboarding-sync__status">
            {sync.status === 'ok' ? `${sync.fetched} issues fetched` : sync.status === 'never' ? 'Issues not synced yet' : sync.status}
          </span>
        </div>
      </section>

      {/* Filter and Tab Bar */}
      <section className="cv-onboarding-controls">
        <div className="cv-onboarding-status-tabs" role="group" aria-label="Filter tasks by status">
          <button
            type="button"
            className={`cv-onboarding-tab ${statusFilter === 'ALL' ? 'cv-onboarding-tab--active' : ''}`}
            aria-pressed={statusFilter === 'ALL'}
            onClick={() => setStatusFilter('ALL')}
          >
            All ({totalTasks})
          </button>
          <button
            type="button"
            className={`cv-onboarding-tab ${statusFilter === 'PENDING' ? 'cv-onboarding-tab--active' : ''}`}
            aria-pressed={statusFilter === 'PENDING'}
            onClick={() => setStatusFilter('PENDING')}
          >
            To do ({totalTasks - completedCount})
          </button>
          <button
            type="button"
            className={`cv-onboarding-tab ${statusFilter === 'COMPLETED' ? 'cv-onboarding-tab--active' : ''}`}
            aria-pressed={statusFilter === 'COMPLETED'}
            onClick={() => setStatusFilter('COMPLETED')}
          >
            Completed ({completedCount})
          </button>
        </div>

        <div className="cv-task-difficulty-filter">
          <label htmlFor="cv-task-difficulty">Difficulty</label>
          <select id="cv-task-difficulty" value={difficultyFilter} onChange={(e) => setDifficultyFilter(e.target.value)}>
            <option value="ALL">All difficulties</option><option value="easy">Easy</option>
            <option value="medium">Medium</option><option value="hard">Hard</option>
          </select>
        </div>
        <div className="cv-onboarding-category-pills" role="group" aria-label="Filter tasks by source">
          {SOURCE_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`cv-onboarding-cat-chip ${sourceFilter === f.id ? 'cv-onboarding-cat-chip--active' : ''}`}
              aria-pressed={sourceFilter === f.id}
              onClick={() => setSourceFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </section>

      {/* Task List */}
      <div className="cv-onboarding-list">
        {totalTasks === 0 && !loadError ? (
          <div className="cv-onboarding-empty">
            <CircleDot size={36} />
            <h3>No tasks yet</h3>
            <p>
              Generate repository-specific AI tasks, create a manual task, or add a synced GitHub issue to your to-do list.
            </p>
            <Button variant="primary" size="sm" onClick={handleSync} disabled={syncBusy}>
              {syncBusy ? 'Syncing issues...' : 'Sync issues'}
            </Button>
          </div>
        ) : filteredTasks.length === 0 ? (
          <div className="cv-onboarding-empty">
            <CheckCircle2 size={36} style={{ color: 'var(--status-success)' }} />
            <h3>No tasks match the active filter</h3>
            <p>Try another filter to see the rest of your tasks.</p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setStatusFilter('ALL');
                setSourceFilter('ALL');
                setDifficultyFilter('ALL');
              }}
            >
              Reset Filters
            </Button>
          </div>
        ) : (
          filteredTasks.map((task) => {
            const isCompleted = task.status === 'completed';
            const isInProgress = task.status === 'in-progress';
            const isSaving = savingTaskIds.has(task.id);
            const isExpanded = expandedTaskId === task.id;

            return (
              <article
                key={task.id}
                className={`cv-onboarding-card ${isCompleted ? 'cv-onboarding-card--completed' : ''}`}
              >
                <div className="cv-onboarding-card__head">
                  <button
                    type="button"
                    className={`cv-onboarding-checkbox ${isCompleted ? 'cv-onboarding-checkbox--checked' : ''}`}
                    onClick={() => handleCycleTask(task.id)}
                    disabled={isSaving}
                    aria-busy={isSaving}
                    aria-label={NEXT_LABEL[task.status] || NEXT_LABEL.pending}
                    title={isSaving ? 'Saving progress…' : NEXT_LABEL[task.status] || NEXT_LABEL.pending}
                  >
                    {isCompleted ? <CheckCircle2 size={20} /> : isInProgress ? <Clock size={20} /> : <Circle size={20} />}
                  </button>

                  <div className="cv-onboarding-card__info" onClick={() => setExpandedTaskId(isExpanded ? null : task.id)}>
                    <div className="cv-onboarding-card__tags">
                      <span className={`cv-onboarding-diff cv-onboarding-diff--${task.difficulty}`}>{task.difficulty}</span>
                      <span className="cv-onboarding-cat-tag">
                        {task.source === 'issue' ? `GitHub issue #${task.number}` : task.source === 'manual' ? 'Manual' : 'AI / Orientation'}
                      </span>
                      {task.duration_days && (
                        <span className="cv-onboarding-cat-tag cv-task-duration" title="Estimated time to finish">
                          <Timer size={12} /> ~{task.duration_days} {task.duration_days === 1 ? 'day' : 'days'}
                        </span>
                      )}
                      {isInProgress && <span className="cv-onboarding-cat-tag">In progress</span>}
      
                    </div>

                    <h2 className={`cv-onboarding-card__title ${isCompleted ? 'cv-onboarding-card__title--done' : ''}`}>
                      {task.title}
                    </h2>
                  </div>

                  <button
                    type="button"
                    className="cv-onboarding-card__expand cv-task-remove"
                    onClick={() => handleRemove(task)}
                    aria-label={`Remove task: ${task.title}`}
                    title="Remove from your list"
                  >
                    <Trash2 size={16} />
                  </button>

                  <button
                    type="button"
                    className="cv-onboarding-card__expand"
                    onClick={() => setExpandedTaskId(isExpanded ? null : task.id)}
                    aria-label={isExpanded ? 'Collapse task details' : 'Expand task details'}
                    aria-expanded={isExpanded}
                  >
                    <ChevronDown
                      size={18}
                      style={{ transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease' }}
                    />
                  </button>
                </div>

                {task.description && <p className="cv-onboarding-card__desc">{task.description}</p>}

                {task.checklist?.length > 0 && (
                  <div className="cv-task-checklist">
                    <div className="cv-task-checklist__head">
                      <ListChecks size={14} /> Checklist
                      <span>{task.checklist.filter((item) => item.done).length}/{task.checklist.length} done</span>
                    </div>
                    <ul>
                      {task.checklist.map((item, index) => (
                        <li key={`${index}-${item.text}`}>
                          <label className={item.done ? 'cv-task-check--done' : ''}>
                            <input
                              type="checkbox"
                              checked={item.done}
                              disabled={checkSaving.has(`${task.id}:${index}`)}
                              onChange={(e) => handleToggleCheck(task.id, index, e.target.checked)}
                            />
                            <span>{item.text}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}


                {task.labels.length > 0 && (
                  <div className="cv-onboarding-labels">
                    {task.labels.map((label) => (
                      <span key={label} className="cv-onboarding-label-chip">
                        {label}
                      </span>
                    ))}
                  </div>
                )}

                {task.targetFiles.length > 0 && (
                  <div className="cv-onboarding-card__files">
                    <span className="cv-onboarding-files-label">Relevant Files:</span>
                    <div className="cv-onboarding-files-list">
                      {task.targetFiles.map((file) => (
                        <button
                          key={file}
                          type="button"
                          className="cv-onboarding-file-btn"
                          onClick={() => navigate(`/explorer/${repoId}?file=${encodeURIComponent(file)}`)}
                          title={`Open ${file} in Code Explorer`}
                        >
                          <FileCode size={13} />
                          <code>{file}</code>
                          <ExternalLink size={11} className="cv-onboarding-file-ext" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {isExpanded && (
                  <div className="cv-onboarding-card__drawer">
                    {task.guide ? (
                      <>
                        <h4 className="cv-onboarding-drawer-title">How to approach it</h4>
                        <ul className="cv-onboarding-checklist">
                          <li className="cv-onboarding-check-item">
                            <span className="cv-onboarding-check-bullet" />
                            <span>
                              <strong>What to do:</strong> {task.guide.whatToDo}
                            </span>
                          </li>
                          <li className="cv-onboarding-check-item">
                            <span className="cv-onboarding-check-bullet" />
                            <span>
                              <strong>Where to start:</strong> {task.guide.whereToStart}
                            </span>
                          </li>
                          <li className="cv-onboarding-check-item">
                            <span className="cv-onboarding-check-bullet" />
                            <span>
                              <strong>Done when:</strong> {task.guide.doneWhen}
                            </span>
                          </li>
                        </ul>
                      </>
                    ) : null}
                    {task.reasons.length > 0 && (
                      <>
                        <h4 className="cv-onboarding-drawer-title">Why this task</h4>
                        <ul className="cv-onboarding-checklist">
                          {task.reasons.map((reason) => (
                            <li key={reason} className="cv-onboarding-check-item">
                              <span className="cv-onboarding-check-bullet" />
                              <span>{reason}</span>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    {task.source === 'issue' && !task.guide && (
                      <Button variant="secondary" size="sm" onClick={handleWriteGuides} disabled={guiding}>
                        {guiding ? 'Writing guides...' : 'Write a short guide for these issues'}
                      </Button>
                    )}
                    {task.source === 'manual' && (
                      <div className="cv-task-form-actions">
                        <Button variant="secondary" size="sm" onClick={() => openForm(task.id, {
                          title: task.title, description: task.description,
                          difficulty: task.difficulty, related_files: task.targetFiles })}>Edit</Button>
                      </div>
                    )}
                    {task.url && (
                      <a className="cv-onboarding-issue-link" href={task.url} target="_blank" rel="noopener noreferrer">
                        <CircleDot size={14} /> Open issue #{task.number} on GitHub <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      <SyncedIssuesPanel issues={issues} busy={issueBusy}
        onAdd={(numbers) => handleIssueTodo(numbers, 'add')} onRemove={(numbers) => handleIssueTodo(numbers, 'remove')} />
    </div>
  );
}

export default function OnboardingPage() {
  const { repoId } = useParams();
  // keyed by repository so switching repositories starts from a clean state
  return <OnboardingJourney key={repoId} repoId={repoId} />;
}
