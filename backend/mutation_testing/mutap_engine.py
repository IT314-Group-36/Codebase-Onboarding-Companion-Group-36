"""
Lightweight MutPy-style mutation testing engine (MuTAP-inspired, Dakhel et al. 2023).

Operators (same names as the paper's Table 1):
  AOR  arithmetic operator replacement   (+ <-> -, * <-> /, // -> /, % -> *)
  ROR  relational operator replacement   (< <-> >=, > <-> <=, == <-> !=)
  COI  conditional operator insertion    (if x  ->  if not x)
  COD  conditional operator deletion     (if not x -> if x)
  LCR  logical connector replacement     (and <-> or)
  ASR  assignment operator replacement   (+= <-> -=, *= <-> /=)
  BCR  break/continue replacement        (break <-> continue)
  CRP  constant replacement (extra)      (int n -> n+1, True <-> False, "s" -> "mut")

Usage: python mutap_engine.py [--max-per-module N] [--seed S]
Run from backend/ directory. Produces mutation_testing/results/*.json
"""
import argparse
import ast
import copy
import json
import random
import subprocess
import sys
import time
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
RESULTS = Path(__file__).resolve().parent / "results"

TARGETS = [
    "ai_pipeline/secrets.py",
    "ai_pipeline/chunker.py",
    "ai_pipeline/repo.py",
    "ai_pipeline/clone_limits.py",
    "ai_pipeline/stack_detector.py",
    "ai_pipeline/module_map.py",
]
TEST_FILES = [
    "tests/test_units.py", "tests/test_secret_security.py", "tests/test_clone_security.py",
    "tests/test_clone_env.py", "tests/test_readme_security.py",
]

BINOP = {ast.Add: ast.Sub, ast.Sub: ast.Add, ast.Mult: ast.Div, ast.Div: ast.Mult,
         ast.FloorDiv: ast.Div, ast.Mod: ast.Mult}
CMP = {ast.Lt: ast.GtE, ast.GtE: ast.Lt, ast.Gt: ast.LtE, ast.LtE: ast.Gt,
       ast.Eq: ast.NotEq, ast.NotEq: ast.Eq}
AUG = {ast.Add: ast.Sub, ast.Sub: ast.Add, ast.Mult: ast.Div, ast.Div: ast.Mult}


def _is_docstring(node, parent):
    return (isinstance(node, ast.Constant) and isinstance(node.value, str)
            and isinstance(parent, ast.Expr))


def enumerate_sites(tree):
    """Yield (op, lineno, desc, path-index) for each mutation site; index = order in ast.walk."""
    sites = []
    parents = {}
    for p in ast.walk(tree):
        for c in ast.iter_child_nodes(p):
            parents[c] = p
    for idx, n in enumerate(ast.walk(tree)):
        ln = getattr(n, "lineno", 0)
        if isinstance(n, ast.BinOp) and type(n.op) in BINOP and not isinstance(n.left, ast.Constant if False else ()) :
            if not (isinstance(n.left, ast.Constant) and isinstance(n.left.value, str)):
                sites.append(("AOR", ln, f"{type(n.op).__name__}->{BINOP[type(n.op)].__name__}", idx))
        elif isinstance(n, ast.Compare) and len(n.ops) == 1 and type(n.ops[0]) in CMP:
            sites.append(("ROR", ln, f"{type(n.ops[0]).__name__}->{CMP[type(n.ops[0])].__name__}", idx))
        elif isinstance(n, ast.BoolOp):
            sites.append(("LCR", ln, "And<->Or", idx))
        elif isinstance(n, (ast.If, ast.While)):
            if isinstance(n.test, ast.UnaryOp) and isinstance(n.test.op, ast.Not):
                sites.append(("COD", ln, "remove not", idx))
            else:
                sites.append(("COI", ln, "insert not", idx))
        elif isinstance(n, ast.AugAssign) and type(n.op) in AUG:
            sites.append(("ASR", ln, f"{type(n.op).__name__}=->{AUG[type(n.op)].__name__}=", idx))
        elif isinstance(n, (ast.Break, ast.Continue)):
            sites.append(("BCR", ln, "break<->continue", idx))
        elif isinstance(n, ast.Constant) and not _is_docstring(n, parents.get(n)):
            if isinstance(n.value, bool):
                sites.append(("CRP", ln, f"{n.value}->{not n.value}", idx))
            elif isinstance(n.value, int) and not isinstance(parents.get(n), ast.Subscript):
                sites.append(("CRP", ln, f"{n.value}->{n.value + 1}", idx))
    return sites


