import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {fixture,scriptedUsage,probe} from './helpers/fixture.mjs';
import {draftCoverage} from '../src/requirements.mjs';
import {fixDraft,fixApprove,draftPrompt} from '../src/fix.mjs';
import {runJobPlan} from '../src/job-plan.mjs';
import {digestOf} from '../src/util.mjs';
import {approveRun,processRun,loadRun,writeReport} from '../src/core.mjs';
import {patchRun,applyRun} from '../src/delivery.mjs';
import {buildReview} from '../src/review.mjs';
import {renderResult} from '../src/cli-output.mjs';
import {challengeEdits,missingExample} from '../src/challenges.mjs';

const project=t=>fixture(t,{'package.json':'{"type":"module"}',
  'tests/ok.test.mjs':"import test from 'node:test';test('existing',()=>{});",
  'rule.mjs':"export const flag=s=>s==='old';\n"});
const goal='Only edit rule.mjs.\n- Allow the exact word pay.\n- Keep old and reject unrelated words.';
const driver=['node','--input-type=module','-e',"import{readFileSync}from 'node:fs';import{flag}from './rule.mjs';console.log(flag(readFileSync(0,'utf8')))"];
const yes={id:'R1-new',stdin:'pay',expect_json:true},old={id:'R2-existing',stdin:'old',expect_json:true};
const other={id:'R2-unrelated',stdin:'private-ordinary-word',expect_json:false};
const checks=(cases=[yes,old,other])=>({...probe,id:'RULE',text:'Allow the two exact words',argv:driver,cases});
const draft=(...criteria)=>async()=>({code:0,...scriptedUsage,draft_json:JSON.stringify({criteria})});
const worker=source=>async({run})=>{
  await writeFile(join(run.worktree,'rule.mjs'),'export const flag=s=>'+source+';\n');
  return {code:0,...scriptedUsage};
};
const exact=worker("['old'].includes(s)?true:/^pay$/.test(s)");
const unexpected=()=>assert.fail('Unexpected worker');

test('Regex boundaries after logical operators are challenged without confusing division or strings',()=>{
  const edits=after=>challengeEdits({path:'rule.mjs',before:'',after,hunks:[{line:1,added:1}]});
  for(const op of ['&&','||']){
    assert.deepEqual(edits('const ok=ready '+op+' /^pay$/.test(s)').map(x=>x.operation),['remove leading ^','remove trailing $']);
  }
  assert.deepEqual(edits("const x=total/count/scale, name='&& /^pay$/'"),[]);
});

test('Both draft interfaces ask for both sides and ordinary working variations in each mode',()=>{
  for(const direct of [true,false]){
    const prompt=draftPrompt(goal,{direct});
    assert.match(prompt,/near miss/);
    assert.match(prompt,/working inputs/);
    assert.match(prompt,/each supported mode/);
    assert.match(prompt,/multiword modifiers/);
  }
});

test('Only fresh, measured controls from the same command can cover a changed decision',()=>{
  const change={...checks([yes]),required:true};
  const keep={...checks([other]),id:'KEEP',required:true};
  const proof=(item,pass)=>({status:pass?'PASS':'FAIL',details:[{id:item.id,pass,exit_code:0}]});
  const results={RULE:proof(yes,false),KEEP:proof(other,true)};
  const assess=(control,ids=['RULE','KEEP'])=>draftCoverage([change,control],ids,results);
  assert.deepEqual(assess(keep),{groups:[{change:['RULE/R1-new'],preserve:['KEEP/R2-unrelated'],contrasting:true}],problem:null});
  assert.equal(assess({...keep,argv:['node','other.mjs']}).problem,'MISSING_PRESERVATION');
  assert.equal(assess(keep,['RULE']).problem,'MISSING_PRESERVATION');
  assert.equal(assess({...keep,required:false}).problem,'MISSING_PRESERVATION');
  assert.equal(assess({...keep,cases:[{id:other.id,stdin:'old',expect_stdout:'true\n'}]}).problem,'MISSING_CONTRAST');
  results.KEEP.details[0].exit_code=1;
  assert.equal(assess(keep).problem,'UNMEASURED_DRAFT');
});

test('A change in which examples passed on the baseline stops an approved plan before spending',async t=>{
  const f=await project(t);
  const r=await fixDraft({...f,goal,draftWorker:draft(checks())});
  const plan=JSON.parse(await readFile(r.plan,'utf8'));
  assert.equal(plan.coverage_digest,digestOf(r.coverage));
  // Simulate a prior observation where the same command passed a different case.
  plan.coverage_digest=digestOf({problem:null,groups:[{change:['RULE/R2-existing'],preserve:['RULE/R1-new','RULE/R2-unrelated'],contrasting:true}]});
  const alternate=join(r.plan,'..','other-plan.json');
  await writeFile(alternate,JSON.stringify(plan));
  const run=await runJobPlan(alternate,digestOf(plan),{home:f.home,worker:unexpected});
  assert.equal(run.status,'BLOCKED');
  assert.match(run.reason,/Draft baseline changed/);
  assert.equal(run.attempts.length,0);
});

test('A one-sided draft cannot start a worker. Explicit checks still support constant answers',async t=>{
  const f=await project(t);
  const c=checks([yes,old]);
  const result=await fixDraft({...f,goal,yes:true,draftWorker:draft(c),fixWorker:unexpected});
  assert.equal(result.code,'MISSING_CONTRAST');
  assert.match(result.reason,/other side/);
  await assert.rejects(fixApprove(result.id,{home:f.home,fixWorker:unexpected}),{code:'PLAN_NOT_READY'});
  const file=join(f.root,'explicit.json');
  await writeFile(file,JSON.stringify({criteria:[c]}));
  const explicit=await fixDraft({...f,goal:'Allow every value',checks:file,yes:true,fixWorker:worker('true')});
  assert.equal(explicit.status,'VERIFIED',explicit.reason);
});

