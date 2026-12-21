import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { cpSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'

test('local HTTP API monitors a fixture and records outage and recovery', {timeout:20000}, async()=>{
 const root=fileURLToPath(new URL('../',import.meta.url))
 const dir=mkdtempSync(join(tmpdir(),'pulse-test-'))
 for(const file of ['local.ts','schema.sql','src','public']) cpSync(join(root,file),join(dir,file),{recursive:true})
 let status=200
 const fixture=createServer((_req,res)=>{res.writeHead(status);res.end('fixture')})
 fixture.listen(0,'127.0.0.1');await once(fixture,'listening')
 const address=fixture.address() as {port:number}
 const target='http://127.0.0.1:'+address.port+'/'
 const port=18787
 const base='http://127.0.0.1:'+port
 const child=spawn(process.execPath,['local.ts'],{cwd:dir,env:{...process.env,PULSE_PORT:String(port),TARGET:target},stdio:'ignore'})
 async function api(path:string,method='GET',data?:unknown){
  const res=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)})
  return {status:res.status,value:await res.json() as any}
 }
 try {
  for(let i=0;i<60;i++) {
   try{if((await api('/api/config')).status===200)break}catch{}
   await new Promise(r=>setTimeout(r,100))
  }
  assert.equal((await api('/api/config')).status,200)
  const url=target+'registered'
  const {value:{id},status:created}=await api('/api/websites','POST',{name:'Fixture',url,interval_seconds:60})
  assert.equal(created,201)
  const q='?target='+encodeURIComponent(url)
  await api('/api/refresh'+q,'POST')
  status=503
  await new Promise(r=>setTimeout(r,5))
  assert.equal((await api('/api/refresh'+q,'POST')).status,200)
  let r=(await api('/api/incidents'+q)).value
  assert.equal(r.incidents[0].ended_at,null)
  assert.ok(r.alerts.some((a:any)=>a.target===url))
  status=200
  await new Promise(r=>setTimeout(r,5))
  assert.equal((await api('/api/refresh'+q,'POST')).status,200)
  r=(await api('/api/incidents'+q)).value
  assert.equal(r.incidents[0].end_reason,'recovered')
  assert.ok(!r.alerts.some((a:any)=>a.target===url))
  assert.equal((await api('/api/websites/'+id,'PATCH',{interval_seconds:300,active:0})).status,200)
  assert.equal((await api('/api/refresh'+q,'POST')).status,409)
  assert.equal((await api('/api/websites/'+id,'DELETE')).status,200)
 }finally{
  child.kill();if(child.exitCode===null&&child.signalCode===null)await once(child,'exit')
  fixture.close();rmSync(dir,{recursive:true,force:true})
 }
})
