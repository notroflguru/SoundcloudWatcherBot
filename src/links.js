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

// Telegram offsets and JavaScript string indices both use UTF-16 code units.
export function telegramText(input) {
  const entities = []
  let text = ''
  let start = 0
  for (const match of input.matchAll(/https:\/\/(soundcloud\.com\/[\w-]+(?:\/[\w-]+)?)/g)) {
    text += input.slice(start, match.index)
    entities.push({ type: 'text_link', offset: text.length, length: match[1].length, url: match[0] })
    text += match[1]
    start = match.index + match[0].length
  }
  return { text: text + input.slice(start), entities, link_preview_options: { is_disabled: true } }
}
