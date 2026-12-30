# Repairing a bug with cStack 0.14

Start in a clean Git checkout. A probe runs a command with a specific input and compares the result with an expected value.

```sh
cstack fix "Respect a request to skip search while keeping direct search requests working" --repo .
```

Codex reads the project and returns JSON directly from a read-only session. Claude Code keeps the temporary checks file. The controller validates both formats and runs each proposed check against the original code before asking for approval.

Review the proposed `cases`. The new checks must demonstrate a failure and a distinct working example. For permissions, compare “Search my archive” with “I would rather you didn't search my archive” and a question that needs no search. For identity, keep the action the same and change only the person or scope. A draft can miss a boundary, so review its expected answers.

Use descriptive case IDs such as `shared-folder-denied` and `shared-folder-allowed`. Keep sensitive details out of these names. When adding a regression test, start with a small public assertion that fails on the original code. Vary one input to challenge a fix that handles only the example. Check the working neighbour and keep speculative edge cases separate.

Use the fix ID from that review, then the run ID and snapshot from the result.

```sh
cstack fix --approve FIX_ID
cstack report RUN_ID
cstack apply RUN_ID --repo . --snapshot SHA256 --check
cstack apply RUN_ID --repo . --snapshot SHA256
```

Review the diff and commit the applied change in Git before the next repair. cStack leaves committing and pushing to you.

## Checking the whole request

Give each observable outcome its own line. Include a case that already works.

```sh
cstack fix 'Repair addition. Only edit calc.mjs.
- Add two positive numbers.
- Handle a negative first number.
- Keep adding zero unchanged.' --repo .
```

For automatic drafts, cStack numbers bullet points and numbered list items in order. Each item needs a required case with a matching prefix such as `R2-mixed-signs`. The controller checks the actual input and expected result against the original code. A missing link returns `MISSING_REQUIREMENT` before a repair worker starts, even with `--yes`. Optional checks and inherited checks cannot fill an empty slot. Planning baselines are for inspection. Resume the repair run after approval.

For a request with several clauses, check which action and subject each clause affects. Try reversing their order. For example, “Cancel the delivery and keep the reminder” must preserve the reminder. Include the opposite combination and an unrelated action. The drafting prompt asks for these interactions, but a checklist match alone cannot establish understanding.

Compare each line with its cases. For example, a test of `4 + 2` labelled `R2-mixed-signs` would be a bad check despite its label. A passing case only establishes its own result. Try another value and a nearby case where the answer should change. For plain prose, the `draft` rows show the worker's interpretation. cStack cannot count every implied requirement. Supplying `--checks` makes your own criteria authoritative and skips automatic mapping.

