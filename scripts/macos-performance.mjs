// Measure native sidebar clicks through a frame containing usable page content.
// The only writable database is a newly created, closed QA library.
import {execFileSync} from "node:child_process";
import {realpathSync, writeFileSync} from "node:fs";
import {dirname, join, sep} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as wait} from "node:timers/promises";
import assert from "node:assert/strict";
import {fresh,launch} from "./macos-driver.mjs";

const data=fresh(process.env.MJB_TEST_PARENT || tmpdir());
const file=join(dirname(data),"performance.json");
console.log("Results",file);
const app0=await launch(data,"release");
let path;
try{
  const status=await app0.invoke("library_status");
  assert.equal(status.counts.history??0,0);
  path=realpathSync(status.databasePath);
  assert.ok(path.startsWith(realpathSync(data)+sep));
} finally {await app0.terminate();}
const db=new DatabaseSync(path);
try{
  assert.equal(db.prepare("SELECT count(*) AS n FROM history_record").get().n,0);
  db.exec(`PRAGMA foreign_keys=ON;
  BEGIN IMMEDIATE;
  INSERT INTO preparation_case(id,owner_id,role,company,created_at,updated_at)
  VALUES('measured','local_owner','检索工程师','青禾示例',datetime('now'),datetime('now'));
  INSERT INTO coach_settings(owner_id,enabled,active_case) VALUES('local_owner',1,'measured');`);
  const record=db.prepare("INSERT INTO history_record(id,owner_id,type,title,summary,score,detail_json,created_at) VALUES(?, 'local_owner','training',?,?,70,?,?)");
  const task=db.prepare("INSERT INTO training_task(id,owner_id,title,case_id,question_text,answer_text,skill_key,status,created_at,updated_at) VALUES(?,'local_owner',?,'measured',?,?,'ownership','completed',?,?)");
  const proof=db.prepare("INSERT INTO evidence_chain(id,owner_id,case_id,task_id,source_kind,score,dimension,evidence,question_text,answer_excerpt,created_at) VALUES(?,'local_owner','measured',?,'training',70,'ownership',?,?,?,?)");
  for(let i=0;i<1000;i++){
    const id="case-"+i,seq=String(i).padStart(4,"0");
    const title="检索训练 "+seq,question="如何测试接口 "+seq+"？";
    const answer="我负责复核样例 "+seq+" 的分页边界。";
    const date=new Date(Date.UTC(2026,10,1,0,i)).toISOString();
    record.run(id,title,answer,JSON.stringify({taskId:id}),date);
    task.run(id,title,question,answer,date,date);
    proof.run("proof-"+i,id,answer,question,answer,date);
  }
  db.exec("COMMIT");
  for(const t of ["history_record","memory_item"]) assert.equal(db.prepare("SELECT count(*) AS n FROM "+t).get().n,1000);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
}finally{db.close();}

