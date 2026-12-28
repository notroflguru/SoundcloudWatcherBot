import { Bot } from 'grammy'
import { setTimeout as sleep } from 'node:timers/promises'
import { openStore } from './store.js'
import { cleanDev, devConfig, devHelp, installDev, isAdmin, runTestStep } from './dev.js'
import { availability, scan } from './soundcloud.js'
import { resolveProfile, telegramPages } from './links.js'
import { current, deliver, schedule, status, subscribe, sync } from './service.js'
import { installStop } from './stop.js'

export const commands = [
  { command: 'help', description: 'Показать список команд' },
  { command: 'stats', description: 'Посмотреть статистику лайков и проверок' },
  { command: 'check', description: 'Проверить лайки раньше' },
  { command: 'stop', description: 'Перестать отслеживать профиль и удалить данные' }
]
const help = commands.map(c => '/' + c.command + ' — ' + c.description).join('\n')
const intro = [
  'Пришли ссылку на профиль вида soundcloud.com/username или перешли весь текст из «Поделиться» в SoundCloud. Короткие ссылки on.soundcloud.com тоже подходят.',
  'Сохраню ID чата и сведения о видимых треках. Проверяю примерно каждые 30 минут. Если трек исчез и дважды недоступен по старой ссылке, пришлю уведомление.',
  help
].join('\n\n')
async function send(api, chat, input, profile) {
  for (const { text, ...options } of telegramPages(input, profile)) {
    await api.sendMessage(chat, text, options)
  }
}

export function createBot(token, store, dev = null) {
  const bot = new Bot(token)
  bot.use((ctx, next) => ctx.chat?.type === 'private' ? next() : undefined)
  installStop(bot, store)
  bot.command(['start','help'], ctx => {
    const text = ctx.hasCommand('start') ? intro : help
    return ctx.reply(isAdmin(ctx, dev) ? text + '\n\n' + devHelp : text)
  })
  installDev(bot, store, dev, send)
  bot.command('stats', ctx => {
    const profile = current(store.read(), ctx.chat.id)
    return send(ctx.api, ctx.chat.id, status(profile), profile)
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
    if (!name) return ctx.reply(intro)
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
  const dev = devConfig(process.env)
  if (process.env.DEV_MODE === 'true' && !dev) console.warn('DEV_MODE disabled: invalid ADMIN_ID')
  await cleanDev(store, dev)
  const bot = createBot(process.env.BOT_TOKEN, store, dev)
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
  await bot.start({ onStart: async () => {
    try {
      await bot.api.setMyCommands(commands)
      await bot.api.setMyCommands(commands, { language_code: 'ru' })
    } catch (e) {
      console.warn('Command menu update failed:', e.name)
    }
    console.log(dev ? 'Monitoring started (DEV_MODE)' : 'Monitoring started')
    void loop(async () => {
      if (await runTestStep(store,dev,scan,availability)) return true
      const p = Object.values(store.read().profiles).filter(p => p.due <= Date.now()).sort((a,b) => a.due-b.due)[0]
      if (!p) return false
      await sync(store,p,scan,availability,Date.now(),dev)
      return true
    })
    void loop(() => deliver(store,(id,text) => send(bot.api,id,text)))
  } }).finally(() => { running = false })
}
if (import.meta.main) main().catch(e => { console.error(e.message?.startsWith('Set BOT_TOKEN') ? e.message : 'Startup failed: ' + e.name); process.exitCode = 1 })
