# Job contracts

Write the contract in a private directory outside the target Git repository. The
controller freezes it before starting. Supply expected behavior from the user's
requirements or a trusted public specification, not from the worker's proposed fix.

For an automatic repair draft, use a required case that exposes the failure
and another required input that works on the base and must keep working.
Pick the boundary the fix could cross. A request to search private history
and a refusal can mention the same search words. Check the decision in both
cases, including an indirect refusal. Reusing a command and input under a
different case ID gives no extra evidence. Explicit user checks remain under
the supplied contract.

Automatic drafts rerun the required probes from the latest verified and
applied fix on this branch in this checkout. An explicit checks file replaces
that set. Review `check_history.superseded` before approving the replacement.
For plans and verification, carry accepted cases forward yourself. Include the interaction
most likely to break. When a rule is applied twice, test both paths. When
a requirement is superseded, record exactly which case changed and why
before freezing the next contract.

A complete example for a repository exposing `add` from `calc.mjs` is:

```json
{
  "schema_version": 2,
  "type": "FIX",
  "goal": "Repair calculator addition for positive and mixed-sign inputs",
  "model": "gpt-6.1-sol",
  "reasoning": "medium",
  "attempt_limit": 2,
  "runner": { "backend": "host", "dependencies": ["node_modules"] },
  "budget": { "max_attempts": 2, "max_active_ms": 180000, "worker_timeout_ms": 120000, "max_observed_tokens": 500000 },
  "criteria": [{
    "id": "ADD",
    "kind": "probe",
    "text": "Addition returns the expected result for each input pair",
    "argv": ["node", "--input-type=module", "-e", "import {readFileSync} from 'node:fs';import {add} from './calc.mjs';console.log(JSON.stringify(add(...JSON.parse(readFileSync(0,'utf8')))))"],
    "cases": [
      { "stdin": "[9,4]", "expect_json": 13 },
      { "stdin": "[-2,3]", "expect_json": 1 },
      { "id": "preserve-zero", "stdin": "[8,0]", "expect_json": 8 }
    ]
  }]
}
```

Adapt the goal, command, cases and dependency folders to the actual project.
Probe commands execute against the sealed candidate in an offline OS sandbox with
the project's installed dependencies linked read-only. Their JSON output is
compared by the controller. Dependencies must already be installed by the user in
git-ignored folders named in `runner.dependencies`, or supplied through reviewed
`workspace_inputs`; never install dependencies or enable network access during checks.

Use `node-test` with exact `expected_tests` for Node's structured test stream, and
add a behavioral probe for independent outcome evidence. A `manual` criterion is
appropriate when human acceptance is genuinely necessary. Do not replace a
testable requirement with a manual-only check merely to obtain a pass.

Existing test/configuration edits stay protected, except additive Python test
edits under the default `test_change_policy: "additive"`: existing tests unchanged,
only tests added, and every required check also passes with the original test files.
Set `"review"` to review every test edit. Extra tests, including fail-to-pass
results, are supporting evidence and do not replace the frozen checks. Reviewed `approved_test_fixtures`
need an exact relative path, SHA-256 digest and review reason; only existing regular
test files with those unchanged contents qualify. Production credentials must
never be approved. Keep genuine secrets out of the candidate and the dependency folders.

`CSTACK_HOME` optionally selects controller state outside the source repository.
Without it, state is under `~/.local/state/cstack`. Use the same home for status,
resume, evidence and export. A failed check does not reset budgets or authorize
changing expected results. A clean already-passing baseline is reported as
`ALREADY_SATISFIED`, not as a newly demonstrated fix.

For guided plans, write an acceptance file containing `criteria` and optional
`model`, `reasoning`, `attempt_limit`, `budget`, `type`, `policy`,
`implementation_paths`, `tasks`, `context` (policy `none` disables injected excerpts), `approved_test_fixtures` and `test_change_policy`.
The plan supplies the goal, schema version, runner, dependency folders and project identities.
Do not copy a complete legacy contract's runner/workspace fields into acceptance.
Concrete public probes stay independent of edits; discovered project tests are
additional supporting checks. Private grader expectations never belong in worker
context. See the bundled runtime CONTRACT.md for schema details.
