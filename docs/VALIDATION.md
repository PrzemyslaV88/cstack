# Validation records

## 0.14 repair checks

On 30 December 2026 (UTC) the macOS release run passed all 322 Node tests, 90 benchmark tests and four offline grader tests. The packaged runtime passed 89 targeted tests. No tests were skipped. Syntax checks for 129 JavaScript modules, the plugin build and the offline demo passed.

Run `node --test test/autonomy.test.mjs` for the [autonomous repair checks](../test/autonomy.test.mjs). The suite compares a redundant boundary across 27,648 inputs with a real difference at equality. It also checks incomplete measurements, one surviving edit versus two, syntax recovery through both worker interfaces, changed answers, interrupted drafts and accounting for both turns.

For live comparisons, give both versions the same starting files, goals and budgets. Count a correct automatic completion only when the delivered candidate passes every withheld check and stays in scope. Report correct patches awaiting review, incorrect deliveries and newly broken behavior separately. A comparison of two implementations over the same inputs cannot supply their expected answers.

## 0.13 repair checks

The macOS release run on 29 December 2026 (UTC) passed all 315 Node tests, 90 benchmark tests and four offline grader tests. The packaged plugin passed 82 targeted tests. No tests were skipped. Syntax checks for 128 JavaScript modules, the plugin build and the offline demo passed.

Run `node --test test/decision-coverage.test.mjs` to reproduce the [decision and preservation checks](../test/decision-coverage.test.mjs). A one-sided draft, a working example from a different command and a changed baseline must stop before the repair worker runs. A working example under a separate criterion on the same command remains valid.

The delivery tests exercise an exact-word rule with ordinary examples, then add prefix and suffix examples that expose a partial fix. They also check a genuinely redundant boundary, snapshot-specific review and a later failed example. Count correct patches awaiting review separately from completed repairs. Report incorrect approvals and valid patches held for review together so a stricter gate cannot appear to improve code quality simply by accepting fewer changes.

## 0.12 repair checks

The macOS release run on 29 December 2026 (UTC) passed all 306 Node tests, 90 benchmark tests and four offline grader tests. The packaged plugin passed 73 targeted tests. No tests were skipped. Syntax checks for 127 JavaScript modules, the plugin build and the offline demo passed.

Run `node --test test/probe-strength.test.mjs` to exercise the [evidence tests](../test/probe-strength.test.mjs). The tests compare ordinary examples with stronger boundary checks, retain the original candidate and proof, and exercise incomplete measurements, mismatched snapshots, cancellation, stale verification and changes that survive the probes.

