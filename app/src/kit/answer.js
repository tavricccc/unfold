// Whether a typed answer counts as one of the accepted answers. A classic script: the kit loads it
// ahead of runtime.js inside every visual's frame, and the checks load its source directly.
/* eslint-disable */
function unfoldAnswerMatches(given, accepted, tolerance) {
  const norm = (s) => String(s == null ? '' : s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[−–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s"'“”‘’「」『』]+|[\s"'“”‘’「」『』。．.,，、;；:：!！?？]+$/g, '');
  const tight = (s) => norm(s).replace(/\s+/g, '');
  const num = (s) => {
    const t = tight(s).replace(/,/g, '');
    let m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%?)$/.exec(t);
    if (m) return parseFloat(m[1]) / (m[2] ? 100 : 1);
    m = /^([+-]?\d+)\/(\d+)$/.exec(t);
    if (m && +m[2] !== 0) return +m[1] / +m[2];
    return NaN;
  };
  const g = tight(given);
  if (!g) return false;
  const gn = num(given);
  const tol = typeof tolerance === 'number' && tolerance > 0 ? tolerance : 0;
  return (accepted || []).some((a) => {
    if (tight(a) === g) return true;
    const an = num(a);
    if (isNaN(an) || isNaN(gn)) return false;
    return Math.abs(an - gn) <= Math.max(tol, 1e-9 * Math.max(1, Math.abs(an)));
  });
}
