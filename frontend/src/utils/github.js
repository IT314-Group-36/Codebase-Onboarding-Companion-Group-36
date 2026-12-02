/**
 * GitHub URL and branch rules. These mirror the backend (ai_pipeline/repo.py) exactly, so the form rejects
 * what the API would reject: https only, github.com/<owner>/<repo>.
 */
const GITHUB_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;
const BRANCH_NAME = /^[\w][\w./-]{0,99}$/;

/** Explain why a pasted URL is not a supported GitHub repository URL. */
export function getGitHubUrlError(input) {
  const value = (input || '').trim();
  if (!value) return 'Enter a GitHub repository URL.';
  if (/^(?:git@github\.com:|ssh:\/\/)/i.test(value)) {
    return 'SSH GitHub URLs are not supported. Use an HTTPS repository URL.';
  }
  if (/^http:\/\/github\.com(?:\/|$)/i.test(value)) {
    return 'Insecure HTTP URLs are not supported. Use https://github.com/owner/repository.';
  }
  if (/^https?:\/\/github\.com\/[^/]+\/[^/]+\/(?:tree|blob|commit|pull|issues)(?:\/|$)/i.test(value)) {
    return 'Branch and file links are not supported. Paste the repository URL without /tree/... or /blob/...';
  }
  if (/^https?:\/\/github\.com\/[^/]+\/[^/]+\/.+/i.test(value)) {
    return 'Deep links to branches or files are not supported. Paste the repository root URL.';
  }
  return 'Use the form https://github.com/owner/repository.';
}

/** { owner, name, fullName, url } for a valid repository URL (canonical form), otherwise null. */
export function parseGitHubUrl(input) {
  const match = GITHUB_URL.exec((input || '').trim());
  if (!match) return null;
  const [, owner, name] = match;
  return { owner, name, fullName: `${owner}/${name}`, url: `https://github.com/${owner}/${name}` };
}

/** True for an empty branch (= the repository's default branch) or a name the backend accepts. */
export function isValidBranch(branch) {
  const value = (branch || '').trim();
  if (!value) return true;
  return BRANCH_NAME.test(value) && !value.includes('..') && !value.endsWith('/');
}