The design draws on [Just and colleagues' study of mutation testing](https://homes.cs.washington.edu/~mernst/pubs/mutation-effectiveness-fse2014-abstract.html). Detecting artificial faults can provide evidence about test quality. For release comparisons, separately measure the worker's patch on withheld examples and the draft's ability to catch known faulty implementations. A surviving edit may be equivalent. A strong rating from a few local variations cannot establish full correctness.

## 0.11 repair checks

The macOS release run on 29 December 2026 (UTC) passed all 296 Node tests, 90 benchmark tests and four offline grader tests. The packaged plugin passed 58 targeted tests. No tests were skipped. Syntax checks for 125 JavaScript modules, the plugin build and the offline demo passed.

Three questions guide this release.

1. **Did cStack capture the request?** Compare the user's wording with the expected answers shown before approval. [IFEval](https://arxiv.org/abs/2311.07911) evaluates instructions with objectively checkable conditions. In cStack, an explicit file limit is one such condition.
2. **Is every item covered?** Run [the checklist tests](../test/requirements.test.mjs). Drop one requirement, repeat an old case, try to resume a rejected plan and submit a correct fix with an extra file. Then restore the missing check or remove the extra file and verify the permitted repair. A case label provides a link. A reviewer still needs to check the meaning.
3. **Is the result correct?** Following [SWE-bench Verified](https://openai.com/index/introducing-swe-bench-verified/), check the requested change and previously working behavior separately. Following [EvalPlus](https://arxiv.org/abs/2305.01210), challenge accepted patches with inputs withheld from both drafting and repair. Count a verified patch that fails those checks as a false acceptance. Include stopped drafts in the task completion rate.

For comparisons, keep the starting source, task wording, worker settings and private checks fixed. Record which cases already failed on the original source, which were fixed and which regressed. Report changes made after seeing a failure separately from fresh tasks. Token counts and elapsed time only describe the work that ran. An early stop can look cheap while delivering nothing.

## 0.10 repair checks

The macOS release run on 29 December 2026 passed all 287 Node tests, 90 benchmark tests and four offline grader tests. The packaged plugin passed all 43 tests from the local repair suite and the five suites listed under 0.9. No tests were skipped. Syntax checks for 123 JavaScript modules, the plugin build and the offline demo passed.

Run `node --test test/local-repair.test.mjs` to exercise the [local correction cases](../test/local-repair.test.mjs). They cover an exact limit, an isolated regression, ambiguous fixes, a second fault, a failed verifier and cancellation during the final check. The tests also check that the first proof and token counts survive, manual review still applies, and later changes invalidate evidence.

Measure savings on identical failed edits with private checks withheld from both versions. Include deferrals and failed retries. Count the initial worker and any drafting separately when measuring whole tasks. A local success can remove every retry token for one edit while leaving the initial model cost unchanged.

## 0.9 repair checks

The macOS release run on 29 December 2026 passed all 277 Node tests, 90 benchmark tests and four offline Python grader tests. The packaged plugin passed the 33 targeted tests below. No tests were skipped. Syntax checks for 121 JavaScript modules, the plugin build and the offline demo also passed.

Run `node --test test/retry-coverage.test.mjs test/efficient-repair.test.mjs test/follow-up.test.mjs test/context.test.mjs test/repair-learning.test.mjs` to exercise the retry and coverage changes.

The [0.9 tests](../test/retry-coverage.test.mjs) use a worker that breaks an existing example deep in a source file. The correction must receive that changed line, preserve a passing neighbour and pass every check on the new snapshot. Separate cases cover fallback when the old file is missing, excluded files, disabled context, byte limits and keeping private inputs and passing outputs out of the hints.

These scripted checks establish what the controller does. To measure worker test quality, run each added test against the submitted fix, other correct implementations and known broken versions. Count a detection only when the valid versions pass and an assertion rejects the fault. Compare total worker tokens on identical failed edits, including unsuccessful corrections.

## 0.8 repair checks

The macOS release run on 29 December 2026 passed 273 Node tests, 90 benchmark tests with the pinned Harbor revision and four offline grader tests. The packaged runtime passed all 17 tests from the two files below. No tests were skipped in these runs. The checks used Node 24.7.0, Python 3.11 for the project fixtures, Python 3.12 for Harbor and the host sandbox. The plugin build, syntax check and model-free demo also passed.

Run `node --test test/efficient-repair.test.mjs test/follow-up.test.mjs` to exercise the [draft and retry changes](../test/efficient-repair.test.mjs) alongside [earlier requirements](../test/follow-up.test.mjs).

The tests check that a malformed JSON response cannot authorize work, missing draft usage stops a repair, explicit checks cost no draft tokens and separate approval keeps the draft receipt. They also check cumulative Codex counters across three turns, a changed thread, invalid counters and the budget gate before alternate workers start.

The correction test deliberately breaks a working example. Its failure stays visible even when the driver exceeds the feedback budget. The correction must pass all examples against the sealed candidate. These scripted tests verify controller behaviour. Live token savings depend on the task and worker.

## 0.7 repair checks

On 29 December 2026, the macOS run passed all 264 Node tests and four offline Python grader tests with no skips. The run used Node 24.7.0 and Python 3.11.15 with the Vitest, pytest and parser fixtures enabled. The plugin build, syntax checks for 119 JavaScript modules and model-free demo passed. The eight follow-up tests also passed against the bundled runtime.

The [follow-up tests](../test/follow-up.test.mjs) run scripted workers in temporary Git checkouts with the real controller, sandbox and verifier. Run them with `node --test test/follow-up.test.mjs`.

| Risk | What the test checks |
|---|---|
| Forgetting an earlier request | Apply and commit three repairs. Catch a lost case, rerun it, and keep an identical example only once. Isolate other branches and detached checkouts. |
| Changing an expectation silently | Stop a conflicting draft. Show the replaced cases and require approval of the revised contract. |
| Blocking every request | Reject six fixes that break five working requests. Accept the correction that keeps all seven working examples. |
| Losing data when a buffer is reused | Check the received bytes and the number of bytes copied for two sizes. Reusing the input and copying twice fail different checks. |
| Repeating a diagnosis | Name a lost fix on retry. Stop when the same cases fail again despite different incorrect output. |
| Missing another caller | Prioritize the imported implementation and its callers in Node and Python examples with misleading filename matches. |

The [benchmark tests](../test/fc-entry.test.mjs) also check unchanged submissions against private examples even when public checks already pass. [Summary tests](../test/fc-v2.test.mjs) keep missing grades out of the hidden pass rate.

These exercises test the controller with known edits. They do not measure how often a live model produces the right edit, or how much developer time it saves.

## Historical 0.3.0 local validation

On 1 November 2026, the T7 Mac completed **90 core/package tests and 77 benchmark
regression tests**, with zero failures or skips in that configured local run.
Core checks used the real Docker verifier. Syntax checks passed for 35 JavaScript
modules. All three plugin skills passed their frontmatter validator.

The installed package was exercised from isolated and normal Codex profiles.
Native skill discovery confirmed `cstack:cstack`, `cstack:graph-map` and
`cstack:stack-analysis`; installed file hashes matched the build. Read-only analysis
exercises required no model workers, Docker or authentication. They preserved the
sample project and excluded its secret/error-message markers from exported reports.

See [installed-plugin validation](CODEX_PLUGIN.md#version-030-analysis-validation)
and [analysis capabilities](PROJECT_ANALYSIS.md). The earlier benchmark studies
used frozen controller versions before the 0.3 analysis additions; they do not
measure the repair performance of 0.3. Raw evidence remains local, with a
[sanitized benchmark summary](benchmarks/2026-11-01-results.json) committed for review.

## Historical v0.2 validation record

The record below describes the 31 October environment and the release decision at
that time. Later Docker, live-model and Mac tests are documented separately; its
"not validated" list is not a statement about the current release.

Date: 31 October 2026. Audited base: `3bb752216c705f240f4b330890ca828bcbb3a8e2`.

## Executed locally

Environment: Linux x86_64; Node 22.16.0; Git 2.47.3. Verification used real Linux user/mount/PID/network namespaces and real temporary Git repositories. No production repository or service was exercised.

- Original v0.1 suite: 16/16 passed before changes, reproducing the review's starting point.
- v0.2 full suite: **60/60 passed; zero failed, skipped or cancelled**. This includes 16 migrated controller behaviors, 13 audit regressions, 25 reliability/security cases and 6 CLI/input/transport cases.
- `npm run check`: syntax checks passed for 20 runtime/test/script modules.
- CLI lifecycle: real CLI, persistence, worktrees, isolated candidate execution, report and export; **synthetic Codex executable**, not a model call.
- Isolation: real host-file/environment canaries, outside-write rejection, read-only candidate and network-denial checks. Canary values were synthetic.
- Recovery: real controller termination plus restart, transactional-write fault injection, stale revision and concurrent-resume tests.
- Offline dependency input: a real imported module supplied through a pinned input bundle, and ignored-input mutation detection.
- `doctor --runner linux`: isolation available; Codex unavailable. No API fallback was attempted.

The tests are deterministic regression fixtures. Passing them does not establish production readiness, hidden-case correctness, real-model effectiveness or cost superiority.

## Not validated locally

- A real authenticated Codex session. Run the explicitly authorized `npm run test:live` only after `doctor` confirms supported CLI/authentication. This consumes the operator's Codex allowance.
- A real Docker engine. Its command policy and cleanup were tested with a fake transport; `.github/workflows/ci.yml` runs the actual suite with Docker when GitHub Actions executes. Do not infer a green remote run from this file.
- Native macOS, Windows, iOS/StoreKit, Firebase or a genuine Chattly/LodeCraft task.
- Measured subscription savings or improved completion against ordinary Codex. See EVALUATION.md.

## Changed contract and storage format

This version intentionally rejects weak v0.1 command-only contracts. Use schema 2 probes, named node-test expectations, and manual outcomes. The v1 database is not migrated into trusted proof; v2 uses `state-v2.db`. No earlier user work is overwritten. The historical ARCHITECTURE.md remains a proposal, not a statement that every roadmap component has shipped.

## Release decision

Keep these changes on a review branch until real Docker CI and an authenticated Codex smoke test have been inspected. No automatic merge, deployment or publication is authorized by a passing fixture suite. The source archive and separate validation evidence accompany the implementation handover.

## Upgrade 0.5 functional release gate — passed

The final clean-source run passed **168 core/package tests,
90 pinned benchmark regression tests, and 4 offline grader
tests**, with zero failures or skips. Syntax checks, the real adapter images,
scripted delivery/recovery matrix, isolated native plugin discovery, and the installed
working-copy repair flow passed. All **144 required acceptance
IDs** have executed passing evidence. The earlier 0.4 gate passed 154 core and 86
benchmark tests before the working-copy extension.

[Machine-readable 0.5 receipt](validation/upgrade-0.5.0.json) ·
[0.4 receipt](validation/upgrade-0.4.0.json) ·
[Implementation backlog with evidence](upgrade-backlog.json).
Receipts identify the tested source, archive and log hashes. Raw private logs and
source archives remain in the local upgrade evidence directory. Remote GitHub CI
is configured but has not been claimed green from this local run.

An earlier 0.5 run stopped one scripted journey before its worker invocation and
therefore failed its final journey count. The failed evidence is retained; the
final gate reran the entire suite. Local Docker readiness/cleanup timeouts encountered
during development were blockers, never converted to passing verification.

The implementation uses scripted workers for product correctness, not a fresh AI
performance claim. On the T7 Mac, the exact twelve synthetic journeys completed
with six applied fixes, two independently graded fixes awaiting human review, two
verified candidates blocked by destination collisions, and two missing-environment
setups that invoked no worker. No human approval was synthesized.

Pinned pytest 8.3.5 and Vitest 4.0.18 ran inside real Docker isolation, including
skip/missing/duplicate/error cases, writable scratch and read-only input. A relocated
plugin completed setup, plan, scripted repair, review and apply; native Codex discovery
used an isolated unauthenticated profile. Required Harbor integration verifies its
frozen VCS commit and rejects unintended skips.

A deterministic graph workload (seed 104729, one cold invocation then ten warm,
Node 24.7.0/macOS arm64) selected the target source and relevant test in every run:

| Generated modules + one test | Cold ms | Warm median ms | Warm nearest-rank p95 ms |
| --- | ---: | ---: | ---: |
| 100 | 49.69 | 31.15 | 34.17 |
| 1,000 | 190.75 | 189.62 | 194.23 |
| 2,000 | 452.99 | 440.03 | 449.52 |

These are local analysis timings, not a before/after model experiment. The largest
workload exceeds the default 2,000-source scan limit by its extra test; coverage is
reported partial and uses the bounded fallback. Warm runs reuse OS/file and process caches, with no persistent graph
cache. Raw local measurements include each invocation, coverage and peak process RSS.

**Matched model-performance study: NOT_RUN. Human usability study: NOT_RUN.**
`python -m bench.journey prepare|validate|run|report` freezes cases, identities, Latin
rotation and budgets. The run command requires separate explicit budget/approval
provenance, stops on unknown usage, and never treats pending review as delivery.
The full study requires eligible real defects and a successful smoke-accounting gate.
The twelve scripted fixtures alone cannot establish real-project generality or a
speed/token advantage over pstack.