function stats(a){
  const sorted=a.slice().sort((x,y)=>x-y);
  const value=p=>Number(sorted[Math.ceil(p*a.length)-1].toFixed(2));
  return {n:a.length,p50:value(.5),p95:value(.95),max:value(1)};
}
const snapshot=pid=>{
  const [cpu,rss]=execFileSync("/bin/ps",["-p",String(pid),"-o","%cpu=,rss="],{encoding:"utf8"}).trim().split(/\s+/).map(Number);
  return {cpu,rssMiB:Number((rss/1024).toFixed(2))};
};
const report={startup:[],clicks:[],history:[],memory:[],coach:[],samples:[]};
async function start(){
  const before=performance.now();
  const app=await launch(data,"release");
  await app.send({op:"focus"});
  try {
    await app.until('document.querySelector("main .mjb-recent-link") && !!document.querySelector("main .mjb-next-step a")',15000);
  }catch(e){console.error(await app.evaluate("document.body.innerText.slice(0,240)"));await app.terminate();throw e;}
  report.startup.push(performance.now()-before);
  return app;
}
for(let i=0;i<2;i++) await (await start()).terminate();
const app=await start();
try{
  await app.evaluate('(()=>{window.qaErrors=[];addEventListener("error",e=>qaErrors.push(e.message));addEventListener("unhandledrejection",e=>qaErrors.push(String(e.reason)));return true})()');
  const {caseId,revision,libraryId}=await app.invoke("coach_view");
  assert.equal(caseId,"measured");
  await wait(1200);
  report.samples.push(snapshot(app.pid));
  const routes=[
    ["history","main .mjb-coach-row a"],["mock-interview","main #interview-new"],
    ["dashboard","main .mjb-recent-link"],["assets","main #assets-sprint"],["dashboard","main .mjb-recent-link"],
  ];
  const click=async ([path,selector])=>app.inPage(`
    const nav=document.querySelector('nav a[href="#/${path}"]');
    if(!nav)throw Error("missing nav ${path}");
    const from=performance.now();
    nav.click();
    const ready=()=>location.hash==="#/${path}" && document.querySelector("${selector}")?.getBoundingClientRect().width &&
      !document.querySelector('main [aria-busy=true]');
    for(let i=0;i<180;i++){
      await new Promise(requestAnimationFrame);
      if(ready()){
        await new Promise(requestAnimationFrame);
        if(ready()) return performance.now()-from;
      }
    }
    throw Error("No primary content on ${path} "+location.hash+" "+document.visibilityState+" "+document.querySelector("main")?.innerText.slice(0,120)+" "+window.qaErrors?.slice(-2));`);
  for(let i=0;i<100;i++){
    const route=routes[i%routes.length];
    const ms=await click(route);
    report.clicks.push({path:route[0],ms});
    if(i%25===24){
      report.samples.push(snapshot(app.pid));
      console.log("Clicks",i+1,stats(report.clicks.map(row=>row.ms)));
    }
  }
  await click(routes[0]);
  for(let i=0;i<20;i++){
    const query=String(i*47).padStart(4,"0");
    report.history.push(await app.inPage(`
      const input=document.querySelector('main input[type=search]');
      const from=performance.now();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"${query}");
      input.dispatchEvent(new Event("input",{bubbles:true}));
      for(let i=0;i<180;i++){
        await new Promise(requestAnimationFrame);
        const found=document.querySelectorAll('main .mjb-coach-row a');
        if(found.length===1 && found[0].innerText.includes("${query}")){
          await new Promise(requestAnimationFrame);
          return performance.now()-from;
        }
      }
      throw Error("No history match");`));
    const result=await app.inPage(`
      const invoke=window.__TAURI_INTERNALS__.invoke,from=performance.now();
      const found=await invoke("coach_memories",{input:${JSON.stringify({libraryId,caseId,revision,offset:0,unassigned:false,query})}});
      const memory=performance.now();
      const data=await invoke("coach_view",{caseId:"measured",query:"职责 ${query}"});
      return {total:found.length,memory:memory-from,coach:performance.now()-memory,evidence:data.evidence.length};`);
    assert.equal(result.total,1);
    assert.ok(result.evidence>0);
    report.memory.push(result.memory);
    report.coach.push(result.coach);
  }
  await click(routes[2]);
  // Separate the sustained session from the 100-click burst. Preserve
  // hash + primary-content assertions and avoid saturating WebKit history.
  await wait(30000);
  for(let i=0;i<100;i++){
    await click(routes[i%routes.length]);
    await wait(350);
  }
  await wait(2000);
  report.samples.push(snapshot(app.pid));
  report.idle=[];
  for(let i=0;i<5;i++){await wait(1000);report.idle.push(snapshot(app.pid));}
  const clicks=stats(report.clicks.map(x=>x.ms));
  const results={clicks,history:stats(report.history),coach:stats(report.coach),memory:stats(report.memory),
     startup:stats(report.startup),samples:report.samples,idle:report.idle};
  console.log("Results",JSON.stringify(results));
  assert.ok(clicks.p95<200,"Identify and fix the navigation regression");
}finally{writeFileSync(file,JSON.stringify(report,null,2)+"\n");await app.terminate();}
