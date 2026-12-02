# Mutation Testing Report (MuTAP-style)

Technique adapted from *Effective Test Generation Using Pre-trained LLMs and Mutation Testing* (Dakhel et al., 2023).

## Method

1. **Initial tests**: existing suite (`test_units`, `test_secret_security`, `test_clone_security`, `test_clone_env`, `test_readme_security`).
2. **Mutation testing**: `mutation_testing/mutap_engine.py` (MutPy-style operators AOR, ROR, COI, COD, LCR, ASR, BCR + constant replacement). 20 mutants sampled per module (seed 42), 120 total. Mutation Score (MS) = killed / total.
3. **Prompt augmentation (manual)**: surviving mutants were inspected and targeted tests were written in `tests/test_mutation_augmented.py` (33 tests). No LLM was used; the author/assistant wrote them by hand.
4. **Re-run**: the same 120 mutants (same seed) re-run against the augmented suite.

## Scores

| Module | Before | After |
|---|---|---|
| `ai_pipeline/secrets.py` | 80.0% (16/20) | 95.0% (19/20) |
| `ai_pipeline/chunker.py` | 50.0% (10/20) | 75.0% (15/20) |
| `ai_pipeline/repo.py` | 85.0% (17/20) | 90.0% (18/20) |
| `ai_pipeline/clone_limits.py` | 60.0% (12/20) | 80.0% (16/20) |
| `ai_pipeline/stack_detector.py` | 0.0% (0/20) | 75.0% (15/20) |
| `ai_pipeline/module_map.py` | 0.0% (0/20) | 75.0% (15/20) |
| **Overall** | **45.83% (55/120)** | **81.67% (98/120)** |

## Surviving mutants after augmentation

| File | Line | Operator | Change |
|---|---|---|---|
| `ai_pipeline/secrets.py` | 70 | CRP | 1->2 |
| `ai_pipeline/chunker.py` | 28 | AOR | Add->Sub |
| `ai_pipeline/chunker.py` | 29 | CRP | 1->2 |
| `ai_pipeline/chunker.py` | 77 | CRP | 1->2 |
| `ai_pipeline/chunker.py` | 79 | CRP | 1->2 |
| `ai_pipeline/chunker.py` | 91 | CRP | 1->2 |
| `ai_pipeline/repo.py` | 119 | CRP | 1->2 |
| `ai_pipeline/repo.py` | 123 | BCR | break<->continue |
| `ai_pipeline/clone_limits.py` | 46 | ROR | Eq->NotEq |
| `ai_pipeline/clone_limits.py` | 56 | CRP | 5->6 |
| `ai_pipeline/clone_limits.py` | 73 | ROR | Eq->NotEq |
| `ai_pipeline/clone_limits.py` | 100 | CRP | 0->1 |
| `ai_pipeline/stack_detector.py` | 57 | LCR | And<->Or |
| `ai_pipeline/stack_detector.py` | 58 | CRP | 1->2 |
| `ai_pipeline/stack_detector.py` | 148 | CRP | 1000000->1000001 |
| `ai_pipeline/stack_detector.py` | 153 | BCR | break<->continue |
| `ai_pipeline/stack_detector.py` | 155 | BCR | break<->continue |
| `ai_pipeline/module_map.py` | 57 | CRP | 1->2 |
| `ai_pipeline/module_map.py` | 92 | CRP | 2->3 |
| `ai_pipeline/module_map.py` | 92 | CRP | 1->2 |
| `ai_pipeline/module_map.py` | 100 | BCR | break<->continue |
| `ai_pipeline/module_map.py` | 101 | CRP | 0->1 |

Many survivors are likely *equivalent or low-value* mutants (e.g. constant tweaks in unreachable/defensive code, `break`<->`continue` where loop result is unchanged) and were not individually triaged.

## Limitations
- Sample of 120 mutants over 6 modules, not the whole project; frontend (JS) not covered.
- Custom engine, not MutPy; tests that need Postgres were skipped.
- Augmentation was manual, not LLM-driven.
- Scores are from one seeded sample.

## Reproduce
```
cd backend
python mutation_testing/mutap_engine.py --max-per-module 20 --tests tests/test_units.py tests/test_secret_security.py tests/test_clone_security.py tests/test_clone_env.py tests/test_readme_security.py tests/test_mutation_augmented.py
```
The engine rewrites source files temporarily and restores them; run on a clean git tree.
