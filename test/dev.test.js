import test from 'node:test'
import assert from 'node:assert/strict'
import { createBot } from '../src/bot.js'
import { cleanDev, devConfig, runTestStep, startTest } from '../src/dev.js'
import { deliver, detach, sync } from '../src/service.js'

const dev = devConfig({ DEV_MODE:'true', ADMIN_ID:'10' })
function setup(config = dev) {
  const profile = { chats:[10,20], name:'example', id:'42', tracks:{real:{}}, last:1, due:Date.now()+60000 }
  const state = {profiles:{example:profile},queue:[]}
  const store = {read:()=>state, change:async fn=>fn(state)}
  const bot = createBot('123:fake',store,config)
  bot.botInfo = {id:123,is_bot:true,username:'test_bot',first_name:'Test'}
  const replies = []
  bot.api.config.use(async (_,method,payload)=>{
    assert.equal(method,'sendMessage')
    replies.push(payload.text)
    return {ok:true,result:true}
  })
  const command = (text,id=10,chat=id,type='private') => bot.handleUpdate({update_id:1,message:{
    message_id:1,date:1,chat:{type,id:chat},from:{id},text,
    entities:[{type:'bot_command',offset:0,length:text.length}]
  }})
  return {state,store,profile,command,replies}
}

test('developer commands require explicit enablement, exact sender and private chat',async()=>{
  for (const env of [{ADMIN_ID:'10'},{DEV_MODE:'true'},{DEV_MODE:'true',ADMIN_ID:'10x'}])
    assert.equal(devConfig(env),null)
  for (const config of [null,dev]) {
    const {command,replies,state}=setup(config)
    const before = structuredClone(state)
    for (const name of ['/debug','/testmissing','/testnotify','/forcecheck','/retrymissing']) {
      if (!config) await command(name)
      await command(name,20)
      await command(name,20,10)
      await command(name,10,20)
      await command(name,10,10,'group')
    }
    assert.deepEqual(replies,[])
    assert.deepEqual(state,before)
    await command('/help',20)
    assert.doesNotMatch(replies[0],/testmissing/)
  }
})

test('preview, debug and manual check work for the owner',async()=>{
  const {command,replies,profile}=setup()
  await command('/help')
  await command('/testnotify')
  await command('/debug')
  await command('/forcecheck')
  assert.match(replies[0],/testmissing/)
  assert.match(replies[1],/Предпросмотр/)
  assert.match(replies[2],/Активных тестов нет/)
  assert.equal(profile.due,0)
})

const snapshot = async () => ({id:'42',tracks:{real:{}}})
const track = { artist:'Test', title:'Rain', url:'https://soundcloud.com/test/rain' }

test('forced recheck bypasses only the delay, consumes the request and alerts once per subscriber', async()=>{
  const {store,command,profile,state,replies}=setup()
  const due = profile.due
  await command('/retrymissing')
  assert.match(replies[0],/Нет треков/)
  assert.equal(profile.due,due)
  profile.pending = {lost:{track,since:1000}}
  await command('/retrymissing')
  await command('/retrymissing')
  assert.match(replies[2],/уже в очереди/)
  assert.equal(profile.due,0)
  let probes = 0
  const check = async()=>{ probes++; return 'missing' }
  await sync(store,profile,snapshot,check,2000,dev)
  assert.equal(profile.recheckBy,undefined)
  assert.deepEqual(profile.pending,{})
  await sync(store,profile,snapshot,check,2000000,dev)
  assert.equal(probes,1)
  assert.deepEqual(state.queue.map(m=>m.chat),[10,20])
})

test('forced recheck respects relikes, uncertain responses and first observations', async()=>{
  const {store,command,profile,state}=setup()
  profile.pending={real:{track,since:1},lost:{track},unknown:{track:{...track,title:'unknown'},since:1}}
  await command('/retrymissing')
  await sync(store,profile,snapshot,async t=>t.title==='unknown'?'unknown':'missing',2000,dev)
  assert.equal(profile.pending.real,undefined)
  assert.equal(profile.pending.lost.since,2000)
  assert.equal(profile.pending.unknown.since,1)
  assert.deepEqual(state.queue,[])
})

test('a request during a scan survives until the next cycle, disabled mode ignores it',async()=>{
  const {store,command,profile,state}=setup()
  profile.pending={lost:{track,since:1}}
  let calls=0
  const check=async()=>{calls++;return 'missing'}
  await sync(store,profile,async()=>{await command('/retrymissing');return snapshot()},check,100,dev)
  assert.equal(profile.due,0)
  await sync(store,profile,snapshot,check,200,null)
  assert.equal(calls,0)
  assert.equal(profile.recheckBy,undefined)
  assert.deepEqual(state.queue,[])
})

test('synthetic disappearance uses two probes, preserves shared data and delivers only to owner',async()=>{
  const {store,command,state,replies}=setup()
  const profiles=structuredClone(state.profiles)
  await command('/testmissing')
  await command('/testmissing')
  assert.match(replies[1],/уже запущен/)
  let probes = 0
  const check = async t=>{
    assert.match(t.url,/example\/missing-/)
    probes++
    return 'missing'
  }
  const step = now=>runTestStep(store,dev,async()=>({id:'42',tracks:{other:{}}}),check,()=>now)
  await step(1000)
  assert.equal(await step(60999),false)
  assert.equal(state.queue.length,0)
  await step(61000)
  assert.equal(probes,2)
  assert.deepEqual(state.profiles,profiles)
  assert.equal(state.devTest,undefined)
  assert.equal(state.queue.length,1)
  const sent=[]
  await deliver(store,async (chat,text)=>sent.push([chat,text]))
  assert.equal(sent[0][0],10)
  assert.match(sent[0][1],/Тест пройден/)
})

test('unknown probes never pass, disabling dev removes test messages only',async()=>{
  const {store,state}=setup()
  startTest(state,dev)
  for (const t of [1,60001,120001])
    await runTestStep(store,dev,async()=>({id:'42',tracks:{}}),async()=>'unknown',()=>t)
  assert.match(state.queue[0].text,/не удалось/)
  state.queue.push({chat:20})
  startTest(state,dev)
  await cleanDev(store,null)
  assert.deepEqual(state.queue,[{chat:20}])
  assert.equal(state.devTest,undefined)
})

test('stop during a scan cancels the test even when the profile has another subscriber',async()=>{
  const {store,state}=setup()
  startTest(state,dev)
  await runTestStep(store,dev,async()=>{
    detach(state,10)
    return {id:'42',tracks:{}}
  },async()=>'missing')
  assert.equal(state.devTest,undefined)
  assert.deepEqual(state.queue,[])
})
