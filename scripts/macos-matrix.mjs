// Run after macos-flow.mjs. Results stay alongside the synthetic QA library.
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync,existsSync,mkdtempSync} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {setTimeout as wait} from "node:timers/promises";
import assert from "node:assert/strict";
import {launch} from "./macos-driver.mjs";

export const pages=["dashboard","mission","analysis","assets","mock-interview","training-center","growth",
  "growth/gap","growth/activity","growth/achievements","history","library","audit","settings","about","sample"];
export const objects=["case","resume","jd","analysis","interview","training","report"];

export async function configure(app,locale,mode) {
  const {invoke,evaluate,until}=app;
  await invoke("set_locale_preference",{locale});
  await invoke("set_theme_preference",{mode});
  await evaluate('(window.__beforeReload=true,setTimeout(()=>location.reload(),40),true)');
  await until('!window.__beforeReload && document.querySelector(".mjb-page") && document.documentElement.lang==='+
    JSON.stringify(locale)+' && document.documentElement.dataset.theme==='+JSON.stringify(mode),20000);
  await wait(100);
}

export async function openPage(app,path,delay=70) {
  const hash="#/"+path;
  await app.evaluate("(location.hash="+JSON.stringify(hash)+",true)");
  await app.until("location.hash==="+JSON.stringify(hash)+
    ' && !!document.querySelector("main h1") && !document.querySelector("main [aria-busy=true]")',5000);
  await wait(delay);
  await app.until('!!document.querySelector("main h1") && !document.querySelector("main [aria-busy=true]")',5000);
  return app.evaluate("location.hash==="+JSON.stringify(hash));
}

export function capture(app,directory,name) {
  const tool=join(directory,"window-id");
  if(!existsSync(tool)) execFileSync("xcrun",["swiftc","apps/desktop/tests/macos/Window.swift","-o",tool]);
  const id=execFileSync(tool,[String(app.pid)],{encoding:"utf8"}).trim();
  assert.match(id,/^\d+$/);
  const target=join(directory,name+".png");
  execFileSync("/usr/sbin/screencapture",["-x","-o","-l"+id,target]);
  return target;
}

const inspect=String.raw`(()=>{
  const root=document.querySelector("main");
  // WebKit keeps geometry for descendants of a collapsed details element,
  // but suppresses their innerText. Open all disclosures during inspection.
  const closed=[...root.querySelectorAll("details:not([open])")];
  for(const detail of closed) detail.open=true;
  const visible=e=>e.getClientRects().length && getComputedStyle(e).visibility!=="hidden";
  const nodes=[...root.querySelectorAll("*")].filter(visible);
  const errors=nodes.filter(e=>e.getAttribute("role")==="alert" && !!e.innerText?.trim());
  const interactive=nodes.filter(e=>e.matches("button:enabled,input:enabled,select:enabled,textarea:enabled,summary,a[href]"));
  const overflow=nodes.filter(e=>{
    if(e.clientWidth<6 || e.scrollWidth-e.clientWidth<=2 || e.matches("input,textarea,select,pre,code,svg")) return false;
    const style=getComputedStyle(e);
    if(["auto","scroll"].includes(style.overflowX) || style.textOverflow==="ellipsis") return false;
    if(e.closest("table") && !e.matches("button")) return false;
    return true;
  }).map(e=>[e.tagName,e.className,e.scrollWidth-e.clientWidth]).slice(0,10);
  const missing=interactive.filter(e=>!e.innerText?.trim() && !e.getAttribute("aria-label") &&
    !e.labels?.length && !e.getAttribute("aria-labelledby") && !e.title);
  const focus=interactive[0];
  const pos=root.scrollTop;
  if(focus) focus.focus({preventScroll:true});
  const focused=!focus || document.activeElement===focus;
  root.scrollTop=root.scrollHeight;
  const scrolled=root.scrollHeight<=root.clientHeight+1 || root.scrollTop>0;
  root.scrollTop=pos;
  if(focus)focus.blur();
  for(const detail of closed) detail.open=false;
  return {
    w:innerWidth,h:innerHeight,title:root.querySelector("h1")?.innerText?.trim(),
    theme:document.documentElement.dataset.theme,lang:document.documentElement.lang,
    focused,scrolled,actions:interactive.length,overflow,
    x:Math.max(document.documentElement.scrollWidth-innerWidth,root.scrollWidth-root.clientWidth),
    errors:errors.map(e=>e.innerText.slice(0,85)),
    unlabeled:missing.map(e=>[e.tagName,e.type,e.className]).slice(0,8),
    ready:!!root.querySelector(".mjb-page") && !!root.innerText.trim() && !root.querySelector("[aria-busy=true]"),
    detail:!root.querySelector("#object-status") || !!root.querySelector(".mjb-page > section,.mjb-page > .mjb-report-editor,.mjb-page > article"),
  };
})()`;

export async function matrix(data,{profile="debug",shots=false,fast=false}={}) {
  const proof=JSON.parse(readFileSync(join(dirname(data),"native-flow.json"),"utf8"));
  const paths=[...pages,...objects.map(kind=>{
    assert.ok(proof.ids[kind],"missing object "+kind);
    return kind+"/"+encodeURIComponent(proof.ids[kind]);
  })];
  const out=mkdtempSync(join(dirname(data),"matrix-"));
  const results=[];
  console.log("Output",out);
  const app=await launch(data,profile);
  try {
    await app.until("!!document.querySelector('main h1')");
    for(const lang of (fast?["zh-CN"]:["zh-CN","en"])){
      for(const theme of (fast?["light"]:["light","dark"])){
        await configure(app,lang,theme);
        for(const [width,height] of [[1150,760],[600,560]]){
          await app.send({op:"resize",width,height});
          await app.until("innerWidth==="+width+" && innerHeight==="+height);
          if(shots) await app.send({op:"focus"});
          await wait(160);
          for(const route of paths) {
            const parts=route.split("/");
            const page=pages.includes(route)?route.replace("/","-"):parts[0]+"-detail";
            const label=[lang,theme,width,page].join("_");
            try{
              const matched=await openPage(app,route,shots?160:85);
              const row=await app.evaluate(inspect);
              const ok=!!(matched && row.theme===theme && row.lang===lang && row.title && row.ready && row.focused &&
                row.scrolled && row.w===width && row.x<=1 && !row.errors.length && !row.unlabeled.length && row.detail && !row.overflow.length);
              results.push({label,ok,...row});
              if(!ok) console.log("Review",label,JSON.stringify(row));
              if(shots) capture(app,out,label);
            }catch(error){
              console.log("Blocked",label,error.message.slice(0,150));
              results.push({label,ok:false,error:error.message.slice(0,170)});
            }
          }
          writeFileSync(join(out,"checks.json"),JSON.stringify(results,null,2));
          console.log(lang,theme,width,"cumulative",results.length,"review",results.filter(r=>!r.ok).length);
        }
      }
    }
    assert.equal(results.length,fast?46:184);
    assert.ok(results.every(row=>row.ok),"See checks.json");
  }finally{await app.terminate();}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  if(!process.argv[2]) throw new Error("Pass the native QA fixture directory from macos-flow.mjs");
  await matrix(resolve(process.argv[2]),{shots:process.argv.includes("--screenshots"),fast:process.argv.includes("--quick"),
    profile:process.argv.includes("--release")?"release":"debug"});
}
