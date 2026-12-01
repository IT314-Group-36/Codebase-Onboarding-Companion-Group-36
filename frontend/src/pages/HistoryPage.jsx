import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, GitCommit, GitBranch, Users, ExternalLink, RefreshCw } from 'lucide-react';
import { getRepositoryById, getFileTree, getRepositoryHistory } from '../services/api';
import LoadingState from '../components/LoadingState';
import './HistoryPage.css';

function formatDate(value) {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString();
}

const MAX_FILE_OPTIONS = 500;
const CONTRIBUTOR_COLORS = ['#b8502d', '#147963', '#5f5ac5', '#9b6712', '#2b69a8', '#a13f7b', '#557a34', '#5b6980'];

function getContributionSlices(contributors = []) {
  const leaders = contributors.slice(0, 7).map((person, index) => ({
    label: person.name || person.login || 'Unknown author',
    commits: person.commits || 0,
    share: person.share || 0,
    color: CONTRIBUTOR_COLORS[index],
  }));
  const others = contributors.slice(7);
  if (others.length) leaders.push({
    label: `Other contributors (${others.length})`,
    commits: others.reduce((sum, person) => sum + (person.commits || 0), 0),
    share: others.reduce((sum, person) => sum + (person.share || 0), 0),
    color: CONTRIBUTOR_COLORS[7],
  });
  return leaders;
}

function getActivitySeries(commits = []) {
  const dated = commits.map((commit) => ({ ...commit, timestamp: Date.parse(commit.date) })).filter((commit) => Number.isFinite(commit.timestamp));
  if (!dated.length) return [];
  const timespan = Math.max(...dated.map((commit) => commit.timestamp)) - Math.min(...dated.map((commit) => commit.timestamp));
  const period = timespan <= 30 * 86400000 ? 'day' : timespan <= 365 * 86400000 ? 'week' : 'month';
  const buckets = new Map();
  dated.forEach((commit) => {
    const date = new Date(commit.timestamp);
    if (period === 'day') date.setHours(0, 0, 0, 0);
    else if (period === 'week') {
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
    } else date.setDate(1), date.setHours(0, 0, 0, 0);
    const key = date.toISOString().slice(0, 10);
    const bucket = buckets.get(key) || { key, timestamp: date.getTime(), count: 0 };
    bucket.count += 1;
    buckets.set(key, bucket);
  });
  return [...buckets.values()].sort((a, b) => a.timestamp - b.timestamp).slice(-14).map((bucket) => ({
    ...bucket,
    label: new Date(bucket.timestamp).toLocaleDateString(undefined, { month: 'short', day: period === 'month' ? undefined : 'numeric', year: period === 'month' ? '2-digit' : undefined }),
  }));
}

function ContributionDonut({ contributors, totalCommits }) {
  const slices = getContributionSlices(contributors);
  const circumference = 2 * Math.PI * 52;
  return <div className="cv-history-donut-wrap">
    <svg className="cv-history-donut" viewBox="0 0 144 144" role="img" aria-label={`Contribution share from ${contributors.length} people across ${totalCommits} commits`}>
      <circle cx="72" cy="72" r="52" fill="none" stroke="var(--history-track,#25354a)" strokeWidth="20" />
      {slices.map((slice, index) => {
        const length = totalCommits ? (slice.commits / totalCommits) * circumference : 0;
        const offset = slices.slice(0, index).reduce((sum, previous) => sum + (totalCommits ? (previous.commits / totalCommits) * circumference : 0), 0);
        return <circle key={slice.label} cx="72" cy="72" r="52" fill="none" stroke={slice.color} strokeWidth="20" strokeDasharray={`${length} ${circumference - length}`} strokeDashoffset={-offset} transform="rotate(-90 72 72)"><title>{slice.label}: {slice.commits} commits, {slice.share}%</title></circle>;
      })}
      <text x="72" y="68" textAnchor="middle" className="cv-history-donut__total">{totalCommits}</text>
      <text x="72" y="85" textAnchor="middle" className="cv-history-donut__caption">COMMITS</text>
    </svg>
    <div className="cv-history-donut-legend" aria-label="Contribution chart legend">
      {slices.map((slice) => <div className="cv-history-donut-legend__row" key={slice.label} title={`${slice.commits} commits`}>
        <span className="cv-history-donut-legend__swatch" style={{ background: slice.color }} />
        <span>{slice.label}</span><strong>{slice.share}%</strong>
      </div>)}
    </div>
  </div>;
}

