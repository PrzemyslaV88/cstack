import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture, scriptedUsage, probe, edit} from './helpers/fixture.mjs';
import {fixDraft, fixApprove, DRAFT_FILE} from '../src/fix.mjs';
import {applyRun} from '../src/delivery.mjs';
import {git} from '../src/snapshot.mjs';
import {loadRun, lastAppliedFix} from '../src/store.mjs';
import {beginRun, processRun, writeReport} from '../src/core.mjs';
import {buildContext} from '../src/context.mjs';
import {caseCounts, probeChanges, retryChanges} from '../src/verification.mjs';

const driver = "import {readFileSync} from 'node:fs';import {allowed} from './rule.mjs';console.log(allowed(readFileSync(0,'utf8')))";
const check = (allow, refusal) => ({
  id:'RULE', kind:'probe', text:'Allow a request and respect a refusal', argv:['node','--input-type=module','-e',driver],
  cases:[{id:'request',stdin:allow,expect_json:true},{id:'refusal',stdin:refusal,expect_json:false}]
});
const draft = criterion => async ({run}) => {
  await writeFile(join(run.worktree,DRAFT_FILE),JSON.stringify({criteria:[criterion]}));
  return {code:0,...scriptedUsage};
};
const project = t => fixture(t,{
  'package.json':'{"scripts":{"test":"node --test"}}',
  'tests/ok.test.mjs':"import test from 'node:test';test('existing',()=>{});",
  'rule.mjs':'export const allowed=()=>false;\n'
});
const repair = (...requests) => async ({run}) => {
  await writeFile(join(run.worktree,'rule.mjs'),'export const allowed=q=>'+JSON.stringify(requests)+'.includes(q);\n');
  return {code:0,...scriptedUsage};
};
async function deliver(f,result) {
  assert.equal(result.status,'VERIFIED',result.reason);
  const run = await loadRun(result.run_id,f.home);
  await applyRun(run.id,{...f,snapshot:run.snapshot.source_digest});
  await git(f.repo,'commit','-qam',run.contract.goal);
}
const first = f => fixDraft({...f,goal:'Allow explicit requests',yes:true,
  draftWorker:draft(check('search','never search')),fixWorker:repair('search')});

test('Three ordinary repairs preserve applied rules across commits and catch a lost request',async t=>{
  const f=await project(t), initial=await first(f);
  const ref=await git(f.repo,'rev-parse','--symbolic-full-name','HEAD');
  assert.equal(await lastAppliedFix(f.repo,ref,f.home),null,'an unapplied candidate is not an accepted requirement');
  await deliver(f,initial);
  const prompts=[];
  const second=await fixDraft({...f,goal:'Recognise a Spanish request',yes:true,
    draftWorker:draft(check('busca','no busques')),fixWorker:async x=>{
      prompts.push(x.prompt);
      return prompts.length===1 ? repair('busca')(x) : repair('search','busca')(x);
    }});
  assert.equal(second.status,'VERIFIED',second.reason);
  assert.equal(second.check_history.from,initial.run_id);
  assert.equal(second.check_history.retained.length,2);
  assert.equal(prompts.length,2);
  assert.match(prompts[1],/REGRESSION RULE-2\/request/);
  assert.deepEqual(second.case_counts,{FIXED:1,PRESERVED:3,REGRESSION:0,STILL_FAILING:0,UNMEASURED:0});
  const report=await writeReport(await loadRun(second.run_id,f.home),f.home);
  assert.ok(report.includes('Retained 2 cases from run '+initial.run_id));
  assert.match(report,/attempt 1 against the original code, 1 fixed, 2 preserved, 1 regressed/);
  await deliver(f,second);
  const third=await fixDraft({...f,goal:'Allow another direct request',yes:true,
    draftWorker:draft(check('find','never search')),fixWorker:repair('search','busca','find')});
  assert.equal(third.check_history.from,second.run_id);
  assert.equal(third.check_history.retained.length,4);
  assert.equal(third.case_counts.PRESERVED,4,'an identical old example only runs once');
  assert.equal(third.case_counts.FIXED,1);
  await deliver(f,third);
  await git(f.repo,'checkout','-qb','unrelated');
  const other=await fixDraft({...f,goal:'Handle a separate request',draftWorker:draft(check('other','no other'))});
  assert.equal(other.stage,'approve');
  assert.equal(other.check_history,undefined);
  assert.equal(other.cases.length,2);
});

