// 台架 HTTP 界面：纯标准库 JSON API + 静态仪表盘（public/）。
// 只监听本机回环，不接入任何真实航空网络。
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public')
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }

export function createBenchServer(benchFactory, { host = '127.0.0.1', port = 0 } = {}) {
  const benches = new Map()
  const getBench = id => {
    if (!benches.has(id)) benches.set(id, benchFactory())
    return benches.get(id)
  }
  const main = () => getBench('main')

  const server = createServer(async (req, res) => {
    try {
      await route(req, res)
    } catch (err) {
      send(res, 400, { error: err.message })
    }
  })

  async function route(req, res) {
    const url = new URL(req.url, `http://${req.headers.host}`)
    const p = url.pathname
    if (p === '/' || p === '/index.html') return staticFile(res, 'index.html')
    if (p === '/app.js') return staticFile(res, 'app.js')
    if (p === '/api/state') return send(res, 200, main().snapshot())
    if (p === '/api/tick') {
      const dt = Number(url.searchParams.get('dt') ?? '1')
      if (!Number.isInteger(dt) || dt < 1 || dt > 600) throw new Error('dt 必须为 1..600 的整数')
      return send(res, 200, main().tick(dt))
    }
    if (p === '/api/run') {
      const until = Number(url.searchParams.get('until'))
      if (!Number.isInteger(until) || until <= main().t) throw new Error('until 必须大于当前虚拟时间')
      main().runUntil(until)
      return send(res, 200, main().snapshot())
    }
    if (p === '/api/request' && req.method === 'POST') {
      const body = await readBody(req)
      validateRequest(body)
      return send(res, 200, main().passengerRequest(body))
    }
    if (p === '/api/cover' && req.method === 'POST') {
      const body = await readBody(req)
      main().setCover(body.sensor, Boolean(body.covered))
      return send(res, 200, main().snapshot())
    }
    if (p === '/api/lamp' && req.method === 'POST') {
      const body = await readBody(req)
      const result = main().attendantLamp(body.lamp, Number(body.output))
      return send(res, 200, { result, snapshot: main().snapshot() })
    }
    if (p === '/api/driver/disconnect' && req.method === 'POST') {
      const body = await readBody(req)
      main().disconnectDriver(body.driver)
      return send(res, 200, main().snapshot())
    }
    if (p === '/api/driver/reconnect' && req.method === 'POST') {
      const body = await readBody(req)
      main().reconnectDriver(body.driver, body.bootId ?? `${body.driver}-boot-${Date.now() % 100000}`)
      return send(res, 200, main().snapshot())
    }
    if (p === '/api/ledger') return send(res, 200, { ledger: main().ledger })
    if (p === '/api/frames') {
      const device = url.searchParams.get('device')
      const stage = url.searchParams.get('stage')
      let frames = main().drivers.flatMap(d => d.frames).concat(main().lampDriver.frames)
      if (device) frames = frames.filter(f => f.device === device)
      if (stage) frames = frames.filter(f => f.stage === stage)
      return send(res, 200, { frames, total: frames.length })
    }
    send(res, 404, { error: 'not found' })
  }

  async function staticFile(res, name) {
    const bytes = await readFile(path.join(PUBLIC_DIR, name))
    res.writeHead(200, { 'content-type': MIME[path.extname(name)] })
    res.end(bytes)
  }

  return new Promise(resolve => {
    const sockets = new Set()
    server.on('connection', socket => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
    })
    server.listen(port, host, () => {
      const closeAll = () =>
        new Promise(closeDone => {
          for (const socket of sockets) socket.destroy()
          server.close(closeDone)
        })
      resolve({
        server,
        address: server.address(),
        url: `http://${host}:${server.address().port}`,
        close: closeAll,
      })
    })
  })
}

function validateRequest(body) {
  if (!body.seat || !body.observer || !Array.isArray(body.lux) || body.lux.length !== 2) {
    throw new Error('请求必须包含 seat、observer 与二元 lux 区间')
  }
  const [lo, hi] = body.lux.map(Number)
  if (!(lo <= hi)) throw new Error('lux 区间下限不得大于上限')
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {})
      } catch (e) {
        reject(new Error('JSON 解析失败'))
      }
    })
    req.on('error', reject)
  })
}

function send(res, code, payload) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}
