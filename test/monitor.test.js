import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { profileName, availability, readPage } from '../src/soundcloud.js'
import { compare, interval } from '../src/monitor.js'
import { createBot } from '../src/bot.js'
import { openStore } from '../src/store.js'
import { current, deliver, detach, schedule, status, subscribe, sync } from '../src/service.js'

test('check shows both countdowns until the exact cooldown boundary', () => {
  const attempt = 1000000
  const p = { chats:[1], name:'test', attempt, due:attempt + interval }
  const state = { profiles:{test:p} }
  const reply = schedule(state,1,attempt + 123456)
  assert.match(reply,/27 мин 57 с/)
  assert.match(reply,/2 мин 57 с/)
  assert.match(schedule(state,1,attempt + 299999),/0 мин 01 с/)
  assert.match(status(p,attempt + 300000),/25 мин 00 с/)
  assert.equal(p.due,attempt + interval)
  assert.match(schedule(state,1,attempt + 300000),/30 мин 00 с/)
  assert.equal(p.due,0)
  assert.match(schedule(state,1,attempt + 300001),/уже в очереди/)
})

const track = { title:'X', artist:'A', url:'https://soundcloud.com/test/song' }
const full = { id:'12', tracks:{ one:track } }
const empty = { id:'12', tracks:{} }
const missing = async () => 'missing'
const never = () => assert.fail('Unexpected probe')

