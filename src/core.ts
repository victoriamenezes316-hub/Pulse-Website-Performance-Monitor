export type Check = {ts:number, status:number, ms:number}
export const insert = 'INSERT OR IGNORE INTO checks(target,ts,status,ms) VALUES (?,?,?,?)'
export const history = 'SELECT ts,status,ms FROM checks WHERE target=? ORDER BY ts DESC LIMIT 288'
export const cleanup = 'DELETE FROM checks WHERE ts < ?'

// Only the operator can configure the monitored endpoint.
export async function probe(target:string, request:typeof fetch = fetch):Promise<Check> {
  const ts = Date.now()
  let status = 0
  try {
    const response = await request(target, {redirect:'manual',signal:AbortSignal.timeout(8000), cache:'no-store'})
    status = response.status
    await response.body?.cancel()
  } catch { /* 0 denotes no HTTP response */ }
  return {ts, status, ms:Date.now()-ts}
}
