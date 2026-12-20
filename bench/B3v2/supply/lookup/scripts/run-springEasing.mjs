// springEasing (airi #3706) vs tailwindcss-spring@1.0.1 generateEase (same bounce + perceptual-duration
// spring model; 4-line wrapper). Inputs: the 4 call sites (transition-bud.vue:26, morph-island.vue:32-34).
// generateEase lives in src/spring.js, imported directly (index.js needs tailwindcss).
import { generateEase } from "tailwindcss-spring/src/spring.js";
const S = new URL("..", import.meta.url).pathname;
const { springEasing } = await import(S + "ref/springEasing.ts");
const cand = (bounce, ms) => {
  const { ease, durationMultiplier } = generateEase(Math.min(95, Math.max(0, bounce * 100)));
  return { easing: ease, duration: Math.round(durationMultiplier * Math.max(1, ms)) }; // multiplier = settle seconds per 1 s perceptual
};
const inputs = [
  [0.45, 520],
  [0.18, 340],
  [0.24, 380],
  [0, 240],
];
let same = 0,
  sameDur = 0;
for (const [b, ms] of inputs) {
  const r = springEasing(b, ms),
    c = cand(b, ms);
  if (JSON.stringify(r) === JSON.stringify(c)) same++;
  if (r.duration === c.duration) sameDur++;
  console.log(
    b,
    ms,
    "ref",
    r.duration,
    "ms,",
    r.easing.split(",").length,
    "stops | cand",
    c.duration,
    "ms,",
    c.easing.split(",").length,
    "stops",
  );
}
console.log(
  `springEasing: ${same}/${inputs.length} same output; ${sameDur}/${inputs.length} same duration`,
);
