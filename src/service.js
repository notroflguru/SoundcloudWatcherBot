import { randomUUID } from 'node:crypto'
import { compare, interval } from './monitor.js'
import { utcLabel } from './links.js'

export const current = (state, chat) => Object.values(state.profiles).find(p => p.chats.includes(chat))
const count = p => Object.keys(p.tracks || {}).length
const cooldown = 5 * 60_000
function duration(ms) {
  const seconds = Math.ceil(ms / 1000)
  return Math.floor(seconds / 60) + ' мин ' + String(seconds % 60).padStart(2, '0') + ' с'
}

function timing(p, now) {
  if (p.due <= now) return 'Проверка уже в очереди или выполняется.'
  const wait = p.attempt + cooldown - now
  return '⏱ До автопроверки — ' + duration(p.due - now) + '\n' +
    (wait > 0 ? 'Повторить /check можно через ' + duration(wait) : 'Ручная проверка доступна.')
}

export function status(p, now = Date.now()) {
  if (!p) return 'Пришли ссылку на профиль SoundCloud.'
  const time = p.last ? utcLabel(p.last) : 'ожидается'
  const pending = Object.values(p.pending || {})
  return ['https://soundcloud.com/' + p.name, 'Видимых треков в лайках — ' + count(p),
    'На перепроверке — ' + pending.length,
    ...pending.map(({ track }) => '• ' + track.url),
    'Последняя проверка — ' + time,
    timing(p, now), p.errors ? 'Не удалось прочитать лайки. Повторю автоматически.' : ''].filter(Boolean).join('\n')
}

export function detach(state, chat) {
  if (state.devTest?.chat === chat) delete state.devTest
  state.queue = state.queue.filter(m => m.chat !== chat)
  const p = current(state, chat)
  if (!p) return
  if (p.recheckBy === chat) delete p.recheckBy
  p.chats = p.chats.filter(c => c !== chat)
  if (!p.chats.length) delete state.profiles[p.name]
}

export function subscribe(state, chat, name) {
  const old = current(state, chat)
  if (old) return old.name === name ? status(old) : 'Сначала отключи текущий профиль командой /stop.'
  if (!Object.hasOwn(state.profiles, name)) {
    if (Object.keys(state.profiles).length >= 100) return 'Сейчас нет свободных мест.'
    state.profiles[name] = { name, key: randomUUID(), chats: [], due: 0 }
  }
  const p = state.profiles[name]
  p.chats.push(chat)
  return p.last ? status(p) : 'Профиль в очереди. Сообщу, когда получу первый список лайков.'
}

export function schedule(state, chat, now) {
  const p = current(state, chat)
  if (!p) return status(p)
  if (p.due <= now || now < p.attempt + cooldown) return timing(p, now)
  p.due = 0
  return 'Проверка в очереди. Результат появится в /stats.\n⏱ Следующая автопроверка — через ' +
    duration(interval) + ' после запуска этой проверки.'
}

export function notify(state, p, text) {
  for (const chat of p.chats) state.queue.push({ chat, text, key: randomUUID(), due: 0 })
}

export function missingMessage(t) {
  return '⚠️ Трек исчез из лайков и дважды не открылся по прежней ссылке.\n\n' +
    (t.artist + ' — ' + t.title).slice(0,600) + '\n' + t.url + '\n\nПричина неизвестна. Возможно, изменился адрес.'
}

export async function sync(store, p, scan, check, now = Date.now(), dev = null) {
  const requestedBy = p.recheckBy
  const force = dev && requestedBy === dev.id && p.chats.includes(dev.id)
  let result
  try {
    result = await compare(p, await scan(p.name), now, check, force ? 0 : interval)
  } catch (err) {
    console.warn('Scan failed:', err.name)
  }
  await store.change(state => {
    const live = state.profiles[p.name]
    if (live?.key !== p.key) return
    live.attempt = now
    // Keep requests received while a regular scan was running.
    if (live.recheckBy === requestedBy) delete live.recheckBy
    live.due = live.recheckBy ? 0 : now + interval
    if (!result) {
      live.errors = (live.errors || 0) + 1
      if (!live.last && live.errors >= 3) {
        const chats = live.chats
        for (const chat of chats) detach(state, chat)
        notify(state, { chats }, 'Три попытки загрузить профиль не удались. Подписка отменена. Проверь ссылку и отправь её заново.')
        return
      }
      if (live.errors === 1) notify(state, live, 'Не удалось получить полный список лайков. Проверь ссылку в /stats. Повторю через 30 минут. Чтобы отключить профиль, отправь /stop.')
      return
    }
    const { alerts, ...snapshot } = result
    Object.assign(live, snapshot, { last: now, errors: 0 })
    if (!p.last) notify(state, live, 'Слежу за лайками. В первом списке ' + count(live) + ' треков. Плейлисты исключены.')
    for (const t of alerts) notify(state, live, missingMessage(t))
  })
}

export async function deliver(store, send, now = Date.now()) {
  const msg = store.read().queue.find(m => m.due <= now)
  if (!msg) return false
  let failure
  try { await send(msg.chat, msg.text) }
  catch (e) { failure = e }
  await store.change(s => {
    if (failure?.error_code === 403) return detach(s, msg.chat)
    const item = s.queue.find(m => m.key === msg.key)
    if (!item) return
    if (!failure || failure.error_code === 400) s.queue = s.queue.filter(m => m !== item)
    else item.due = now + Math.max(60, failure.parameters?.retry_after || 0) * 1000
  })
  return true
}
