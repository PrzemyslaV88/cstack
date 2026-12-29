import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile, writeFile, rm} from 'node:fs/promises';
import {fixture, contract, probe, scriptedUsage, correct, edit} from './helpers/fixture.mjs';
import {requestedFile, requestedItems, requirementEvidence} from '../src/requirements.mjs';
import {normalizeContract, processRun, writeReport, effectiveStatus} from '../src/core.mjs';
import {draftPrompt, fixDraft, fixApprove} from '../src/fix.mjs';
import {verifyChange} from '../src/verify.mjs';
import {buildReview, exportReview} from '../src/review.mjs';
import {renderResult} from '../src/cli-output.mjs';
import {loadRun} from '../src/store.mjs';
import {applyRun, patchRun} from '../src/delivery.mjs';
import {manifestChanges} from '../src/snapshot.mjs';

const goal='Only edit calc.mjs.\n- Add positive numbers.\n- Handle mixed signs.\n- Preserve adding zero.';
const cases=[{...probe.cases[0],id:'R1-positive'},{...probe.cases[1],id:'R2-negative'},{id:'R3-zero',stdin:'[9,0]',expect_json:9}];
const project=t=>fixture(t,{'package.json':'{"scripts":{"test":"node --test"}}',
  'tests/example.test.mjs':"import test from 'node:test';test('existing',()=>{});"});
const draft=(items=cases)=>async()=>({code:0,...scriptedUsage,draft_json:JSON.stringify({criteria:[{...probe,cases:items}]})});

test('The checklist follows user order. Only a clear standalone instruction sets a file limit',()=>{
  assert.equal(requestedFile('Keep behavior. For implementation edit only ./src/Module.ts. Keep the API.'),'src/Module.ts');
  assert.equal(requestedFile('1. Only modify "calc.mjs".'),'calc.mjs');
  assert.equal(requestedFile('Do not only edit calc.mjs.'),undefined);
  assert.equal(requestedFile('Edit only calc.mjs and docs.md.'),undefined);
  assert.throws(()=>requestedFile('Only edit ../foo.ts.'),/Unsafe/);
  assert.throws(()=>requestedFile('Only edit a.js. Only edit b.js.'),/Conflicting/);
  assert.deepEqual(requestedItems('1) Only change calc.mjs.\n* [ ] Keep X.\n2. Preserve Y.\n- [x] Add Z.'),
    [{id:'R1',text:'Keep X.'},{id:'R2',text:'Preserve Y.'},{id:'R3',text:'Add Z.'}]);
  assert.deepEqual(requestedItems('Do X. Also do Y.'),[]);
  for(const direct of [true,false]){
    const p=draftPrompt(goal,{direct});
    assert.match(p,/R2 Handle mixed signs/);
    assert.match(p,/unique across the entire draft/);
    assert.match(p,/similar input/);
    assert.match(p,/same cue about an unrelated subject/);
    assert.match(p,/supported languages and modes/);
  }
});

test('Only current required cases link to an item. Inherited IDs, optional checks and partial prefixes cannot fill gaps',()=>{
  const c=normalizeContract(contract({goal,criteria:[
    {...probe,cases:[{...cases[0],id:'R10-positive'},{...cases[1],id:'R2-'},cases[2]]},
    {...probe,id:'HISTORY',cases}, {...probe,id:'EXTRA',required:false,cases}]}));
  const evidence=requirementEvidence(c,['AC1','EXTRA'],{AC1:{status:'FAIL',details:[{id:'R3-zero',exit_code:1,pass:false}]}});
  assert.deepEqual(evidence.map(r=>r.status),['MISSING','MISSING','UNMEASURED']);
  assert.equal(evidence[2].checks.length,1);
});

