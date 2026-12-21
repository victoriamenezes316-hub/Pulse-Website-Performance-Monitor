import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { probe, insert, history, cleanup } from '../src/core.ts'
const schema=readFileSync(new URL('../schema.sql',import.meta.url),'utf8')
function setup(){
 const db=new DatabaseSync(':memory:');db.exec(schema);return db
}
test('probe captures success, HTTP failure and network errors',async()=>{
 assert.equal((await probe('https://example.com/',async()=>new Response('ok'))).status,200)
 assert.equal((await probe('https://example.com/',async()=>new Response(null,{status:503}))).status,503)
 assert.equal((await probe('https://example.com/',async()=>{throw new Error('network')})).status,0)
})
test('incident opens once, counts failures, closes on recovery, then reopens',()=>{
 const db=setup(), url='https://example.com/'
 const put=db.prepare(insert), rows=()=>db.prepare('SELECT * FROM incidents ORDER BY id').all()
 put.run(url,1000,200,30);assert.equal(rows().length,0)
 put.run(url,2000,503,20);put.run(url,3000,0,8000);put.run(url,3000,0,8000)
 assert.equal(rows().length,1);assert.equal(rows()[0].failed_checks,2)
 assert.equal(rows()[0].last_status,0);assert.equal(rows()[0].ended_at,null)
 put.run(url,4000,204,10);assert.equal(rows()[0].ended_at,4000);assert.equal(rows()[0].end_reason,'recovered')
 put.run(url,5000,404,30);assert.equal(rows().length,2)
 put.run(url,4500,200,10);assert.equal(rows()[1].ended_at,null)
 assert.equal(db.prepare(history).all(url).length,6)
 db.prepare(cleanup).run(6000);assert.equal(db.prepare(history).all(url).length,0);assert.equal(rows().length,2)
 db.close()
})
test('pause and delete close incidents without claiming recovery',()=>{
 const db=setup(), url='https://example.com/'
 db.prepare('INSERT INTO websites(name,url,created_at) VALUES(?,?,?)').run('Example',url,0)
 db.prepare(insert).run(url,1000,503,20)
 db.exec('UPDATE websites SET active=0')
 assert.equal(db.prepare('SELECT end_reason FROM incidents').get()?.end_reason,'paused')
 db.exec('UPDATE websites SET active=1')
 db.prepare(insert).run(url,2000,503,20)
 db.exec('DELETE FROM websites')
 assert.equal(db.prepare('SELECT end_reason FROM incidents ORDER BY id DESC').get()?.end_reason,'removed')
 db.close()
})
test('old database migration preserves history',()=>{
 const db=new DatabaseSync(':memory:')
 db.exec('CREATE TABLE websites(id INTEGER PRIMARY KEY,name TEXT,url TEXT,created_at INTEGER,active INTEGER); CREATE TABLE checks(target TEXT,ts INTEGER,status INTEGER,ms INTEGER,PRIMARY KEY(target,ts));')
 db.exec("INSERT INTO websites VALUES(1,'old','https://example.com/',1,1); INSERT INTO checks VALUES('https://example.com/',1,200,10);")
 db.exec(schema)
 db.exec('ALTER TABLE websites ADD COLUMN interval_seconds INTEGER NOT NULL DEFAULT 30')
 assert.equal(db.prepare('SELECT interval_seconds FROM websites').get()?.interval_seconds,30)
 assert.equal(db.prepare('SELECT ms FROM checks').get()?.ms,10)
 db.close()
})
