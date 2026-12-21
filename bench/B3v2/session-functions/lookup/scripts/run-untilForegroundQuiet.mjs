// Session's BackgroundSummarySlot.untilForegroundQuiet (moeru-ai/airi#3744) vs @vueuse/core `until(getter).toBe(false)`
// (npm @vueuse/core@14.4.0, already a stage-ui dependency and imported by display-models.ts at the parent) plus an abort race.
// Deps: /tmp/b3v2-lookup/C/deps (vue resolved to @vue/runtime-core 3.5 via a shim).
const D = '/tmp/b3v2-lookup/C/deps/node_modules/'
const { watch, ref } = await import(D + 'vue/index.mjs')
const { until } = await import(D + '@vueuse/core/dist/index.js')

// Session function, hand-ported (types stripped), `this.foregroundBusy` passed in.
function session(foregroundBusy, signal) {
  signal.throwIfAborted()
  if (!foregroundBusy()) return Promise.resolve()
  return new Promise((resolve, reject) => {
    let stop = () => {}
    const onAbort = () => { stop(); reject(signal.reason) }
    stop = watch(foregroundBusy, (busy) => { if (busy) return; stop(); signal.removeEventListener('abort', onAbort); resolve() }, { flush: 'sync' })
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
// Candidate wrapper: 8 lines.
function candidate(busy, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    until(busy).toBe(false).then(() => { signal.removeEventListener('abort', onAbort); resolve() })
  })
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
// Each scenario: initial busy state, a script of timed steps, and a pre-abort flag. Called from a .then, as run() does.
const scenarios = [
  { name: 'quiet at start', init: [false, 0], steps: [] },
  { name: 'already aborted', init: [true, 0], pre: true, steps: [] },
  { name: 'aborted, quiet', init: [false, 0], pre: true, steps: [] },
  { name: 'sending ends', init: [true, 0], steps: [[10, s => s.sending.value = false]] },
  { name: 'queue drains', init: [false, 2], steps: [[5, s => s.count.value = 1], [10, s => s.count.value = 0]] },
  { name: 'abort while busy', init: [true, 0], steps: [[10, (s, c) => c.abort(new Error('cancel'))]] },
  { name: 'quiet then abort', init: [true, 0], steps: [[5, s => s.sending.value = false], [10, (s, c) => c.abort()]] },
  { name: 'abort then quiet', init: [true, 0], steps: [[5, (s, c) => c.abort('r')], [10, s => s.sending.value = false]] },
  { name: 'never quiet', init: [true, 1], steps: [[5, s => s.count.value = 2]] },
  { name: 'flicker false->true sync', init: [true, 0], steps: [[5, s => { s.sending.value = false; s.sending.value = true }]] },
  { name: 'busy hand-over', init: [true, 0], steps: [[5, s => s.count.value = 1], [8, s => s.sending.value = false], [12, s => s.count.value = 0]] },
  { name: 'custom reason object', init: [true, 0], steps: [[3, (s, c) => c.abort({ code: 7 })]] },
]
async function runOne(fn, sc) {
  const s = { sending: ref(sc.init[0]), count: ref(sc.init[1]) }
  const busy = () => s.sending.value || s.count.value > 0
  const c = new AbortController()
  if (sc.pre) c.abort(new Error('pre'))
  const t0 = Date.now(); let out = 'pending'; let phase = 0 // phase = how many steps had run when the promise settled
  Promise.resolve().then(() => fn(busy, c.signal)).then(() => out = 'resolved@step' + phase, e => out = 'rejected:' + (e?.message ?? JSON.stringify(e)) + '@step' + phase)
  for (const [at, f] of sc.steps) { await sleep(at - (Date.now() - t0)); f(s, c); phase++; await sleep(1) }
  await sleep(30)
  return out
}
let agree = 0
for (const sc of scenarios) {
  const a = await runOne(session, sc), b = await runOne(candidate, sc)
  if (a === b) agree++
  console.log(a === b ? 'same' : 'DIFF', sc.name, '|', a, '|', b)
}
console.log(`agree ${agree}/${scenarios.length}`)
