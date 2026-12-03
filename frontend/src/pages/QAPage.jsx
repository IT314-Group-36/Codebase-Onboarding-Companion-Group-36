import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Send,
  Sparkles,
  ArrowLeft,
  GitBranch,
  FolderTree,
  FileCode,
  ExternalLink,
  Trash2,
  Plus,
  CheckCircle2,
  Search,
} from 'lucide-react';
import {
  askCodebaseQuestionStream,
  searchCode,
  getRepositoryById,
  getConversations,
  createConversation,
  getConversationMessages,
  deleteConversation,
} from '../services/api';
import LoadingState from '../components/LoadingState';
import Button from '../components/Button';
import ErrorState from '../components/ErrorState';
import ConfirmDialog from '../components/ConfirmDialog';
import { showToast } from '../utils/toast';
import AnswerMarkdown from '../components/AnswerMarkdown';
import { TypingIndicator, StreamingLabel, AnswerError, QAAnnouncer, WakingBanner } from '../components/QAStates';
import ImpactReport, { ImpactAnswerExtras } from '../components/ImpactReport';
import './QAPage.css';

const INITIAL_MESSAGES = [
  {
    id: 'msg-init',
    sender: 'assistant',
    text: "Hello! I am your Codebase Companion. I've indexed this repository's syntax tree and module dependency graph. Ask me anything about how the architecture is structured, where specific lifecycles are handled, or where to start onboarding.",
    citations: [],
    referencedFiles: [],
    timestamp: 'Just now',
  },
];

const SUGGESTED_QUESTIONS = [
  'Explain the overall project architecture',
  'Where are the main application entry points?',
  'What are the core modules and their responsibilities?',
  'How do modules communicate with each other?',
  'What would break if I change the authentication logic?',
  'Which files are affected if I modify the main entry point?',
];

function restoreMessages(savedMessages) {
  return savedMessages.map((message, index) => {
    const failed = message.status === 'failed';
    const previous = savedMessages[index - 1];
    return {
      id: String(message.id),
      sender: message.role,
      text: message.truncated
        ? `${message.content || ''}\n\n[This older message is displayed as a bounded excerpt.]`
        : message.content || '',
      citations: message.citations || [],
      referencedFiles: (message.citations || []).map((c) => c.path),
      timestamp: message.created_at ? new Date(message.created_at).toLocaleString() : '',
      isError: failed,
      errorKind: failed && message.content?.includes('LLM is not configured') ? 'llm-unconfigured' : 'failed',
      savedAnswerId: failed ? message.id : undefined,
      retryQuery: failed && previous?.role === 'user' && !previous.truncated ? previous.content : undefined,
    };
  });
}

/**
 * Page: Dedicated AI Codebase Q&A & Semantic Search Interface
 * Full-page intelligent codebase assistant connected to backend /ask and /search endpoints.
 */
export default function QAPage() {
  const { repoId } = useParams();
  return <RepositoryQA key={repoId} repoId={repoId} />;
}

