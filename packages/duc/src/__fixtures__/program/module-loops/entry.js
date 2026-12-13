// Module bindings a numeric loop assigns, an int32 bound of its counter, and a typed array it
// writes at that counter (#2025): the native build guards them once on entry to the loop. Each
// run changes what the guard sees: the array's kind, length and offset, the binding's and the
// bound's values, and a call in the loop that changes the binding.
let x = 0xdeadbeef | 0;
let n = 64;
let data = new Uint8Array(64);
let calls = 0;

function bump() {
  calls++;
  x = `s${x}`;
}

function fill() {
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    data[i] = x & 0xff;
  }
  return x;
}

function fillWide() {
  for (let i = 0; i < n; i++) {
    x = (x * 3 + 1) % 1000.5;
    data[i] = x & 0xff;
  }
  return x;
}

function fillCalling() {
  for (let i = 0; i < n; i++) {
    x ^= x << 1;
    if (i === 3) bump();
    data[i] = x & 0xff;
  }
  return x;
}

const show = (v) => (Object.is(v, -0) ? "-0" : `${typeof v}:${v}`);
const run = (label, f) => {
  let r;
  try {
    r = show(f());
  } catch (e) {
    r = e.name;
  }
  const items = data.length === undefined ? "" : Array.from(data, show).join(",");
  console.log(label, r, show(x), data.length, items);
};

run("u8", fill);
data = new Uint32Array(64);
run("u32", fill);
data = new Uint8ClampedArray(64);
run("clamped", fill);
data = new Float64Array(64);
run("f64", fill);
data = new Int8Array(64);
run("i8", fill);
data = new Uint8Array(10);
run("short view", fill);
data = new Uint8Array(new ArrayBuffer(80), 8, 64);
run("offset view", fill);
data = [];
run("array", fill);
data = { length: 0 };
run("object", fill);
data = new Uint8Array(64);
x = 1.5;
run("double x", fill);
x = "12";
run("string x", fill);
x = 2 ** 31;
run("x past int32", fill);
x = -0;
run("-0 x", fill);
x = 7;
n = 10.5;
run("double bound", fill);
n = "20";
run("string bound", fill);
n = -5;
run("negative bound", fill);
n = 64;
x = 9;
run("wide", fillWide);
x = 5;
run("calling", fillCalling);
console.log("calls", calls);