For a single file, use a standalone sentence such as `Only edit calc.mjs.` or `For implementation edit only src/Module.ts.` The English forms `only edit`, `edit only`, `modify` and `change` accept simple relative filenames with an extension. Check the displayed allowed files before approval. For multiple files, paths with spaces or other wording, set [`allowed_paths`](CONTRACT.md#file-limits-schema-3) in your checks. If a repair includes an extra file, inspect the candidate, restore the unexpected changes there and resume to rerun verification.

## What must keep working?

For each command that exposes a bug, an automatic draft needs a separate example that already works and at least two different expected answers. An example can sit in another required criterion that uses the same command. A green test suite, an unrelated command, an optional check or a group carried over from an earlier repair cannot substitute for a new control.

Read the `coverage.groups` rows in the plan. The `change` list names examples that failed on the original source. The `preserve` list names those that passed. cStack checks that split again before starting the repair. A different split stops the run so you can investigate an unstable example. The original inputs and expected answers stay frozen. Passing examples run again before acceptance.

If a draft stops with `MISSING_PRESERVATION`, include a working neighbour for each failing command. For `MISSING_CONTRAST`, add a case on the other side of the decision. For example, a shipping rule might accept a parcel, reject a cancelled parcel and still accept a parcel described as a replacement for a cancelled item. Check that each answer follows your requirement. If the behavior is intentionally constant, supply the full expected behavior with `--checks`.

A pair of answers shows that a command can distinguish outcomes. It cannot establish that every condition was understood. Read the individual checklist rows, especially where several items share a command.

## How strong are the checks?

Suppose a rule accepts exactly the word `pay`. Tests for `pay` and `refund` can both pass even if the code also accepts `repay`. On a disposable copy, cStack removes the start constraint from `/^pay$/` and reruns the examples. If both still pass, the report marks this change `SURVIVED`. Adding `repay` and `payment` as refusals tests both ends of the word.

Read two results together. `VERIFIED` means the frozen checks and delivery conditions passed. The separate `confidence` field describes how much evidence those probes provide for each checklist item or criterion.

| Rating | How to use it |
| --- | --- |
| `STRONG` | Distinct inputs with contrasting expected answers used the same command and its examples detected a variant. The challenge finished with no unresolved survivor. Check that the examples express the intended rule. |
| `LIMITED` | Look for a single example, similar inputs, identical expected answers, an untested change or a surviving variant. Add a distinguishing case where the requirement calls for one. |
| `UNRESOLVED` | An example failed, evidence is missing or stale, or there are no required probes. A failure on the original code during planning can be the expected reproduction of the bug. |

The overall rating takes the weakest row. A surviving variant limits the whole set because cStack cannot reliably assign a changed line to one requirement. For automatic follow-ups the rows cover the new request. Earlier checks still run. Supplied checks are grouped by required probe criterion. Plain text that differs only in case or spacing and JSON that differs only in formatting or key order count as similar for this rating. The verifier still tests the exact inputs.

After an eligible schema 3 `FIX` passes, cStack tries up to three changes on one edited JavaScript, TypeScript or Python implementation file. It can change a comparison, arithmetic or logical operator, remove an outer JavaScript regular expression boundary or restore one replaced line. Files under review, pre-existing edits and unsupported changes can leave the challenge unavailable. The probes run offline within the remaining active budget, with a 12-second limit for the trial checks. There is no extra model call. Trial code is discarded and never selected for delivery.

Only a measured wrong answer counts as `DETECTED`. A crash or malformed response is unmeasured. Ratings describe a small sample and carry no statistical probability. A limited rating alone does not stop delivery.

## When a deliberate edit survives

For automatically drafted checks, 0.14 can finish without asking for a decision in two situations.

- **All declared inputs agree.** For a [finite batch probe](CONTRACT.md), cStack compares the candidate with the edit on every declared input. `EQUIVALENT_ON_DOMAIN` means the outputs matched within these bounds. Both implementations could still give the same wrong answer. When they disagree, the report gives the first differing input for review.
- **One edit survives on an open input space.** The challenge must finish, and every requirement needs contrasting examples on a command that detected another edit. A single survivor then remains visible as a `LIMITED` warning. This accepts some risk of a missed distinction. Inspect the surviving edit when the boundary matters.

Other measured survivors still produce `NEEDS_MANUAL_VERIFICATION`, even with `--yes`. The patch and apply commands stay blocked. Missing measurements cannot clear an existing survivor. Required checks, scope restrictions and explicit manual criteria still apply.

For the word example above, copy the complete `acceptance.json` named in the result to a private file outside the repository. Keep all existing cases and add the two distinguishing inputs to the same boolean probe. Use the actual checklist prefix for your rule.

```json
[
  {"id":"R1-prefix","stdin":"repay","expect_json":false},
  {"id":"R1-suffix","stdin":"payment","expect_json":false}
]
```

Run `cstack fix "Accept the exact word pay" --checks /path/to/extended.json` with your original goal and review the new plan. This starts a separate repair with your supplied checks. The old plan and its evidence remain unchanged. For supplied checks and `verify`, surviving edits remain advisory. Inspect the new trials to confirm the added examples actually catch the change.

Sometimes the edit makes no difference. For example, an earlier equality check may already require the exact word. Only after a person has checked every survivor, record the reason using `cstack approve RUN_ID --criterion probe-equivalence --snapshot SHA256 --note "The earlier exact equality check already enforces both boundaries."` Use your actual findings. Run `cstack resume RUN_ID` to recheck the candidate. Approval applies only to that snapshot and contract. It cannot override a failed check.

## What carries over

On the same named branch, in the same checkout and local cStack state directory, an automatic draft includes the required probes from the most recent verified and applied `fix` made with 0.7 or later. The drafter sees how many cases will return and can focus on the change. Each new run executes them again, including examples inherited from earlier repairs. The project test suite still comes from project setup. Manual approvals, previous grades, abandoned attempts and `verify` runs do not carry over.

- `check_history.from` identifies the previous run. `retained` and `superseded` use its case names. If two checks share a name, the inherited group gets a suffix in the new contract.
- The same command, input and expectation count once when repeated in a new draft. An automatic draft that changes the expected answer for the same command and input stops with `CHECK_CONFLICT`. Different commands can express the same rule, so check for overlap when reviewing the draft.
- If a requirement changes, use `cstack fix "GOAL" --checks FILE` with the **complete** desired contract. Keep each example that still applies. Review which earlier examples this replaces and why. If any are superseded, `fix --approve FIX_ID` is required even with `--yes`.
- For unrelated work, use a separate branch or supply the complete contract. A detached checkout has no automatic history. If the earlier base is no longer an ancestor, supply current checks explicitly. The usual limits of 100 criteria and 100 cases per probe apply.

For [`verify`](VERIFY.md) or an explicit `plan`, keep the earlier examples in your own checks file. This is also how to share them between machines and use them in CI. Recreate pending plans if the verifier identity changes.

## Local fixes before a retry

In 0.10, cStack can try a small correction after the first worker breaks an example that passed on the original code. Another measured case in the same required probe must still pass. This applies to schema 3 `FIX` runs that allow a retry and have complete usage records. It never runs inside `verify`.

The worker must have changed just one existing JavaScript, TypeScript or Python source file of at most 64,000 bytes. Tests, configuration, protected files, declared inputs and pre-existing edits are excluded. cStack tries one of two kinds of change in a separate worktree.

- For one changed region, it can switch a new comparison between strict and inclusive, such as changing `total >= cap` to `total > cap`.
- For separate edits, it can restore a single replaced line from the original while keeping the other edits. It leaves `function` and `def` headers alone because new code can depend on their parameters.

If there are more than three options, cStack skips the search. Exactly one option must pass every required automated check, including retained checks. cStack repeats verification before replacing the worker's file. The same review and approval rules still apply. The check results only establish the behavior covered by those examples.

When no option passes or several pass, the next worker sees its original failed edit and feedback. A required verifier error stops the run. Local checks consume active time and no model tokens. They do not use a worker attempt. The optional `local_repair` result records the original digest, trials and selection. `SELECTED` describes that choice. Read the overall run status for current acceptance.

## Understanding token counts

cStack unwraps a JSON code block locally. If a successful drafting call returns malformed JSON of at most 32,000 characters with known usage, cStack can ask once for a syntax correction within the original deadline. It checks the sequence of keys and values and the internal container structure before accepting the correction. Invalid criteria or failed checks still follow the usual validation path.

The JSON result of `fix` reports `draft_turns` and the combined `draft_tokens` separately. Supplying `--checks` uses zero drafting tokens. After approval, `total_tokens` includes the draft and all recorded repair attempts. A missing count is unknown. The repair run's own budget and report cover its attempts, excluding the separate draft.

On a Codex resume, cStack subtracts the preceding counter for the same thread. Cached input is already included in input. Reasoning tokens are already included in output. Previous reports remain unchanged. If the counters cannot be reconciled, cStack stops admitting more workers. A shorter prompt can still lead to more tool calls and higher total usage.

## Reading the result

`case_counts` compares required probe cases with the original code. The report names each case and shows progress by attempt. A case can pass once, then break again during a later edit. Retry feedback flags that loss separately. A missing, malformed or interrupted observation stays unmeasured. The overall outcome still depends on every required check and any pending review.

For probe failures, the worker gets up to six failing examples with regressions first. On the first repair with automatic checks and on retries, cStack also names up to six measured passing cases, favouring IDs that share words with the failures. This hint adds no private inputs or passing outputs. The same thread can omit repeated instructions when the snapshot is unchanged. A fresh thread receives the objective and all task requirements. The report keeps the full verification record.

For an evidence-based retry of the same task, cStack compares the sealed snapshots from the last attempt. It prioritises excerpts near the edited lines in up to three selected implementation files, after explicit trace locations. If no usable diff is available it keeps the normal excerpts. Existing limits of 2,000 bytes per file and 16,000 bytes of context still apply. Earlier requirements remain mandatory, even if their names are absent from the prompt.

The default repair context gives priority to files referenced by failing Node and Python probes and follows nearby imports within its existing size limits. Dynamic calls and unrelated entry points can be missed. Confirm which callers use the rule. Share a decision only when its meaning matches across those callers.

Before simplifying a guard or a copy, check what it protects. For instance, overwrite a caller's buffer after handoff and inspect the received bytes. Measure bytes copied separately. A copy may be necessary for ownership even when a second copy adds no protection.
