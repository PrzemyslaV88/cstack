import { observedCases } from './verification.mjs';
import { relativePath, requireThat } from './util.mjs';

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
  if (!draftIds) return [];
  const items = requestedItems(contract.goal);
  const probes = contract.criteria.filter(c=>draftIds.includes(c.id) && c.required && c.kind==='probe');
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
    return {...row, source:items.length?'checklist':'draft', status, checks};
  });
}
