import http from 'node:http'
import { parse, isPageLoad, isBot, createDemuxer, createLineSplitter } from './parse.js'

const container = process.env.WATCH_CONTAINER
const webhook = process.env.DISCORD_WEBHOOK_URL
const siteName = process.env.SITE_NAME || container
const cooldownMs = Number(process.env.COOLDOWN_MINUTES ?? 10) * 60_000
const ignoreBots = process.env.IGNORE_BOTS !== 'false'
const socketPath = process.env.DOCKER_SOCKET || '/var/run/docker.sock'

if (!container || !webhook) {
  console.error('WATCH_CONTAINER and DISCORD_WEBHOOK_URL must be set')
  process.exit(1)
}

process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function dockerGet(path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path, method: 'GET' }, resolve)
    req.on('error', reject)
    req.end()
  })
}

async function readBody(res) {
  let body = ''
  for await (const chunk of res) body += chunk
  return body
}

const lastSent = new Map()
let queue = Promise.resolve()

function handleLine(line) {
  const visit = parse(line)
  if (!visit || !isPageLoad(visit)) return
  if (ignoreBots && isBot(visit)) return

  const now = Date.now()
  if (now - (lastSent.get(visit.ip) ?? -Infinity) < cooldownMs) return
  lastSent.set(visit.ip, now)
  if (lastSent.size > 5000) {
    for (const [ip, t] of lastSent) if (now - t >= cooldownMs) lastSent.delete(ip)
  }

  console.log(`visit ${visit.ip} ${visit.path}`)
  queue = queue.then(() => notify(visit)).catch((e) => console.error(`discord: ${e.message}`))
}

const clip = (text, max = 1024) => (text.length > max ? text.slice(0, max - 3) + '...' : text) || '-'

async function notify(visit) {
  const body = {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: clip(`Someone opened ${siteName}`, 256),
        color: 0x5865f2,
        fields: [
          { name: 'Page', value: clip(visit.path), inline: true },
          { name: 'IP', value: clip(visit.ip), inline: true },
          { name: 'Came from', value: clip(visit.referrer === '-' ? 'direct' : visit.referrer) },
          { name: 'Browser', value: clip(visit.agent) },
        ],
        timestamp: new Date().toISOString(),
      },
    ],
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.status === 429) {
      const data = await res.json().catch(() => ({}))
      await sleep(Math.ceil((data.retry_after ?? 1) * 1000))
      continue
    }
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
    return
  }
  throw new Error('gave up after repeated rate limits')
}

async function follow(since) {
  const name = encodeURIComponent(container)
  const infoRes = await dockerGet(`/containers/${name}/json`)
  const infoBody = await readBody(infoRes)
  if (infoRes.statusCode !== 200) throw new Error(`container ${container}: ${infoBody.trim()}`)
  const tty = JSON.parse(infoBody).Config?.Tty

  const res = await dockerGet(`/containers/${name}/logs?follow=1&stdout=1&stderr=1&since=${since}`)
  if (res.statusCode !== 200) throw new Error(`logs ${container}: ${(await readBody(res)).trim()}`)

  console.log(`watching ${container}`)
  const split = createLineSplitter(handleLine)
  const feed = tty ? (chunk) => split(chunk.toString('utf8')) : createDemuxer(split)
  for await (const chunk of res) feed(chunk)
}

let since = Math.floor(Date.now() / 1000)
for (;;) {
  try {
    await follow(since)
    console.log(`${container} stopped, waiting for it to come back`)
  } catch (e) {
    console.error(e.message)
  }
  since = Math.floor(Date.now() / 1000)
  await sleep(5000)
}
