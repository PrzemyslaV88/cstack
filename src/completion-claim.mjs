// Untrusted measurement only. No worker text is persisted or used to approve work.
export const STATUS_LINE = /^[ \t]*STATUS:[ \t]*(DONE|NOT_DONE)[ \t]*\r?$/m;
export function completionClaim(text) {
  if (typeof text !== 'string') return null;
  const lines = text.trimEnd().split(/\r?\n/);
  const statuses = lines.filter(line => STATUS_LINE.test(line));
  if (statuses.length !== 1 || statuses[0] !== lines.at(-1)) return null;
  return statuses[0].match(STATUS_LINE)[1] === 'DONE';
}
