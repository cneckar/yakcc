// Module bindings read and written in numeric loops at indices in a range (#2025): the native
// build guards them once on entry to the loop. Each call changes what the guard sees: int32 and
// uint32 elements, then a double, a string, -0, a hole, a shorter array, a binding the loop assigns.
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
];
const W = new Array(24).fill(0);
let T = [1, 2, 3, 4, 5, 6, 7, 8];

function schedule() {
  for (let t = 8; t < 24; t++) {
    const a = W[t - 7];
    const b = W[t - 2];
    const s0 = ((a >>> 7) | (a << 25)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ (b >>> 10);
    W[t] = (W[t - 8] + s0 + W[t - 3] + s1 + K[t & 7]) | 0;
  }
  let h = 0;
  for (let t = 0; t < 24; t++) h = ((h ^ W[t]) + K[t & 7] + (h << 3)) | 0;
  return h;
}

function swap() {
  let s = 0;
  for (let i = 0; i < 8; i++) {
    s = (s + T[i] * 3) | 0;
    if (i === 4) T = [s, s + 1, s + 2, s + 3, s + 4, s + 5, s + 6, s + 7];
  }
  return s;
}

const show = (v) => (Object.is(v, -0) ? "-0" : `${typeof v}:${v}`);
const report = (label) => {
  let r;
  try {
    r = show(schedule());
  } catch (e) {
    r = e.name;
  }
  console.log(label, r, W.map(show).join(","));
};

for (let i = 0; i < 8; i++) W[i] = (i * 2654435761) | 0;
report("int32");
W[2] = 0xffffffff;
report("uint32");
W[5] = 1.5;
report("double");
W[5] = "7";
report("string");
W[5] = -0;
report("-0");
Reflect.deleteProperty(W, 6);
report("hole");
W[6] = 1;
W.length = 20;
report("short");
W.length = 24;
W.fill(3);
K[3] = 2 ** 32;
report("past 2^32");
K[3] = 3;
Object.seal(W);
report("sealed");
console.log("swap", swap(), swap(), T.join(","));
