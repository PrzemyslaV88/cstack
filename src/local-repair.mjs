import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { changedHunks } from './context.mjs';
import { tokens } from './imports.mjs';
import { configPath, credentialPath, testPath, outsideScope } from './file-policy.mjs';
import { createWorktree, fingerprint, git, sealCandidate } from './snapshot.mjs';
import { replaceTree } from './alternates.mjs';
import { observedCases, probeChanges, verify } from './verification.mjs';
import { CstackError, hash, matches, requireThat } from './util.mjs';

// Only vary a boundary that appeared in the edit. Ignore strings, comments,
// shifts and arrows. The verifier, never the lexer, decides correctness.
function comparisons(source, python) {
  const result = [], ts = tokens(source, python);
  for (const [i,t] of ts.entries()) {
    if (t.kind !== 'punct' || !['<','>'].includes(t.value)) continue;
    const left = ts[i-1], inclusive = source[t.offset+1] === '=';
    const right = ts[i+(inclusive ? 2 : 1)];
    if (!left || (left.kind !== 'word' && ![')',']','!'].includes(left.raw)) || right?.kind !== 'word') continue;
    const op = t.value + (inclusive ? '=' : '');
    result.push({ ...t, op, key: JSON.stringify([left.raw,op,right.raw]) });
  }
  return result;
}

export function localEdits(before, after, hunks, python = false) {
  const edits = [];
  if (hunks.length > 1) {
    // Restore one isolated replacement, leaving all other edits in place.
    const old = before.split('\n'), lines = after.split('\n');
    // Other edits may depend on new parameters. Keep named function headers.
    const header = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\b|def\b)/;
    for (const h of hunks) {
      if (h.removed !== 1 || h.added !== 1) continue;
      if (header.test(lines[h.line-1]) || header.test(old[h.old-1])) continue;
      const copy = lines.slice();
      copy[h.line-1] = old[h.old-1];
      edits.push({ kind:'restore-line', line:h.line, source:copy.join('\n') });
      if (edits.length > 3) return [];
    }
  } else if (hunks.length === 1) {
    const [h] = hunks, prior = new Set(comparisons(before,python).map(c=>c.key));
    for (const {key,line,offset,op,value} of comparisons(after,python)) {
      if (line < h.line || line >= h.line+h.added || prior.has(key)) continue;
      const replacement = value + (op.length === 1 ? '=' : '');
      const source = after.slice(0,offset) + replacement + after.slice(offset+op.length);
      if (source !== before) edits.push({kind:'boundary',operation:op+' → '+replacement,line,source});
      if (edits.length > 3) return [];
    }
  }
  return edits;
}

// Repairs and evidence challenges may only vary an existing implementation file.
export async function implementationEdit(run,path) {
  const c = run.contract;
  if (outsideScope(c,run.changed_paths).length) return;
  if (!/\.(?:[cm]?[jt]s|py)$/.test(path) || testPath(path) || configPath(path) || credentialPath(path) ||
      /(^|\/)(\.[^/]+|node_modules|vendor|dist|build|coverage)\//.test(path) ||
      run.oracle_paths.includes(path) || run.protected_paths?.includes(path) || run.origin?.preexisting_paths?.includes(path) ||
      c.workspace_inputs.some(x => path === x.destination || path.startsWith(x.destination+'/')) ||
      c.implementation_paths.length && !matches(path,c.implementation_paths)) return;
  const pair = [run.initial_snapshot,run.snapshot];
  const entries = pair.map(s => s.entries.find(e => e.path === path));
  if (entries.some(e => e?.type !== 'file' || e.bytes > 64000) || entries[0].mode !== entries[1].mode) return;
  const [before,after] = await Promise.all(pair.map(s => readFile(join(s.path,path),'utf8')));
  if (hash(before) !== entries[0].sha256 || hash(after) !== entries[1].sha256 || before.includes('\0') || after.includes('\0')) return;
  const hunks = await changedHunks({before:pair[0].path,after:pair[1].path},path);
  return {path,before,after,hunks};
}

