import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture, contract, probe, correct, edit, scriptedUsage} from './helpers/fixture.mjs';
import {beginRun, processRun, effectiveStatus, reviewDetails, writeReport, loadRun, normalizeContract} from '../src/core.mjs';
import {challengeEdits, challengeProbes, challengeResult} from '../src/challenges.mjs';
import {evidenceSummary} from '../src/requirements.mjs';
import {buildReview, exportReview} from '../src/review.mjs';
import {renderResult} from '../src/cli-output.mjs';
import {verifyChange,verifyCheck} from '../src/verify.mjs';
import {fixDraft} from '../src/fix.mjs';
import {git} from '../src/snapshot.mjs';

const measured=(c,pass=true)=>({status:pass?'PASS':'FAIL',details:c.cases.map(x=>({id:x.id,exit_code:0,pass}))});
const detected={status:'COMPLETE',trials:[{status:'DETECTED',rejected:[{criterion:'AC1',case:'positive'}]}]};
function assess(c,extra={}) {
  return evidenceSummary(normalizeContract(contract({criteria:[c]})),undefined,{AC1:measured(c)}, {...detected,...extra}).confidence;
}
const script=async(t,source)=>{
  const f=await fixture(t);
  const run=await beginRun({...f,contract:contract({schema_version:3})});
  await processRun(run,{home:f.home,worker:source?edit(source):correct});
  return {...f,run};
};

test('Alterations affect only edited code and stay bounded. String and comment examples are unchanged',()=>{
  const variants=(after,path='rule.mjs',line=1)=>challengeEdits({path,after,before:'',hunks:[{line,added:1,old:1,removed:1}]});
  assert.deepEqual(variants("const example='x+y'; // x<5 && z>1"),[]);
  assert.deepEqual(variants('result=a+b # a < b','rule.py').map(e=>e.source),['result=a-b # a < b']);
  assert.deepEqual(variants('const old=a+b;\nreturn a && b;','rule.js',2).map(e=>e.source),['const old=a+b;\nreturn a || b;']);
  assert.equal(variants('return a+b+c+d+e+f;').length,3);
  assert.deepEqual(variants("return /^print\\b/i.test(x)").map(e=>e.source),
    ["return /print\\b/i.test(x)","return /^print/i.test(x)"]);
});

test('Invalid, partial and unobserved challenge runs never earn credit for a detection',()=>{
  const proofs={AC1:measured(probe,false)};
  assert.equal(challengeResult([probe],proofs).status,'DETECTED');
  assert.equal(challengeResult([probe],{AC1:measured(probe)}).status,'SURVIVED');
  for (const bad of [{status:'ERROR'},{status:'STALE'},{status:'NOT_RUN'},{status:'FAIL',details:[proofs.AC1.details[0]]},
    ...[{exit_code:1},{malformed:true}].map(extra=>({status:'FAIL',details:[proofs.AC1.details[0],{...proofs.AC1.details[1],...extra}]}))]) {
    assert.deepEqual(challengeResult([probe],{AC1:bad}),{status:'UNMEASURED',rejected:[]});
  }
});

test('Weak controls, cosmetic differences and equivalent JSON answers do not earn strong evidence',()=>{
  const [a,b]=probe.cases;
  assert.equal(assess(probe).level,'STRONG');
  for (const cases of [[a], [a,{...b,stdin:'[ 4, 2 ]'}], [{...a,stdin:'  Ask Now'}, {...b,stdin:'ask  now '}],
    [a,{...b,expect_json:a.expect_json}], [{...a,expect_json:{x:1,y:2}},{...b,expect_json:{y:2,x:1}}]]) {
    assert.equal(assess({...probe,cases}).level,'LIMITED');
  }
  assert.equal(assess(probe,{status:'INCOMPLETE'}).level,'LIMITED');
  assert.equal(assess(probe,{trials:[...detected.trials,{status:'SURVIVED',rejected:[]}]}).level,'LIMITED');
  const empty=evidenceSummary({goal:'Some fix',criteria:[]},undefined,{});
  assert.equal(empty.confidence.level,'UNRESOLVED');
  assert.deepEqual(empty,JSON.parse(JSON.stringify(empty))); // Exportable even without a challenge.
});

