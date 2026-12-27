import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveProfile, telegramText } from '../src/links.js'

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
