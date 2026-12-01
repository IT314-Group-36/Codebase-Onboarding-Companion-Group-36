import { request } from '../../services/api';

export async function generateWalkthrough(repoId, query) {
  return request(`/repos/${repoId}/feature-explorer/generate`, {
    method: 'POST',
    body: JSON.stringify({ query }),
  });
}

export async function listWalkthroughs(repoId) {
  return request(`/repos/${repoId}/feature-explorer`);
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