test('An omission blocks --yes and later approval, including when all drafted cases already pass',async t=>{
  const f=await project(t);
  let calls=0;
  for(const inputs of [[cases[0],cases[2]],[{id:'R1-control',stdin:'[4,0]',expect_json:4},cases[2]]]){
    const r=await fixDraft({...f,goal,yes:true,draftWorker:draft(inputs),fixWorker:async x=>{calls++;return correct(x);}});
    assert.equal(r.code,'MISSING_REQUIREMENT',r.reason);
    assert.match(r.reason,/R2 Handle mixed signs/);
    assert.equal(r.requirements[1].status,'MISSING');
    assert.equal(r.outcome,'needs_you');
    await assert.rejects(fixApprove(r.id,{home:f.home,fixWorker:correct}),{code:'PLAN_NOT_READY'});
    const baseline=await loadRun(r.baseline_run,f.home);
    await assert.rejects(processRun(baseline,{home:f.home,worker:async x=>{calls++;return correct(x);}}),{code:'PLAN_BASELINE'});
    assert.equal((await loadRun(baseline.id,f.home)).attempts.length,0);
    assert.match(await writeReport(baseline,f.home),/R2 \[MISSING\]/);
  }
  assert.equal(calls,0);
});

test('Approval and retries keep scope and link the full checklist to real observations. Stale checks lose credit',async t=>{
  const f=await project(t);
  const proposal=await fixDraft({...f,goal,draftWorker:draft()});
  assert.equal(proposal.stage,'approve',proposal.reason);
  assert.deepEqual(proposal.allowed_paths,['calc.mjs']);
  assert.deepEqual(proposal.requirements.map(r=>r.status),['FAIL','FAIL','PASS']);
  assert.match(renderResult(proposal),/R2 \[FAIL\] Handle mixed signs\..*AC1\/R2-negative/);
  assert.match(renderResult(proposal),/AC1\/R2-negative .*\[-5,3\].*→ -2/);
  assert.deepEqual(JSON.parse(renderResult(proposal,'json')).requirements,proposal.requirements);
  const prompts=[];
  const result=await fixApprove(proposal.id,{home:f.home,fixWorker:async x=>{
    prompts.push(x.prompt);
    if(prompts.length===1)return edit('export const add=(a,b)=>a<0?a-b:a+b;\n')(x);
    return correct(x);
  }});
  assert.equal(result.status,'VERIFIED',result.reason);
  assert.equal(prompts.length,2);
  for(const prompt of prompts){
    assert.match(prompt,/Edit only these exact files.*calc\.mjs/);
    assert.doesNotMatch(prompt,/add a small standalone regression test/);
  }
  assert.deepEqual(result.requirements.map(r=>r.status),['PASS','PASS','PASS']);
  const run=await loadRun(result.run_id,f.home);
  assert.match(await writeReport(run,f.home),/R2 \[PASS\] Handle mixed signs\. — AC1\/R2-negative/);
  assert.deepEqual((await buildReview(run)).requirements,result.requirements);
  await writeFile(join(run.worktree,'extra.js'),'unexpected');
  assert.equal(await effectiveStatus(run),'STALE_EVIDENCE');
  assert.ok((await buildReview(run)).requirements.every(r=>r.status==='UNMEASURED'));
  assert.doesNotMatch(await writeReport(run,f.home),/R2 \[PASS\]/);
});

test('An extra test blocks a passing repair, patch and apply. Removing only the extra file allows resume',async t=>{
  const f=await project(t);
  const r=await fixDraft({...f,goal:'Fix addition. For implementation edit only calc.mjs.',yes:true,draftWorker:draft(),fixWorker:async x=>{
    await writeFile(join(x.run.worktree,'extra.test.mjs'),'// supporting test\n');
    return correct(x);
  }});
  assert.equal(r.status,'BLOCKED',r.reason);
  assert.deepEqual(r.out_of_scope,['extra.test.mjs']);
  assert.equal(r.requirements[0].source,'draft');
  const run=await loadRun(r.run_id,f.home),review=await buildReview(run);
  assert.equal(review.automated_checks,'PASS');
  assert.match(review.next_actions[0],/Restore/);
  assert.deepEqual(review.approval_commands,[]);
  const output=join(f.root,'review');
  await exportReview(review,output);
  for(const name of ['review.html','review.md'])assert.match(await readFile(join(output,name),'utf8'),/Outside scope — extra\.test\.mjs/);
  await assert.rejects(patchRun(run.id,join(f.root,'patch'),f),{code:'DELIVERY_NOT_VERIFIED'});
  await assert.rejects(applyRun(run.id,{...f,snapshot:run.snapshot.source_digest}),{code:'DELIVERY_NOT_VERIFIED'});
  await rm(join(run.worktree,'extra.test.mjs'));
  await processRun(run,{home:f.home,worker:async()=>assert.fail('no extra worker')});
  assert.equal(run.status,'VERIFIED',run.reason);
  assert.deepEqual(run.changed_paths,['calc.mjs']);
});

