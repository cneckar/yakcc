// Session's synthesizeChatAudio (moeru-ai/airi#3474) vs the parent's createAudioFetch (same file at c429bdad),
// with a mocked globalThis.fetch. Both share collect helpers ported in run-collectChatAudio.mjs (repeated here) and one
// stand-in toWavFromPCM16 (44-byte header + data), so only request shape and stream handling are compared.
const D = '/tmp/b3v2-lookup/C/deps/node_modules/'
const { EventSourceParserStream } = await import(D + '@xsai/shared-stream/dist/index.js')
const { array, object, optional, parse, string } = await import(D + 'valibot/dist/index.mjs')
const OPENROUTER_ATTRIBUTION_HEADERS = { 'HTTP-Referer': 'https://airi.moeru.ai', 'X-Title': 'AIRI' }
const toWavFromPCM16 = (pcm, rate) => { const b = new Uint8Array(44 + pcm.length); new DataView(b.buffer).setUint32(24, rate, true); b.set(pcm, 44); return b }
const ttsPrompt = input => `Read this text aloud exactly as written, without any commentary or extra words:\n\n${input}`
const authHeaders = apiKey => ({ 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...OPENROUTER_ATTRIBUTION_HEADERS })
const schema = object({ choices: optional(array(object({ delta: optional(object({ audio: optional(object({ data: optional(string()) })) })) }))) })
const decodeBase64 = c => Uint8Array.from(atob(c), ch => ch.charCodeAt(0))
const concat = ps => { const b = new Uint8Array(ps.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of ps) { b.set(p, o); o += p.length } return b }
async function collectChatAudio(body) {
  const parts = []; let completed = false
  for await (const { data } of body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())) {
    if (!data) continue
    if (data === '[DONE]') { completed = true; break }
    let e; try { e = parse(schema, JSON.parse(data)) } catch { throw new Error('OpenRouter audio stream contains a malformed event') }
    const a = e.choices?.[0]?.delta?.audio?.data; if (a) parts.push(decodeBase64(a))
  }
  if (!completed) throw new Error('OpenRouter audio stream ended before completion')
  const bytes = concat(parts)
  if (bytes.byteLength === 0) throw new Error('OpenRouter audio stream contains no audio')
  if (bytes.byteLength % 2 !== 0) throw new Error('OpenRouter PCM16 audio has an odd byte length')
  return bytes
}
async function session(apiKey, baseUrl, model, body, signal) {
  const response = await globalThis.fetch(new URL('chat/completions', baseUrl), { method: 'POST', headers: authHeaders(apiKey),
    body: JSON.stringify({ model, messages: [{ role: 'user', content: ttsPrompt(body.input ?? '') }], modalities: ['text', 'audio'], audio: { voice: body.voice, format: 'pcm16' }, stream: true }), signal })
  if (!response.ok) throw new Error(`OpenRouter audio request failed: ${response.status} ${await response.text()}`)
  if (!response.body) throw new Error('OpenRouter audio response has no body')
  const wav = toWavFromPCM16(await collectChatAudio(response.body), 24000)
  return new Response(new Blob([wav], { type: 'audio/wav' }), { status: 200, headers: { 'Content-Type': 'audio/wav' } })
}
// Parent createAudioFetch, verbatim logic.
async function collectAudioChunks(body) {
  const chunks = []
  for await (const { data } of body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())) {
    if (!data) continue
    if (data === '[DONE]') break
    try { const a = JSON.parse(data).choices?.[0]?.delta?.audio?.data; if (a) chunks.push(a) } catch {}
  }
  return chunks
}
function decodeBase64Pcm(chunks) { const bin = atob(chunks.join('')); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b }
function createAudioFetch(apiKey, baseUrl, model) {
  return async (_input, init) => {
    if (!init?.body || typeof init.body !== 'string') throw new Error('Invalid request body')
    const body = JSON.parse(init.body)
    const response = await globalThis.fetch(new URL('chat/completions', baseUrl), { method: 'POST', headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...OPENROUTER_ATTRIBUTION_HEADERS },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: ttsPrompt(body.input ?? '') }], modalities: ['text', 'audio'], audio: { voice: body.voice, format: 'pcm16' }, stream: true }) })
    if (!response.ok) throw new Error(`OpenRouter audio request failed: ${response.status} ${await response.text()}`)
    if (!response.body) throw new Error('OpenRouter audio response has no body')
    const wav = toWavFromPCM16(decodeBase64Pcm(await collectAudioChunks(response.body)), 24000)
    return new Response(new Blob([wav], { type: 'audio/wav' }), { status: 200, headers: { 'Content-Type': 'audio/wav' } })
  }
}
// Wrapper: 1 line.
const candidate = (k, u, m, body, signal) => createAudioFetch(k, u, m)('ignored', { body: JSON.stringify(body), signal })

const ev = d => `data: ${typeof d === 'string' ? d : JSON.stringify(d)}\n\n`
const au = bytes => ev({ choices: [{ delta: { audio: { data: Buffer.from(bytes).toString('base64') } } }] })
let log
function mockFetch(status, sse) {
  globalThis.fetch = async (url, init) => {
    log = JSON.stringify({ url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body) })
    if (init.signal?.aborted) throw init.signal.reason
    return new Response(sse, { status })
  }
}
const aborted = AbortSignal.abort(new Error('aborted'))
const cases = [
  [200, au([1, 2, 3, 4]) + ev('[DONE]'), { input: 'Hello', voice: 'alloy' }],
  [200, au([1, 2, 3]) + au([4, 5, 6]) + ev('[DONE]'), { input: 'x' }],
  [200, au([1, 2]) + au([3, 4]) + ev('[DONE]'), { input: 'two padded chunks', voice: 'nova' }],
  [401, 'bad key', { input: 'x', voice: 'alloy' }],
  [500, '', {}],
  [200, au([1, 2, 3, 4]), { input: 'truncated' }],
  [200, ev('[DONE]'), { input: 'no audio' }],
  [200, au([1, 2, 3, 4]) + ev('[DONE]'), { input: 'aborted' }, aborted],
  [200, ev({ choices: [{ delta: { content: 't' } }] }) + au([7, 7, 8, 8, 9, 9]) + ev('[DONE]'), { input: 'ünï', voice: 'cedar' }],
  [200, au([1, 2, 3, 4, 5, 6]) + ev('{bad') + ev('[DONE]'), { input: 'malformed' }],
]
const run = async (f, [status, sse, body, signal]) => {
  mockFetch(status, sse); log = ''
  try { const r = await f('sk-test', 'https://openrouter.ai/api/v1/', 'openai/gpt-audio-mini', body, signal); return log + ' => ' + r.status + r.headers.get('content-type') + [...new Uint8Array(await r.arrayBuffer())].join(',') }
  catch (e) { return log + ' => err:' + e.message }
}
let agree = 0
for (const [i, c] of cases.entries()) {
  const a = await run(session, c), b = await run(candidate, c)
  if (a === b) agree++
  else console.log('case', i, '| session', a.split('=>')[1], '| parent', b.split('=>')[1])
}
console.log(`agree ${agree}/${cases.length}`)