test('Retained cases cannot bless all-red drafts or change meaning without explicit review',async t=>{
  const f=await project(t);
  await deliver(f,await first(f));
  const args={...f,goal:'Review the earlier search decision',yes:true,fixWorker:()=>assert.fail('unexpected worker')};
  const allRed=check('find','other'); allRed.cases[1].expect_json=true;
  assert.equal((await fixDraft({...args,draftWorker:draft(allRed)})).code,'MISSING_PRESERVATION');
  const revised=check('find','search');
  await assert.rejects(fixDraft({...args,draftWorker:draft(revised)}),{code:'CHECK_CONFLICT'});
  const checks=join(f.root,'revised.json');
  await writeFile(checks,JSON.stringify({criteria:[revised]}));
  const plan=await fixDraft({...args,checks});
  assert.equal(plan.stage,'approve');
  assert.deepEqual(plan.check_history.superseded,['RULE/request','RULE/refusal']);
  const result=await fixApprove(plan.id,{home:f.home,fixWorker:repair('find')});
  assert.equal(result.status,'VERIFIED');
  assert.equal(result.case_counts.FIXED,2);
  const report=await writeReport(await loadRun(result.run_id,f.home),f.home);
  assert.match(report,/Replaced by the approved checks — RULE\/request, RULE\/refusal/);
});

test('A broken earlier requirement cannot stand in for a new failure',async t=>{
  const f=await project(t);
  await deliver(f,await first(f));
  await writeFile(join(f.repo,'rule.mjs'),"export const allowed=q=>q==='find';\n");
  await git(f.repo,'commit','-qam','Lose search but support find');
  const plan=await fixDraft({...f,goal:'Allow find requests',yes:true,
    draftWorker:draft(check('find','never find')),fixWorker:()=>assert.fail('unexpected worker')});
  assert.equal(plan.code,'FAILURE_NOT_REPRODUCED');
  assert.deepEqual(plan.cases.map(c=>c.fails_today),[false,false,true,false]);
  await git(f.repo,'checkout','--detach','-q');
  const detached=await fixDraft({...f,goal:'Support lookup',draftWorker:draft(check('lookup','no lookup'))});
  assert.equal(detached.stage,'approve');
  assert.equal(detached.check_history,undefined);
});

test('Refusing every request fixes six refusals but breaks five valid requests',async t=>{
  const f=await project(t);
  const queries=['find','search','locate','look up','show'];
  const denials=[...queries.map(q=>'do not '+q),'please avoid search'];
  const controls=['cancel','close'];
  const rule=check('find','do not find');
  rule.cases=[...denials,...queries,...controls].map((stdin,i)=>({id:'q'+i,stdin,expect_json:queries.includes(stdin)}));
  await writeFile(join(f.repo,'rule.mjs'),"export const allowed=q=>!['cancel','close'].includes(q);\n");
  await git(f.repo,'commit','-qam','Overly permissive search');
  const run=await beginRun({...f,contract:{schema_version:3,goal:'Respect refusals',criteria:[rule]}});
  const results=[];
  await processRun(run,{home:f.home,worker:x=>results.length ? repair(...queries)(x) : repair()(x),
    afterAttempt:r=>results.push(caseCounts(probeChanges(r)))});
  assert.equal(run.status,'VERIFIED',run.reason);
  assert.deepEqual(results,[
    {FIXED:6,PRESERVED:2,REGRESSION:5,STILL_FAILING:0,UNMEASURED:0},
    {FIXED:6,PRESERVED:7,REGRESSION:0,STILL_FAILING:0,UNMEASURED:0}
  ]);
});

