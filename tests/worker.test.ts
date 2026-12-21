import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import worker,{check,scheduled} from '../src/worker.ts'
import type {Env,Statement,Result} from '../src/worker.ts'
const password='private-test-password-123456'
const origin='https://pulse.example.com'
function fixture(){
 const db=new DatabaseSync(':memory:')
 db.exec(readFileSync(new URL('../migrations/0001_initial.sql',import.meta.url),'utf8'))
 function statement(sql:string,args:unknown[]=[]):Statement{
  const stmt=db.prepare(sql)
  return {
   bind(...next:unknown[]){return statement(sql,next)},
   async first<T>(){return (stmt.get(...args as any[])||null) as T|null},
   async all<T>(){return {results:stmt.all(...args as any[]) as T[],meta:{changes:0,last_row_id:0}}},
   async run(){const r=stmt.run(...args as any[]);return {results:[], meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}}}
  }
 }
 const env:Env={DB:{prepare:statement,async batch(){throw new Error('Not used')}}, ASSETS:{async fetch(){return new Response('dashboard')}},PULSE_PASSWORD:password,ALLOWED_URLS:'https://example.com/'}
 async function api(path:string,method='GET',data?:unknown,auth=true,from=origin){
  const headers:Record<string,string>={Origin:from}
  if(auth) headers.Authorization='Basic '+btoa('pulse:'+password)
  if(data!==undefined)headers['Content-Type']='application/json'
  return worker.fetch(new Request(origin+path,{method,headers,body:data===undefined?undefined:JSON.stringify(data)}),env)
 }
 return {db,env,api}
}
test('Worker protects assets and API, fails closed, validates origin and allowlist',async()=>{
 const {env,api,db}=fixture()
 assert.equal((await api('/','GET',undefined,false)).status,401)
 assert.equal((await api('/api/websites','GET',undefined,false)).status,401)
 assert.equal((await api('/')).status,200)
 assert.equal((await api('/api/websites','POST',{name:'Test',url:'https://example.com/'},true,'https://evil.example')).status,403)
 for(const url of ['http://127.0.0.1/','https://not-approved.example/','https://example.com/private']){
  assert.equal((await api('/api/websites','POST',{name:'Test',url})).status,400)
 }
 assert.equal((await api('/api/websites','POST',{name:'Test',url:'https://example.com/',interval_seconds:30})).status,400)
 env.PULSE_PASSWORD=undefined
 assert.equal((await api('/')).status,401)
 db.close()
})
test('Worker registration, probing, alerts, recovery, update and deletion',async()=>{
 const {db,env,api}=fixture()
 const added=await api('/api/websites','POST',{name:'Example',url:'https://example.com/',interval_seconds:60})
 assert.equal(added.status,201)
 const {id}=await added.json() as {id:number}
 assert.equal((await api('/api/websites','POST',{name:'Duplicate',url:'https://example.com/'})).status,409)
 const site=db.prepare('SELECT * FROM websites').get() as any
 assert.equal(await check(env,site,async()=>new Response(null,{status:503})),true)
 let r:any=await (await api('/api/incidents?target='+encodeURIComponent(site.url))).json()
 assert.equal(r.incidents.length,1);assert.equal(r.alerts.length,1)
 await new Promise(r=>setTimeout(r,3))
 assert.equal(await check(env,site,async()=>new Response(null,{status:200})),true)
 r=await (await api('/api/incidents?target='+encodeURIComponent(site.url))).json()
 assert.equal(r.incidents[0].end_reason,'recovered');assert.equal(r.alerts.length,0)
 const readings:any=await (await api('/api?target='+encodeURIComponent(site.url))).json()
 assert.equal(readings.rows.length,2)
 assert.equal((await api('/api/websites/'+id,'PATCH',{interval_seconds:300,active:0})).status,200)
 assert.equal((await api('/api/refresh?target='+encodeURIComponent(site.url),'POST')).status,409)
 assert.equal((await api('/api/websites/'+id,'DELETE')).status,200)
 db.close()
})
test('Worker cron checks only due active sites; respects intervals and leases',async()=>{
 const {db,env}=fixture()
 const urls=['https://example.com/','https://example.com/slow','https://example.com/paused','https://example.com/leased']
 env.ALLOWED_URLS=urls.join(',')
 const now=Date.now()
 const insert=db.prepare('INSERT INTO websites(name,url,created_at,active,interval_seconds) VALUES(?,?,?,?,?)')
 for(const [i,url] of urls.entries())insert.run('Site '+i,url,now,i===2?0:1,i===1?300:60)
 db.prepare('INSERT INTO checks VALUES(?,?,?,?)').run(urls[0],now-61000,200,20)
 db.prepare('INSERT INTO checks VALUES(?,?,?,?)').run(urls[1],now-61000,200,20)
 db.prepare('INSERT INTO check_leases VALUES(?,?)').run(urls[3],now+30000)
 const requested:string[]=[]
 const oldFetch=globalThis.fetch
 globalThis.fetch=async (input)=>{requested.push(String(input));return new Response(null,{status:200})}
 try {
  await scheduled(env)
  assert.deepEqual(requested,[urls[0]])
  await scheduled(env)
  assert.deepEqual(requested,[urls[0]])
  db.prepare('UPDATE checks SET ts=? WHERE target=?').run(now-301000,urls[1])
  await scheduled(env)
  assert.deepEqual(requested,[urls[0],urls[1]])
 }finally{globalThis.fetch=oldFetch;db.close()}
})
