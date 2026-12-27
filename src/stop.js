import { InlineKeyboard } from 'grammy'
import { current, detach } from './service.js'

const confirmFor = 5 * 60 * 1000

export function installStop(bot, store) {
  const prompts = new Map()
  setInterval(() => {
    const now = Date.now()
    for (const [chat, prompt] of prompts) if (prompt.until <= now) prompts.delete(chat)
  }, 60000).unref()

  bot.command('stop', async ctx => {
    const chat = ctx.chat.id
    const profile = current(store.read(), chat)
    const question = profile
      ? 'Перестать отслеживать ' + (profile.displayName || profile.name) + '?'
      : 'Активной подписки нет. Удалить оставшиеся данные чата?'
    const reply_markup = new InlineKeyboard()
      .text('Да, удалить данные', 'stop:yes').row()
      .text('Отмена', 'stop:cancel')
    const msg = await ctx.reply(question + '\n\nУдалю данные твоей подписки и очередь уведомлений. ' +
      'Действие необратимо.', { reply_markup })
    prompts.set(chat, { id: msg.message_id, key: profile?.key, until: Date.now() + confirmFor })
  })
  bot.callbackQuery(/^stop:(yes|cancel)$/, async ctx => {
    const chat = ctx.chat.id
    const prompt = prompts.get(chat)
    const expired = () => ctx.answerCallbackQuery('Подтверждение устарело. Отправь /stop ещё раз.')
    if (!prompt || prompt.until <= Date.now() || ctx.from.id !== chat ||
        prompt.id !== ctx.callbackQuery.message?.message_id) return expired()
    prompts.delete(chat)
    if (ctx.match[1] === 'cancel') {
      await ctx.answerCallbackQuery('Отменено')
      return ctx.editMessageText('Отменено. Все данные сохранены.')
    }
    const done = await store.change(s => {
      if (current(s, chat)?.key !== prompt.key) return false
      detach(s, chat)
      return true
    })
    if (!done) return expired()
    await ctx.answerCallbackQuery('Данные удалены').catch(() => {})
    return ctx.editMessageText('Данные подписки удалены. Уведомления отключены.')
  })
}
