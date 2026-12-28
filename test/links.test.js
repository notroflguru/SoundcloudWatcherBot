import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveProfile, telegramText, telegramPages } from '../src/links.js'
import { status } from '../src/service.js'

test('stats links pending tracks by artist and title and keeps local time formatting', () => {
  const profile = {name:'user',displayName:'🎧 jan?',last:123456,due:0,pending:{
    a:{track:{artist:'Павел',title:'Rain 🎵',url:'https://soundcloud.com/test/rain'}},
    b:{track:{artist:'',title:'Mix & More',url:'https://soundcloud.com/test/mix'}}
  }}
  const [page] = [...telegramPages(status(profile),profile)]
  assert.ok(page.text.includes('На перепроверке — 2\n• Павел — Rain 🎵\n• Неизвестный исполнитель — Mix & More\n'))
  const labels = page.entities.map(e=>page.text.slice(e.offset,e.offset+e.length))
  assert.deepEqual(labels,['🎧 jan?','Павел — Rain 🎵','Неизвестный исполнитель — Mix & More','1970-01-01 00:02 UTC'])
  assert.equal(page.entities[1].url,profile.pending.a.track.url)
  assert.equal(page.entities[2].url,profile.pending.b.track.url)
})

test('stats splits long queues without dropping or breaking links',()=>{
  const profile = {name:'user',due:0,pending:{}}
  for(let i=0;i<220;i++) profile.pending[i]={track:{
    artist:'DJ', title:'🎶'.repeat(i<100?1:40)+i, url:'https://soundcloud.com/dj/song-'+i
  }}
  const pages = [...telegramPages(status(profile),profile)]
  assert.ok(pages.every(p=>p.text.length<=4096 && p.entities.length<=95))
  const labels = pages.flatMap(p=>p.entities.map(e=>p.text.slice(e.offset,e.offset+e.length)))
  assert.deepEqual(labels.slice(1),Object.values(profile.pending).map(({track})=>'DJ — '+track.title))
})

test('mobile share messages, tracking parameters and Markdown', async () => {
  const link = 'https://soundcloud.com/example-123?ref=clipboard&p=a&si=test&utm_source=clipboard'
  for (const text of [link, 'Check out jan? on #SoundCloud\n' + link, '[' + link + '](' + link + ')', '🎶 soundcloud.com/example-123.']) {
    assert.equal(await resolveProfile(text, () => assert.fail()), 'example-123')
  }
})

test('short link preserves code case and discards tracking', async () => {
  const text = 'Check out user on #SoundCloud\nhttps://on.soundcloud.com/AbC123?si=example'
  const name = await resolveProfile(text, async (url, opts) => {
    assert.equal(url, 'https://on.soundcloud.com/AbC123')
    assert.equal(opts.redirect, 'manual')
    return Response.redirect('https://soundcloud.com/user?utm_campaign=social_sharing')
  })
  assert.equal(name, 'user')
})

test('never follow foreign redirects, reject tracks and bound redirect loops', async () => {
  const short = 'on.soundcloud.com/AbC'
  for (const target of ['http://127.0.0.1/x','https://soundcloud.com.evil/a','https://soundcloud.com/a/song','https://evil.org/?url=https://soundcloud.com/user']) {
    let calls = 0
    assert.equal(await resolveProfile(short, async () => { calls++; return Response.redirect(target) }), undefined)
    assert.equal(calls, 1)
  }
  let calls = 0
  assert.equal(await resolveProfile(short, async () => { calls++; return Response.redirect('https://' + short) }), undefined)
  assert.equal(calls, 3)
  await assert.rejects(resolveProfile(short, async () => new Response(null,{status:404})))
})

test('clickable profile and track labels use UTF-16 offsets after emoji', () => {
  const result = telegramText('🎵 https://soundcloud.com/example\nhttps://soundcloud.com/example/song')
  assert.equal(result.text,'🎵 soundcloud.com/example\nsoundcloud.com/example/song')
  assert.equal(result.entities.length,2)
  for (const e of result.entities) {
    assert.equal(e.type,'text_link')
    assert.equal('https://' + result.text.slice(e.offset,e.offset+e.length),e.url)
  }
})
