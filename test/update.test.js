import test from 'node:test'
import assert from 'node:assert/strict'
import { notifyUpdate } from '../src/update.js'

test('only the configured developer receives the linked release SHA', async () => {
  const calls = []
  const send = (...args) => calls.push(args)
  const sha = 'a'.repeat(40)
  await notifyUpdate({DEV_MODE:'false',ADMIN_ID:'42'},sha,send)
  await notifyUpdate({DEV_MODE:'true'},sha,send)
  const env = {DEV_MODE:'true',ADMIN_ID:'42'}
  await assert.rejects(notifyUpdate(env,'bad',send))
  await notifyUpdate(env,sha,send)
  assert.equal(calls.length,1)
  const [id,text,options] = calls[0]
  assert.equal(id,42)
  const [link] = options.entities
  assert.equal(text.slice(link.offset,link.offset+link.length),sha.slice(0,7))
  assert.ok(link.url.endsWith('/'+sha))
})
