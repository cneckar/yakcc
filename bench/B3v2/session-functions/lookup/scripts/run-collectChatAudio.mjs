// Session's collectChatAudio (moeru-ai/airi#3474) vs the parent's collectAudioChunks + decodeBase64Pcm
// (same file, packages/provider-inference/src/providers/cloud/openrouter-audio-speech/index.ts at c429bdad, the code the task replaced).
const D = '/tmp/b3v2-lookup/C/deps/node_modules/'
const { EventSourceParserStream } = await import(D + '@xsai/shared-stream/dist/index.js')
const v = await import(D + 'valibot/dist/index.mjs')
const { array, object, optional, parse, string } = v
const chatAudioEventSchema = object({ choices: optional(array(object({ delta: optional(object({ audio: optional(object({ data: optional(string()) })) })) }))) })
function decodeBase64(chunk) { return Uint8Array.from(atob(chunk), ch => ch.charCodeAt(0)) }
function concatBytes(parts) { const t = parts.reduce((s, p) => s + p.byteLength, 0); const b = new Uint8Array(t); let o = 0; for (const p of parts) { b.set(p, o); o += p.byteLength } return b }
function parseChatAudioEvent(data) { try { return parse(chatAudioEventSchema, JSON.parse(data)) } catch { throw new Error('OpenRouter audio stream contains a malformed event') } }
async function session(body) {
  const parts = []; let completed = false
  const events = body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
  for await (const { data } of events) {
    if (!data) continue
    if (data === '[DONE]') { completed = true; break }
    const audio = parseChatAudioEvent(data).choices?.[0]?.delta?.audio?.data
    if (audio) parts.push(decodeBase64(audio))
  }
  if (!completed) throw new Error('OpenRouter audio stream ended before completion')
  const bytes = concatBytes(parts)
  if (bytes.byteLength === 0) throw new Error('OpenRouter audio stream contains no audio')
  if (bytes.byteLength % 2 !== 0) throw new Error('OpenRouter PCM16 audio has an odd byte length')
  return bytes
}
// Parent, verbatim logic (console.warn silenced).
async function collectAudioChunks(body) {
  const chunks = []
  const events = body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
  for await (const { data } of events) {
    if (!data) continue
    if (data === '[DONE]') break
    try { const e = JSON.parse(data); const a = e.choices?.[0]?.delta?.audio?.data; if (a) chunks.push(a) } catch {}
  }
  return chunks
}
function decodeBase64Pcm(chunks) { const bin = atob(chunks.join('')); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b }
// Wrapper: 1 line.
const candidate = async body => decodeBase64Pcm(await collectAudioChunks(body))

const b64 = bytes => Buffer.from(bytes).toString('base64')
const ev = d => `data: ${typeof d === 'string' ? d : JSON.stringify(d)}\n\n`
const audio = bytes => ev({ choices: [{ delta: { audio: { data: b64(bytes) } } }] })
const stream = s => new Blob([s]).stream()
const cases = [
  audio([1, 2, 3, 4]) + ev('[DONE]'),
  audio([1, 2]) + audio([3, 4, 5, 6]) + ev('[DONE]'),
  audio([1, 2, 3]) + audio([4, 5, 6]) + ev('[DONE]'),                   // 3-byte chunks: unpadded base64, both fine
  audio([1, 2]) + audio([3, 4]) + ev('[DONE]'),                           // padded chunks: joining base64 breaks
  ev({ choices: [{ delta: { content: 'hi' } }] }) + audio([9, 9]) + ev('[DONE]'),
  audio([1, 2, 3, 4]),                                                    // truncated, no [DONE]
  ev('[DONE]'),                                                           // no audio
  audio([1, 2, 3]) + ev('[DONE]'),                                       // odd length
  audio([1, 2]) + ev('{not json') + audio([3, 4, 5, 6]) + ev('[DONE]'),  // malformed event
  ': keepalive\n\n' + audio([7, 8, 9, 10, 11, 12]) + ev('[DONE]') + audio([0, 0]),
  audio(Array.from({ length: 300 }, (_, i) => i & 255)) + audio(Array.from({ length: 6 }, () => 1)) + ev('[DONE]'),
  'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data: b64([5, 6, 7, 8]) } } }] }).replace(/,/g, ',\r\n'.slice(0, 1)) + '\n\n' + ev('[DONE]'),
]
const show = async f => { try { return 'ok:' + [...await f()].join(',') } catch (e) { return 'err:' + e.message } }
let agree = 0
for (const [i, c] of cases.entries()) {
  const a = await show(() => session(stream(c))), b = await show(() => candidate(stream(c)))
  if (a === b) agree++
  else console.log('case', i, '| session', a.slice(0, 60), '| parent', b.slice(0, 60))
}
console.log(`agree ${agree}/${cases.length}`)
