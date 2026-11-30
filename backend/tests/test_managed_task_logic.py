"""Regression tests for task identity, the easy/medium/hard batch rule, AI output handling and validation."""
import pytest
from pydantic import ValidationError

from app.api.managed_tasks import TaskCreate, TaskEdit
from app.services.task_manager import (
    LEVELS,
    Suggestion,
    clamp_days,
    clean_checklist,
    explain_llm_failure,
    normalize,
    normalize_level,
    pick_for_levels,
    similar,
)


def sug(title, level='', days=2):
    return Suggestion(title=title, description='A task description.', difficulty=level, duration_days=days)


def test_a_batch_is_one_easy_one_medium_one_hard_in_that_order():
    got = pick_for_levels([sug('Fix the docs typo', 'hard'), sug('Add a unit test for refunds', 'easy'),
                           sug('Build retry logic around checkout', 'medium')], list(LEVELS), [])
    assert [(level, title) for level, title, _ in got] == [
        ('easy', 'Add a unit test for refunds'), ('medium', 'Build retry logic around checkout'), ('hard', 'Fix the docs typo')]


def test_only_one_task_per_level_even_when_the_model_over_delivers():
    got = pick_for_levels([sug(f'Easy task number {n} here', 'easy') for n in range(4)]
                          + [sug('Medium task about checkout', 'medium'), sug('Hard task about the database layer', 'hard')],
                          list(LEVELS), [])
    assert [level for level, _, _ in got] == ['easy', 'medium', 'hard']


def test_levels_are_never_relabelled_and_missing_ones_are_left_for_a_second_attempt():
    got = pick_for_levels([sug('Explore the payments module', 'easy'), sug('Document the cart module', 'easy'),
                           sug('Trace the order flow end to end', 'easy')], list(LEVELS), [])
    assert [level for level, _, _ in got] == ['easy']                      # no medium/hard invented from easy tasks
    again = pick_for_levels([sug('Add caching for charge lookups', 'medium')], ['medium', 'hard'], ['Explore the payments module'])
    assert [level for level, _, _ in again] == ['medium']


def test_a_task_without_a_valid_level_fills_a_free_level():
    got = pick_for_levels([sug('Explore the payments module', 'easy'), sug('Add caching for charge lookups', ''),
                           sug('Rebuild checkout as an async service', 'banana')], list(LEVELS), [])
    assert [(level, title) for level, title, _ in got] == [
        ('easy', 'Explore the payments module'), ('medium', 'Add caching for charge lookups'),
        ('hard', 'Rebuild checkout as an async service')]


def test_duplicates_of_known_titles_and_of_each_other_are_skipped():
    known = ['Add unit tests for the refund flow']
    got = pick_for_levels([sug('Add unit tests for the refund flow!', 'easy'), sug('Write docs for the cart module', 'easy'),
                           sug('Write docs for cart module', 'medium'), sug('Design caching for charge lookups', 'medium')],
                          list(LEVELS), known)
    assert [(level, title) for level, title, _ in got] == [
        ('easy', 'Write docs for the cart module'), ('medium', 'Design caching for charge lookups')]


def test_unusable_titles_are_skipped_and_long_ones_trimmed():
    got = pick_for_levels([sug('  ', 'easy'), sug('abc', 'easy'), sug('x' * 300, 'medium')], list(LEVELS), [])
    assert [level for level, _, _ in got] == ['medium'] and len(got[0][1]) == 200


def test_level_names_are_normalised():
    assert [normalize_level(x) for x in ('Easy', ' MEDIUM ', 'moderate', 'Hard', 'advanced', 'beginner')] == [
        'easy', 'medium', 'medium', 'hard', 'hard', 'easy']
    assert [normalize_level(x) for x in ('', None, 'impossible')] == [None, None, None]