test('A blanket refusal fails when the same cue refers to a different item',async t=>{
  const f=await fixture(t,{'package.json':'{"scripts":{"test":"node --test"}}',
    'tests/order.test.mjs':"import test from 'node:test';import assert from 'node:assert/strict';import {tea} from '../order.mjs';test('water',()=>assert.equal(tea('water'),false));",
    'order.mjs':"export const tea=text=>text.includes('tea');\n"});
  const goal='Only edit order.mjs.\n- Decline tea when refused.\n- Keep a request for tea when only sugar is refused.';
  const criterion={id:'ORDER',kind:'probe',text:'Check what the person declined',
    argv:['node','--input-type=module','-e',"import {tea} from './order.mjs';import {readFileSync} from 'node:fs';console.log(tea(readFileSync(0,'utf8')));"],
    cases:[{id:'R1-decline',stdin:'no tea please',expect_json:false},
      {id:'R2-different-item',stdin:'no sugar, tea please',expect_json:true},
      {id:'R2-plain',stdin:'tea please',expect_json:true}]};
  let attempts=0;
  const result=await fixDraft({...f,goal,yes:true,
    draftWorker:async()=>({code:0,...scriptedUsage,draft_json:JSON.stringify({criteria:[criterion]})}),
    fixWorker:async({run,prompt})=>{
      const phrase=++attempts===1 ? 'no' : 'no tea';
      if(attempts===1)assert.match(prompt,/same cue about an unrelated subject/);
      else assert.match(prompt,/REGRESSION ORDER\/R2-different-item/);
      await writeFile(join(run.worktree,'order.mjs'),"export const tea=text=>text.includes('tea')&&!text.includes('"+phrase+"');\n");
      return {code:0,...scriptedUsage};
    }});
  assert.equal(attempts,2,result.reason);
  assert.equal(result.status,'VERIFIED',result.reason);
  assert.deepEqual(result.requirements.map(r=>r.status),['PASS','PASS']);
});

test('Exact schema 3 file lists preserve existing implementation_paths semantics and reject unsafe paths',()=>{
  const make=allowed_paths=>normalizeContract(contract({schema_version:3,allowed_paths}));
  for(const list of [[],['calc.mjs','calc.mjs'],['/a'],['../a'],['*.mjs'],['file[1]'],['./x'],['a'.repeat(1001)],null])assert.throws(()=>make(list));
  assert.deepEqual(make(['src/a.ts','test/b.ts']).allowed_paths,['src/a.ts','test/b.ts']);
  assert.equal(Object.hasOwn(make(undefined),'allowed_paths'),false);
  assert.throws(()=>normalizeContract(contract({allowed_paths:['calc.mjs']})),/Unknown/);
  const file={path:'other',type:'file'},dir={...file,type:'directory'};
  assert.deepEqual(manifestChanges([file],[dir]),['other']);
  assert.deepEqual(manifestChanges([dir],[file]),['other']);
  assert.deepEqual(manifestChanges([],[dir]),[]);
});

test('Supplied checks remain authoritative. Conflicting scopes stop, and verify counts even a deleted file',async t=>{
  const f=await project(t),checks=join(f.root,'checks.json');
  const spec={criteria:[probe],implementation_paths:['calc.mjs'],allowed_paths:['calc.mjs','notes.md']};
  await writeFile(checks,JSON.stringify(spec));
  await assert.rejects(fixDraft({...f,goal,checks,yes:true}),{code:'CHECK_CONFLICT'});
  const result=await fixDraft({...f,goal:'Repair addition.\n- Keep public API.',checks,yes:true,fixWorker:correct});
  assert.equal(result.status,'VERIFIED',result.reason);
  assert.equal(result.requirements,undefined);
  await writeFile(join(f.repo,'calc.mjs'),'export const add=(a,b)=>a+b;\n');
  await writeFile(join(f.repo,'notes.md'),'documentation');
  assert.equal((await verifyChange({...f,checks})).status,'VERIFIED');
  await rm(join(f.repo,'check.mjs'));
  const outside=await verifyChange({...f,checks});
  assert.equal(outside.status,'BLOCKED',outside.reason);
  assert.deepEqual(outside.out_of_scope,['check.mjs']);
  assert.equal(outside.model_invoked,false);
});
