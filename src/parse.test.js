import test from 'node:test'
import assert from 'node:assert/strict'
import { parse, isPageLoad, isBot, createDemuxer, createLineSplitter } from './parse.js'

const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const line = (path, status = 200, agent = chrome, method = 'GET') =>
  `203.0.113.7 - - [08/Dec/2026:14:02:11 +0000] "${method} ${path} HTTP/1.1" ${status} 612 "https://example.com/" "${agent}" "-"`

test('parses an nginx access line', () => {
  assert.deepEqual(parse(line('/')), {
    ip: '203.0.113.7',
    time: '08/Dec/2026:14:02:11 +0000',
    method: 'GET',
    path: '/',
    status: 200,
    referrer: 'https://example.com/',
    agent: chrome,
  })
})

test('ignores lines that are not access lines', () => {
  assert.equal(parse('2026/12/08 14:02:11 [notice] 1#1: start worker processes'), null)
  assert.equal(parse(''), null)
})

test('counts pages but not files', () => {
  const page = (p, s) => isPageLoad(parse(line(p, s)))
  assert.equal(page('/'), true)
  assert.equal(page('/about'), true)
  assert.equal(page('/about?x=1.2'), true)
  assert.equal(page('/index.html'), true)
  assert.equal(page('/', 304), true)
  assert.equal(page('/assets/index-abc.js'), false)
  assert.equal(page('/models/Tent3.glb'), false)
  assert.equal(page('/favicon.ico'), false)
  assert.equal(page('/api/health'), false)
  assert.equal(page('/missing', 404), false)
  assert.equal(isPageLoad(parse(line('/', 200, chrome, 'HEAD'))), false)
})

test('spots bots', () => {
  assert.equal(isBot(parse(line('/'))), false)
  assert.equal(isBot(parse(line('/', 200, 'Mozilla/5.0 (compatible; Googlebot/2.1)'))), true)
  assert.equal(isBot(parse(line('/', 200, 'curl/8.4.0'))), true)
  assert.equal(isBot(parse(line('/', 200, '-'))), true)
})

test('splits docker log frames and lines across chunk boundaries', () => {
  const frame = (text) => {
    const payload = Buffer.from(text)
    const header = Buffer.alloc(8)
    header[0] = 1
    header.writeUInt32BE(payload.length, 4)
    return Buffer.concat([header, payload])
  }
  const lines = []
  const feed = createDemuxer(createLineSplitter((l) => lines.push(l)))
  const all = Buffer.concat([frame('first li'), frame('ne\r\nsecond line\n'), frame('third\n')])
  for (let i = 0; i < all.length; i += 5) feed(all.subarray(i, i + 5))
  assert.deepEqual(lines, ['first line', 'second line', 'third'])
})
