# Repairing a bug with cStack 0.7

Start in a clean Git checkout. A probe runs a command with a specific input and compares the result with an expected value.

```sh
cstack fix "Respect a request to skip search while keeping direct search requests working" --repo .
```

Review the proposed `cases`. An automatic draft needs a measured failure and a distinct working example in the new checks. For example, “Please search the archive” and “Please don't search the archive” both mention search. A fix that refuses every request breaks the first case.

Use the fix ID from that review, then the run ID and snapshot from the result.

```sh
cstack fix --approve FIX_ID
cstack report RUN_ID
cstack apply RUN_ID --repo . --snapshot SHA256 --check
cstack apply RUN_ID --repo . --snapshot SHA256
```

Review the diff and commit the applied change in Git before the next repair. cStack leaves committing and pushing to you.

## What carries over

On the same named branch, in the same checkout and local cStack state directory, an automatic draft includes the required probes from the most recent verified and applied `fix` made with 0.7. Each new run executes them again. That includes examples inherited from earlier repairs. The project test suite still comes from project setup. Manual approvals, previous grades, abandoned attempts and `verify` runs do not carry over.

- `check_history.from` identifies the previous run. `retained` and `superseded` use its case names. If two checks share a name, the inherited group gets a suffix in the new contract.
- The same command, input and expectation count once when repeated in a new draft. An automatic draft that changes the expected answer for the same command and input stops with `CHECK_CONFLICT`. Different commands can express the same rule, so check for overlap when reviewing the draft.
- If a requirement changes, use `cstack fix "GOAL" --checks FILE` with the **complete** desired contract. Keep each example that still applies. Review which earlier examples this replaces and why. If any are superseded, `fix --approve FIX_ID` is required even with `--yes`.
- For unrelated work, use a separate branch or supply the complete contract. A detached checkout has no automatic history. If the earlier base is no longer an ancestor, supply current checks explicitly. The usual limits of 100 criteria and 100 cases per probe apply.

For [`verify`](VERIFY.md) or an explicit `plan`, keep the earlier examples in your own checks file. This is also how to share them between machines and use them in CI. Recreate pending plans after upgrading because the verifier identity changes.

## Reading the result

`case_counts` compares required probe cases with the original code. The report names each case and shows progress by attempt. A case can pass once, then break again during a later edit. Retry feedback flags that loss separately. A missing, malformed or interrupted observation stays unmeasured. The overall outcome still depends on every required check and any pending review.

The default repair context gives priority to files referenced by failing Node and Python probes and follows nearby imports within its existing size limits. Dynamic calls and unrelated entry points can be missed. Confirm which callers use the rule. Share a decision only when its meaning matches across those callers.

Before simplifying a guard or a copy, check what it protects. For instance, overwrite a caller's buffer after handoff and inspect the received bytes. Measure bytes copied separately. A copy may be necessary for ownership even when a second copy adds no protection.