function RepositoryQA({ repoId }) {
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [repo, setRepo] = useState(null);
  const [inputQuery, setInputQuery] = useState('');
  const [isAsking, setIsAsking] = useState(false);
  const [activeAnswerId, setActiveAnswerId] = useState(null);
  const [wakeNotice, setWakeNotice] = useState(null); // { attempt, maxAttempts } while the backend is waking up
  const [messages, setMessages] = useState(INITIAL_MESSAGES);
  const [conversationId, setConversationId] = useState(null);
  const [loadingConversation, setLoadingConversation] = useState(true);
  const [conversationError, setConversationError] = useState('');
  const [conversationAttempt, setConversationAttempt] = useState(0);
  const [queuedQuestions, setQueuedQuestions] = useState([]);
  const [mode, setMode] = useState('ask'); // 'ask' | 'search'
  const [searchResults, setSearchResults] = useState([]);
  const [searchWarnings, setSearchWarnings] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchedQuery, setSearchedQuery] = useState('');
  const [searchError, setSearchError] = useState('');
  const [deleteChatTarget, setDeleteChatTarget] = useState(null);
  const [deletingChat, setDeletingChat] = useState(false);

  const feedRef = useRef(null);
  const followMessages = useRef(true);
  const messageSeqRef = useRef(1);
  const askAbortRef = useRef(null);
  const dispatchedQueuedCountRef = useRef(0);

  // Leaving the page cancels a question that is still waiting for the backend to wake up
  useEffect(() => () => askAbortRef.current?.abort(), []);

  useEffect(() => {
    let isMounted = true;
    async function loadRepo() {
      setLoading(true);
      try {
        const res = await getRepositoryById(repoId);
        if (isMounted && res.success) {
          setRepo(res.repository);
        }
      } catch (err) {
        console.error('Failed to load repo for QA:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    loadRepo();
    return () => {
      isMounted = false;
    };
  }, [repoId]);
  useEffect(() => {
  let cancelled = false;

  async function loadConversation() {
    setLoadingConversation(true);
    setConversationError('');
    setQueuedQuestions([]);
    dispatchedQueuedCountRef.current = 0;
    setDeleteChatTarget(null);
    setConversationId(null);
    setMessages(INITIAL_MESSAGES);

    try {
      const conversations = await getConversations(repoId);

      // Restore the most recently updated conversation,
      // or create one if this repository has no history.
      let activeConversation = conversations?.[0];

      if (!activeConversation) {
        activeConversation = await createConversation(
          repoId,
          'New conversation'
        );
      }

      if (cancelled) return;

      setConversationId(activeConversation.id);

      const savedMessages = await getConversationMessages(
        repoId,
        activeConversation.id
      );

      if (cancelled) return;

      if (savedMessages.length > 0) {
        setMessages(restoreMessages(savedMessages));
      }
    } catch (error) {
      console.error('Failed to restore conversation:', error);
      if (!cancelled) {
        setQueuedQuestions([]);
        dispatchedQueuedCountRef.current = 0;
        setConversationId(null);
        setConversationError(error.message || 'Could not load the chat.');
        showToast('Could not initialize this conversation. Please try again.', 'error');
      }
    } finally {
      if (!cancelled) {
        setLoadingConversation(false);
      }
    }
  }

  loadConversation();

  return () => {
    cancelled = true;
  };
}, [repoId, conversationAttempt]);

  useEffect(() => {
    followMessages.current = true;
  }, [conversationId, mode]);

  useEffect(() => {
    const feed = feedRef.current;
    if (feed && followMessages.current && messages.length > 1) {
      feed.scrollTop = feed.scrollHeight;
    }
  }, [messages, isAsking, wakeNotice, loading, mode]);

  const handleSend = useCallback(
    // hints: { symbol | file, label } when the user picked one of the candidates offered for an ambiguous question
    async (queryText, hints = null, retry = null) => {
      const q = (queryText || inputQuery).trim();
      if (!q || askAbortRef.current) return;

      if (mode === 'search') {
        if (searching) return;
        setSearching(true);
        setSearchedQuery(q);
        setSearchError('');
        setSearchResults([]);
        setSearchWarnings([]);
        try {
          const res = await searchCode(repoId, q, 8);
          setSearchResults(res.hits || []);
          setSearchWarnings(res.warnings || []);
        } catch (error) {
          setSearchError(error.message || 'Try searching again.');
        } finally {
          setSearching(false);
        }
        return;
      }

      if (loadingConversation || !conversationId) {
        if (!conversationError) setQueuedQuestions((pending) => [...pending, { query: q, hints }]);
        return;
      }
      if (!retry) followMessages.current = true;
      messageSeqRef.current += 1;
      const currentSeq = messageSeqRef.current;
      const assistantId = retry?.id ?? `ai-${currentSeq}`;
      let savedAnswerId = retry?.savedAnswerId;

      const userMsg = {
        id: `usr-${currentSeq}`,
        sender: 'user',
        text: hints?.label ? `Use ${hints.label}` : q,
        timestamp: 'Just now',
      };

      const pendingAnswer = {
        id: assistantId, sender: 'assistant', text: '', citations: [], referencedFiles: [],
        timestamp: retry?.timestamp || 'Just now',
      };
      setMessages((prev) => retry
        ? prev.map((message) => message.id === assistantId ? pendingAnswer : message)
        : [...prev, userMsg, pendingAnswer]);
      if (!retry) setInputQuery('');
      setActiveAnswerId(assistantId);
      setIsAsking(true);
      setWakeNotice(null);
      const abortController = new AbortController();
      askAbortRef.current = abortController;

      try {
        await askCodebaseQuestionStream(
            repoId,
            q,
            hints || {},
            (event) => {
          setWakeNotice(null); // the backend is answering: hide the waking-up banner
          if (event.type === 'conversation') {
            setConversationId(event.conversation_id);
            savedAnswerId = event.assistant_message_id ?? savedAnswerId;
          }
          if (event.type === 'token') {
            setMessages((prev) => prev.map((m) => m.id === assistantId ? { ...m, text: m.text + event.text } : m));
          } else if (event.type === 'sources') {
            setMessages((prev) => prev.map((m) => m.id === assistantId ? {
              ...m, citations: event.citations || [], referencedFiles: (event.citations || []).map((c) => c.path),
            } : m));
          } else if (event.type === 'warning') {
            setMessages((prev) => prev.map((m) => m.id === assistantId ? {
              ...m, warnings: [...(m.warnings || []), event.message],
            } : m));
          } else if (event.type === 'result') {
            const res = event.payload || {};
            setMessages((prev) => prev.map((m) => m.id === assistantId ? {
              ...m, text: res.answer || '', citations: res.citations || [], intent: res.intent,
              impact: res.impact ? {
                target: res.impact.target, targetInfo: res.impact.target_info || {}, depth: res.impact.depth,
                totals: res.impact.totals || {}, affectedSymbols: res.impact.affected_symbols || [],
                affectedFiles: res.impact.affected_files || [], affectedTests: res.impact.affected_tests || [],
                dependencies: res.impact.dependencies || {}, summary: res.impact.summary || '',
              } : null,
              candidates: res.needs_clarification ? res.candidates : [], warnings: res.warnings || [],
              caveat: res.caveat || '', question: q,
            } : m));
          }
        },
        conversationId,
        {
          signal: abortController.signal,
          onWaking: ({ attempt, maxAttempts }) => setWakeNotice({ attempt, maxAttempts }),
          retryMessageId: savedAnswerId,
        }
      );
      } catch (err) {
        if (err?.name === 'AbortError') return; // the user left the page
        const isLlmUnconfigured = err.message && err.message.includes('LLM is not configured');
        const errorText = isLlmUnconfigured
            ? 'The backend LLM is not configured (LLM_API_KEY is not set in backend/.env). You can switch to the "Code Search" tab above to perform hybrid vector and keyword search over all indexed chunks without an LLM!'
            : `Failed to query codebase assistant: ${err.message}`;
        setMessages((prev) => prev.map((m) => m.id === assistantId ? {
          ...m, text: errorText, isError: true, errorKind: isLlmUnconfigured ? 'llm-unconfigured' : 'failed',
          retryQuery: q, retryHints: hints, savedAnswerId, retryAfter: err.retryAfter,
        } : m));
      } finally {
        askAbortRef.current = null;
        setWakeNotice(null);
        setIsAsking(false);
        setActiveAnswerId(null);
      }
    },
    [
      inputQuery,
      repoId,
      mode,
      searching,
      conversationId,
      loadingConversation,
      conversationError,
    ]
  );

  useEffect(() => {
    if (loadingConversation || !conversationId || isAsking) return;
    if (dispatchedQueuedCountRef.current >= queuedQuestions.length) return;
    const queued = queuedQuestions[dispatchedQueuedCountRef.current];
    dispatchedQueuedCountRef.current += 1;
    handleSend(queued.query, queued.hints);
  }, [conversationId, handleSend, isAsking, loadingConversation, queuedQuestions]);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleRetry = (failed) => {
    handleSend(failed.retryQuery, failed.retryHints, failed);
  };

  const lastMsg = messages[messages.length - 1];
  let announcement = '';
  if (isAsking && wakeNotice) announcement = 'The backend server is waking up. Your question is queued.';
  else if (isAsking) announcement = 'Answering your question.';
  else if (lastMsg?.isError) announcement = 'An answer failed.';
  else if (messages.length > 1 && lastMsg?.sender === 'assistant') announcement = 'Answer ready.';

  const handleNewChat = async () => {
  if (isAsking || loadingConversation) return;

  try {
    setLoadingConversation(true);

    const newConversation = await createConversation(
      repoId,
      'New conversation'
    );

    setConversationId(newConversation.id);
    setConversationError('');

    setMessages([
      {
        id: `msg-init-${newConversation.id}`,
        sender: 'assistant',
        text: 'A new conversation is ready. Your earlier chats have not been deleted.',
        citations: [],
        referencedFiles: [],
        timestamp: 'Just now',
      },
    ]);
  } catch (error) {
    showToast(error.message || 'Could not start a new chat.', 'error');
  } finally {
    setLoadingConversation(false);
  }
};

  const handleDeleteChat = async () => {
    const target = deleteChatTarget;
    if (!target || target.repoId !== repoId || target.conversationId !== conversationId
        || isAsking || loadingConversation || deletingChat) return;
    setDeletingChat(true);
    setLoadingConversation(true);
    try {
      await deleteConversation(target.repoId, target.conversationId);
      setConversationId(null);
      setMessages(INITIAL_MESSAGES);
      setDeleteChatTarget(null);
      showToast('Chat and its saved messages deleted.', 'success');
      // Deletion succeeds even if another global limit prevents a fresh chat.
      try {
        const fresh = await createConversation(repoId, 'New conversation');
        setConversationId(fresh.id);
      } catch (error) {
        showToast(error.message || 'Use New chat to try starting again.', 'error');
      }
    } catch (error) {
      showToast(error.message || 'Could not delete this chat.', 'error');
    } finally {
      setDeletingChat(false);
      setLoadingConversation(false);
    }
  };

  if (loading) {
    return <LoadingState message="Connecting to codebase intelligence assistant..." fullPage />;
  }

  const effectiveRepo = repo || {
    id: repoId,
    name: 'repository',
    owner: 'GitHub',
    branch: 'main',
  };

  return (
    <div className="cv-qa-page">
      <ConfirmDialog
        open={Boolean(deleteChatTarget)}
        title="Delete this chat?"
        message="Permanently delete this conversation and all its saved questions and answers? Other chats are kept."
        confirmLabel="Delete chat"
        loading={deletingChat}
        onConfirm={handleDeleteChat}
        onCancel={() => !deletingChat && setDeleteChatTarget(null)}
      />
      {/* Top Header */}
      <header className="cv-qa-header">
        <div className="cv-qa-header__left">
          <button
            type="button"
            className="cv-qa-back-btn"
            onClick={() => navigate(`/repository/${repoId}`)}
            title="Back to Repository Overview"
          >
            <ArrowLeft size={16} />
          </button>
          <div>
            <div className="cv-qa-title-row">
              <span className="cv-qa-owner">{effectiveRepo.owner} /</span>
              <h1 className="cv-qa-name">{effectiveRepo.name}</h1>
              <span className="cv-qa-branch-chip">
                <GitBranch size={12} /> {effectiveRepo.branch}
              </span>
            </div>
            <p className="cv-qa-subtitle">Codebase Intelligence, Grounded Q&amp;A &amp; Hybrid Search</p>
          </div>
        </div>

        <div className="cv-qa-header__actions">
          {/* Mode Switch: AI Q&A vs Hybrid Search */}
          <div className="cv-qa-mode-switch" role="group" aria-label="Codebase query mode">
            <button
              type="button"
              aria-pressed={mode === 'ask'}
              onClick={() => setMode('ask')}
            >
              <Sparkles size={13} />
              <span>AI Q&amp;A</span>
            </button>
            <button
              type="button"
              aria-pressed={mode === 'search'}
              onClick={() => setMode('search')}
            >
              <Search size={13} />
              <span>Code Search</span>
            </button>
          </div>

          <Button
            variant="secondary"
            size="sm"
            icon={<Plus size={14} />}
            onClick={handleNewChat}
            disabled={isAsking || loadingConversation}
          >
            New chat
          </Button>

          <Button
            variant="danger"
            size="sm"
            icon={<Trash2 size={14} />}
            onClick={() => setDeleteChatTarget({ repoId, conversationId })}
            disabled={!conversationId || isAsking || loadingConversation}
          >
            Delete chat
          </Button>

          <Button
            variant="primary"
            size="sm"
            icon={<FolderTree size={14} />}
            onClick={() => navigate(`/explorer/${repoId}`)}
          >
            Code Explorer
          </Button>
        </div>
      </header>

      {/* Main Container */}
      <div className="cv-qa-body">
        {mode === 'search' ? (
          /* CODE SEARCH VIEW */
          <div className="cv-qa-search" role="region" aria-label="Code Search" tabIndex={0}>
            <div className="cv-qa-search__controls">
              <input
                type="text"
                className="cv-qa-input-field"
                placeholder="Search across all indexed code chunks (e.g. 'authentication', 'database', 'handler')..."
                value={inputQuery}
                onChange={(e) => setInputQuery(e.target.value)}
                onKeyDown={handleKeyDown}
              />
              <Button
                variant="primary"
                size="md"
                icon={<Search size={15} />}
                onClick={() => handleSend()}
                loading={searching}
                disabled={!inputQuery.trim() || searching}
              >
                Search
              </Button>
            </div>

            <div style={{ marginTop: '0.5rem' }}>
              <span style={{ fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
                Hybrid Reciprocal Rank Fusion Search (pgvector cosine + full-text TSVector). No LLM key required.
              </span>
            </div>

            {searchWarnings.map((warning) => (
              <p key={warning} className="cv-qa-retrieval-warning" role="status">{warning}</p>
            ))}

            {searchError ? (
              <div role="alert">
                <p>Could not search this codebase. {searchError}</p>
                <Button variant="secondary" onClick={() => handleSend(searchedQuery)}>Try search again</Button>
              </div>
            ) : searchResults.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '1rem' }}>
                {searchResults.map((hit, idx) => (
                  <div
                    key={idx}
                    style={{
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-default)',
                      borderRadius: 'var(--cv-radius-md)',
                      padding: '1rem',
                    }}
                  >
                    <div className="cv-qa-search__hit">
                      <button
                        type="button"
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--cv-primary)',
                          fontFamily: 'var(--cv-font-mono)',
                          fontSize: '0.875rem',
                          cursor: 'pointer',
                        }}
                        className="cv-qa-search__hit-link"
                        onClick={() => navigate(`/explorer/${repoId}?${new URLSearchParams({
                          file: hit.file_path, line: hit.start_line, end: hit.end_line,
                        })}`)}
                      >
                        <FileCode size={14} />
                        <span>{hit.file_path}</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>
                          lines {hit.start_line}-{hit.end_line}
                        </span>
                      </button>

                      {hit.score && (
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontFamily: 'var(--cv-font-mono)' }}>
                          Score: {hit.score}
                        </span>
                      )}
                    </div>

                    <pre
                      style={{
                        margin: 0,
                        padding: '0.75rem',
                        background: 'rgba(0,0,0,0.4)',
                        borderRadius: 'var(--cv-radius-sm)',
                        fontFamily: 'var(--cv-font-mono)',
                        fontSize: '0.8125rem',
                        color: 'var(--cv-text-secondary)',
                        whiteSpace: 'pre-wrap',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      <code>{hit.content}</code>
                    </pre>
                  </div>
                ))}
              </div>
            ) : searchedQuery && !searching ? (
              <div style={{ padding: '3rem 1rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                No code chunks matched "{searchedQuery}".
              </div>
            ) : null}
          </div>
        ) : (
          /* AI Q&A CHAT VIEW */
          <>
            <QAAnnouncer text={announcement} />
            <div
              ref={feedRef}
              className="cv-qa-feed"
              role="log"
              aria-label="Conversation"
              aria-live="off"
              tabIndex={0}
              onScroll={(event) => {
                const feed = event.currentTarget;
                followMessages.current = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
              }}
            >
              {conversationError && (
                <ErrorState
                  compact
                  title="Couldn't load this conversation"
                  message={conversationError}
                  onAction={() => setConversationAttempt((attempt) => attempt + 1)}
                />
              )}
              {/* Suggested Prompt Chips: shown only until the first question is asked */}
              {!conversationError && messages.length <= 1 && (
                <div className="cv-qa-suggestions">
                  <span className="cv-qa-suggestions__title">
                    <Sparkles size={13} />
                    <span>Suggested Inquiries:</span>
                  </span>
                  <div className="cv-qa-suggestions__chips">
                    {SUGGESTED_QUESTIONS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        className="cv-qa-chip"
                        onClick={() => handleSend(q)}
                        disabled={isAsking}
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((msg) => {
                const isUser = msg.sender === 'user';
                // The empty placeholder bubble is hidden; the typing indicator below stands in for it
                if (msg.id === activeAnswerId && !msg.text) {
                  return wakeNotice
                    ? <WakingBanner key={msg.id} {...wakeNotice} />
                    : <TypingIndicator key={msg.id} />;
                }
                const isStreamingThis = msg.id === activeAnswerId && Boolean(msg.text);

                return (
                  <div
                    key={msg.id}
                    className={`cv-qa-msg ${isUser ? 'cv-qa-msg--user' : 'cv-qa-msg--assistant'}`}
                  >
                    <div className="cv-qa-msg__avatar">
                      {isUser ? 'ME' : <Sparkles size={15} />}
                    </div>

                    <div className="cv-qa-msg__content">
                      <div className="cv-qa-msg__bubble" style={msg.isError ? { borderColor: 'rgba(235, 87, 87, 0.4)' } : undefined}>
                        {msg.isError ? (
                          <AnswerError
                            kind={msg.errorKind}
                            message={msg.text}
                            onRetry={msg.retryQuery ? () => handleRetry(msg) : undefined}
                            retryDisabled={isAsking || loadingConversation}
                            retryAfter={msg.retryAfter}
                            onUseSearch={() => setMode('search')}
                          />
                        ) : isUser || (msg.impact && msg.text === msg.impact.summary) ? (
                          <p className="cv-qa-msg__text">
                            {/* The impact report already lists the items from its structured summary. */}
                            {msg.impact && msg.text === msg.impact.summary ? msg.text.split('\n')[0] : msg.text}
                          </p>
                        ) : <AnswerMarkdown text={msg.text} />}

                        {/* Impact analysis: affected functions/files/tests with reasons, or "which one do you mean?" */}
                        {msg.impact && (
                          <ImpactReport
                            report={msg.impact}
                            onOpenFile={(path) => path && navigate(`/explorer/${repoId}?file=${encodeURIComponent(path)}`)}
                          />
                        )}
                        {msg.intent === 'impact' && (
                          <ImpactAnswerExtras
                            candidates={msg.candidates}
                            warnings={msg.warnings}
                            caveat={msg.caveat}
                            disabled={isAsking}
                            onPickCandidate={(c) =>
                              handleSend(
                                msg.question,
                                c.uid
                                  ? { symbol: c.uid, label: c.qualname }
                                  : { file: c.path, label: c.path }
                              )
                            }
                          />
                        )}

                        {msg.intent !== 'impact' && msg.warnings?.map((warning) => (
                          <p key={warning} className="cv-qa-retrieval-warning" role="status">{warning}</p>
                        ))}

                        {/* Citations with line numbers if returned */}
                        {msg.citations && msg.citations.length > 0 && (
                          <div style={{ marginTop: '0.75rem', paddingTop: '0.5rem', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                            <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-muted)', display: 'block', marginBottom: '0.25rem' }}>
                              Validated Citations:
                            </span>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                              {msg.citations.map((c, i) => (
                                <button
                                  key={i}
                                  type="button"
                                  className="cv-qa-file-chip"
                                  onClick={() =>
                                    navigate(`/explorer/${repoId}?file=${encodeURIComponent(c.path)}&line=${c.start_line}&end=${c.end_line}`)
                                  }
                                  title={`Inspect ${c.path} lines ${c.start_line}-${c.end_line}`}
                                >
                                  <FileCode size={12} />
                                  <code>{c.path}:{c.start_line}-{c.end_line}</code>
                                  <ExternalLink size={10} />
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Referenced Files Chips */}
                        {!msg.citations?.length && msg.referencedFiles && msg.referencedFiles.length > 0 && (
                          <div className="cv-qa-msg__files">
                            <span className="cv-qa-msg__files-label">Referenced Files:</span>
                            <div className="cv-qa-msg__files-list">
                              {msg.referencedFiles.map((file) => (
                                <button
                                  key={file}
                                  type="button"
                                  className="cv-qa-file-chip"
                                  onClick={() =>
                                    navigate(`/explorer/${repoId}?file=${encodeURIComponent(file)}`)
                                  }
                                  title={`Deep-link to ${file} in Code Explorer`}
                                >
                                  <FileCode size={12} />
                                  <code>{file}</code>
                                  <ExternalLink size={10} />
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="cv-qa-msg__meta">
                        <span className="cv-qa-msg__time">{msg.timestamp}</span>
                        {isStreamingThis && <StreamingLabel />}
                        {!isUser && !msg.isError && msg.citations && msg.citations.length > 0 && (
                          <span className="cv-qa-msg__conf">
                            <CheckCircle2 size={11} style={{ color: 'var(--cv-success)' }} />
                            <span>{msg.citations.length} Grounded Citations</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

            </div>

            {/* Input Bar */}
            <div className="cv-qa-input-strip">
              <form
                className="cv-qa-input-box"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSend();
                }}
              >
                <input
                  type="text"
                  className="cv-qa-input-field"
                  aria-label="Ask a question about this codebase"
                  placeholder={loadingConversation ? 'Preparing your conversation…' : isAsking ? 'Waiting for the answer…' : 'Ask about architecture, functions, hooks, state flow...'}
                  value={inputQuery}
                  onChange={(e) => setInputQuery(e.target.value)}
                  onKeyDown={handleKeyDown}
                  disabled={isAsking}
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  icon={<Send size={15} />}
                  disabled={!inputQuery.trim() || isAsking || loadingConversation || !conversationId}
                >
                  Ask
                </Button>
              </form>
              <div className="cv-qa-input-footer">
                <span>
                  Answers are written from retrieved code chunks and can be incomplete or wrong. Check the cited lines before relying on them.
                </span>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
