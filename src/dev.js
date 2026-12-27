import { randomUUID } from 'node:crypto'
import { compare } from './monitor.js'
import { current, missingMessage, status } from './service.js'

export function devConfig(env) {
  const id = Number(env.ADMIN_ID)
  if (env.DEV_MODE !== 'true' || !/^[1-9]\d*$/.test(env.ADMIN_ID) || !Number.isSafeInteger(id)) return null
  function seconds(value, fallback) {
    const n = Number(value)
    return (Number.isInteger(n) && n >= 1 && n <= 3600 ? n : fallback) * 1000
  }
  return {
    id, interval: seconds(env.CHECK_INTERVAL_SECONDS, 60),
    confirmation: seconds(env.CONFIRMATION_INTERVAL_SECONDS, 30)
  }
}

export const isAdmin = (ctx, dev) => !!dev && ctx.chat?.type === 'private' &&
  ctx.chat.id === dev.id && ctx.from?.id === dev.id

export const devHelp = [
  '🛠 DEV_MODE',
  '/testmissing — проверить исчезновение тестового трека',
  '/testnotify — показать пример уведомления',
  '/forcecheck — проверить профиль без ожидания',
  '/retrymissing — перепроверить пропавшие треки без ожидания 30 минут',
  '/debug — состояние профиля и теста'
].join('\n')

function fakeTrack(name) {
  return { artist: 'DEV_MODE', title: 'Тестовый трек', url: 'https://soundcloud.com/' + name + '/missing-' + randomUUID() }
}

export function startTest(state, dev) {
  const p = current(state, dev.id)
  if (!p?.last) return 'Дождись первой успешной проверки профиля.'
  if (state.devTest) return 'Тест уже запущен. Прогресс в /debug.'
  state.devTest = {
    chat: dev.id, key: randomUUID(), due: 0, attempts: 0,
    previous: { id: p.id, tracks: { synthetic: fakeTrack(p.name) } }
  }
  return '🧪 Тест запущен. Проверю вымышленную ссылку дважды. Реальные лайки останутся без изменений.'
}

export function installDev(bot, store, dev, send) {
  bot.command(['testmissing','testnotify','forcecheck','retrymissing','debug'], async ctx => {
    if (!isAdmin(ctx,dev)) return
    const state = store.read()
    const p = current(state, dev.id)
    const command = ctx.message.text.split(/[@\s]/)[0]
    if (command === '/testnotify') {
      return send(ctx.api, dev.id, '🧪 Предпросмотр\n' + missingMessage(fakeTrack(p?.name || 'example')))
    }
    if (command === '/testmissing') return ctx.reply(await store.change(s => startTest(s,dev)))
    if (command === '/forcecheck' || command === '/retrymissing') {
      return ctx.reply(await store.change(s => {
        const live = current(s,dev.id)
        if (!live) return status(null)
        if (command === '/retrymissing') {
          const count = Object.keys(live.pending || {}).length
          if (!count) return 'Нет треков на перепроверке.'
          if (live.recheckBy === dev.id) return 'Перепроверка уже в очереди или выполняется.'
          live.recheckBy = dev.id
          live.due = 0
          return 'Запускаю перепроверку без ожидания. Треков в очереди — ' + count + '. Результат в /stats.'
        }
        if (live.due <= Date.now()) return 'Проверка уже в очереди или выполняется.'
        live.due = 0
        return 'Профиль поставлен в очередь без ожидания. Результат в /stats.'
      }))
    }
    const job = state.devTest
    const wait = job && Math.max(0, Math.ceil((job.due - Date.now()) / 1000))
    return send(ctx.api, dev.id, [
      status(p), 'Ошибок подряд — ' + (p?.errors || 0),
      'Мои уведомления в очереди — ' + state.queue.filter(m => m.chat === dev.id).length,
      'Интервал теста — ' + dev.interval/1000 + ' с, подтверждение от ' + dev.confirmation/1000 + ' с',
      job ? '🧪 Попыток — ' + job.attempts + ', подтверждений — ' +
        (job.previous.pending?.synthetic?.since != null ? 1 : 0) + '/2. До проверки — ' + wait + ' с' : 'Активных тестов нет.'
    ].join('\n'), p)
  })
}

export async function cleanDev(store, dev) {
  const stale = item => item && item.chat !== dev?.id
  const state = store.read()
  if (stale(state.devTest) || state.queue.some(m => m.dev && stale(m))) {
    await store.change(s => {
      if (stale(s.devTest)) delete s.devTest
      s.queue = s.queue.filter(m => !m.dev || !stale(m))
    })
  }
}

export async function runTestStep(store, dev, scan, check, clock = Date.now) {
  const state = store.read()
  const job = state.devTest
  if (!dev || job?.chat !== dev.id || job.due > clock()) return false
  const p = current(state, dev.id)
  let result
  try {
    const snapshot = await scan(p.name)
    result = await compare(job.previous, snapshot, clock(), check, dev.confirmation)
  } catch {
    // A failed scan is never proof that the synthetic track disappeared.
  }
  await store.change(s => {
    const live = s.devTest
    if (live?.key !== job.key) return
    live.attempts++
    const confirmed = result?.alerts[0]
    const available = result && !confirmed && !result.pending.synthetic
    if (confirmed || available || live.attempts >= 3) {
      const text = confirmed ? '🧪 Тест пройден\n' + missingMessage(confirmed)
        : available ? '🧪 Тест остановлен. SoundCloud считает ссылку доступной.'
        : '🧪 За три попытки не удалось подтвердить исчезновение. Проверь доступ к SoundCloud.'
      s.queue.push({ chat: dev.id, dev: true, key: randomUUID(), text, due: 0 })
      delete s.devTest
      return
    }
    // Never carry real tracks into the next test comparison.
    if (result) live.previous = { id: result.id, tracks: {}, pending: result.pending }
    live.due = clock() + Math.max(dev.interval, dev.confirmation)
  })
  return true
}