test('Only a measured mismatch in the linked case can support the corresponding requirement',()=>{
  const [a,b]=probe.cases;
  const c={...probe,cases:[{...a,id:'R1-a'},{...b,id:'R1-b'},{...a,id:'R2-a'},{...b,id:'R2-b'}]};
  const spec=normalizeContract(contract({goal:'- Handle positives\n- Handle negatives',criteria:[c]}));
  const challenge={status:'COMPLETE',trials:[{status:'DETECTED',rejected:[{criterion:'AC1',case:'R1-b'}]}]};
  const result=evidenceSummary(spec,['AC1'],{AC1:measured(c)},challenge);
  assert.deepEqual(result.confidence.requirements.map(r=>r.level),['STRONG','LIMITED']);
  assert.equal(result.confidence.level,'LIMITED');
  const failure=measured(c,false);
  failure.details.pop();
  const partial=evidenceSummary(spec,['AC1'],{AC1:failure},challenge);
  assert.equal(partial.confidence.level,'UNRESOLVED');
  assert.match(partial.confidence.requirements[1].reasons.join(' '),/unmeasured/);
});

test('Contrasting results on another command cannot inflate the strength of a single detection',()=>{
  const first={...probe,cases:probe.cases.map(c=>({...c,id:'R1-'+c.id}))};
  const second={...first,id:'AC2',argv:['node','alternate.mjs'],cases:first.cases.slice(0,1)};
  const spec=normalizeContract(contract({goal:'- Repair addition',criteria:[first,second]}));
  const challenge={status:'COMPLETE',trials:[{status:'DETECTED',rejected:[{criterion:'AC2',case:'R1-positive'}]}]};
  const result=evidenceSummary(spec,['AC1','AC2'],{AC1:measured(first),AC2:measured(second)},challenge);
  assert.equal(result.confidence.level,'LIMITED');
  assert.match(result.confidence.requirements[0].reasons.join(' '),/separate command/);
});

test('A correct fix rejects a plausible arithmetic fault without changing proofs, worktree, usage or attempts',async t=>{
  const {home,repo,run}=await script(t);
  assert.equal(run.status,'VERIFIED',run.reason);
  assert.equal(run.review.confidence.level,'STRONG');
  assert.equal(run.challenge.trials[0].status,'DETECTED');
  assert.equal(run.challenge.trials[0].operation,'+ → *');
  assert.equal(run.results.AC1.status,'PASS');
  assert.equal(run.results.AC1.fingerprint,run.snapshot.source_digest);
  assert.deepEqual(run.attempts[0].proof,run.results);
  assert.equal(run.attempts.length,1);
  assert.equal(run.accounting.total_tokens,0);
  assert.equal(await readFile(join(run.worktree,'calc.mjs'),'utf8'),'export const add=(a,b)=>a+b;\n');
  assert.equal(await readFile(join(repo,'calc.mjs'),'utf8'),'export const add=(a,b)=>a-b;\n');
  assert.equal((await readdir(join(home,'runs',run.id))).some(p=>p.startsWith('challenge-')),false);
  assert.doesNotMatch(await git(repo,'worktree','list'),/challenge-/);
  assert.equal((await loadRun(run.id,home)).review.confidence.level,'STRONG');
  const old=run.challenge;
  for(const field of ['candidate','contract']){
    run.challenge={...old,[field]:'different'};
    assert.equal(reviewDetails(run).confidence.level,'LIMITED');
  }
  run.challenge=old;
  await writeFile(join(run.worktree,'calc.mjs'),'export const add=(a,b)=>a-b;\n');
  assert.equal(await effectiveStatus(run),'STALE_EVIDENCE');
  assert.equal((await buildReview(run)).confidence.level,'UNRESOLVED');
  assert.doesNotMatch(await writeReport(run,home),/STRONG|DETECTED/);
  await processRun(run,{home,worker:async()=>({code:0,...scriptedUsage})});
  assert.notEqual(run.status,'VERIFIED');
  assert.equal(run.review.confidence.challenge,undefined);
});

