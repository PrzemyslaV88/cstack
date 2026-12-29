import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { beginRun, processRun, effectiveStatus, loadRun, writeReport } from '../src/core.mjs';
import { localEdits } from '../src/local-repair.mjs';
import { fixDraft, DRAFT_FILE } from '../src/fix.mjs';
import { applyRun } from '../src/delivery.mjs';
import { git } from '../src/snapshot.mjs';
import { fixture, contract, probe, edit } from './helpers/fixture.mjs';

const cap = {...probe, text:'Sum up to an inclusive limit', cases:[
  {id:'within',stdin:'[4,2]',expect_json:6},
  {id:'exact',stdin:'[9,1]',expect_json:10},
  {id:'over',stdin:'[9,2]',expect_json:null}
]};
const base='export const add=(a,b)=>a+b;\n';
const bad='export const add=(a,b)=>a+b>=10?null:a+b;\n';
const good=bad.replace('>=','>');
const receipt={code:0,usage:[{input_tokens:350,output_tokens:50}]};
async function start(t, options={}, source=base) {
  const f=await fixture(t,{'calc.mjs':source});
  const run=await beginRun({...f,contract:contract({schema_version:3,criteria:[cap],...options})});
  return {...f,run};
}
const read=root=>readFile(join(root,'calc.mjs'),'utf8');

test('A unique boundary fix avoids a second worker, preserves the failed proof and rechecks the selected snapshot',async t=>{
  const {repo,home,run}=await start(t,{alternates:{count:1}});
  let calls=0;
  await processRun(run,{home,worker:async x=>{
    assert.equal(++calls,1);
    await edit(bad)(x);return receipt;
  }});
  assert.equal(run.status,'VERIFIED',run.reason);
  assert.equal(calls,1);
  assert.equal(run.attempts[0].proof.AC1.status,'FAIL');
  assert.equal(run.local_repair.from,run.attempts[0].after);
  assert.equal(run.local_repair.selected,run.snapshot.source_digest);
  assert.equal(run.local_repair.trials[0].kind,'boundary');
  assert.equal(run.results.AC1.fingerprint,run.snapshot.source_digest);
  assert.deepEqual(run.results.AC1.details.map(d=>d.pass),[true,true,true]);
  assert.equal(run.accounting.total_tokens,400);
  assert.equal(run.attempts.length,1);
  assert.equal(await read(repo),base);
  assert.equal(await read(run.worktree),good);
  assert.equal(await read(join(home,'runs',run.id,'snapshots',run.attempts[0].after)),bad);
  assert.ok(!(await readdir(join(home,'worktrees'))).includes(run.id+'-local'));
  assert.match(await writeReport(run,home),/Local repair: SELECTED/);
  const stored=await loadRun(run.id,home);
  assert.equal(await effectiveStatus(stored),'VERIFIED');
  await writeFile(join(run.worktree,'calc.mjs'),bad);
  assert.equal(await effectiveStatus(stored),'STALE_EVIDENCE');
  assert.doesNotMatch(await writeReport(stored,home),/Local repair: VERIFIED/);
});

test('An applied follow-up keeps the earlier exact sum and charges only the draft and one worker',async t=>{
  const f=await fixture(t,{'package.json':'{"scripts":{"test":"node --test"}}',
    'tests/ok.test.mjs':"import test from 'node:test';test('existing',()=>{});"});
  async function fix(goal,cases,source){
    const result=await fixDraft({...f,goal,yes:true,draftWorker:async ({run})=>{
      await writeFile(join(run.worktree,DRAFT_FILE),JSON.stringify({criteria:[{...probe,cases}]}));
      return receipt;
    },fixWorker:async x=>{await edit(source)(x);return receipt;}});
    assert.equal(result.status,'VERIFIED',result.reason);
    const run=await loadRun(result.run_id,f.home);
    await applyRun(run.id,{...f,snapshot:run.snapshot.source_digest});
    await git(f.repo,'commit','-qam',goal);
    return result;
  }
  await fix('Add numbers correctly',[cap.cases[1],{id:'zero',stdin:'[6,0]',expect_json:6}],base);
  const result=await fix('Return null for sums above ten',[cap.cases[0],cap.cases[2]],bad);
  assert.equal(result.check_history.retained.length,2);
  assert.equal(result.local_repair.status,'SELECTED');
  assert.equal(result.attempts,1);
  assert.equal(result.draft_tokens,400);
  assert.equal(result.total_tokens,800);
  assert.equal(result.case_counts.PRESERVED,3);
  assert.equal(await read(f.repo),good);
});

test('Cancellation before the second check preserves the failed worker file and proof',async t=>{
  const {run,home}=await start(t);
  const abort=new AbortController();
  await processRun(run,{home,worker:edit(bad),signal:abort.signal,onEvent:event=>{
    if(event.kind==='local_repair_recheck')abort.abort();
  }});
  assert.equal(run.status,'BLOCKED');
  assert.equal(run.local_repair.status,'INCOMPLETE');
  assert.equal(run.attempts.length,1);
  assert.equal(run.snapshot.source_digest,run.attempts[0].after);
  assert.equal(run.results.AC1.status,'FAIL');
  assert.equal(await read(run.worktree),bad);
});

