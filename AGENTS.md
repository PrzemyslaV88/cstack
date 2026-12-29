# cStack contributor rules

- Implementation requests require real implementation, not an audit or plan as a substitute.
- No second coding agent unless explicitly authorised.
- Never claim VERIFIED without controller-owned, current acceptance evidence.
- Never alter or weaken acceptance oracles to obtain a pass.
- When changing a rule, trace the paths that enforce it. Align identical decisions at one source when they have the same meaning. Keep separate policies separate.
- Exercise the new behaviour alongside a realistic case that must still work. For a permission boundary, pair a refusal with a similar allowed action. Keep checks from earlier requests unless the owner explicitly changes the requirement.
- Before deleting a copy, guard or intermediate step, challenge the guarantee it may protect, such as ownership after a caller reuses a buffer. Retain the simplest version that proves the guarantee.
- Justify added complexity with the requirement it protects or a measurement. A smaller diff alone cannot establish that a repair is better.
- On failure, identify the first wrong decision. Explain the assumption it disproves, reproduce it and rerun the neighbouring case after the fix. Treat missing evidence as unknown. Avoid extra process for a change that has no such risk.
- Prefer minimal dependencies and measurable correctness over sophisticated orchestration.
- Treat credentials, customer data and repository work as sensitive. Never add hidden network/billing fallbacks.
- Never push, merge, migrate, deploy or delete user work without permission.
- Maintain tests for false completion, no-op, tests-only patches, verifier failure, retry and resume.