// One bounded search after the first failed worker. Keep the worker's proof,
// usage and worktree untouched until exactly one edit passes the full contract.
export async function tryLocalRepair(run, { home, runner, signal, remaining, persist }) {
  const c = run.contract, attempt = run.attempts[0];
  if (run.verify || c.schema_version !== 3 || c.type !== 'FIX' || run.attempts.length !== 1 ||
      c.attempt_limit < 2 || c.budget.max_attempts < 2 || attempt.usage_status !== 'complete' ||
      attempt.before !== run.initial_snapshot.source_digest || run.changed_paths.length !== 1 ||
      signal?.aborted || remaining() < 1000) return;
  const changes = probeChanges(run);
  const working = new Set(changes.filter(x=>['PRESERVED','FIXED'].includes(x.change)).map(x=>x.criterion));
  if (!changes.some(x => x.change === 'REGRESSION' && working.has(x.criterion))) return;

  const change = await implementationEdit(run,run.changed_paths[0]);
  if (!change) return;
  const {path,before,after,hunks} = change;
  const edits = localEdits(before,after,hunks,path.endsWith('.py'));
  if (!edits.length) return;
  requireThat(await fingerprint(run.worktree,c) === attempt.after, 'Candidate changed before local repair','INTEGRITY');

  const record = run.local_repair = { from:attempt.after, path, trials:[], status:'SEARCHING' };
  persist('local_repair_started',{from:record.from});
  const worktree = await createWorktree(run.repo,run.base,run.id+'-local',home);
  try {
    await replaceTree(worktree,run.snapshot.path);
    const current = root => fingerprint(root,c);
    if (await current(worktree) !== record.from) { record.status='SKIPPED'; return; }
    const trial = {...run,worktree}, file = join(worktree,path), winners = [];
    const required = c.criteria.filter(x=>x.required && x.kind !== 'manual');
    function passed(proof) {
      for (const criterion of required) {
        const p = proof[criterion.id];
        if (['ERROR','STALE'].includes(p?.status)) {
          record.status='INCOMPLETE';
          throw new CstackError('Local verifier '+p.status+' for '+criterion.id, 'VERIFICATION');
        }
        if (criterion.kind === 'probe' && p?.status === 'FAIL' && ![...observedCases(p).values()].includes(false)) {
          record.status='INCOMPLETE';
          return false;
        }
      }
      return required.every(x=>proof[x.id]?.status === 'PASS');
    }
    for (const {kind,line,source} of edits) {
      if (signal?.aborted || remaining() < 1000) { record.status='INCOMPLETE'; return; }
      await writeFile(file,source);
      const snapshot = await sealCandidate(trial,home);
      const proof = await verify(trial,snapshot,runner,{home,signal,focused:true,deadline:Date.now()+remaining()});
      const pass = passed(proof);
      const item = {kind,line,digest:snapshot.source_digest,pass};
      record.trials.push(item);
      if (record.status === 'INCOMPLETE') return;
      if (pass) winners.push({item,source,snapshot});
    }
    requireThat(await current(run.worktree) === record.from, 'Candidate changed during local repair','INTEGRITY');
    if (winners.length !== 1) { record.status=winners.length?'AMBIGUOUS':'NO_MATCH'; return; }
    const [{item,source,snapshot}] = winners;
    await writeFile(file,source);
    // Recheck the sealed winner before touching the worker's file. Cancellation
    // or a flaky check must leave the original evidence and worktree together.
    persist('local_repair_recheck',{digest:item.digest});
    if (signal?.aborted || remaining() <= 0) { record.status='INCOMPLETE'; return; }
    const results = await verify(trial,snapshot,runner,{home,signal,deadline:Date.now()+remaining()});
    if (!passed(results)) { record.status='INCOMPLETE'; return; }
    requireThat(await current(worktree) === item.digest && await current(run.worktree) === record.from,
      'Candidate changed during local repair','INTEGRITY');
    if (signal?.aborted || remaining() <= 0) { record.status='INCOMPLETE'; return; }
    await rename(file,join(run.worktree,path));
    run.snapshot=snapshot;
    run.results=results;
    run.test_changes=null;
    record.status='SELECTED';
    record.selected=item.digest;
    return true;
  } finally {
    await git(run.repo,'worktree','remove','--force',worktree).catch(()=>{});
    await rm(worktree,{recursive:true,force:true});
    persist('local_repair_evaluated',{status:record.status,selected:record.selected});
  }
}
