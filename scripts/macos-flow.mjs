// End-to-end native QA with a disposable library and an explicitly started
// loopback-only test provider. No cloud endpoint, API key or personal input.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {writeFileSync} from "node:fs";
import {dirname,join} from "node:path";
import {pathToFileURL} from "node:url";
import {fresh,launch} from "./macos-driver.mjs";

const providerId="openai-compatible";
const role="AI 应用开发实习生";
const company="青禾示例";
const jdSummary="设计检索服务，能讲清自己负责的接口、技术取舍与效果验证。";
const resume="全栈实习生。团队完成了检索模块，支持笔记召回。";
const answers=[
  ["我们团队实现了检索模块。","团队按项目要求做了测试。"],
  ["小组完成了召回功能。","我们一起做了联调。"],
  ["我只负责接口，检索策略由同事负责。","我用固定请求集验证接口的分页边界与错误恢复。"],
];

export async function action(app,action,caseId) {
  const {libraryId,revision,caseId:active}=await app.invoke("coach_view",caseId?{caseId}:{});
  return app.invoke("coach_action",{input:{libraryId,caseId:caseId??active,revision,action}});
}

function call(app,command,input) {
  return app.invoke(command,{input:{requestId:randomUUID(),providerId,...input}},150000);
}

export async function setup(app,proof) {
  const {invoke}=app;
  const blank=await invoke("coach_view");
  assert.equal(blank.enabled,false);
  assert.equal(blank.facts.length+blank.evidence.length,0);
  await invoke("save_provider_config",{config:{providerId,baseUrl:"http://127.0.0.1:18314/v1",
    model:"qwen3-4b",enabled:true,networkScope:"local",cloudConsent:false},purposes:[]});
  await invoke("set_provider_active",{providerId});
  assert.equal(await invoke("test_ai_connection",{providerId,requestId:randomUUID()}),"ok");
  const temporary=await call(app,"private_practice",{question:"你做了哪些工作？",answer:"我们完成了检索模块。",language:"zh-CN"});
  assert.ok(temporary.feedback && temporary.question);
  const status=await invoke("library_status");
  assert.ok(Object.values(status.counts).every((x)=>x===0));
  const counters=execFileSync("/usr/bin/sqlite3",["-readonly",status.databasePath,
    "SELECT (SELECT count(*) FROM draft),(SELECT count(*) FROM ai_call_log WHERE task_type<>'connection-test');"],{encoding:"utf8"});
  assert.equal(counters.trim(),"0|0");
  proof.privatePractice=true;
  const resumeId=(await invoke("create_resume",{input:{title:"检索项目 · 实习简历",content:resume,isDefault:true}})).id;
  const jdId=(await invoke("create_job_description",{input:{company,position:role,category:"general",content:jdSummary}})).id;
  const caseId=(await invoke("create_case",{input:{resumeId,jdId,company,role}})).id;
  proof.ids={resume:resumeId,jd:jdId,case:caseId};
  await action(app,{type:"enable",enabled:true});
  await action(app,{type:"save",preferences:{minutes:15,language:"zh-CN",length:"concise",waitForAnswer:true}},caseId);
  const report=await call(app,"run_analysis",{caseId,resumeId,jdId});
  assert.ok(report.id && report.summary);
  proof.ids.analysis=report.id;
}

async function practice(app,view,proof) {
  const source=view.evidence.find(item=>item.corrected && item.answer==="我只负责接口");
  assert.ok(source);
  assert.notEqual(view.plan.state,"recurring");
  const schedule={type:"practice",source:"evidence",sourceId:source.id,evidenceId:source.id,
    quote:source.answer,goal:"明确个人贡献和验证结果",method:"outline",delayed:false};
  const rewrite=await action(app,schedule);
  assert.equal(await action(app,schedule),rewrite);
  await app.invoke("start_training_task",{id:rewrite});
  const original=await call(app,"evaluate_training_task",{taskId:rewrite,answer:"我负责实现接口，完成了联调。"});
  assert.equal(original.status,"completed");
  const transfer=await action(app,{type:"transfer",parentId:rewrite,method:"outline",delayed:false});
  assert.notEqual(rewrite,transfer);
  await app.invoke("start_training_task",{id:transfer});
  const revised=await call(app,"evaluate_training_task",{taskId:transfer,answer:"我负责接口校验，使用固定请求集回放验证异常分支和分页边界。团队负责上线。"});
  assert.equal(revised.status,"completed");
  assert.notEqual(revised.questionText,original.questionText);
  const review=await app.invoke("coach_view");
  const pair=review.recent.find(row=>row.id===transfer);
  assert.ok(pair?.comparable);
  assert.equal(pair.previous,original.postScore);
  assert.equal(pair.score,revised.postScore);
  await action(app,{type:"feedback",taskId:transfer,value:1});
  const report=await app.invoke("get_training_report",{id:transfer});
  assert.ok(report.markdown);
  proof.ids.training=transfer;
  proof.scores=[original.postScore,revised.postScore];
  proof.next=await action(app,{type:"transfer",parentId:transfer,method:"outline",delayed:true});
  const plan=await app.invoke("coach_view");
  assert.ok(Date.parse(plan.scheduled.find(x=>x.id===proof.next).dueAt)>Date.now());
}

