import { observedCases } from './verification.mjs';
import { digestOf, relativePath, requireThat } from './util.mjs';

// Only standalone, unambiguous single-file instructions become hard limits.
// Multi-file limits belong in allowed_paths. Never infer paths from a model draft.
const onlyFile = /^(?:for implementation[:,]?\s+)?(?:only (?:edit|modify|change)|(?:edit|modify|change) only)\s+([\x60"']?)(?:\.\/)?([a-z0-9_./-]+\.[a-z0-9_-]+)\1[.!]?$/i;
const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;

export function requestedFile(goal) {
  const files = new Set();
  for (const part of goal.split(/\n|(?<=[.!?])\s+/)) {
    const match = onlyFile.exec(part.replace(bullet,'').trim());
    if (match) files.add(relativePath(match[2]));
  }
  requireThat(files.size <= 1, 'Conflicting single-file instructions. Specify the allowed files together in your checks.');
  return [...files][0];
}

// Preserve the user's wording and order. Do not guess a requirement count
// from punctuation in prose, or ask the drafter to grade its own omissions.
export function requestedItems(goal) {
  const items = [];
  for (const line of goal.split('\n')) {
    if (!bullet.test(line)) continue;
    const text = line.replace(bullet,'').trim();
    if (text && !onlyFile.test(text)) items.push({id:'R'+(items.length+1), text});
  }
  return items;
}

export function requirementEvidence(contract, draftIds, results) {
  const items = draftIds ? requestedItems(contract.goal) : [];
  const probes = contract.criteria.filter(c=>(!draftIds || draftIds.includes(c.id)) && c.required && c.kind==='probe');
  // For prose, show exactly which checks were inferred, without claiming
  // that every clause in the request was captured.
  const rows = items.length ? items : probes.map(c=>({id:c.id,text:c.text}));
  return rows.map(row=>{
    const checks = [];
    for (const c of probes) {
      const measured = observedCases(results[c.id]);
      for (const item of c.cases) {
        if (items.length ? !item.id.startsWith(row.id+'-') || item.id===row.id+'-' : c.id!==row.id) continue;
        const status = !measured.has(item.id) ? 'UNMEASURED' : measured.get(item.id) ? 'PASS' : 'FAIL';
        checks.push({criterion:c.id, case:item.id, status});
      }
    }
    const status = !checks.length ? 'MISSING' : checks.some(x=>x.status==='FAIL') ? 'FAIL' :
      checks.every(x=>x.status==='PASS') ? 'PASS' : 'UNMEASURED';
    return {...row, source:items.length?'checklist':draftIds?'draft':'provided', status, checks};
  });
}

// The same command can serve several checklist items. Keep the original
// examples in the frozen contract and expose only case IDs to the worker.
export function draftCoverage(criteria,draftIds,baseline) {
  const groups=new Map(), inputs=new Set();
  for (const c of criteria.filter(c=>c.required && c.kind==='probe')) {
    const observed=observedCases(baseline[c.id]), driver=JSON.stringify(c.argv);
    for (const item of c.cases) {
      const key=JSON.stringify([c.argv,item.stdin]);
      if (inputs.has(key)) return {problem:'DUPLICATE_DRAFT_INPUT',groups:[]};
      inputs.add(key);
      if (!observed.has(item.id)) return {problem:'UNMEASURED_DRAFT',groups:[]};
      if (!draftIds.includes(c.id)) continue;
      if (!groups.has(driver)) groups.set(driver,{change:[],preserve:[],answers:new Set()});
      const group=groups.get(driver);
      group[observed.get(item.id)?'preserve':'change'].push(c.id+'/'+item.id);
      group.answers.add(contrastKey(item));
    }
  }
  const rows=Array.from(groups.values(),({change,preserve,answers})=>({change,preserve,contrasting:answers.size>1}));
  const changed=rows.filter(g=>g.change.length);
  const problem=!changed.length ? 'FAILURE_NOT_REPRODUCED' :
    changed.some(g=>!g.preserve.length) ? 'MISSING_PRESERVATION' :
    changed.some(g=>!g.contrasting) ? 'MISSING_CONTRAST' : null;
  return {groups:rows,problem};
}

export function expectedAnswer(item) {
  return digestOf(Object.hasOwn(item,'expect_json') ? ['json',item.expect_json] : ['text',item.expect_stdout]);
}

// One response can satisfy both a JSON expectation and exact stdout.
// Preserve the original comparison mode when freezing and replaying cases.
function contrastKey(item) {
  if (Object.hasOwn(item,'expect_stdout')) {
    try { return expectedAnswer({expect_json:JSON.parse(item.expect_stdout)}); }
    catch { /* ordinary text */ }
  }
  return expectedAnswer(item);
}

// Group cosmetic variants only for reporting. The verifier still runs each
// exact input. A different command cannot supply another command's contrast.
function inputShape(input) {
  try { return digestOf(JSON.parse(input)); }
  catch { return input.trim().replace(/\s+/g,' ').toLowerCase(); }
}

function strength(row, cases, challenge) {
  const groups=new Map(), reasons=[], linked=new Map();
  for (const {criterion,case:id} of row.checks) {
    const key=criterion+'/'+id;
    const {driver,item}=cases.get(key);
    if (!groups.has(driver)) groups.set(driver,{inputs:new Set(),outputs:new Set()});
    const group=groups.get(driver);
    linked.set(key,group);
    group.inputs.add(inputShape(item.stdin));
    group.outputs.add(contrastKey(item));
  }
  const groupsList=[...groups.values()];
  const incomplete=!row.checks.length || row.checks.some(c=>c.status==='UNMEASURED');
  if (incomplete) reasons.push('Missing or unmeasured example');
  if (row.status==='FAIL') reasons.push('A required example failed');
  if (row.checks.length===1) reasons.push('Only one example');
  else if (row.checks.length>1) {
    if (!groupsList.some(g=>g.inputs.size>1)) reasons.push('No distinct input pair for one command');
    else if (!groupsList.some(g=>g.inputs.size>1 && g.outputs.size>1)) reasons.push('No contrasting expected answers');
  }
  let detected=0;
  for (const trial of challenge?.trials || []) {
    if (trial.status!=='DETECTED') continue;
    let hit=false;
    for (const r of trial.rejected) {
      const group=linked.get(r.criterion+'/'+r.case);
      if (group) { group.detected=true; hit=true; }
    }
    if (hit) detected++;
  }
  if (challenge?.status!=='COMPLETE') reasons.push(challenge?.status==='INCOMPLETE'?'Challenge incomplete':'No completed challenge');
  else if (!detected) reasons.push('These examples detected no variant');
  else if (!reasons.length && !groupsList.some(g=>g.detected && g.inputs.size>1 && g.outputs.size>1))
    reasons.push('Only a separate command detected a variant');
  if (challenge?.trials.some(t=>t.status==='SURVIVED')) reasons.push('A variant passed all probes');
  const level=incomplete || row.status==='FAIL' ? 'UNRESOLVED' : reasons.length ? 'LIMITED' : 'STRONG';
  return {id:row.id,source:row.source,level,examples:row.checks.length,detected,reasons};
}

// Confidence describes the checks, independently of the delivery decision.
export function evidenceSummary(contract,draftIds,results,challenge) {
  const rows=requirementEvidence(contract,draftIds,results);
  const cases=new Map();
  for (const c of contract.criteria.filter(c=>c.required && c.kind==='probe')) {
    const driver=JSON.stringify(c.argv);
    for (const item of c.cases) cases.set(c.id+'/'+item.id,{driver,item});
  }
  const requirements=rows.map(row=>strength(row,cases,challenge));
  const level=!requirements.length || requirements.some(r=>r.level==='UNRESOLVED') ? 'UNRESOLVED' :
    requirements.every(r=>r.level==='STRONG') ? 'STRONG' : 'LIMITED';
  return {...(draftIds ? {requirements:rows} : {}), confidence:{level,requirements,...(challenge ? {challenge} : {})}};
}
