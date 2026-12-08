const lineRe = /^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) \S+ "([^"]*)" "([^"]*)"/
const botRe = /bot|crawl|spider|slurp|curl|wget|python|go-http|java\/|headless|monitor|uptime|preview|scan/i

export function parse(line) {
  const m = lineRe.exec(line)
  if (!m) return null
  const [, ip, time, method, path, status, referrer, agent] = m
  return { ip, time, method, path, status: Number(status), referrer, agent }
}

export function isPageLoad(visit) {
  if (visit.method !== 'GET') return false
  if (visit.status !== 200 && visit.status !== 304) return false
  const path = visit.path.split('?')[0]
  if (path.startsWith('/api/')) return false
  const last = path.slice(path.lastIndexOf('/') + 1)
  return !last.includes('.') || last.endsWith('.html')
}

export function isBot(visit) {
  return !visit.agent || visit.agent === '-' || botRe.test(visit.agent)
}

export function createDemuxer(onText) {
  let pending = Buffer.alloc(0)
  return (chunk) => {
    pending = Buffer.concat([pending, chunk])
    while (pending.length >= 8) {
      const size = pending.readUInt32BE(4)
      if (pending.length < 8 + size) break
      onText(pending.subarray(8, 8 + size).toString('utf8'))
      pending = pending.subarray(8 + size)
    }
  }
}

export function createLineSplitter(onLine) {
  let rest = ''
  return (text) => {
    const lines = (rest + text).split('\n')
    rest = lines.pop()
    for (const line of lines) onLine(line.replace(/\r$/, ''))
  }
}