def apply_mutation(tree, op, idx):
    t = copy.deepcopy(tree)
    node = list(ast.walk(t))[idx]
    if op == "AOR":
        node.op = BINOP[type(node.op)]()
    elif op == "ROR":
        node.ops[0] = CMP[type(node.ops[0])]()
    elif op == "LCR":
        node.op = ast.Or() if isinstance(node.op, ast.And) else ast.And()
    elif op == "COI":
        node.test = ast.UnaryOp(op=ast.Not(), operand=node.test)
    elif op == "COD":
        node.test = node.test.operand
    elif op == "ASR":
        node.op = AUG[type(node.op)]()
    elif op == "BCR":
        # replace in parent
        for p in ast.walk(t):
            for f, v in ast.iter_fields(p):
                if isinstance(v, list) and node in v:
                    v[v.index(node)] = ast.Continue() if isinstance(node, ast.Break) else ast.Break()
    elif op == "CRP":
        node.value = (not node.value) if isinstance(node.value, bool) else node.value + 1
    ast.fix_missing_locations(t)
    return ast.unparse(t)


def run_tests(tests, timeout=60):
    cmd = [sys.executable, "-m", "pytest", "-x", "-q", "--no-cov", "-p", "no:cacheprovider", *tests]
    try:
        r = subprocess.run(cmd, cwd=BACKEND, capture_output=True, text=True, timeout=timeout)
        return r.returncode  # 0 = all passed (mutant survived); 1 = test failed (killed)
    except subprocess.TimeoutExpired:
        return "timeout"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-per-module", type=int, default=25)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--modules", nargs="*", default=TARGETS)
    ap.add_argument("--tests", nargs="*", default=TEST_FILES)
    ap.add_argument("--out", default="mutation_report.json")
    ap.add_argument("--only-survivors-from", default=None, help="re-run only mutants that survived in a previous report")
    a = ap.parse_args()
    RESULTS.mkdir(exist_ok=True)
    rnd = random.Random(a.seed)

    base = run_tests(a.tests)
    assert base == 0, "Baseline tests must pass before mutation testing"
    report = {"seed": a.seed, "tests": a.tests, "modules": {}}
    prev = None
    if a.only_survivors_from:
        prev = json.load(open(a.only_survivors_from))

    for mod in a.modules:
        path = BACKEND / mod
        src = path.read_text()
        tree = ast.parse(src)
        sites = enumerate_sites(tree)
        if prev:
            surv = {(m["op"], m["line"], m["desc"]) for m in prev["modules"].get(mod, {}).get("mutants", []) if m["status"] == "survived"}
            sites = [s for s in sites if (s[0], s[1], s[2]) in surv]
        elif len(sites) > a.max_per_module:
            sites = sorted(rnd.sample(sites, a.max_per_module), key=lambda s: s[1])
        mutants = []
        try:
            for op, ln, desc, idx in sites:
                path.write_text(apply_mutation(tree, op, idx))
                t0 = time.time()
                rc = run_tests(a.tests)
                status = "survived" if rc == 0 else ("timeout" if rc == "timeout" else "killed")
                mutants.append({"op": op, "line": ln, "desc": desc, "status": status, "secs": round(time.time() - t0, 2)})
                print(f"{mod}:{ln} {op} {desc} -> {status}", flush=True)
        finally:
            path.write_text(src)  # ALWAYS restore original
        killed = sum(m["status"] in ("killed", "timeout") for m in mutants)
        report["modules"][mod] = {"total_sites": len(enumerate_sites(tree)), "tested": len(mutants), "killed": killed,
                                  "survived": len(mutants) - killed,
                                  "mutation_score": round(100 * killed / len(mutants), 2) if mutants else None,
                                  "mutants": mutants}
    tot = sum(m["tested"] for m in report["modules"].values())
    k = sum(m["killed"] for m in report["modules"].values())
    report["overall"] = {"tested": tot, "killed": k, "survived": tot - k, "mutation_score": round(100 * k / tot, 2) if tot else None}
    json.dump(report, open(RESULTS / a.out, "w"), indent=2)
    print("OVERALL", report["overall"])


if __name__ == "__main__":
    main()
