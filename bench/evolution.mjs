// Controller-owned, cumulative change studies. A runner error is never a vote.
import assert from 'node:assert/strict';
import {hash,digestOf} from '../src/util.mjs';

const validHash=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
function validate(plan) {
  assert.ok(plan.id && validHash(plan.suite) && typeof plan.alternate==='boolean');
  assert.ok(plan.base.length && plan.changes.length && typeof plan.database==='boolean');
  const checks=plan.base.concat(plan.changes);
  assert.ok(checks.every(c=>typeof c.name==='string' && c.name && Number.isSafeInteger(c.count) && c.count>0));
  assert.equal(new Set(checks.map(c=>c.name)).size,checks.length,'Duplicate check group');
  const starts=Object.values(plan.starts);
  assert.ok(starts.length===2 && starts.every(validHash) && starts[0]!==starts[1],'Expected distinct pinned starts');
}

// Only pass controller observations to this function. Digests identify bytes,
// they cannot authenticate an untrusted runner or prove a test was performed.
export function classify(plan,g,round,source) {
  validate(plan);
  assert.ok(Number.isInteger(round) && round>=0 && round<=plan.changes.length);
  assert.equal(g.id,plan.id);
  assert.equal(g.suite,plan.suite);
  assert.equal(g.round,round);
  assert.equal(g.alternate,plan.alternate);
  assert.ok(validHash(source) && validHash(g.bundle));
  assert.equal(g.source,source,'Stale candidate');
  if(plan.database) assert.equal(g.pg?.status,'PASS','Missing database evidence');
  const checks=plan.base.concat(plan.changes.slice(0,round));
  assert.equal(g.results.length,checks.length,'Incomplete check history');
  const failed=[];
  for(const [i,check] of checks.entries()){
    const row=g.results[i];
    assert.equal(row.name,check.name,'Missing or reordered check');
    assert.ok(validHash(row.observed) && Array.isArray(row.passed));
    assert.equal(row.passed.length,check.count);
    for(const [j,ok] of row.passed.entries()){
      assert.equal(typeof ok,'boolean');
      if(!ok) failed.push({name:row.name,j});
    }
  }
  assert.deepEqual(g.failures.map(({name,j})=>({name,j})),failed,'Inconsistent failure list');
  const misses=failed.filter(f=>f.name===plan.changes[round-1]?.name).length;
  const regressions=failed.length-misses;
  return {misses,regressions,status:regressions?(misses?'BOTH':'REGRESSION'):(misses?'NEW_MISS':'PASS')};
}

// Minimum lexical insertions + deletions. One contiguous run between matched
// tokens counts as a site. On LCS ties consume the old token first.
function delta(a,b) {
  let start=0,m=a.length,n=b.length;
  while(start<m && start<n && a[start]===b[start]) start++;
  while(m>start && n>start && a[m-1]===b[n-1]){m--;n--;}
  a=a.slice(start,m); b=b.slice(start,n);
  m=a.length; n=b.length;
  if(!m || !n) return {tokens:m+n,sites:Number(m+n>0)};
  assert.ok((m+1)*(n+1)<=4_000_000,'Review oversized edit separately');
  const w=n+1, dp=new Uint32Array((m+1)*w);
  for(let i=m-1;i>=0;i--) for(let j=n-1;j>=0;j--){
    const p=i*w+j;
    dp[p]=a[i]===b[j]?1+dp[p+w+1]:Math.max(dp[p+w],dp[p+1]);
  }
  let i=0,j=0,sites=0,editing=false;
  while(i<m || j<n){
    if(i<m && j<n && a[i]===b[j]){i++;j++;editing=false;continue;}
    if(!editing) sites++;
    editing=true;
    if(j===n || (i<m && dp[(i+1)*w+j]>=dp[i*w+j+1])) i++;
    else j++;
  }
  return {tokens:m+n-2*dp[0],sites};
}

function inspect(source,parse) {
  const ast=parse(source,{sourceType:'module',plugins:['typescript'],tokens:true,attachComment:false});
  const tokens=ast.tokens.filter(t=>t.type.label && t.type.label!=='eof');
  const text=t=>source.slice(t.start,t.end);
  const groups=new Map();
  const ranges=[];
  for(const top of ast.program.body){
    const node=top.declaration??top;
    if(node.type==='FunctionDeclaration') ranges.push([top,node.id?.name??'default']);
    if(node.type==='ClassDeclaration') for(const part of node.body.body){
      if(['ClassMethod','ClassPrivateMethod'].includes(part.type))
        ranges.push([part,(node.id?.name??'default')+'.'+text(part.key)]);
    }
  }
  for(const token of tokens){
    const key=ranges.find(([r])=>r.start<=token.start && r.end>=token.end)?.[1]??'<module>';
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(text(token));
  }
  return {sequence:tokens.map(text),groups};
}

