from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from ai_pipeline.onboarding_tasks import (
    IssueInfo,
    PathIndex,
    assign_days,
    generated_tasks,
    ineligible_reason,
    plain_summary,
    rank_issues,
    score_issue,
)

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
ISSUE = IssueInfo(7, "Document checkout", "Describe the checkout flow.", ["Good-First_Issue"], "https://example.org/7")


@pytest.mark.parametrize(("changes", "reason"), [
    ({}, None),
    ({"locked": True}, "locked"),
    ({"assignees": 1}, "already assigned"),
    ({"labels": ["docs", "duplicate"]}, "marked wontfix/duplicate/invalid/blocked/question"),
    ({"labels": ["docs", "needs design"]}, "marked as hard"),
    ({"labels": ["maintenance"]}, "no beginner-friendly label"),
])
def test_issue_eligibility(changes, reason):
    assert ineligible_reason(replace(ISSUE, **changes)) == reason


@pytest.mark.parametrize(("body_size", "comments", "age", "score", "difficulty"), [
    (0, 0, None, 25, "easy"),
    (79, 5, 90, 55, "easy"),
    (80, 6, 91, 55, "medium"),
    (2500, 5, 365, 60, "easy"),
    (2501, 5, 366, 55, "medium"),
    (3000, 15, 730, 50, "medium"),
    (3001, 16, 731, 10, "medium"),
])
def test_issue_score_at_description_discussion_and_recency_boundaries(body_size, comments, age, score, difficulty):
    touched = NOW - timedelta(days=age) if age is not None else None
    ranked = score_issue(replace(ISSUE, body="x" * body_size, comments=comments, updated_at=touched), NOW)
    assert (ranked.score, ranked.difficulty) == (score, difficulty)


def test_scoring_uses_the_strongest_label_and_rewards_help_wanted_once():
    issue = replace(ISSUE, labels=["docs", "Help_Wanted", "help wanted", "Good-First_Issue"],
                    updated_at=(NOW + timedelta(days=1)).replace(tzinfo=None))
    ranked = score_issue(issue, NOW)
    assert ranked.score == 60
    assert ranked.reasons == [
        "Labelled 'Good-First_Issue'",
        "Maintainers also marked it 'help wanted'",
        "Updated recently",
    ]


def test_rank_selects_top_scores_then_orders_the_week_by_difficulty():
    issues = [
        replace(ISSUE, number=8),
        replace(ISSUE, number=9, labels=["docs"]),
        replace(ISSUE, number=6, comments=6, body="x" * 80),
        ISSUE,
        replace(ISSUE, number=2, locked=True),
    ]
    ranked, eligible = rank_issues(issues, NOW, limit=3)
    assert eligible == 4
    assert [(task.info.number, task.difficulty) for task in ranked] == [(7, "easy"), (8, "easy"), (6, "medium")]


@pytest.mark.parametrize(("count", "days"), [(0, []), (1, [1]), (3, [1, 2, 4]), (5, [1, 2, 3, 4, 5])])
def test_spread_tasks_over_the_week(count, days):
    assert assign_days(count) == days


def test_plain_summary_omits_template_noise_and_truncates_at_a_word_boundary():
    body = "<!-- fill in here --> ### Fix **checkout** [docs](https://example.org) ![image](image.png) ```js\ncode\n```"
    assert plain_summary(body) == "Fix checkout docs"
    assert plain_summary(body, limit=15) == "Fix checkout…"


def test_path_matching_disambiguates_names_and_keeps_first_mentions():
    index = PathIndex(["pkg/api/routes.py", "tests/routes.py", "pkg/core.py", ".github/ci.yml", "README.md"])
    issue_text = "routes.py then `./pkg/core.py`, core.py, /api/routes.py, unknown.py, .github/ci.yml and README.md"
    assert index.mentioned(issue_text) == ["pkg/core.py", "pkg/api/routes.py", ".github/ci.yml"]
    assert index.mentioned("wrong/core.py") == []


def test_orientation_uses_verified_entry_points_and_prefers_product_modules():
    paths = PathIndex(["README.md", "docs/start.md", "src/main.py", "src/config.py"])
    module_map = {
        "entry_points": [{"path": "missing.py"}, {"path": "src/main.py", "reason": "Starts the server"}],
        "modules": [
            {"name": "Missing", "key_files": ["missing.py"]},
            {"name": "Docs", "path": "docs", "key_files": ["docs/start.md"]},
            {"name": "Server", "path": "src", "key_files": ["missing.py", "src/config.py"]},
        ],
    }
    tasks = generated_tasks({"how_to_run": "Not evident from the source"}, module_map, paths, ("src/config.py", 1))
    assert [(task["title"], task["related"]) for task in tasks] == [
        ("Set up the project and run it locally", ["README.md"]),
        ("Read the entry point src/main.py", ["src/main.py"]),
        ("Explore the Server module", ["src/config.py"]),
        ("See what depends on src/config.py", ["src/config.py"]),
    ]
    assert tasks[0]["summary"].startswith("Follow the README")
    assert "imported by 1 other file." in tasks[-1]["summary"]


def test_orientation_keeps_documentation_when_no_product_module_is_available():
    tasks = generated_tasks(
        {"how_to_run": "Run `make setup`"},
        {"modules": [{"name": "Docs", "path": "docs", "key_files": ["docs/start.md"]}]},
        PathIndex(["docs/start.md"]),
        ("missing.py", 3),
    )
    assert [(task["title"], task["related"]) for task in tasks] == [
        ("Set up the project and run it locally", []),
        ("Explore the Docs module", ["docs/start.md"]),
    ]
    assert tasks[0]["summary"] == "Run make setup"
