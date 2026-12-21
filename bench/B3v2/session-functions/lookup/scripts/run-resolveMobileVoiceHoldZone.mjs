// Session's resolveMobileVoiceHoldZone (moeru-ai/airi#3796) vs the parent's only lift-to-cancel rule,
// composer-voice-input.vue:234 at 5d6f9a0c (cancelling = startY - clientY > 56). Hand port, types stripped.
const UP_ENTER_PX = 72, UP_EXIT_PX = 56, SIDE_ENTER_PX = 48, SIDE_EXIT_PX = 32
function session(start, point, previous = 'send') {
  const lifted = start.y - point.y
  const dx = point.x - start.x
  const upLimit = previous === 'send' ? UP_ENTER_PX : UP_EXIT_PX
  if (lifted < upLimit) return 'send'
  if (dx <= -(previous === 'cancel' ? SIDE_EXIT_PX : SIDE_ENTER_PX)) return 'cancel'
  if (dx >= (previous === 'transcribe' ? SIDE_EXIT_PX : SIDE_ENTER_PX)) return 'transcribe'
  return 'send'
}
// Candidate wrapper (2 lines): parent walkie rule, mapped to the zone names.
const WALKIE_CANCEL_DISTANCE_PX = 56
const candidate = (start, point) => (start.y - point.y > WALKIE_CANCEL_DISTANCE_PX ? 'cancel' : 'send')

const s = { x: 200, y: 600 }
// The 11 cases from the session's test file, then 9 synthetic ones of the kind the pointermove call site passes.
const cases = [
  [{ x: 200, y: 600 }], [{ x: 120, y: 590 }], [{ x: 140, y: 500 }], [{ x: 260, y: 500 }], [{ x: 100, y: 560 }],
  [{ x: 160, y: 500 }, 'cancel'], [{ x: 160, y: 500 }, 'send'], [{ x: 240, y: 500 }, 'transcribe'], [{ x: 240, y: 500 }, 'send'],
  [{ x: 140, y: 560 }, 'cancel'],
  [{ x: 200, y: 520 }], [{ x: 200, y: 530 }], [{ x: 200, y: 400 }], [{ x: 150, y: 400 }], [{ x: 250, y: 400 }],
  [{ x: 200, y: 540 }, 'cancel'], [{ x: 168, y: 540 }, 'cancel'], [{ x: 232, y: 540 }, 'transcribe'], [{ x: 300, y: 610 }], [{ x: 0, y: 300 }],
]
let agree = 0
for (const [p, prev] of cases) {
  const a = session(s, p, prev), b = candidate(s, p, prev)
  if (a === b) agree++
  else console.log('differ', JSON.stringify(p), prev ?? '-', 'session', a, 'parent', b)
}
console.log(`agree ${agree}/${cases.length}`)
