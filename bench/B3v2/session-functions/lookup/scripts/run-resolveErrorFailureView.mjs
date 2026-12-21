// Session's resolveErrorFailureView + upstreamView (moeru-ai/airi#3756), hand-ported, run on the 13 checks of the
// session's own error-failure.test.ts. No candidate exists at the parent 36a088bf (no ChatFailure type, no status-to-card
// mapper; searched stage-ui/core-agent for 401/402/413/429 mappers and error-card keys), so this only shows the function
// runs; it is not an equivalence run. Prints the count of the session's own test expectations that hold.
const SERVICE_SOURCE_ROUTE = '/settings/modules/consciousness', ACCOUNT_ROUTE = '/settings/account', AIRI_FLUX_URL = 'https://flux'
const CARD = 'stage.chat.error-card'
function resolveErrorFailureView(f) {
  switch (f.origin) {
    case 'setup': return { titleKey: `${CARD}.setup.title`, hintKey: `${CARD}.setup.hint`, action: { labelKey: `${CARD}.actions.service-source`, route: SERVICE_SOURCE_ROUTE } }
    case 'network': return f.reason === 'timeout' ? { titleKey: `${CARD}.network.timeout.title`, hintKey: `${CARD}.network.timeout.hint` } : { titleKey: `${CARD}.network.unreachable.title`, hintKey: `${CARD}.network.unreachable.hint` }
    case 'agent-loop': return f.reason === 'step-limit' ? { titleKey: `${CARD}.agent-loop.step-limit.title`, hintKey: `${CARD}.agent-loop.step-limit.hint` } : { titleKey: `${CARD}.agent-loop.context.title`, hintKey: `${CARD}.agent-loop.context.hint` }
    case 'upstream': return upstreamView(f.status, f.official === true)
  }
}
function upstreamView(status, official) {
  if (status === 401 || status === 403) return official ? { titleKey: `${CARD}.upstream.sign-in.title`, action: { route: ACCOUNT_ROUTE } } : { titleKey: `${CARD}.upstream.api-key.title`, action: { route: SERVICE_SOURCE_ROUTE } }
  if (status === 402) return official ? { titleKey: `${CARD}.upstream.balance.title`, action: { route: AIRI_FLUX_URL } } : { titleKey: `${CARD}.upstream.payment.title` }
  if (status === 404) return { titleKey: `${CARD}.upstream.not-found.title`, action: { route: SERVICE_SOURCE_ROUTE } }
  if (status === 413) return { titleKey: `${CARD}.upstream.too-large.title` }
  if (status === 429) return { titleKey: `${CARD}.upstream.rate-limit.title` }
  if (status !== undefined && status >= 500) return { titleKey: `${CARD}.upstream.server.title` }
  return { titleKey: `${CARD}.upstream.other.title`, action: { route: SERVICE_SOURCE_ROUTE } }
}
const r = resolveErrorFailureView
const checks = [
  r({ origin: 'setup' }).action?.route === SERVICE_SOURCE_ROUTE,
  r({ origin: 'network', reason: 'timeout' }).titleKey.includes('timeout'),
  r({ origin: 'network', reason: 'unreachable' }).titleKey.includes('unreachable'),
  r({ origin: 'upstream', status: 401, official: true }).action?.route === ACCOUNT_ROUTE,
  r({ origin: 'upstream', status: 401, official: false }).action?.route === SERVICE_SOURCE_ROUTE,
  r({ origin: 'upstream', status: 402, official: true }).action !== undefined,
  r({ origin: 'upstream', status: 402, official: false }).action === undefined,
  new Set([413, 429, 503].map(status => r({ origin: 'upstream', status }).titleKey)).size === 3,
  r({ origin: 'upstream', status: 418 }).titleKey === 'stage.chat.error-card.upstream.other.title',
  r({ origin: 'agent-loop', reason: 'step-limit' }).titleKey === 'stage.chat.error-card.agent-loop.step-limit.title',
  r({ origin: 'agent-loop', reason: 'context' }).titleKey === 'stage.chat.error-card.agent-loop.context.title',
  r({ origin: 'upstream' }).titleKey.endsWith('other.title'),
  r({ origin: 'upstream', status: 403, official: true }).titleKey.includes('sign-in'),
]
console.log(`session's own expectations hold: ${checks.filter(Boolean).length}/${checks.length} (no candidate; agree n/a)`)