test('An example-specific fix can pass while a change to its unchecked fallback survives',async t=>{
  const {run,root,home}=await script(t,'export const add=(a,b)=>a===4||a===-5?a+b:a-b;\n');
  assert.equal(run.status,'VERIFIED',run.reason);
  assert.equal(run.review.confidence.level,'LIMITED');
  assert.deepEqual(run.challenge.trials.map(x=>x.status),['DETECTED','DETECTED','SURVIVED']);
  const out=join(root,'review');
  await exportReview(await buildReview(run),out);
  for(const file of ['review.html','review.md','review.json']){
    const content=await readFile(join(out,file),'utf8');
    assert.match(content,/SURVIVED/);
    assert.match(content,/LIMITED/);
  }
  assert.match(await writeReport(run,home),/Review the surviving edit/);
});

test('A missing boundary escapes ordinary checks. An embedded word exposes it in verify without a model',async t=>{
  const f=await fixture(t,{'word.mjs':"export const matches=()=>false;\n"});
  const checks=join(f.root,'checks.json');
  const c={...probe,argv:['node','--input-type=module','-e',"import{matches}from './word.mjs';import{readFileSync}from 'node:fs';console.log(matches(readFileSync(0,'utf8')))"],
    cases:[{id:'match',stdin:'pay',expect_json:true},{id:'other',stdin:'refund',expect_json:false}]};
  await writeFile(join(f.repo,'word.mjs'),"export const matches=x=>/^pay$/.test(x);\n");
  for (const strong of [false,true]){
    if(strong)c.cases.push({id:'prefix',stdin:'repay',expect_json:false},{id:'suffix',stdin:'payment',expect_json:false});
    await writeFile(checks,JSON.stringify({criteria:[c]}));
    const r=await verifyChange({...f,checks});
    assert.equal(r.status,'VERIFIED',r.reason);
    assert.equal(r.model_invoked,false);
    assert.equal(r.confidence.level,strong?'STRONG':'LIMITED');
    assert.deepEqual(r.confidence.challenge.trials.map(t=>t.status),Array(2).fill(strong?'DETECTED':'SURVIVED'));
    if(strong) {
      assert.equal((await verifyCheck(r.id,f)).confidence.level,'STRONG');
      await writeFile(join(f.repo,'notes.md'),'changed');
      const stale=await verifyCheck(r.id,f);
      assert.equal(stale.confidence.level,'UNRESOLVED');
      assert.equal(stale.confidence.challenge,undefined);
    }
  }
});

test('Before approval, the user can see a single-case requirement in the plan and CLI',async t=>{
  const f=await fixture(t,{'package.json':'{"type":"module"}','tests/example.test.mjs':"import test from 'node:test';test('existing',()=>{});"});
  const c={...probe,cases:[{...probe.cases[0],id:'R1-correct'},{id:'R2-zero',stdin:'[8,0]',expect_json:8}]};
  const r=await fixDraft({...f,goal:'- Add positives\n- Preserve zero',draftWorker:async()=>({code:0,...scriptedUsage,draft_json:JSON.stringify({criteria:[c]})})});
  assert.equal(r.stage,'approve',r.reason);
  assert.match(renderResult(r),/R2 LIMITED.*Only one example/);
  assert.match(await readFile(join(r.plan,'..','plan.md'),'utf8'),/Only one example/);
});

test('No challenge runs when the remaining budget is short or a run is cancelled',async t=>{
  const {run,home}=await script(t);
  for (const [remaining,signal] of [[()=>100,undefined],[()=>5000,AbortSignal.abort()]]) {
    const summary=await challengeProbes(run,{home,remaining,signal});
    assert.equal(summary.status,'NOT_RUN');
    assert.equal(summary.trials.length,0);
  }
});
