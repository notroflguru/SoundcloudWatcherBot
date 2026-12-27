import { chromium } from 'playwright-core'

export { profileName } from './links.js'

export function readPage(data, tracks) {
  if (!Array.isArray(data.collection) || !Object.hasOwn(data, 'next_href')) throw Error('Incomplete collection')
  for (const item of data.collection) {
    if (item.playlist && !item.track) continue
    const t = item.track
    if (!/^soundcloud:tracks:\d+$/.test(t?.urn) || !t.title ||
        !/^https:\/\/soundcloud\.com\/[\w-]+\/[\w-]+$/.test(t.permalink_url)) throw Error('Unknown track format')
    if (tracks[t.urn]) throw Error('Pagination changed during scan')
    tracks[t.urn] = { title: t.title, artist: t.user?.username || '', url: t.permalink_url }
  }
  if (data.next_href === null) return null
  const offset = new URL(data.next_href).searchParams.get('offset')
  if (!offset) throw Error('Missing cursor')
  return offset
}

export async function scan(name) {
  if (!/^[a-z0-9_-]+$/.test(name)) throw Error('Invalid profile')
  const env = { ...process.env }
  delete env.BOT_TOKEN
  delete env.AZURE_STORAGE_CONNECTION_STRING
  const browser = await chromium.launch({ env, ...(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : { channel: 'chrome', chromiumSandbox: true }) })
  const timer = setTimeout(() => browser.close().catch(() => {}), 180000)
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    await page.route('**/*', route => {
      const r = route.request()
      const url = new URL(r.url())
      if (url.protocol !== 'https:' || !/(^|\.)(soundcloud\.com|sndcdn\.com)$/.test(url.hostname)
          || ['media','image','font'].includes(r.resourceType()) || /^(cf-media|cf-hls|media-files)/.test(url.hostname))
        return route.abort()
      return route.continue()
    })
    // Only observe responses loaded by the public page. Never persist request URLs or tokens.
    const pages = []
    page.on('response', r => {
      const url = new URL(r.url())
      const id = url.pathname.match(/^\/users\/(\d+)\/likes$/)?.[1]
      if (id) pages.push({ id, offset: url.searchParams.get('offset'), response: r })
    })
    const response = await page.goto('https://soundcloud.com/' + name + '/likes', { waitUntil: 'domcontentloaded' })
    if (!response.ok()) throw Error('Profile unavailable')
    const html = await response.text()
    const raw = html.match(/window\.__sc_hydration\s*=\s*(\[.*?\])\s*;?\s*<\/script>/s)?.[1]
    const user = JSON.parse(raw ?? '[]').find(item => item.hydratable === 'user')?.data
    const id = user?.urn?.match(/^soundcloud:users:(\d+)$/)?.[1]
    if (!id || user.permalink !== name) throw Error('Profile not found')
    const tracks = {}
    let cursor = null
    while (true) {
      for (let i = 0; !pages.length && i < 40; i++) {
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
        await page.waitForTimeout(500)
      }
      const part = pages.shift()
      if (!part || part.id !== id || (cursor !== null && part.offset !== cursor) || !part.response.ok())
        throw Error('Incomplete likes pagination')
      cursor = readPage(await part.response.json(), tracks)
      if (cursor === null) {
        if (user.likes_count > 0 && !Object.keys(tracks).length)
          throw Error('Unexpected empty collection')
        const displayName = user.username?.replace(/\s+/g, ' ').trim()
        return { id, tracks, ...(displayName && { displayName }) }
      }
    }
  } finally {
    clearTimeout(timer)
    await browser.close()
  }
}

export async function availability(track, request = fetch) {
  try {
    const get = url => request(url, { signal: AbortSignal.timeout(10000), redirect: 'manual' })
    const embed = await get('https://soundcloud.com/oembed?format=json&url=' + encodeURIComponent(track.url))
    if (embed.status === 200) return (await embed.json()).provider_name === 'SoundCloud' ? 'available' : 'unknown'
    if (embed.status !== 404) return 'unknown'
    const page = await get(track.url)
    if (page.status === 404) return 'missing'
    if (page.status !== 200) return 'unknown'
    const html = await page.text()
    if (html.includes('"hydratable":"sound"')) return 'available'
    return html.includes('window.__sc_hydration') && html.includes('SoundCloud - Hear the world') ? 'missing' : 'unknown'
  } catch {
    return 'unknown'
  }
}
