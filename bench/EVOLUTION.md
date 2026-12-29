# Following a solution through changing requirements

Use `bench/evolution.mjs` only in the trusted offline controller. It has no worker, provider, billing or release interface. It does not change `compareDesigns`, the verifier or the default plugin. The original same-base comparison should continue to refuse unrelated patches.

## Contract

1. Freeze a plan with a task `id`, a `suite` SHA-256 covering the oracle and fixture, boolean `database` and `alternate` settings, two distinct approved source hashes under `starts`, and non-empty `base` and `changes` arrays of `{name,count}`. Use one group per additive request. Keep both sides on the same plan. When requirements supersede each other, define a new contract separately. Never silently retire a check.
2. Call `trace({plan,side,start,check,edit,parse})` once for each of the two approved starts. The operator provides a pinned Babel-compatible TypeScript parser. `check(text,round)` must run a fresh sandbox, check the full file inventory and return a trusted observation. Round zero covers all original tests. Later rounds also include all change groups through that round, in order.
3. The observation carries `id,suite,round,source,bundle,alternate,results,failures,pg`. Source and bundle identify the exact module and full input directory. Results in each group include `name`, an `observed` digest and a `passed` vector of booleans. Supply matching failure indices as `{name,j}` in test order. When the plan requires the database, its controller must also validate the SQL and return `pg.status` equal to `PASS`. Throw on a crash, stale or missing evidence, or unavailable checks. Stop on an unexpectedly broken handoff. An exception blocks comparison.
4. `edit({base,current,round,repair})` supplies the next candidate. The first attempt starts at the previous accepted result. A repair receives the failed candidate and the same round's accepted input. The cost of each edit is measured from the actual previous bytes. Already passing entries advance unchanged. After one unsuccessful repair the path ends unresolved. Keep incomplete pairs in the study register.
5. `comparePaths(plan,a,b)` checks both histories and returns separate rows. Use a comparison only when it reports `COMPLETE`. Missing evidence or an exception holds the pair. Reconstruct and recheck evidence before reuse. Digests detect changes relative to a trusted record. They do not attest its origin. Never let candidates supply their own results or work counts.

## Interpretation

Each row reports how many edits were needed, how many of those were repairs, and how many edited submissions failed an old or a new requirement. Both kinds of failure can occur together. A failed entry on the new requirement is expected and contributes no regression. An unresolved path cannot earn a lower-work win.

The lexical measure counts minimum token deletions and insertions, excluding comments and whitespace between tokens. A site is a contiguous run of edits in that alignment. These counts depend on tokenisation and alignment. The parser groups declarations and class methods by name and other changes under `<module>`. Repeated regions show revisits. Names can collide. Long edits with over four million alignment cells require separate review. These are local descriptions of work. No size, site, finding or time value determines a winner. Run the existing maintainability check independently against a fixed pre-solution base and replay any proposed simplification against the entire current contract.

Run `node --test test/evolution.test.mjs` for the offline controller tests. The private pilot fixture, scripted edits, combined probes and stored evidence are distributed separately.
