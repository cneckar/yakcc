// A package whose function reads a member set on it (fnv1a's `hash.BASE`, cneckar/yakcc#2460).
function hash(s) {
  let h = hash.BASE;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}
hash.BASE = 2166136261;
module.exports = hash;