export async function flow(data,profile="debug") {
  const proof={sessions:[],launch:[],ms:{},model:"qwen3-4b"};
  const record=()=>writeFileSync(join(dirname(data),"native-flow.json"),JSON.stringify(proof,null,2)+"\n");
  for(let step=0;step<3;step++){
    const app=await launch(data,profile);
    try {
      proof.launch.push(app.launchMs);
      const {invoke}=app;
      if(step===0) await setup(app,proof);
      const view=await invoke("coach_view");
      assert.equal(view.caseId,proof.ids.case);
      assert.equal(view.preferences.length,"concise");
      assert.equal(view.preferences.waitForAnswer,true);
      if(step===0) assert.equal(view.plan.state,"unverified");
      if(step===1) assert.equal(view.plan.state,"single");
      if(step===2) {
        assert.equal(view.plan.state,"recurring");
        assert.equal(view.plan.sources.length,2);
        assert.equal(view.plan.focus,"ownership");
        const id=view.plan.sources[0];
        const item=view.evidence.find(e=>e.id===id);
        proof.before={state:view.plan.state,sources:view.plan.sources.map(k=>view.evidence.find(e=>e.id===k).answer),next:view.plan.nextQuestion};
        const correction={type:"review",decision:"correct",ids:["answer:"+id],content:"我只负责接口"};
        await action(app,correction);
        const fresh=await invoke("coach_view");
        assert.equal(fresh.plan.state,"single");
        assert.ok(fresh.evidence.some(row=>row.corrected && row.answer==="我只负责接口"));
        assert.ok(!fresh.evidence.some(row=>row.answer===item.answer));
        proof.after={state:fresh.plan.state,focus:fresh.plan.focus,next:fresh.plan.nextQuestion};
      }
      const start=performance.now();
      const session=await call(app,"create_interview",{caseId:view.caseId,targetRole:role,jdSummary,mode:"technical",totalRounds:2});
      proof.ms["opening"+step]=performance.now()-start;
      const id=session.id;
      if(step===0){
        assert.equal((await invoke("pause_interview",{id})).status,"paused");
        const continued=await invoke("resume_interview",{id});
        assert.equal(continued.rounds[0].question,session.rounds[0].question);
      }
      for(const roundIndex of [0,1]){
        const timed=performance.now();
        const args={sessionId:id,roundIndex,answer:answers[step][roundIndex]};
        const result=await call(app,"submit_interview_answer",args);
        assert.equal(result.rounds[roundIndex].answer,args.answer);
        proof.ms["answer"+step+roundIndex]=performance.now()-timed;
      }
      const done=await invoke("complete_interview",{id});
      assert.equal(done.status,"completed");
      const report=await invoke("get_interview_report",{id});
      assert.ok(report.markdown);
      proof.ids.interview=id;
      proof.ids.report=report.id;
      proof.sessions.push({opening:done.rounds[0].question,follow:done.rounds[1].question,rounds:done.rounds.length});
      console.log("Native interview",step+1,view.plan.state,done.rounds.length);
      if(step===2) {
        assert.match(done.rounds[0].question,/接口/);
        assert.notEqual(done.rounds[1].question,done.rounds[0].question);
        await practice(app,await invoke("coach_view"),proof);
      }
    }finally{
      record();
      // Terminate the entire synthetic QA process between sessions. The
      // installed-application suite exercises menu-driven graceful shutdown.
      await app.terminate();
    }
  }
  return proof;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  if(!process.argv.includes("--local-model")) throw new Error("Requires the dedicated QA loopback model. Pass --local-model explicitly.");
  const data=fresh(process.env.MJB_TEST_PARENT);
  console.log("Native fixture",data);
  const proof=await flow(data,process.argv.includes("--release")?"release":"debug");
  console.log("Completed three native launches, transfer and feedback",proof.scores);
}