test('Buffer handoff requires ownership and a measured single copy at both sizes',async t=>{
  const f=await fixture(t,{'packet.mjs':'export const take=(data,copy)=>data;\n'});
  const sizes=[8,4096];
  const rule={id:'BUFFER',kind:'probe',text:'Retain the original data and copy exactly one packet',
    argv:['node','--input-type=module','-e',`
      import {take} from './packet.mjs';
      import {readFileSync} from 'node:fs';
      const [size,metric]=JSON.parse(readFileSync(0,'utf8'));
      const input=Buffer.alloc(size,7);
      let bytes=0;
      const saved=take(input,chunk=>{bytes+=chunk.length;return Buffer.from(chunk)});
      input.fill(0);
      console.log(JSON.stringify(metric==='bytes'?bytes:saved.equals(Buffer.alloc(size,7))));
    `],
    cases:sizes.flatMap(n=>[
      {id:'content-'+n,stdin:JSON.stringify([n,'content']),expect_json:true},
      {id:'bytes-'+n,stdin:JSON.stringify([n,'bytes']),expect_json:n}
    ])};
  const run=await beginRun({...f,contract:{schema_version:3,goal:'Keep handed-off packets intact',criteria:[rule]}});
  const edits=['copy(copy(data))','copy(data)'];
  await processRun(run,{home:f.home,worker:async({run})=>{
    await writeFile(join(run.worktree,'packet.mjs'),'export const take=(data,copy)=>'+edits.shift()+';\n');
    return {code:0,...scriptedUsage};
  }});
  assert.equal(run.status,'VERIFIED',run.reason);
  const excessive=probeChanges(run,run.baseline,run.attempts[0].proof);
  assert.deepEqual(excessive.map(c=>c.change),['FIXED','STILL_FAILING','FIXED','STILL_FAILING']);
  assert.equal(caseCounts(probeChanges(run)).FIXED,4);
});

test('Varying an incorrect answer alone does not buy another retry',async t=>{
  const f=await fixture(t), edits=[1,2,3];
  const run=await beginRun({...f,contract:{schema_version:3,goal:'Correct both sums',criteria:[probe],attempt_limit:3}});
  await processRun(run,{home:f.home,worker:x=>edit('export const add=()=>'+edits.shift()+';\n')(x)});
  assert.equal(run.status,'STALLED',run.reason);
  assert.equal(run.attempts.length,2);
  assert.match(run.reason,/without measured progress/);
});

test('A retry distinguishes a lost fix from a case that never passed',async t=>{
  const f=await fixture(t);
  const run=await beginRun({...f,contract:{schema_version:3,goal:'Correct both sums',criteria:[probe],attempt_limit:3}});
  const prompts=[], edits=['a===4?a+b:a-b','a===4?a-b:a+b','a+b'];
  await processRun(run,{home:f.home,worker:async x=>{
    prompts.push(x.prompt);
    return edit('export const add=(a,b)=>'+edits.shift()+';\n')(x);
  }});
  assert.equal(run.status,'VERIFIED',run.reason);
  assert.equal(prompts.length,3);
  assert.match(prompts[2],/Passed on the previous attempt, now failing: AC1\/positive/);
  assert.match(prompts[2],/Revise your diagnosis/);
  assert.equal(caseCounts(probeChanges(run)).FIXED,2);
  assert.equal(caseCounts(retryChanges(run)).PRESERVED,1);
  assert.equal(caseCounts(retryChanges(run)).FIXED,1);
});

test('A failing probe prioritises the implementation and both consumers over filename matches',async t=>{
  const files={'rule.mjs':'export const allowed=q=>true;',
    'access.py':'def allowed(q): return True',
    'consumer.py':'from access import allowed',
    'left.mjs':"import {allowed} from './rule.mjs';export const read=allowed;",
    'right.mjs':"import {allowed} from './rule.mjs';export const write=allowed;"};
  for(let i=0;i<18;i++)files['permission-'+i+'.mjs']='export const unrelated=1';
  const f=await fixture(t,files);
  const run=await beginRun({...f,contract:{schema_version:3,goal:'Repair permission decision',criteria:[check('yes','no')]}});
  const context=await buildContext(f.repo,run.contract,{results:{RULE:{status:'FAIL'}}});
  assert.equal(context.files[0],'rule.mjs');
  for(const path of ['left.mjs','right.mjs'])assert.ok(context.files.includes(path));
  assert.ok(context.bytes<=16000);
  const python={...run.contract.criteria[0],argv:['python3','-c','from access import allowed']};
  const py=await buildContext(f.repo,{...run.contract,criteria:[python]},{results:{RULE:{status:'FAIL'}}});
  assert.equal(py.files[0],'access.py');
  assert.ok(py.files.includes('consumer.py'));
});
