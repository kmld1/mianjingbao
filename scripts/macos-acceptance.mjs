// Exercise local commands and the actual React editor in the native QA host.
// Give this script a disposable macos-flow fixture. It changes that fixture.
import {mkdirSync,readFileSync,mkdtempSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {dirname,resolve,join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import assert from "node:assert/strict";
import {launch} from "./macos-driver.mjs";
import {openPage,configure} from "./macos-matrix.mjs";
import {action} from "./macos-flow.mjs";

function pdf(text){
  const body=text?"BT /F1 12 Tf 10 100 Td (Fictional interview) Tj ET":"10 10 90 90 re f";
  const contents=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length "+body.length+" >>\nstream\n"+body+"\nendstream"];
  let file="%PDF-1.4\n",xref="xref\n0 6\n0000000000 65535 f \n";
  for(const [i,content] of contents.entries()){
    xref+=String(file.length).padStart(10,"0")+" 00000 n \n";
    file+=(i+1)+" 0 obj\n"+content+"\nendobj\n";
  }
  return Buffer.from(file+xref+"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+file.length+"\n%%EOF\n");
}

const data=resolve(process.argv[2]);
const proof=JSON.parse(readFileSync(join(dirname(data),"native-flow.json")));
assert.ok(proof.next && proof.ids?.report && proof.privatePractice);
const profile=process.argv.includes("--release")?"release":"debug";
const app=await launch(data,profile);
const {invoke,evaluate,until,send}=app;
const call=(name,input)=>invoke(name,{input},120000);
const click=async name=>{
  const value=await evaluate('(()=>{const button=[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==='+JSON.stringify(name)+' && b.offsetWidth && !b.disabled);if(!button)return false;button.click();return true;})()');
  assert.ok(value,"Unavailable control "+name);
};
const text="虚构实习生负责接口验证和单元测试";
const file="虚构 简历";
try{
 await send({op:"focus"});
 await until('!!document.querySelector("main h1")');
 await configure(app,"zh-CN","light");
 await send({op:"resize",width:1120,height:760});
 await wait(200);
 const view=await invoke("coach_view");
 assert.equal(view.caseId,proof.ids.case);
 const status=await invoke("library_status");
 const root=mkdtempSync(join(dirname(data),"accept-"));
 const docx=execFileSync("/usr/bin/textutil",["-stdin","-stdout","-format","txt","-encoding","UTF-8","-convert","docx"],{input:text});
 for(const [ext,payload] of [["txt",Buffer.from(text)],["md",Buffer.from("# "+text)],["docx",docx],["pdf",pdf(true)]]){
    console.log("Parsing",ext,payload.length);
    const item=await call("parse_import_bytes",{fileName:file+"."+ext,dataBase64:payload.toString("base64")});
    assert.ok(item.text.includes(ext==="pdf"?"Fictional interview":text));
 }
 await assert.rejects(call("parse_import_bytes",{fileName:"空白扫描件.pdf",dataBase64:pdf(false).toString("base64")}),/VALIDATION|INVALID/);
 console.log("PASS native TXT, MD, DOCX, text PDF, PDF with no text");
 await openPage(app,"analysis",180);
 await evaluate(`(()=>{const transfer=new DataTransfer();transfer.items.add(new File([${JSON.stringify(text)}],"虚构 简历.txt",{type:"text/plain"}));document.querySelector("main .mjb-page").dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:transfer}));return true;})()`);
 await until('[...document.querySelectorAll("textarea")].some(el=>el.value.includes('+JSON.stringify(text)+'))',4000);
 await click("保存");
 await until('!document.querySelector("dialog[open]")',4000);
 await wait(300);
 assert.ok((await invoke("library_status")).counts.resumes>status.counts.resumes);
 console.log("PASS native drop preview and explicit resume save");
 const base={company:"青禾示例",role:view.role};
 const summary="个人工作范围缺少验证说明";
 const sprint=await call("save_sprint_plan",{...base,status:"draft",summary,plan:{}});
 const company=await call("save_company_profile",{companyName:base.company,industry:"示例",credibility:"unverified",detail:{}});
 const story=await call("save_star_story",{title:"接口验收",situation:"版本升级",task:"确认兼容",action:"检查分页",result:"提出边界需求",source:"manual",tags:["接口"]});
 const o=await call("save_interview_outcome",{...base,round:"技术面",outcome:"rejected",summary,detail:{}});
 const debrief=await call("save_failure_debrief",{...base,round:"技术面",result:"rejected",summary,detail:{}});
 for(const result of [sprint,company,story,o,debrief])assert.ok(result.id);
 const readiness=await invoke("compute_readiness");
 assert.ok(readiness);
 for(const [source,item] of [["outcome",o],["debrief",debrief]]){
    const schedule={type:"practice",source,sourceId:item.id,quote:summary,goal:"验证个人贡献",method:"outline",delayed:true};
    const task=await action(app,schedule);
    assert.equal(await action(app,schedule),task);
    assert.ok((await invoke("coach_view")).scheduled.some(row=>row.id===task));
    if(source==="outcome"){
      await invoke("delete_interview_outcome",{id:o.id});
      await assert.rejects(action(app,schedule));
    }else{
      await call("save_failure_debrief",{...base,id:item.id,round:"技术面",result:"rejected",summary:"修改后的复盘",detail:{}});
    }
    assert.ok(!(await invoke("coach_view")).scheduled.some(row=>row.id===task));
 }
 console.log("PASS sprint, company, STAR, readiness, outcome/debrief practice and invalidation");
 const id=proof.ids.report;
 const original=await invoke("get_report",{id});
 await openPage(app,"report/"+id,250);
 await click("编辑复盘");
 await until('document.querySelector("main textarea")?.value.length>0');
 const line="追加复测笔记 "+randomUUID().slice(0,6);
 await evaluate(`(()=>{const e=document.querySelector("main textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,e.value+"\\n\\n"+${JSON.stringify(line)});e.dispatchEvent(new Event("input",{bubbles:true}));return true;})()`);
 await click("保存");
 await until('!document.querySelector("main textarea")');
 const updated=await invoke("get_report",{id});
 assert.ok(updated.markdown.includes(line));
 assert.notEqual(updated.revision,original.revision);
 await assert.rejects(call("delete_report",{id,expectedRevision:original.revision}));
 await call("delete_report",{id,expectedRevision:updated.revision});
 assert.ok((await invoke("restore_report",{id})).markdown.includes(line));
 console.log("PASS native report editor, revision conflict, soft delete and restore");
 const destPath=join(root,"虚构 资料库.mjbbackup");
 const saved=await call("create_library_backup",{destPath,includeCredentials:false});
 assert.ok(saved.manifestSha256);
 await assert.rejects(call("create_library_backup",{destPath,includeCredentials:false}));
 const preview=await invoke("preview_backup",{path:destPath});
 const targetDir=join(root,"测试 恢复");
 mkdirSync(targetDir);
 const args={backupPath:destPath,targetDir,expectedManifest:saved.manifestSha256,allowReplace:false,restoreCredentials:false};
 await assert.rejects(call("restore_library_backup",{...args,expectedManifest:"0".repeat(64)}));
 const restored=await call("restore_library_backup",args);
 assert.ok(restored);
 assert.ok(preview);
 const switched=await call("register_library",{name:"测试恢复",path:targetDir,switchTo:true});
 assert.ok(switched);
 const newView=await invoke("coach_view");
 assert.notEqual(newView.libraryId,view.libraryId);
 assert.equal(newView.caseId,view.caseId);
 assert.ok(newView.evidence.some(item=>item.corrected));
 const empty=join(root,"空白 岗位");
 mkdirSync(empty);
 await call("create_library",{name:"独立资料",path:empty,switchTo:true});
 const blank=await invoke("coach_view");
 assert.equal(blank.enabled,false);
 assert.equal(blank.evidence.length,0);
 assert.equal(blank.caseId,"");
 await call("switch_library",{id:view.libraryId});
 assert.equal((await invoke("coach_view")).libraryId,view.libraryId);
 console.log("PASS backup, no overwrite, stale preview, restore and library isolation");
} finally {await app.terminate();}
