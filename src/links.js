// Match standalone links, including Telegram share text and Markdown wrappers.
function candidate(input) {
  const found = input.match(/(?:^|[\s([<"'«])((?:https?:\/\/)?(?:(?:www|m|on)\.)?soundcloud\.com\/[^\s<>"'«»\])]+)/i)
  return found?.[1].replace(/[.,!;:]+$/, '')
}

function direct(link) {
  const match = link?.match(/^(?:https?:\/\/)?(?:(?:www|m)\.)?soundcloud\.com\/([\w-]{1,100})(?:\/likes)?\/?(?:[?#].*)?$/i)
  const name = match?.[1].toLowerCase()
  return name === '__proto__' ? undefined : name
}

export function profileName(input) {
  return direct(candidate(input))
}

export async function resolveProfile(input, request = fetch) {
  let link = candidate(input)
  const signal = AbortSignal.timeout(15000)
  for (let hop = 0; hop < 3; hop++) {
    const code = link?.match(/^(?:https?:\/\/)?on\.soundcloud\.com\/([\w-]{1,128})\/?(?:[?#].*)?$/i)?.[1]
    if (!code) return direct(link)
    const url = 'https://on.soundcloud.com/' + code
    const res = await request(url, { redirect: 'manual', signal })
    await res.body?.cancel()
    const location = res.headers.get('location')
    if (!location || ![301,302,303,307,308].includes(res.status)) throw Error('Short link unavailable')
    link = new URL(location, url).href
  }
  return direct(link)
}

export function utcLabel(ms) {
  return new Date(ms).toISOString().slice(0,16).replace('T',' ') + ' UTC'
}

// Telegram offsets and JavaScript string indices both use UTF-16 code units.
export function telegramText(input, profile) {
  const entities = []
  let text = ''
  let start = 0
  for (const match of input.matchAll(/https:\/\/(soundcloud\.com\/[\w-]+(?:\/[\w-]+)?)/g)) {
    text += input.slice(start, match.index)
    const label = profile?.displayName && match[1] === 'soundcloud.com/' + profile.name
      ? profile.displayName : match[1]
    entities.push({ type: 'text_link', offset: text.length, length: label.length, url: match[0] })
    text += label
    start = match.index + match[0].length
  }
  text += input.slice(start)
  // Keep the UTC label as a fallback for clients without date_time support.
  const label = profile?.last && utcLabel(profile.last)
  const offset = label ? text.lastIndexOf(label) : -1
  if (offset > text.indexOf('\n') && offset >= 0) {
    entities.push({
      type: 'date_time', offset, length: label.length,
      unix_time: Math.floor(profile.last / 1000), date_time_format: 'dt'
    })
  }
  return { text, entities, link_preview_options: { is_disabled: true } }
}