export function footprint(before,after,parse) {
  const a=inspect(before,parse), b=inspect(after,parse);
  const keys=new Set([...a.groups.keys(),...b.groups.keys()]);
  const regions=[...keys].filter(k=>JSON.stringify(a.groups.get(k))!==JSON.stringify(b.groups.get(k)));
  return {...delta(a.sequence,b.sequence),regions};
}

// The callback always sees the last actual bytes, including failed edits.
// base is the accepted input to this stage. No edits on a passing entry.
export async function trace({plan,side,start,check,edit,parse}) {
  validate(plan);
  assert.equal(hash(start),plan.starts[side]);
  let current=start;
  const initial=await check(current,0);
  assert.equal(classify(plan,initial,0,hash(current)).status,'PASS','Invalid start');
  const steps=[];
  for(let round=1;round<=plan.changes.length;round++){
    const base=current,entry=await check(current,round);
    const attempts=[];
    let outcome=classify(plan,entry,round,hash(current));
    assert.equal(outcome.regressions,0,'Retained check changed before editing');
    while(outcome.status!=='PASS' && attempts.length<2){
      const next=await edit({base,current,round,repair:attempts.length===1});
      assert.ok(typeof next==='string' && next!==current,'Missing or unchanged attempt');
      const evidence=await check(next,round);
      outcome=classify(plan,evidence,round,hash(next));
      attempts.push({from:hash(current),evidence,work:footprint(current,next,parse)});
      current=next;
    }
    steps.push({entry,attempts,to:hash(current)});
    if(outcome.status!=='PASS') break;
  }
  const record={plan:digestOf(plan),side,initial,steps};
  return {...record,digest:digestOf(record)};
}

export function analyse(plan,path) {
  const {digest,...record}=path;
  assert.equal(digest,digestOf(record),'Changed record');
  assert.equal(path.plan,digestOf(plan));
  let source=plan.starts[path.side], bundle=path.initial.bundle;
  assert.equal(classify(plan,path.initial,0,source).status,'PASS');
  assert.ok(path.steps.length>0 && path.steps.length<=plan.changes.length);
  const rows=[];
  for(const [index,{entry,attempts,to}] of path.steps.entries()){
    const round=index+1;
    let result=classify(plan,entry,round,source);
    assert.equal(entry.bundle,bundle,'Changed fixture between stages');
    assert.equal(result.regressions,0);
    assert.ok(attempts.length<=2);
    const row={round,attempts:attempts.length,misses:0,regressions:0,
      repairs:Math.max(0,attempts.length-1),tokens:0,repairTokens:0,sites:0,regions:[]};
    for(const [i,{from,evidence,work}] of attempts.entries()){
      assert.notEqual(result.status,'PASS','Unnecessary edit or retry');
      assert.equal(from,source,'Broken lineage');
      assert.notEqual(from,evidence.source);
      source=evidence.source;
      bundle=evidence.bundle;
      result=classify(plan,evidence,round,source);
      assert.ok([work.tokens,work.sites].every(n=>Number.isSafeInteger(n) && n>=0));
      assert.ok(work.sites<=work.tokens && work.regions.every(x=>typeof x==='string'));
      row.tokens+=work.tokens;
      if(i) row.repairTokens+=work.tokens;
      row.sites+=work.sites;
      row.regions.push(...work.regions);
      row.misses+=Number(result.misses>0);
      row.regressions+=Number(result.regressions>0);
    }
    assert.equal(to,source);
    if(result.status!=='PASS'){
      assert.ok(attempts.length===2 && round===path.steps.length,'Truncated attempts');
      return {status:'UNRESOLVED',rows:[...rows,row]};
    }
    rows.push(row);
  }
  assert.equal(rows.length,plan.changes.length,'Missing change');
  return {status:'COMPLETE',rows};
}

export function comparePaths(plan,a,b) {
  assert.notEqual(a.side,b.side);
  const paths={[a.side]:analyse(plan,a),[b.side]:analyse(plan,b)};
  return {status:Object.values(paths).every(p=>p.status==='COMPLETE')?'COMPLETE':'HOLD',paths};
}
