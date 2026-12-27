import { Bot } from 'grammy'
import { setTimeout as sleep } from 'node:timers/promises'
import { openStore } from './store.js'
import { availability, scan } from './soundcloud.js'
import { resolveProfile, telegramText } from './links.js'
import { current, deliver, detach, schedule, status, subscribe, sync } from './service.js'

const help = [
  'Пришли ссылку на профиль вида soundcloud.com/username или перешли весь текст из «Поделиться» в SoundCloud. Короткие ссылки on.soundcloud.com тоже подходят.',
  'Сохраню ID чата и сведения о видимых треках. Проверяю примерно каждые 30 минут. Если трек исчез и дважды недоступен по старой ссылке, пришлю уведомление.',
  '/stats — профиль и время до проверки\n/check — проверить раньше или узнать, сколько ждать\n/stop — удалить подписку и данные чата'
].join('\n\n')
function send(api, chat, input, profile) {
  const { text, ...options } = telegramText(input, profile)
  return api.sendMessage(chat, text, options)
}

export function createBot(token, store) {
  const bot = new Bot(token)
  bot.use((ctx, next) => ctx.chat?.type === 'private' ? next() : undefined)
  bot.command(['start','help'], ctx => ctx.reply(help))
  bot.command('stats', ctx => {
    const profile = current(store.read(), ctx.chat.id)
    return send(ctx.api, ctx.chat.id, status(profile), profile)
  })
  bot.command('stop', async ctx => {
    await store.change(s => detach(s, ctx.chat.id))
    await ctx.reply('Подписка отключена. Данные чата удалены.')
  })
  bot.command('check', async ctx => ctx.reply(await store.change(s => schedule(s, ctx.chat.id, Date.now()))))
  bot.on('message:text', async ctx => {
    const hidden = ctx.message.entities?.find(e => e.type === 'text_link')?.url
    let name
    try {
      name = await resolveProfile(ctx.message.text + '\n' + (hidden || ''))
    } catch {
      return ctx.reply('Не удалось открыть короткую ссылку. Попробуй ещё раз или пришли прямую ссылку вида soundcloud.com/username.')
    }
    if (!name) return ctx.reply(help)
    const reply = await store.change(s => subscribe(s,ctx.chat.id,name))
    await send(ctx.api, ctx.chat.id, reply, current(store.read(), ctx.chat.id))
  })
  bot.catch(err => console.error('Update failed:', err.error.name))
  return bot
}

async function main() {
  if (!process.env.BOT_TOKEN) throw Error('Set BOT_TOKEN in .env')
  if (process.env.CONTAINER_APP_NAME && !process.env.AZURE_STORAGE_CONNECTION_STRING)
    throw Error('Azure storage is required in Container Apps')
  const store = await openStore(process.env.AZURE_STORAGE_CONNECTION_STRING)
  const bot = createBot(process.env.BOT_TOKEN, store)
  let running = true
  async function loop(task) {
    while (running) {
      try { await sleep(await task() ? 1000 : 3000) }
      catch (e) {
        console.error('Worker failed:', e.name)
        await sleep(15000)
      }
    }
  }
  const stop = () => { running = false; if (bot.isRunning()) void bot.stop() }
  process.once('SIGTERM',stop)
  process.once('SIGINT',stop)
  await bot.start({ onStart: () => {
    console.log('Monitoring started')
    void loop(async () => {
      const p = Object.values(store.read().profiles).filter(p => p.due <= Date.now()).sort((a,b) => a.due-b.due)[0]
      if (!p) return false
      await sync(store,p,scan,availability)
      return true
    })
    void loop(() => deliver(store,(id,text) => send(bot.api,id,text)))
  } }).finally(() => { running = false })
}
if (import.meta.main) main().catch(e => { console.error(e.message?.startsWith('Set BOT_TOKEN') ? e.message : 'Startup failed: ' + e.name); process.exitCode = 1 })
