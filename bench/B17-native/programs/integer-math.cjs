// SPDX-License-Identifier: Apache-2.0
// B17 integer-math (#1660): SHA-256 (FIPS 180-4) over a buffer of <MiB> mebibytes (default 16) from
// xorshift32 seeded 0xDEADBEEF, each byte the state's low byte. Prints the digest in hex.
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const H = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];
const W = new Array(64).fill(0);

function block(buf, off) {
  for (let t = 0; t < 16; t++) {
    const i = off + t * 4;
    W[t] = (buf[i] << 24) | (buf[i + 1] << 16) | (buf[i + 2] << 8) | buf[i + 3];
  }
  for (let t = 16; t < 64; t++) {
    const a = W[t - 15];
    const b = W[t - 2];
    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
    W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
  }
  let a = H[0];
  let b = H[1];
  let c = H[2];
  let d = H[3];
  let e = H[4];
  let f = H[5];
  let g = H[6];
  let h = H[7];
  for (let t = 0; t < 64; t++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const t1 = (h + S1 + ch + K[t] + W[t]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0 + maj) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }
  H[0] = (H[0] + a) | 0;
  H[1] = (H[1] + b) | 0;
  H[2] = (H[2] + c) | 0;
  H[3] = (H[3] + d) | 0;
  H[4] = (H[4] + e) | 0;
  H[5] = (H[5] + f) | 0;
  H[6] = (H[6] + g) | 0;
  H[7] = (H[7] + h) | 0;
}

const n = Math.floor(Number(process.argv[2] ?? 16) * 1048576);
const data = new Uint8Array(n);
let x = 0xdeadbeef | 0;
for (let i = 0; i < n; i++) {
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  data[i] = x & 0xff;
}
const full = n - (n % 64);
for (let off = 0; off < full; off += 64) block(data, off);
// The tail: the rest, 0x80, zeros, and the length in bits as 64 bits big-endian.
const rest = n - full;
const tail = new Uint8Array(rest < 56 ? 64 : 128);
for (let i = 0; i < rest; i++) tail[i] = data[full + i];
tail[rest] = 0x80;
const bits = n * 8;
const hi = Math.floor(bits / 4294967296);
const lo = bits >>> 0;
const end = tail.length;
tail[end - 8] = hi >>> 24;
tail[end - 7] = (hi >>> 16) & 0xff;
tail[end - 6] = (hi >>> 8) & 0xff;
tail[end - 5] = hi & 0xff;
tail[end - 4] = lo >>> 24;
tail[end - 3] = (lo >>> 16) & 0xff;
tail[end - 2] = (lo >>> 8) & 0xff;
tail[end - 1] = lo & 0xff;
for (let off = 0; off < end; off += 64) block(tail, off);
let hex = "";
for (const v of H) hex += (v >>> 0).toString(16).padStart(8, "0");
console.log(hex);
