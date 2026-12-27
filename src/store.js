import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { BlobServiceClient } from '@azure/storage-blob'

export async function openStore(connection, dir = 'data') {
  let load, save
  if (connection) {
    const container = BlobServiceClient.fromConnectionString(connection).getContainerClient('monitor')
    await container.createIfNotExists()
    const blob = container.getBlockBlobClient('state.json')
    let etag
    load = async () => {
      try {
        const response = await blob.download()
        etag = response.etag
        const parts = []
        for await (const chunk of response.readableStreamBody) parts.push(chunk)
        return JSON.parse(Buffer.concat(parts).toString())
      } catch (e) {
        if (e.code !== 'BlobNotFound') throw e
      }
    }
    save = async text => {
      const result = await blob.uploadData(Buffer.from(text), {
        conditions: etag ? { ifMatch: etag } : { ifNoneMatch: '*' }
      })
      etag = result.etag
    }
  } else {
    await mkdir(dir, { recursive: true })
    const file = dir + '/state.json'
    load = async () => {
      try { return JSON.parse(await readFile(file, 'utf8')) }
      catch (e) { if (e.code !== 'ENOENT') throw e }
    }
    save = async text => {
      await writeFile(file + '.tmp', text, { mode: 0o600 })
      await rename(file + '.tmp', file)
    }
  }
  let state = await load() ?? { profiles: {}, queue: [] }
  let tail = Promise.resolve()
  return {
    read: () => state,
    change(fn) {
      const job = tail.then(async () => {
        const draft = structuredClone(state)
        const result = fn(draft)
        await save(JSON.stringify(draft))
        state = draft
        return result
      })
      tail = job.catch(() => {})
      return job
    }
  }
}
