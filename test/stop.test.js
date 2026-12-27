import test from 'node:test'
import assert from 'node:assert/strict'
import { Bot } from 'grammy'
import { installStop } from '../src/stop.js'

function setup() {
  const bot = new Bot('123:fake')
  bot.botInfo = {id:123,is_bot:true,username:'test_bot',first_name:'Test'}
  const state = {profiles:{demo:{name:'demo',key:'a',chats:[10,11]}},queue:[{chat:10},{chat:11}]}
  const store = {read:()=>state,change:async fn=>fn(state)}
  const chat = {type:'private',id:10}
  const from = {id:10}
  const date = Math.floor(Date.now()/1000)
  const calls = []
  let prompt
  bot.api.config.use(async (_,method,payload)=>{
    calls.push({method,...payload})
    if (method === 'sendMessage') {
      prompt = {chat,date,message_id:500+calls.length,text:payload.text,from:bot.botInfo}
      return {ok:true,result:prompt}
    }
    return {ok:true,result:true}
  })
  installStop(bot,store)
  const message = (id,text='/stop',time=date)=>bot.handleUpdate({update_id:id,message:{
    chat,from,date:time,message_id:id,text,entities:[{type:'bot_command',offset:0,length:text.length}]
  }})
  const click = (action,id=10)=>bot.handleUpdate({update_id:99,callback_query:{
    id:'abc',from:{id},message:prompt,data:'stop:'+action,chat_instance:'abc'
  }})
  return {state, calls, message, click}
}

test('stop requires consent, ignores foreign and reused buttons, and supports cancellation',async()=>{
  const {state,calls,message,click}=setup()
  await message(1)
  assert.deepEqual(calls[0].reply_markup.inline_keyboard.flat().map(b=>b.callback_data),['stop:yes','stop:cancel'])
  await click('yes',11)
  await click('cancel')
  await click('yes')
  assert.deepEqual(state.profiles.demo.chats,[10,11])
  assert.equal(state.queue.length,2)
  assert.equal(calls.some(c=>c.method.startsWith('delete')),false)
})

test('stale button cannot remove a new subscription and data-only confirmation keeps chat',async()=>{
  const {state,calls,message,click}=setup()
  await message(1)
  state.profiles.demo.key='b'
  await click('yes')
  assert.equal(state.queue.length,2)
  await message(3)
  await click('yes')
  assert.deepEqual(state.profiles.demo.chats,[11])
  assert.deepEqual(state.queue,[{chat:11}])
  assert.equal(calls.some(c=>c.method.startsWith('delete')),false)
})
