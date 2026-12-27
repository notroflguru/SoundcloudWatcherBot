export const interval = 30 * 60_000

export async function compare(previous, snapshot, now, check, confirmation = interval) {
  if (previous?.id && previous.id !== snapshot.id) throw Error('Profile identity changed')
  const old = previous?.tracks ?? {}
  const candidates = { ...previous?.pending }
  for (const [urn, track] of Object.entries(old)) {
    if (!snapshot.tracks[urn]) candidates[urn] = { track }
  }
  const pending = {}
  const alerts = []
  const lost = Object.keys(candidates).filter(key => !snapshot.tracks[key])
  const mass = lost.length >= 5 && lost.length > Object.keys(old).length / 4
  // A large drop needs another complete scan before starting individual probes.
  if (mass && !previous?.mass) return { ...snapshot, pending: candidates, mass, alerts }
  let budget = 20
  for (const urn of lost) {
    const item = candidates[urn]
    if ((item.since != null && now - item.since < confirmation) || budget <= 0) {
      pending[urn] = item
      continue
    }
    budget--
    const status = await check(item.track)
    if (status === 'available') continue
    if (status === 'missing' && item.since != null) alerts.push(item.track)
    else pending[urn] = status === 'missing' ? { ...item, since: now } : item
  }
  // Rotate deferred items ahead of repeated failures so a single outage cannot starve the queue.
  const deferred = lost.slice(20)
  const ordered = Object.fromEntries(deferred.filter(k => pending[k]).map(k => [k, pending[k]]))
  return { ...snapshot, pending: { ...ordered, ...pending }, mass, alerts }
}
