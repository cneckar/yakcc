// An emit that keeps the member the function reads.
export function hash(s) {
  let h = hash.BASE;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}
hash.BASE = 2166136261;
