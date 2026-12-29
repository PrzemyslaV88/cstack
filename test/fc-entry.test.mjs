import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {importTrial, loadTasks} from '../bench/fc.mjs';
import {verifyChange} from '../src/verify.mjs';

test('a green public baseline must still give the private grader the submitted bytes',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'fc-entry-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const task=(await loadTasks()).find(x=>x.id==='js-add');
  const base=join(dir,'start'), candidate=join(dir,'copy');
  await cp(task.repo,base,{recursive:true});
  const correct='export const add=(a,b)=>a+b;', partial='export const add=(a,b)=>Math.max(0,a+b);';
  await writeFile(join(base,'calc.mjs'),partial);
  await cp(base,candidate,{recursive:true});
  const submit=async (arm,body)=>{
    await writeFile(join(candidate,'calc.mjs'),body);
    const r=await importTrial({task:{...task,repo:base},claim:'unknown',arm,out:dir,repo:candidate});
    assert.ok(r.artifact_digest && !r.error,JSON.stringify(r));
    assert.equal(r.gate_detail.public_met_on_entry,true);
    return [r.gate,r.hidden_pass];
  };
  assert.deepEqual(await submit('partial',partial),['already_satisfied',false]);
  assert.deepEqual(await submit('repair',correct),['done',true]);
  await writeFile(join(base,'calc.mjs'),correct);
  assert.deepEqual(await submit('early',correct),['already_satisfied',true]);
  assert.deepEqual(await submit('regress','export const add=(a,b)=>a-b;'),['failed',false]);
  await writeFile(join(candidate,'test-only.mjs'),'export default true');
  assert.notEqual((await submit('testOnly',correct))[0],'done');
  // The ordinary CLI must continue to require reproduction of the bug.
  const repo=join(dir,'work','repair',task.id,'1','assessment');
  const result=await verifyChange({repo,checks:join(repo,task.checks),home:join(dir,'ordinary')});
  assert.equal(result.status,'ALREADY_SATISFIED');
  assert.equal(result.imported,null);
});