function CommitActivityChart({ commits }) {
  const series = getActivitySeries(commits);
  if (!series.length) return <p className="cv-history-empty">No dated commits in this selection.</p>;
  const width = 560; const height = 210; const left = 34; const right = 18; const top = 18; const bottom = 34;
  const plotWidth = width - left - right; const plotHeight = height - top - bottom;
  const max = Math.max(1, ...series.map((point) => point.count));
  const coords = series.map((point, index) => ({ ...point,
    x: series.length === 1 ? left + plotWidth / 2 : left + (index / (series.length - 1)) * plotWidth,
    y: top + plotHeight - (point.count / max) * plotHeight,
  }));
  const polyline = coords.map((point) => `${point.x},${point.y}`).join(' ');
  const area = `M ${coords[0].x} ${top + plotHeight} L ${coords.map((point) => `${point.x} ${point.y}`).join(' L ')} L ${coords.at(-1).x} ${top + plotHeight} Z`;
  return <div className="cv-history-activity-chart">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Recent commits grouped over time" preserveAspectRatio="none">
      {[0, 0.5, 1].map((ratio) => { const y = top + plotHeight * ratio; return <g key={ratio}><line x1={left} x2={width - right} y1={y} y2={y} className="cv-history-chart-grid" /><text x={left - 8} y={y + 4} textAnchor="end" className="cv-history-chart-axis">{Math.round(max * (1 - ratio))}</text></g>; })}
      <path d={area} className="cv-history-chart-area" />
      <polyline points={polyline} className="cv-history-chart-line" />
      {coords.map((point) => <circle key={point.key} cx={point.x} cy={point.y} r="3.5" className="cv-history-chart-point"><title>{point.label}: {point.count} commits</title></circle>)}
      <text x={left} y={height - 8} textAnchor="start" className="cv-history-chart-axis">{coords[0].label}</text>
      {coords.length > 1 && <text x={width - right} y={height - 8} textAnchor="end" className="cv-history-chart-axis">{coords.at(-1).label}</text>}
    </svg>
  </div>;
}

