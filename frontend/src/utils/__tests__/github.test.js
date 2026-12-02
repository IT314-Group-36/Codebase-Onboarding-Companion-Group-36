import { describe, expect, it } from 'vitest';
import { getGitHubUrlError, parseGitHubUrl } from '../github';

describe('GitHub URL diagnostics', () => {
  it('explains unsupported SSH URLs', () => {
    expect(getGitHubUrlError('git@github.com:owner/repo.git')).toMatch(/SSH/i);
  });

  it('explains insecure HTTP URLs', () => {
    expect(getGitHubUrlError('http://github.com/owner/repo')).toMatch(/Insecure HTTP/i);
  });

  it('explains branch and file deep links', () => {
    expect(getGitHubUrlError('https://github.com/owner/repo/tree/main')).toMatch(/Branch and file/i);
    expect(getGitHubUrlError('https://github.com/owner/repo/blob/main/file.js')).toMatch(/Branch and file/i);
  });

  it('continues to accept HTTPS repository roots', () => {
    expect(parseGitHubUrl('https://github.com/owner/repo')?.fullName).toBe('owner/repo');
  });
});
