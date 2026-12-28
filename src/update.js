import { Bot } from 'grammy'
import { devConfig } from './dev.js'

// Invoked by the VPS deployer after startup and host checks, never on a restart.
export async function notifyUpdate(env, sha, send) {
  const admin = devConfig(env)
  if (!admin) return
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Invalid release')
  const text = '✅ Бот обновлён на сервере\nВерсия ' + sha.slice(0, 7) + '\nМониторинг запущен.'
  await send(admin.id, text, {
    entities: [{
      type: 'text_link', offset: text.indexOf(sha.slice(0, 7)), length: 7,
      url: 'https://github.com/notroflguru/SoundcloudWatcherBot/commit/' + sha
    }],
    link_preview_options: { is_disabled: true }
  })
}

if (import.meta.main) {
  const api = new Bot(process.env.BOT_TOKEN).api
  notifyUpdate(process.env, process.argv[2], (...args) => api.sendMessage(...args))
    .catch(() => { console.error('Admin notification failed'); process.exitCode = 1 })
}