test('Verifier failure during a local trial stops before another paid worker',async t=>{
  const watch={...probe,id:'WATCH',argv:[...probe.argv.slice(0,-1),
    probe.argv.at(-1)+'if(add(9,2)===null)process.exit(127);']};
  const {run,home}=await start(t,{criteria:[cap,watch]});
  await processRun(run,{home,worker:edit(bad)});
  assert.equal(run.status,'BLOCKED',run.reason);
  assert.match(run.reason,/Local verifier ERROR for WATCH/);
  assert.equal(run.local_repair.status,'INCOMPLETE');
  assert.equal(run.attempts.length,1);
  assert.equal(await read(run.worktree),bad);
});

test('Restore only an isolated regression while keeping the new behavior and manual gate',async t=>{
  const prefix='const sum=(a,b)=>a+b;\n// separate change\n';
  const old=prefix+'export const add=(a,b)=>sum(a,b);\n';
  const {run,home}=await start(t,{criteria:[cap,{id:'UX',kind:'manual',text:'Check the display'}]},old);
  const fixed=prefix+'export const add=(a,b)=>sum(a,b)>10?null:sum(a,b);\n';
  await processRun(run,{home,worker:edit(fixed.replace('=>a+b','=>a===4?0:a+b'))});
  assert.equal(run.status,'NEEDS_MANUAL_VERIFICATION',run.reason);
  assert.equal(run.attempts.length,1);
  assert.equal(run.local_repair.trials.filter(x=>x.pass).length,1);
  assert.equal(await read(run.worktree),fixed);
  assert.equal(run.results.UX.status,'NEEDS_MANUAL_REVIEW');
});

test('Two passing edits are ambiguous. The next AI sees its exact previous file and failure',async t=>{
  const {run,home}=await start(t);
  const ambiguous=bad.replace('a+b>=10','a+b>=10 && a+b>=10');
  await processRun(run,{home,worker:async x=>{
    if(x.run.attempts.length===1)return edit(ambiguous)(x);
    assert.equal(await read(x.run.worktree),ambiguous);
    assert.match(x.prompt,/REGRESSION AC1\/exact/);
    return edit(good)(x);
  }});
  assert.equal(run.status,'VERIFIED',run.reason);
  assert.equal(run.local_repair.status,'AMBIGUOUS');
  assert.equal(run.attempts.length,2);
});

test('Changing the boundary alone cannot fix another fault. A retry keeps earlier checks and the token ceiling',async t=>{
  const {run,home}=await start(t,{budget:{max_observed_tokens:400}});
  const wrong=bad.replace('a+b>=10','a+b>=10 || a===9');
  await processRun(run,{home,worker:async x=>{await edit(wrong)(x);return receipt;}});
  assert.equal(run.status,'BUDGET_EXHAUSTED',run.reason);
  assert.equal(run.local_repair.status,'NO_MATCH');
  assert.equal(await read(run.worktree),wrong);
  assert.equal(run.attempts.length,1);
});

test('No local trial on unknown usage, cancellation, no-op or an explicit single attempt',async t=>{
  for(const mode of ['unknown','cancel','noop','single']){
    const {home,run}=await start(t,mode==='single'?{attempt_limit:1}:{});
    const abort=new AbortController();
    await processRun(run,{home,signal:abort.signal,worker:async x=>{
      if(mode!=='noop')await edit(bad)(x);
      return mode==='unknown'?{code:0,usage:[]}:receipt;
    },afterAttempt:()=>{if(mode==='cancel')abort.abort();}});
    assert.equal(run.local_repair,undefined);
    assert.equal(run.attempts.length,1);
    assert.equal(run.status,['unknown','cancel'].includes(mode)?'BLOCKED':'STALLED',run.reason);
  }
});

test('Only new comparisons in changed code are eligible, with a hard search bound',()=>{
  const hunks=[{line:1,added:1,old:1,removed:1}];
  for(const text of ['x=>x+1','"a<2"','// x<2','/a<2/','x<<1','a>b&&b>c&&c>d&&d>e']){
    assert.deepEqual(localEdits('',text,hunks),[]);
  }
  assert.deepEqual(localEdits('x>8','x>8 && true',hunks),[]);
  assert.deepEqual(localEdits('x<9','x<=9',hunks),[]);
  assert.equal(localEdits('return True','return n < 2 # x>5',hunks,true)[0].source,'return n <= 2 # x>5');
});

test('Restoring a line keeps a new parameter used by another edit',()=>{
  const old='export function price(n) {\n  const fee=1;\n  if(n<0)return null;\n\n  return n+fee;\n}';
  const changed=old.replace('(n)','(n,free=false)').replace('n<0','n<=0').replace('n+fee','free?n:n+fee');
  const edits=localEdits(old,changed,[1,3,5].map(line=>({line,old:line,added:1,removed:1})));
  assert.deepEqual(edits.map(e=>e.line),[3,5]);
  assert.ok(edits.every(e=>e.source.includes('(n,free=false)')));
  assert.equal(edits[0].source,changed.replace('n<=0','n<0'));
});
