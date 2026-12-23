// An emit that drops the module-set member: `hash.BASE` reads undefined, as fnv1a's did.
export function hash(s) {
  let h = hash.BASE;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}
