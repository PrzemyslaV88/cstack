import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { replaceTree } from './alternates.mjs';
import { testPath } from './file-policy.mjs';
import { tokens } from './imports.mjs';
import { implementationEdit, localEdits } from './local-repair.mjs';
import { createWorktree, fingerprint, git, sealCandidate } from './snapshot.mjs';
import { observedCases, verify } from './verification.mjs';

// Deliberately vary one decision at a time. A surviving change may be
// equivalent. These variants can never become repair candidates.
export function challengeEdits({path,before,after,hunks}) {
  const python=path.endsWith('.py');
  const edits=localEdits(before,after,hunks,python);
  const ts=tokens(after,python);
  for (const [i,t] of ts.entries()) {
    if (edits.length>=3) break;
    if (t.kind!=='regexp' && (t.kind!=='punct' || !['+','-','&','|'].includes(t.value))) continue;
    if (!hunks.some(h=>t.line>=h.line && t.line<h.line+h.added)) continue;
    // Remove one outer assertion. A missing boundary can turn an embedded
    // word into a command while every positive example continues to pass.
    if (t.kind==='regexp') {
      const end=t.raw.lastIndexOf('/');
      const pattern=t.raw.slice(1,end);
      const first=pattern.match(/^(?:\^|\\b)/)?.[0];
      const last=pattern.match(/(?<!\\)(?:\$|\\b)$/)?.[0];
      for (const [assertion,side] of [[first,'leading'],[last,'trailing']]) {
        if (!assertion || pattern.length<=assertion.length || edits.length>=3) continue;
        const pos=t.offset+(side==='leading'?1:end-assertion.length);
        const source=after.slice(0,pos)+after.slice(pos+assertion.length);
        if (source!==before) edits.push({kind:'pattern',operation:'remove '+side+' '+assertion,line:t.line,source});
      }
      continue;
    }
    const logical=t.value==='&' || t.value==='|';
    const op=logical ? t.value.repeat(2) : t.value;
    if (!after.startsWith(op,t.offset) || (logical && python)) continue;
    const left=ts[i-1], right=ts[i+op.length];
    if (!(left?.kind==='word' || [')',']'].includes(left?.raw)) ||
        !(right?.kind==='word' || ['(','!'].includes(right?.raw))) continue;
    const replacement={'+':'-', '-':'+', '&&':'||', '||':'&&'}[op];
    const swap=value=>after.slice(0,t.offset)+value+after.slice(t.offset+op.length);
    // The original defect has already been measured on the baseline.
    const alternate=!logical && swap(replacement)===before ? '*' : replacement;
    const source=swap(alternate);
    if (source!==before) edits.push({kind:logical?'logical':'arithmetic',operation:op+' → '+alternate,line:t.line,source});
  }
  return edits;
}

// Describe the distinction without guessing the expected answer from the patch.
export function missingExample(challenge) {
  const missing=[];
  for (const t of challenge?.trials || []) {
    if (t.status!=='SURVIVED') continue;
    const hint=t.kind==='pattern' ? (/leading/.test(t.operation) ? 'extra text before the match' : 'extra text after the match')
      : t.kind==='boundary' ? 'a value exactly at the limit'
      : t.kind==='logical' ? 'one condition true and the other false'
      : t.kind==='arithmetic' ? 'unequal nonzero operands with different results'
      : 'an input that needs the changed line';
    missing.push('line '+t.line+' ('+(t.operation || t.kind)+'), try '+hint);
  }
  if (!missing.length) return;
  return 'Which input and expected answer distinguish the surviving edits in '+challenge.path+'? '+missing.join('. ')+
    '. Add the examples to a copy of the complete checks and rerun fix with --checks. Only approve equivalence if all surviving edits preserve the requested behavior.';
}

export function challengeResult(probes,proofs) {
  const rejected=[];
  for (const c of probes) {
    const observations=observedCases(proofs[c.id]);
    for (const item of c.cases) {
      // A crash, timeout, or invalid output must never count as detection.
      if (!observations.has(item.id)) return {status:'UNMEASURED',rejected:[]};
      if (!observations.get(item.id)) rejected.push({criterion:c.id,case:item.id});
    }
  }
  return {status:rejected.length?'DETECTED':'SURVIVED',rejected};
}

export async function challengeProbes(run,{home,runner,signal,remaining}) {
  const probes=run.contract.criteria.filter(c=>c.required && c.kind==='probe');
  const record={candidate:run.snapshot.source_digest,contract:run.contract_hash,status:'NOT_RUN',trials:[]};
  const paths=run.changed_paths.filter(p=>!testPath(p));
  if (!probes.length || paths.length!==1 || signal?.aborted || remaining()<1500) return record;
  const deadline=Date.now()+Math.min(12000,remaining()-500);
  const change=await implementationEdit(run,paths[0]);
  if (!change) return record;
  const edits=challengeEdits(change);
  if (!edits.length) return record;
  record.path=change.path;
  record.status='INCOMPLETE';
  // A temporary home keeps trial snapshots and output separate from real
  // acceptance evidence even when their content has been seen before.
  const temp=await mkdtemp(join(home,'runs',run.id,'challenge-'));
  let worktree;
  try {
    worktree=await createWorktree(run.repo,run.base,run.id,temp);
    await replaceTree(worktree,run.snapshot.path);
    if (await fingerprint(worktree,run.contract)!==record.candidate) return record;
    const trial={...run,worktree,contract:{...run.contract,criteria:probes}};
    for (const {kind,operation,line,source} of edits) {
      if (signal?.aborted || Date.now()>=deadline) return record;
      await writeFile(join(worktree,change.path),source);
      const snapshot=await sealCandidate(trial,temp);
      const proofs=await verify(trial,snapshot,runner,{home:temp,signal,deadline});
      const result=challengeResult(probes,proofs);
      record.trials.push({kind,...(operation ? {operation} : {}),line,digest:snapshot.source_digest,...result});
      if (result.status==='UNMEASURED' || signal?.aborted) return record;
    }
    record.status='COMPLETE';
    return record;
  } catch {
    // A later trial error cannot erase a survivor already observed.
    return record;
  } finally {
    if (worktree) await git(run.repo,'worktree','remove','--force',worktree).catch(()=>{});
    await rm(temp,{recursive:true,force:true});
  }
}
