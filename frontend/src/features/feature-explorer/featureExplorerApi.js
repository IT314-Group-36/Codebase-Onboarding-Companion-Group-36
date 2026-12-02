import { request } from '../../services/api';

export const WALKTHROUGH_PAGE_SIZE = 20;

export async function generateWalkthrough(repoId, query) {
  return request(`/repos/${repoId}/feature-explorer/generate`, {
    method: 'POST',
    body: JSON.stringify({ query }),
  });
}

export async function listWalkthroughs(repoId, beforeId) {
  const params = new URLSearchParams({ limit: String(WALKTHROUGH_PAGE_SIZE) });
  if (beforeId) params.set('before_id', String(beforeId));
  return request(`/repos/${repoId}/feature-explorer?${params}`);
}

export async function getWalkthrough(repoId, walkthroughId) {
  return request(`/repos/${repoId}/feature-explorer/${walkthroughId}`);
}

export async function updateStepCompletion(repoId, walkthroughId, stepId, completed) {
  return request(`/repos/${repoId}/feature-explorer/${walkthroughId}/steps/${encodeURIComponent(stepId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ completed }),
  });
}

export async function askStepFollowUp(repoId, walkthroughId, stepId, question) {
  return request(`/repos/${repoId}/feature-explorer/${walkthroughId}/follow-up`, {
    method: 'POST',
    body: JSON.stringify({ step_id: stepId, question }),
  });
}

export async function deleteWalkthrough(repoId, walkthroughId) {
  return request(`/repos/${repoId}/feature-explorer/${walkthroughId}`, {
    method: 'DELETE',
  });
}