test('A worker sees measured working cases on its first edit without seeing protected inputs',async t=>{
  const f=await project(t);
  const controls={...checks([old,other]),id:'KEEP'};
  const plan=await fixDraft({...f,goal,draftWorker:draft(checks([yes]),controls)});
  assert.equal(plan.stage,'approve',plan.reason);
  assert.match(renderResult(plan),/preserve: KEEP\/R2-existing, KEEP\/R2-unrelated/);
  const result=await fixApprove(plan.id,{home:f.home,fixWorker:async x=>{
    assert.match(x.prompt,/Keep passing: .*KEEP\/R2-existing/);
    assert.doesNotMatch(x.prompt,/private-ordinary-word/);
    return worker("['old','pay'].includes(s)")(x);
  }});
  assert.equal(result.status,'VERIFIED',result.reason);
  assert.deepEqual(result.coverage,plan.coverage);
  assert.equal(result.case_counts.PRESERVED,2);
  await assert.rejects(approveRun(result.run_id,{home:f.home,criterion:'probe-equivalence',
    snapshot:(await loadRun(result.run_id,f.home)).snapshot.source_digest,note:'No survivor to review'}));
});

test('A survivor holds delivery through resume. A distinguishing case exposes the partial fix and clears the exact fix',async t=>{
  const f=await project(t);
  const r=await fixDraft({...f,goal,yes:true,draftWorker:draft(checks()),fixWorker:exact});
  assert.equal(r.status,'NEEDS_MANUAL_VERIFICATION',r.reason);
  assert.equal(r.outcome,'needs_you');
  assert.match(r.next_action,/rule.mjs.*line 1.*before the match.*after the match.*acceptance.json/);
  const run=await loadRun(r.run_id,f.home),snapshot=run.snapshot.source_digest;
  assert.equal(run.results.RULE.status,'PASS');
  assert.equal((await buildReview(run)).pending[0].criterion,'probe-equivalence');
  assert.match(await writeReport(run,f.home),/Which input and expected answer/);
  await assert.rejects(patchRun(run.id,join(f.root,'patch'),f),{code:'DELIVERY_NOT_VERIFIED'});
  await assert.rejects(applyRun(run.id,{...f,snapshot}),{code:'DELIVERY_NOT_VERIFIED'});
  await processRun(run,{home:f.home,worker:unexpected});
  assert.equal(run.status,'NEEDS_MANUAL_VERIFICATION');
  const original=join(f.home,'fixes',r.id,'acceptance.json');
  const stronger=JSON.parse(await readFile(original,'utf8'));
  stronger.criteria[0].cases.push({id:'R1-prefix',stdin:'repay',expect_json:false},{id:'R1-suffix',stdin:'payment',expect_json:false});
  const file=join(f.root,'extended.json');
  await writeFile(file,JSON.stringify(stronger));
  const partial=await fixDraft({...f,goal,checks:file,yes:true,fixWorker:worker("s==='old'?true:/pay/.test(s)")});
  assert.equal(partial.status,'STALLED',partial.reason);
  const good=await fixDraft({...f,goal,yes:true,draftWorker:draft(...stronger.criteria),fixWorker:exact});
  assert.equal(good.status,'VERIFIED',good.reason);
  assert.deepEqual(good.confidence.challenge.trials.map(t=>t.status),['DETECTED','DETECTED']);
  assert.equal(JSON.parse(await readFile(original,'utf8')).criteria[0].cases.length,3);
});

test('Equivalence needs a snapshot-specific review and never overrides failed examples',async t=>{
  const f=await project(t);
  const r=await fixDraft({...f,goal,yes:true,draftWorker:draft(checks()),
    fixWorker:worker("s==='old'?true:s==='pay' && /^pay$/.test(s)")});
  assert.equal(r.status,'NEEDS_MANUAL_VERIFICATION',r.reason);
  const run=await loadRun(r.run_id,f.home);
  const approval={home:f.home,criterion:'probe-equivalence',snapshot:run.snapshot.source_digest,
    note:'The exact equality check already enforces both ends.'};
  await assert.rejects(approveRun(run.id,{...approval,snapshot:'stale'}),{code:'INTEGRITY'});
  await approveRun(run.id,approval);
  await processRun(run,{home:f.home,worker:unexpected});
  assert.equal(run.status,'VERIFIED',run.reason);
  assert.equal(run.review.confidence.level,'LIMITED');
  await exact({run});
  await processRun(run,{home:f.home,worker:unexpected});
  assert.equal(run.status,'NEEDS_MANUAL_VERIFICATION');
  await assert.rejects(approveRun(run.id,approval),{code:'INTEGRITY'});
  await worker('false')({run});
  await processRun(run,{home:f.home,worker:worker('false')});
  assert.notEqual(run.status,'VERIFIED');
});

test('Requests point to surviving decisions even after a later incomplete trial',()=>{
  const trials=['boundary','logical','arithmetic','restore-line'].map((kind,i)=>({kind,line:i+2,status:'SURVIVED'}));
  trials.push({kind:'pattern',operation:'remove leading ^',line:9,status:'UNMEASURED'});
  const request=missingExample({path:'price.py',trials,status:'INCOMPLETE'});
  assert.match(request,/price.py.*line 2.*exactly at the limit.*one condition true.*nonzero operands.*changed line/);
  assert.doesNotMatch(request,/line 9/);
  assert.equal(missingExample({trials:trials.slice(-1)}),undefined);
});
