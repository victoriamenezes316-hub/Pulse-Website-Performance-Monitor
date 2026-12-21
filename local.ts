import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { probe, insert, cleanup, history } from './src/core.ts'

const db = new DatabaseSync('pulse.db')
db.exec(readFileSync('schema.sql', 'utf8'))

// Migrate older databases without recreating tables or losing history.
const columns = db.prepare('PRAGMA table_info(websites)').all()
if (!columns.some(column => column.name === 'interval_seconds')) {
    db.exec('ALTER TABLE websites ADD COLUMN interval_seconds INTEGER NOT NULL DEFAULT 30')
}
const intervals = [30, 60, 300]

const port = Number(process.env.PULSE_PORT || 8787)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PULSE_PORT')
const base = 'http://127.0.0.1:' + port
const target = process.env.TARGET || base + '/health'
type Website = { id: number, name: string, url: string, active: number, interval_seconds: number }
const pending = new Map<string, Promise<void>>()

// Reuse a check already in progress, rather than starting duplicate requests.
function check(url: string, name: string) {
    const running = pending.get(url)
    if (running) return running

    const task = (async () => {
        const { ts, status, ms } = await probe(url)
        // A website can be paused or removed while a probe is in flight.
        if (url !== target && !db.prepare('SELECT id FROM websites WHERE url=? AND active=1').get(url)) return
        db.prepare(insert).run(url, ts, status, ms)
        console.log(new Date(ts).toISOString(), name, status, ms + ' ms')
    })().finally(() => pending.delete(url))

    pending.set(url, task)
    return task
}

// A short scheduler tick checks when each target is due. Actual HTTP
// requests only run when that target's saved interval has elapsed.
const latestCheck = db.prepare('SELECT MAX(ts) AS ts FROM checks WHERE target = ?')
let lastCleanup = 0

function measure() {
    try {
        const now = Date.now()
        if (now - lastCleanup >= 60000) {
            db.prepare(cleanup).run(now - 86400000)
            lastCleanup = now
        }
        const websites = db.prepare(
            'SELECT * FROM websites WHERE active = 1 ORDER BY id'
        ).all() as Website[]
        const targets = [
            { url: target, name: 'Local Server', interval_seconds: 30 },
            ...websites.filter(site => site.url !== target)
        ]

        for (const site of targets) {
            if (pending.size >= 4) break
            if (pending.has(site.url)) continue
            const last = latestCheck.get(site.url)?.ts as number | null
            if (last !== null && now - last < site.interval_seconds * 1000) continue
            void check(site.url, site.name).catch(error =>
                console.error('Monitoring error:', site.name, error)
            )
        }
    } catch (error) {
        console.error('Scheduler error:', error)
    }
}

function json(res: ServerResponse, status: number, value: unknown) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(value))
}

async function body(req: IncomingMessage) {
    if (!req.headers['content-type']?.startsWith('application/json')) {
        throw new Error('Expected JSON')
    }
    let raw = ''
    for await (const chunk of req) {
        raw += chunk
        if (Buffer.byteLength(raw) > 16384) throw new Error('Request too large')
    }
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Invalid request')
    }
    return value
}

function readings(site?: Website) {
    return {
        name: site?.name || new URL(target).host,
        interval: site?.url === target ? 30 : site?.interval_seconds ?? 30,
        active: site?.active ?? 1,
        rows: db.prepare(history).all(site?.url || target)
    }
}

createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const method = req.method
    try {
        const url = new URL(req.url || '/', base)
        const path = url.pathname
        // This is a private, loopback-only development server.
        if (!['127.0.0.1:'+port, 'localhost:'+port].includes(req.headers.host || '')) {
            return json(res, 403, { error: 'Invalid host' })
        }
        if (method !== 'GET' && req.headers.origin &&
            ![base, 'http://localhost:'+port].includes(req.headers.origin)) {
            return json(res, 403, { error: 'Invalid origin' })
        }

        if (path === '/health' && method === 'GET') return res.end('ok')
        if (path === '/' && method === 'GET') {
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            return res.end(readFileSync('public/index.html'))
        }

        if (path === '/api/config' && method === 'GET') {
            return json(res, 200, { mode: 'local', intervals, defaultTarget: target, defaultName: 'Local Server' })
        }
        if (path === '/api/incidents' && method === 'GET') {
            const selected = url.searchParams.get('target')
            const incidents = db.prepare('SELECT * FROM incidents WHERE target=? ORDER BY started_at DESC LIMIT 100').all(selected || target)
            const alerts = db.prepare(`SELECT i.*, COALESCE(w.name,i.target) AS name FROM incidents i
                LEFT JOIN websites w ON w.url=i.target WHERE i.ended_at IS NULL ORDER BY i.started_at DESC`).all()
            return json(res, 200, { incidents, alerts })
        }

        if (path === '/api/websites') {
            if (method === 'GET') {
                return json(res, 200, db.prepare('SELECT * FROM websites ORDER BY id').all())
            }
            if (method === 'POST') {
                const { name, url: address, interval_seconds = 30 } = await body(req)
                if (typeof name !== 'string' || !name.trim() || name.trim().length > 120 ||
                    typeof address !== 'string' || !intervals.includes(interval_seconds)) {
                    return json(res, 400, { error: 'Invalid website name, URL or interval' })
                }
                const parsed = new URL(address.trim())
                if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
                    return json(res, 400, { error: 'Invalid website URL' })
                }
                parsed.hash = ''
                if (parsed.href === target || db.prepare('SELECT id FROM websites WHERE url = ?').get(parsed.href)) {
                    return json(res, 409, { error: 'Website already exists' })
                }
                const result = db.prepare(
                    'INSERT INTO websites(name,url,created_at,active,interval_seconds) VALUES(?,?,?,1,?)'
                ).run(name.trim(), parsed.href, Date.now(), interval_seconds)
                return json(res, 201, { success: true, id: Number(result.lastInsertRowid) })
            }
            return json(res, 405, { error: 'Method not allowed' })
        }

        const match = /^\/api\/websites\/(\d+)$/.exec(path)
        if (match) {
            const id = Number(match[1])
            const site = db.prepare('SELECT * FROM websites WHERE id = ?').get(id) as Website | undefined
            if (!site) return json(res, 404, { error: 'Website not found' })
            if (method === 'PATCH') {
                const changes = await body(req)
                const name = changes.name === undefined ? site.name : changes.name
                const active = changes.active === undefined ? site.active : changes.active
                const interval = changes.interval_seconds === undefined ? site.interval_seconds : changes.interval_seconds
                if (typeof name !== 'string' || !name.trim() || name.trim().length > 120 ||
                    ![0, 1].includes(active) || !intervals.includes(interval)) {
                    return json(res, 400, { error: 'Invalid name, monitoring state or interval' })
                }
                db.prepare('UPDATE websites SET name = ?, active = ?, interval_seconds = ? WHERE id = ?').run(name.trim(), active, interval, id)
                return json(res, 200, { success: true })
            }
            if (method === 'DELETE') {
                // Preserve historical readings until the existing retention period expires.
                db.prepare('DELETE FROM websites WHERE id = ?').run(id)
                return json(res, 200, { success: true })
            }
            return json(res, 405, { error: 'Method not allowed' })
        }

        if (path === '/api' || path === '/api/refresh') {
            const selected = url.searchParams.get('target')
            const site = selected ? db.prepare(
                'SELECT * FROM websites WHERE url = ?'
            ).get(selected) as Website | undefined : undefined
            if (selected && !site) return json(res, 404, { error: 'Website not found' })
            if (path === '/api' && method === 'GET') return json(res, 200, readings(site))
            if (path === '/api/refresh' && method === 'POST') {
                if (site?.active === 0) return json(res, 409, { error: 'Website is paused. Resume it first.' })
                await check(site?.url || target, site?.name || 'Local Server')
                return json(res, 200, readings(site))
            }
            return json(res, 405, { error: 'Method not allowed' })
        }

        return json(res, 404, { error: 'Page not found' })
    } catch (e) {
        console.error('Request error:', e)
        if (!res.headersSent) json(res, 400, { error: 'Unable to process request' })
        else res.end()
    }
}).listen(port, '127.0.0.1', () => {
    console.log('Pulse — ' + base)
    measure()
    setInterval(measure, 1000)
})
