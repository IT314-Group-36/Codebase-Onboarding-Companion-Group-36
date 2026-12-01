"""On-demand repository Git history, fetched from GitHub and never persisted."""
import asyncio

from fastapi import APIRouter, Depends, HTTPException, Path, Query

from app.api.deps import get_current_user, get_github_client, get_ready_user_repo
from app.api.github import to_http
from app.models import Repository, User
from app.services.github import GitHubClient, GitHubError, github_full_name, user_github_token

router = APIRouter(prefix="/repos", tags=["history"])


def _github_access(repo: Repository, user: User) -> tuple[str, str]:
    full_name = github_full_name(repo.url)
    if full_name is None:
        raise HTTPException(422, "Git history is available for GitHub repositories only.")
    try:
        return full_name, user_github_token(user)
    except GitHubError as e:
        raise to_http(e) from e


async def _changed_files(github: GitHubClient, token: str, full_name: str, sha: str) -> list[dict]:
    detail = await github.get_commit(token, full_name, sha)
    return [
        {"path": f.get("filename"), "status": f.get("status"),
         "additions": f.get("additions", 0), "deletions": f.get("deletions", 0)}
        for f in (detail.get("files") or [])[:30]
    ]


@router.get("/{repo_id}/history")
async def repository_history(
    path: str | None = Query(None, max_length=500),
    limit: int = Query(50, ge=1, le=100),
    page: int = Query(1, ge=1),
    include_files: bool = Query(True),
    repo: Repository = Depends(get_ready_user_repo),
    user: User = Depends(get_current_user),
    github: GitHubClient = Depends(get_github_client),
):
    """Return recent commits and a contribution count from that bounded sample."""
    full_name, token = _github_access(repo, user)
    try:
        raw_commits, has_more = await github.list_commits(
            token, full_name, branch=repo.branch or None, path=path, per_page=limit, page=page
        )
    except GitHubError as e:
        raise to_http(e) from e         # same shapes as /github/*, incl. code "github_reauth_required"

    commits = []
    contributors: dict[str, dict] = {}
    semaphore = asyncio.Semaphore(5)

    async def change_summary(item):
        sha = item.get("sha", "")
        try:
            async with semaphore:
                return await _changed_files(github, token, full_name, sha)
        except GitHubError:
            return []

    # Preserve inline file previews for existing clients; the History page loads them on demand.
    preview_commits = raw_commits[:20] if include_files else []
    details = await asyncio.gather(*(change_summary(item) for item in preview_commits))
    changed_by_sha = {item.get("sha"): files for item, files in zip(preview_commits, details)}
    for item in raw_commits:
        gh_author = item.get("author") or {}
        commit = item.get("commit") or {}
        author_info = commit.get("author") or {}
        login = gh_author.get("login")
        name = author_info.get("name") or "Unknown author"
        key = login or name
        commits.append({
            "sha": item.get("sha", ""),
            "short_sha": (item.get("sha") or "")[:7],
            "message": (commit.get("message") or "(no commit message)").splitlines()[0][:240],
            "date": author_info.get("date") or (commit.get("committer") or {}).get("date"),
            "author": {"login": login, "name": name, "avatar_url": gh_author.get("avatar_url")},
            "url": item.get("html_url", ""),
            "changed_files": changed_by_sha.get(item.get("sha"), []),
        })
        contributor = contributors.setdefault(key, {
            "login": login, "name": name, "avatar_url": gh_author.get("avatar_url"), "commits": 0,
        })
        contributor["commits"] += 1

    total = len(commits)
    ranked = sorted(contributors.values(), key=lambda x: (-x["commits"], x["name"].lower()))
    for contributor in ranked:
        contributor["share"] = round(contributor["commits"] / total * 100, 1) if total else 0
    return {"repository": full_name, "branch": repo.branch or None, "path": path,
            "page": page, "has_more": has_more,
            "sample_size": total, "commits": commits, "contributors": ranked}


@router.get("/{repo_id}/history/commits/{sha}/files")
async def repository_commit_files(
    sha: str = Path(pattern=r"^[0-9a-fA-F]{40}$"),
    repo: Repository = Depends(get_ready_user_repo),
    user: User = Depends(get_current_user),
    github: GitHubClient = Depends(get_github_client),
):
    full_name, token = _github_access(repo, user)
    try:
        return {"changed_files": await _changed_files(github, token, full_name, sha.lower())}
    except GitHubError as e:
        raise to_http(e) from e
