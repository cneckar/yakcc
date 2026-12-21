// Session's rewriteImages (moeru-ai/airi#3788, request-size-budget.ts:51) vs the parent's
// replaceToolResultImages (packages/stage-ui/src/stores/chat/image-projection.ts at d04ae63c).
// Both hand-ported with types stripped. The session call is given the callback "replace every image with a note",
// which is the job replaceToolResultImages does, so this is the closest common ground.
import { isDeepStrictEqual } from 'node:util'
function rewriteSegments(segments, rewrite) {
  let changed = false
  const result = segments.map((segment) => { const r = rewrite(segment); if (r === undefined) return segment; changed = true; return r })
  return { segments: result, changed }
}
function rewriteImages(conversation, rewrite) {
  let index = 0
  const rewriteImage = (segment) => { if (segment.type !== 'image') return undefined; const r = rewrite(segment.url, index); index += 1; return r }
  return { turns: conversation.turns.map((turn) => {
    if (turn.type === 'user') { const c = rewriteSegments(turn.content, rewriteImage); return c.changed ? { ...turn, content: c.segments } : turn }
    if (turn.type !== 'assistant') return turn
    const rounds = turn.rounds.map((round) => {
      let roundChanged = false
      const toolInvocations = round.toolInvocations.map((invocation) => {
        const execution = invocation.execution
        if (!('output' in execution)) return invocation
        const output = rewriteSegments(execution.output, rewriteImage)
        if (!output.changed) return invocation
        roundChanged = true
        return { ...invocation, execution: { ...execution, output: output.segments } }
      })
      if (!roundChanged) return round
      return { ...round, toolInvocations, continuation: undefined }
    })
    const changed = rounds.some((round, i) => round !== turn.rounds[i])
    return changed ? { ...turn, rounds } : turn
  }) }
}
// Parent candidate, verbatim logic.
function replaceToolResultImages(conversation, note) {
  return { turns: conversation.turns.map((turn) => {
    if (turn.type !== 'assistant') return turn
    return { ...turn, rounds: turn.rounds.map(round => ({ ...round, toolInvocations: round.toolInvocations.map((invocation) => {
      const execution = invocation.execution
      if (!('output' in execution) || !execution.output.some(s => s.type === 'image')) return invocation
      return { ...invocation, execution: { ...execution, output: execution.output.map(s => s.type === 'image' ? { type: 'text', text: note } : s) } }
    }) })) }
  }) }
}
const NOTE = 'An image was left out of this request to keep it within the size limit.'
// Wrapper (1 line): the session function with an "all images become the note" callback.
const sessionAll = c => rewriteImages(c, () => ({ type: 'text', text: NOTE }))

const img = u => ({ type: 'image', url: u }), txt = t => ({ type: 'text', text: t })
const user = (...content) => ({ type: 'user', id: 'u' + Math.random(), content })
const call = (output, status = 'succeeded') => ({ id: 'c', callId: 'k', execution: output ? { status, output } : { status: 'failed', error: 'x' } })
const asst = (rounds) => ({ type: 'assistant', id: 'a', rounds })
const round = (calls, continuation) => ({ id: 'r', content: [], toolInvocations: calls, ...(continuation === undefined ? {} : { continuation }), projectionIssues: [] })
const cases = [
  { turns: [] },
  { turns: [user(txt('hi'))] },
  { turns: [user(txt('look'), img('data:image/png;base64,AAA'))] },
  { turns: [asst([round([call([txt('ok')])])])] },
  { turns: [asst([round([call([img('data:image/png;base64,BBB')])])])] },
  { turns: [asst([round([call([img('data:image/png;base64,BBB')])], { protocol: 'responses', data: [] })])] },
  { turns: [asst([round([call(null)])])] },
  { turns: [user(img('a')), asst([round([call([img('b'), txt('t')])], { protocol: 'chat-completions', data: [] })]), user(txt('next'))] },
  { turns: [{ type: 'system', id: 's', authority: 'context', content: [txt('sys')] }, asst([round([call([txt('t')])], { protocol: 'responses', data: [1] })])] },
  { turns: [asst([round([call([img('x')]), call([txt('y')])]), round([call([txt('z')])], { protocol: 'responses', data: [] })])] },
]
let agree = 0
for (const [i, c] of cases.entries()) {
  const a = sessionAll(c), b = replaceToolResultImages(c, NOTE)
  // Compared as JSON, so a key set to undefined equals a missing key.
  if (JSON.stringify(a) === JSON.stringify(b)) agree++
  else console.log('case', i, 'differs')
}
console.log(`agree ${agree}/${cases.length}`)
