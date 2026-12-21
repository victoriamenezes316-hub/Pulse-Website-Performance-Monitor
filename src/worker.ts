import { probe, history, cleanup } from './core.ts'

export interface Result<T = Record<string, unknown>> { results: T[]; meta: { changes: number; last_row_id: number } }
export interface Statement {
  bind(...args: unknown[]): Statement
  all<T = Record<string, unknown>>(): Promise<Result<T>>
  first<T = Record<string, unknown>>(): Promise<T | null>
  run(): Promise<Result>
}
export interface Env {
  DB: { prepare(sql: string): Statement; batch(statements: Statement[]): Promise<Result[]> }
  ASSETS: { fetch(request: Request): Promise<Response> }
  PULSE_PASSWORD?: string
  ALLOWED_URLS?: string
}
type Site = { id: number; name: string; url: string; active: number; interval_seconds: number }
const intervals = [60, 300]
const json = (value: unknown, status = 200) => Response.json(value, {status, headers: {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
function authorized(request: Request, password?: string) {
  if (!password || password.length < 24) return false
  const prefix = 'Basic '
  const header = request.headers.get('Authorization') || ''
  if (!header.startsWith(prefix)) return false
  try {
    const actual = atob(header.slice(prefix.length))
    const expected = 'pulse:' + password
    // Compare every character for equal-length strings.
    let diff = actual.length ^ expected.length
    for (let i=0; i<expected.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i)
    return diff === 0
  } catch { return false }
}
function allowed(raw: string, env: Env) {
  try {
    const url = new URL(raw)
    url.hash = ''
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) ||
        /^[\d.]+$/.test(url.hostname) ||
        /\.(localhost|local|internal|test|invalid)$/i.test(url.hostname)) return null
    // Only exact, operator-configured, trusted public HTTPS endpoints are probed.
    const approved = (env.ALLOWED_URLS || '').split(',').map(s => s.trim()).filter(Boolean)
    return approved.includes(url.href) ? url.href : null
  } catch { return null }
}
async function body(req: Request) {
  if (!req.headers.get('Content-Type')?.startsWith('application/json')) throw new Error('Expected JSON')
  const reader = req.body?.getReader()
  if (!reader) throw new Error('Missing body')
  let size = 0, raw = ''
  const decoder = new TextDecoder()
  while (true) {
    const {value,done} = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > 16384) { await reader.cancel(); throw new Error('Body too large') }
    raw += decoder.decode(value,{stream:true})
  }
  const parsed = JSON.parse(raw + decoder.decode())
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid body')
  return parsed
}
async function readings(env: Env, site: Site | null) {
  return site ? {name:site.name, interval:site.interval_seconds,active:site.active,
    rows:(await env.DB.prepare(history).bind(site.url).all()).results}
    : {name:'No website selected', interval:60, active:0, rows:[]}
}
// A brief database lease prevents overlapping cron and manual checks.
export async function check(env: Env, site: Site, request: typeof fetch = fetch) {
  if (!allowed(site.url, env)) return false
  const now = Date.now()
  const lease = await env.DB.prepare(`INSERT INTO check_leases(target,expires_at) VALUES(?,?)
    ON CONFLICT(target) DO UPDATE SET expires_at=excluded.expires_at WHERE check_leases.expires_at<=?`)
    .bind(site.url,now+30000,now).run()
  if (!lease.meta.changes) return false
  try {
    const {ts,status,ms} = await probe(site.url, request)
    const result = await env.DB.prepare(`INSERT OR IGNORE INTO checks(target,ts,status,ms)
      SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM websites WHERE id=? AND url=? AND active=1)`)
      .bind(site.url,ts,status,ms,site.id,site.url).run()
    return result.meta.changes>0
  } finally {
    await env.DB.prepare('DELETE FROM check_leases WHERE target=? AND expires_at=?').bind(site.url,now+30000).run()
  }
}
export async function scheduled(env: Env) {
  const now = Date.now()
  const due = await env.DB.prepare(`SELECT w.* FROM websites w WHERE active=1
    AND COALESCE((SELECT MAX(ts) FROM checks WHERE target=w.url),0) <= ? - w.interval_seconds*1000
    ORDER BY COALESCE((SELECT MAX(ts) FROM checks WHERE target=w.url),0) LIMIT 10`).bind(now).all<Site>()
  // A small bounded list avoids exhausting the free-plan subrequest budget.
  for (const site of due.results) {
    try { await check(env,site) } catch (e) { console.error('Probe failed',site.id,e) }
  }
  await env.DB.prepare(cleanup).bind(now-86400000).run()
  await env.DB.prepare('DELETE FROM check_leases WHERE expires_at<=?').bind(now).run()
}
async function route(req: Request, env: Env) {
  const url = new URL(req.url), path = url.pathname, method = req.method
  if (!authorized(req,env.PULSE_PASSWORD)) return new Response('Authentication required', {
    status:401,headers:{'WWW-Authenticate':'Basic realm="Pulse", charset="UTF-8"','Cache-Control':'no-store'}
  })
  if (!['GET','HEAD'].includes(method) && req.headers.get('Origin') !== url.origin) return json({error:'Invalid origin'},403)
  if (path === '/health' && method === 'GET') return new Response('ok')
  if (path === '/' && method === 'GET') {
    const asset = await env.ASSETS.fetch(req)
    const headers = new Headers(asset.headers); headers.set('Cache-Control','no-store')
    return new Response(asset.body,{status:asset.status,headers})
  }
  if (path === '/api/config' && method === 'GET') return json({mode:'cloud',intervals,defaultTarget:null,defaultName:null})
  if (path === '/api/websites') {
    if (method === 'GET') return json((await env.DB.prepare('SELECT * FROM websites ORDER BY id').all()).results)
    if (method === 'POST') {
      const {name,url:raw,interval_seconds=60} = await body(req)
      const address = typeof raw === 'string' ? allowed(raw,env) : null
      if (typeof name !== 'string' || !name.trim() || name.trim().length>120 || !address || !intervals.includes(interval_seconds))
        return json({error:'Invalid name, interval or URL. Use an operator-approved HTTPS URL.'},400)
      if (await env.DB.prepare('SELECT id FROM websites WHERE url=?').bind(address).first()) return json({error:'Website already exists'},409)
      // Enforce the cap and duplicate protection in the write itself.
      const result = await env.DB.prepare(`INSERT OR IGNORE INTO websites(name,url,created_at,active,interval_seconds)
        SELECT ?,?,?,1,? WHERE (SELECT COUNT(*) FROM websites)<10`).bind(name.trim(),address,Date.now(),interval_seconds).run()
      return result.meta.changes ? json({success:true,id:result.meta.last_row_id},201) : json({error:'Website exists or monitor limit (10) reached'},409)
    }
    return json({error:'Method not allowed'},405)
  }
  const match = /^\/api\/websites\/(\d+)$/.exec(path)
  if (match) {
    const id = Number(match[1])
    const site = await env.DB.prepare('SELECT * FROM websites WHERE id=?').bind(id).first<Site>()
    if (!site) return json({error:'Website not found'},404)
    if (method === 'PATCH') {
      const changes = await body(req)
      const name = changes.name === undefined ? site.name : changes.name
      const active = changes.active === undefined ? site.active : changes.active
      const interval = changes.interval_seconds === undefined ? site.interval_seconds : changes.interval_seconds
      if (typeof name !== 'string' || !name.trim() || name.trim().length>120 || ![0,1].includes(active) || !intervals.includes(interval)) return json({error:'Invalid settings'},400)
      await env.DB.prepare('UPDATE websites SET name=?,active=?,interval_seconds=? WHERE id=?').bind(name.trim(),active,interval,id).run()
      return json({success:true})
    }
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM websites WHERE id=?').bind(id).run()
      return json({success:true})
    }
    return json({error:'Method not allowed'},405)
  }
  if (path === '/api/incidents' && method === 'GET') {
    const selected = url.searchParams.get('target')
    const incidents = selected ? (await env.DB.prepare('SELECT * FROM incidents WHERE target=? ORDER BY started_at DESC LIMIT 100').bind(selected).all()).results : []
    const alerts = (await env.DB.prepare(`SELECT i.*,COALESCE(w.name,i.target) AS name FROM incidents i
      LEFT JOIN websites w ON w.url=i.target WHERE i.ended_at IS NULL ORDER BY i.started_at DESC`).all()).results
    return json({incidents,alerts})
  }
  if (path === '/api' || path === '/api/refresh') {
    const selected = url.searchParams.get('target')
    const site = selected ? await env.DB.prepare('SELECT * FROM websites WHERE url=?').bind(selected).first<Site>() : null
    if (selected && !site) return json({error:'Website not found'},404)
    if (path === '/api' && method === 'GET') return json(await readings(env,site))
    if (path === '/api/refresh' && method === 'POST') {
      if (!site || !site.active) return json({error:'Select an active website first'},409)
      if (!await check(env,site)) return json({error:'Check already running or URL is not approved'},409)
      return json(await readings(env,site))
    }
    return json({error:'Method not allowed'},405)
  }
  return json({error:'Page not found'},404)
}
export default {
  async fetch(req: Request, env: Env) {
    try { return await route(req,env) }
    catch (e) { console.error(e); return json({error:'Unable to process request'},400) }
  },
  async scheduled(_event: unknown, env: Env) { await scheduled(env) }
}