test('accepts profiles only', () => {
  assert.equal(profileName('https://m.soundcloud.com/Test-1/likes?x=z'),'test-1')
  for (const bad of ['https://soundcloud.com.evil/a','soundcloud.com/a/sets/b','https://127.0.0.1/a','soundcloud.com/../x','soundcloud.com/a/song'])
    assert.equal(profileName(bad),undefined)
})
test('pagination excludes playlists and fails closed on unknown formats', () => {
  const tracks = {}
  const item = {track:{urn:'soundcloud:tracks:1',title:'X',permalink_url:track.url}}
  const page = {collection:[item,{playlist:{}}],next_href:null}
  assert.equal(readPage(page, tracks),null)
  assert.equal(Object.keys(tracks).length,1)
  assert.throws(()=>readPage(page,tracks))
  assert.throws(()=>readPage({collection:[]},{}))
  assert.throws(()=>readPage({collection:[{}],next_href:null},{}))
})
test('initial snapshot and rename do not alert',async()=>{
  const first = await compare(null,full,1,never)
  const renamed = await compare(first,{id:'12',tracks:{one:{...track,title:'renamed'}}},2,never)
  assert.deepEqual(renamed.alerts,[])
  await assert.rejects(compare(first,{...empty,id:'13'},2,never))
})
test('manual unlike of a reachable track is silent',async()=>{
  const result = await compare(full,empty,1,async()=> 'available')
  assert.deepEqual(result.pending,{})
  assert.deepEqual(result.alerts,[])
})
test('two separated missing checks, only one alert',async()=>{
  const a = await compare(full,empty,1,missing)
  const b = await compare(a,empty,100,never)
  assert.deepEqual(b.alerts,[])
  const c = await compare(b,empty,1+interval,missing)
  assert.deepEqual(c.alerts,[track])
  assert.deepEqual((await compare(c,empty,1+2*interval,never)).alerts,[])
})
test('transient errors and reliking do not alert',async()=>{
  const a = await compare(full,empty,1,missing)
  const b = await compare(a,empty,1+interval,async()=> 'unknown')
  assert.deepEqual(b.alerts,[])
  const c = await compare(b,full,2+interval,never)
  assert.deepEqual(c.pending,{})
})
test('mass disappearance waits for another scan',async()=>{
  const previous = {id:'12',tracks:Object.fromEntries(Array.from({length:10},(_,i)=>[i,track]))}
  const a = await compare(previous,empty,1,never)
  assert.equal(a.mass,true)
  assert.deepEqual((await compare(a,previous,interval,never)).pending,{})
})
test('oEmbed must agree with the track page, errors stay unknown',async()=>{
  const probe = (...responses) => availability(track, async()=>responses.shift())
  const res = (status,text='') => new Response(text,{status})
  assert.equal(await probe(res(429)),'unknown')
  assert.equal(await probe(res(404),res(200,'captcha')),'unknown')
  assert.equal(await probe(res(404),res(200,'"hydratable":"sound"')),'available')
  assert.equal(await probe(res(404),res(404)),'missing')
  assert.equal(await probe(res(200,'{"provider_name":"SoundCloud"}')),'available')
})
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(),'likes-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}
test('only the third consecutive failure alerts and stats retain the last success',async t=>{
  const store = await openStore(null,await temp(t))
  await store.change(s=>subscribe(s,1,'test'))
  const profile = ()=>current(store.read(),1)
  const fail = async()=>{ throw Error('network') }
  const run = (i,scan=fail)=>sync(store,profile(),scan,never,i*interval)
  assert.match(status(profile()),/Последняя успешная проверка — ещё не было/)
  await run(1,async()=>full)
  await deliver(store,async()=>{})
  for (const i of [2,3,4,5]) {
    await run(i)
    assert.equal(store.read().queue.length,i<4 ? 0 : 1)
    assert.match(status(profile()),/Последняя успешная проверка — 1970-01-01 00:30 UTC/)
    assert.doesNotMatch(status(profile()),/Не удалось/)
  }
  assert.match(store.read().queue[0].text,/Три раза подряд/)
  await run(6,async()=>full)
  assert.equal(profile().last,6*interval)
  assert.equal(profile().errors,0)
  for (const i of [7,8,9]) {
    await run(i)
    assert.equal(store.read().queue.length,i<9 ? 1 : 2)
  }
})
test('a new profile sends only the cancellation notice on the third failure',async t=>{
  const store = await openStore(null,await temp(t))
  await store.change(s=>subscribe(s,1,'test'))
  for (const i of [1,2,3]) {
    await sync(store,current(store.read(),1),async()=>{throw Error('network')},never,i*interval)
    assert.equal(store.read().queue.length,i<3 ? 0 : 1)
  }
  assert.equal(current(store.read(),1),undefined)
  assert.match(store.read().queue[0].text,/Подписка отменена/)
})
test('shared profile, incomplete scan, persistent queue, retry and deletion',async t=>{
  const dir = await temp(t)
  let store = await openStore(null,dir)
  await Promise.all([1,2].map(chat=>store.change(s=>subscribe(s,chat,'test'))))
  assert.equal(Object.keys(store.read().profiles).length,1)
  await sync(store,current(store.read(),1),async()=>full,never,100)
  store = await openStore(null,dir)
  assert.equal(store.read().queue.length,2)
  for (const time of [200,300,400])
    await sync(store,current(store.read(),1),async()=>{throw Error('network')},never,time)
  assert.deepEqual(current(store.read(),1).tracks,full.tracks)
  await store.change(s=>detach(s,1))
  assert.equal(store.read().queue.length,2)
  await deliver(store,async()=>{throw Error('retry')},100)
  assert.equal(store.read().queue.length,2)
  await deliver(store,async()=>{},200)
  assert.equal(store.read().queue.length,1)
  await deliver(store,async()=>{throw {error_code:403}},80000)
  assert.deepEqual(store.read(),{profiles:{},queue:[]})
})
test('Telegram private chat flow without real network',async t=>{
  const store = await openStore(null,await temp(t))
  const bot = createBot('123:fake',store)
  bot.botInfo = {id:123,is_bot:true,username:'test_bot',first_name:'Test'}
  const replies=[]
  const entities=[]
  bot.api.config.use(async(_,method,payload)=>{
    assert.equal(method,'sendMessage')
    replies.push(payload.text)
    entities.push(payload.entities)
    return {ok:true,result:true}
  })
  const message = text=>bot.handleUpdate({update_id:1,message:{
    message_id:1,date:1,chat:{type:'private',id:10},from:{id:10},text,
    entities:text.startsWith('/')?[{type:'bot_command',offset:0,length:text.length}]:[]
  }})
  await message('/start')
  await message('Check out test on #SoundCloud\nhttps://soundcloud.com/test?ref=clipboard&p=a')
  await message('/stats')
  const last = Date.UTC(2026, 11, 27, 23, 45, 37, 123)
  await sync(store,current(store.read(),10),async()=>({...full,displayName:'jan?'}),never,last)
  await message('/stats')
  await message('soundcloud.com/test')
  await sync(store,current(store.read(),10),async()=>({...full,displayName:'🎧 DJ'}),never,last + interval)
  await message('/stats')
  await message('/check')
  await message('/stop')
  assert.equal(replies.length,8)
  assert.match(replies[2],/soundcloud.com\/test/)
  assert.match(replies[3],/^jan\?\n/)
  assert.match(replies[4],/^jan\?\n/)
  assert.equal(entities[2].length,1)
  assert.deepEqual(entities[3][0], {type:'text_link',offset:0,length:4,url:'https://soundcloud.com/test'})
  const fallback = '2026-12-27 23:45 UTC'
  assert.deepEqual(entities[3][1], {
    type:'date_time',offset:replies[3].indexOf(fallback),length:fallback.length,
    unix_time:Math.floor(last / 1000), date_time_format:'dt'
  })
  assert.deepEqual(entities[4],entities[3])
  assert.match(replies[5],/^🎧 DJ\n/)
  assert.equal(entities[5][0].length, '🎧 DJ'.length)
  assert.equal(entities[5][1].offset,replies[5].indexOf('2026-12-28 00:15 UTC'))
  assert.ok(replies.every(text => !text.includes('https://')))
  assert.equal(current(store.read(),10).name,'test')
})
test('cancellation during an active scan never recreates a subscription',async t=>{
  const store = await openStore(null,await temp(t))
  await store.change(s=>subscribe(s,1,'test'))
  await sync(store,current(store.read(),1),async()=>{
    await store.change(s=>detach(s,1))
    return full
  },never)
  assert.deepEqual(store.read(),{profiles:{},queue:[]})
})
test('confirmed disappearance reaches the subscriber once across restarts',async t=>{
  const dir = await temp(t)
  let store = await openStore(null,dir)
  await store.change(s=>subscribe(s,1,'test'))
  await sync(store,current(store.read(),1),async()=>full,never,100)
  await deliver(store,async()=>{})
  for (const i of [1,2,3]) {
    store = await openStore(null,dir)
    await sync(store,current(store.read(),1),async()=>empty,missing,100+i*interval)
  }
  assert.equal(store.read().queue.length,1)
  assert.ok(store.read().queue[0].text.includes(track.url))
})
