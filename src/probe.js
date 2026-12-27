import { scan, availability } from './soundcloud.js'
import { resolveProfile } from './links.js'
const name = await resolveProfile(process.argv.slice(2).join(' '))
if (!name) throw Error('Pass a SoundCloud profile URL')
const { id, tracks } = await scan(name)
console.log({ name, id, count: Object.keys(tracks).length })
const sample = Object.values(tracks)[0]
if (sample) console.log('First track:', await availability(sample))
console.log('Invalid path:', await availability({ url: 'https://soundcloud.com/' + name + '/missing-7d1497df80f3' }))