def test_odd_model_output_is_coerced_instead_of_failing_the_batch():
    odd = Suggestion(title=None, description=None, difficulty=None, duration_days='1-2 days', related_files=None, checklist='Read it')
    assert (odd.title, odd.description, odd.difficulty, odd.related_files) == ('', '', '', [])
    assert odd.duration_days == 1 and odd.checklist == ['Read it']
    assert [Suggestion(title='T' * 5, duration_days=v).duration_days for v in (2.7, '3', '  4 days', 'soon', None, True, '')] == [
        2, 3, 4, 0, 0, 0, 0]


def test_ai_failures_are_explained_with_the_right_status():
    class ResourceExhausted(Exception):
        pass

    class DeadlineExceeded(Exception):
        pass
    assert explain_llm_failure(ResourceExhausted('429 You exceeded your current quota'))[0] == 429
    assert explain_llm_failure(RuntimeError('rate limited'))[0] == 429
    status, message = explain_llm_failure(DeadlineExceeded('504 Deadline Exceeded'))
    assert status == 502 and 'too long' in message
    status, message = explain_llm_failure(RuntimeError('API key not valid. Please pass a valid API key.'))
    assert status == 502 and 'LLM_API_KEY' in message
    status, message = explain_llm_failure(ValueError('1 validation error for Suggestions'))
    assert status == 502 and 'unexpected format' in message
    status, message = explain_llm_failure(KeyError('x'))
    assert status == 502 and 'KeyError' in message and 'server log' in message
    for text in ('429', 'timeout', 'API key bad', '1 validation error', 'boom'):
        assert 'unchanged' in explain_llm_failure(RuntimeError(text))[1]


def test_duration_is_always_between_one_and_seven_days_and_small_estimates_are_kept():
    assert [clamp_days(x, 'easy') for x in (1, 2, 3, 5, 7, 12, 99)] == [1, 2, 3, 5, 7, 7, 7]   # 1 and 2 days are real answers
    assert [clamp_days(x, 'hard') for x in (1, 2)] == [1, 2]                                    # whatever the difficulty
    assert clamp_days('4', 'easy') == 4


def test_missing_or_unusable_duration_falls_back_to_a_default_for_the_difficulty():
    assert [clamp_days(x, 'easy') for x in (0, -3, None, 'abc', '')] == [2] * 5
    assert clamp_days(None, 'medium') == 4 and clamp_days(0, 'hard') == 6


def test_the_ai_prompt_allows_short_tasks():
    from app.services.task_manager import PROMPT
    text = " ".join(m.prompt.template for m in PROMPT.messages)
    assert "between 1 and 7 whole days" in text and "1 or 2 days" in text
    assert "one distinct, actionable development task for each difficulty level" in text and "{needed}" in text


def test_checklist_is_cleaned_deduplicated_and_never_empty():
    items = clean_checklist(['  Read   the router ', 'Read the router', '', 'Write a test'])
    assert [i['text'] for i in items][:2] == ['Read the router', 'Write a test'] and len(items) == 3
    assert all(i['done'] is False for i in items)
    assert len(clean_checklist(None)) == 3
    assert len(clean_checklist([f'step {n}' for n in range(30)])) == 8


def test_duplicate_normalization_and_close_paraphrase():
    assert normalize('Write Tests: Login!') == 'write tests login'
    assert similar('Add tests for login endpoint', 'Add tests for login endpoint!')
    assert similar('Document the API authentication flow', 'Document API authentication flow')
    assert not similar('Document the API authentication flow', 'Add tests for payment refunds')


def test_manual_task_validates_empty_and_bad_paths():
    with pytest.raises(ValidationError):
        TaskCreate(title='   ', description='Some description')
    with pytest.raises(ValidationError):
        TaskCreate(title='Write test docs', description='Some description', related_files=['../secrets.env'])
    assert TaskCreate(title='Write test docs', description='Some description',
                      related_files=['src/a.py', 'src/a.py']).related_files == ['src/a.py']
    with pytest.raises(ValidationError):
        TaskEdit(status='done')