export default function HistoryPage() {
  const { repoId } = useParams();
  const navigate = useNavigate();
  const [meta, setMeta] = useState({ key: '', repo: null, files: [], error: '' });
  const [selectedPath, setSelectedPath] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [result, setResult] = useState({ key: '', data: null, error: '' });

  // Repository name + file list (for the path picker). A failure here never hides the history itself.
  useEffect(() => {
    let alive = true;
    Promise.all([getRepositoryById(repoId), getFileTree(repoId)])
      .then(([repoResult, fileResult]) => {
        if (alive) setMeta({ key: repoId, repo: repoResult.repository || null, files: fileResult.files || [], error: '' });
      })
      .catch((e) => {
        if (alive) setMeta({ key: repoId, repo: null, files: [], error: e.message || 'Could not load repository details.' });
      });
    return () => { alive = false; };
  }, [repoId]);

  // Commits for the selected path. `loading` is derived (the result belongs to an older request),
  // so no state is set synchronously inside the effect and a stale answer can never overwrite a newer one.
  const requestKey = `${repoId}|${selectedPath}|${reloadTick}`;
  useEffect(() => {
    let alive = true;
    getRepositoryHistory(repoId, { path: selectedPath })
      .then((data) => { if (alive) setResult({ key: requestKey, data, error: '' }); })
      .catch((e) => { if (alive) setResult({ key: requestKey, data: null, error: e.message || 'Could not load Git history.' }); });
    return () => { alive = false; };
  }, [repoId, selectedPath, requestKey]);

  const loading = result.key !== requestKey;
  const history = result.data;
  const activityCommits = useMemo(() => history?.commits || [], [history]);
  const error = loading ? '' : result.error;
  const repo = meta.key === repoId ? meta.repo : null;

  // Every folder (at any depth) and every file can be selected; the API accepts any path.
  const { folders, fileOptions, truncated } = useMemo(() => {
    const files = meta.key === repoId ? meta.files : [];
    const dirs = new Set();
    const list = [];
    for (const file of files) {
      const parts = file.path.split('/');
      for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
      list.push(file.path);
    }
    list.sort((a, b) => a.localeCompare(b));
    return {
      folders: [...dirs].sort((a, b) => a.localeCompare(b)),
      fileOptions: list.slice(0, MAX_FILE_OPTIONS),
      truncated: list.length > MAX_FILE_OPTIONS,
    };
  }, [meta, repoId]);

  const retry = () => setReloadTick((t) => t + 1);

  if (loading && !history && !error) return <LoadingState message="Loading repository history…" />;

  return (
    <main className="cv-history-page">
      <header className="cv-history-header">
        <button type="button" className="cv-history-back" onClick={() => navigate(`/repository/${repoId}`)} aria-label="Back to repository"><ArrowLeft size={18} /></button>
        <div><p className="cv-history-eyebrow">PROJECT HISTORY</p><h1>Git History</h1>
          <p className="cv-history-subtitle">{repo?.fullName || repo?.name || history?.repository || 'Recent commits and contributor activity'}</p>
        </div>
        <button type="button" className="cv-history-refresh" onClick={retry} disabled={loading}><RefreshCw size={15} /> Refresh</button>
      </header>

      <section className="cv-history-toolbar">
        <label htmlFor="history-path">Explore history for</label>
        <select id="history-path" value={selectedPath} onChange={(e) => setSelectedPath(e.target.value)}>
          <option value="">Entire repository</option>
          {folders.length > 0 && <optgroup label="Folders">
            {folders.map((path) => <option key={`d:${path}`} value={path}>{path}/</option>)}
          </optgroup>}
          {fileOptions.length > 0 && <optgroup label={truncated ? `Files (first ${MAX_FILE_OPTIONS})` : 'Files'}>
            {fileOptions.map((path) => <option key={`f:${path}`} value={path}>{path}</option>)}
          </optgroup>}
        </select>
        <span><GitBranch size={15} /> {history?.branch || repo?.branch || 'Default branch'}</span>
      </section>

      {meta.key === repoId && meta.error && <div className="cv-history-error" role="alert"><span>{meta.error}</span></div>}
      {error && <div className="cv-history-error" role="alert"><span>{error}</span><button type="button" onClick={retry}>Try again</button></div>}

      {history && <div style={loading ? { opacity: 0.6 } : undefined}>
        <div className="cv-history-grid">
          <section className="cv-history-card cv-history-contributors">
            <div className="cv-history-card-heading"><div><Users size={17} /><h2>Contribution share</h2></div><span>{history.sample_size} recent commits</span></div>
            <p className="cv-history-note">Share of commits by author in this sample. Commit counts show activity, not ownership.</p>
            {history.contributors.length > 0 && <ContributionDonut contributors={history.contributors} totalCommits={history.sample_size} />}
            {history.contributors.length ? <ol className="cv-contributor-list">
              {history.contributors.map((person) => <li key={`${person.login || ''}|${person.name}`}>
                <div className="cv-contributor-person">
                  {person.avatar_url ? <img src={person.avatar_url} alt="" /> : <span className="cv-contributor-avatar">{person.name?.slice(0, 1) || '?'}</span>}
                  <span><strong>{person.name}</strong><small>{person.login ? `@${person.login}` : 'Git author'}</small></span>
                </div>
                <div className="cv-contributor-count"><strong>{person.commits}</strong><span>{person.share}%</span><div className="cv-contributor-bar"><i style={{ width: `${person.share}%` }} /></div></div>
              </li>)}
            </ol> : <p className="cv-history-empty">No commits were found for this selection.</p>}
          </section>

          <section className="cv-history-card cv-history-activity">
            <div className="cv-history-card-heading"><div><GitCommit size={17} /><h2>Commit activity</h2></div><span>{history.commits.length} commits sampled</span></div>
            <p className="cv-history-note">Changes grouped by day, week, or month according to the sample period.</p>
            <CommitActivityChart commits={activityCommits} />
          </section>

          <section className="cv-history-card cv-history-timeline">
            <div className="cv-history-card-heading"><div><GitCommit size={17} /><h2>Recent changes</h2></div><span>Latest changes</span></div>
            {history.commits.length ? <ol className="cv-commit-list">
              {history.commits.map((commit) => <li key={commit.sha}>
                <span className="cv-commit-dot" />
                <div className="cv-commit-content">
                  <a href={commit.url} target="_blank" rel="noreferrer" className="cv-commit-message">{commit.message}<ExternalLink size={13} /></a>
                  <p><span>{commit.author.name}</span> · {formatDate(commit.date)} · <code>{commit.short_sha}</code></p>
                  {commit.changed_files?.length > 0 && <div className="cv-commit-files" aria-label="Files changed in this commit">
                    <span>{commit.changed_files.length} changed files:</span>
                    {commit.changed_files.slice(0, 5).map((file) => <code key={file.path} title={`${file.status}: +${file.additions} / -${file.deletions}`}>{file.path}</code>)}
                    {commit.changed_files.length > 5 && <small>and {commit.changed_files.length - 5} more</small>}
                  </div>}
                </div>
              </li>)}
            </ol> : <p className="cv-history-empty">No commits were found for this selection.</p>}
          </section>
        </div>
        <p className="cv-history-footnote">History is loaded from GitHub when requested and is not retained in the app. Contributor percentages are based on the latest {history.sample_size} commits for this selection.</p>
      </div>}
    </main>
  );
}
