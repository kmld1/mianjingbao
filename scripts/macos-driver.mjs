// Pipe transport for unbundled qa-native builds. The child owns an isolated
// application support directory and never listens on a local or network port.
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {setTimeout as wait} from "node:timers/promises";
import {fileURLToPath} from "node:url";

export const identifier = "com.mianjingbao.critical024.qa";
const root = fileURLToPath(new URL("../",import.meta.url));
export function fresh(parent=tmpdir()) {
  const folder=mkdtempSync(join(realpathSync(parent),"mjb-qa-"));
  const data=join(folder,identifier);
  mkdirSync(data,{mode:0o700});
  writeFileSync(join(data,"qa-identity.txt"),identifier,{flag:"wx",mode:0o600});
  return data;
}

export async function launch(data=fresh(),profile="debug"){
  if(process.platform!=="darwin" || !["debug","release"].includes(profile)) throw new Error("Use a macOS QA build.");
  if(!realpathSync(data).endsWith("/"+identifier) || readFileSync(join(data,"qa-identity.txt"),"utf8")!==identifier)
    throw new Error("Unknown QA library.");
  const started=performance.now();
  const binary=resolve(root,"apps/desktop/src-tauri/target",profile,"mianjingbao-desktop");
  const child=spawn(binary,[],{stdio:["pipe","pipe","inherit"],
    env:{...process.env,MJB_QA_DATA_DIR:data,MJB_QA_PIPE:"1",HOME:resolve(data,"..")}});
  let sequence=0;
  const pending=new Map();
  const stream=createInterface({input:child.stdout});
  stream.on("line",(line)=>{
    if(!line.startsWith("MJB_NATIVE_QA ")) return;
    const {id,value}=JSON.parse(line.slice("MJB_NATIVE_QA ".length));
    pending.get(id)?.(value);
  });
  const exited=new Promise((done)=>{
    const clean=(code)=>{
      for(const finish of pending.values()) finish({error:"QA process exited"});
      done(code);
    };
    child.once("error",clean); child.once("exit",clean);
  });
  function send(command,timeout=15000){
    return new Promise((resolve,reject)=>{
      if(child.exitCode!==null || child.signalCode!==null) return reject(new Error("QA application has exited."));
      const id=++sequence;
      const timer=setTimeout(()=>{pending.delete(id); reject(new Error("QA timeout "+command.op+" #"+id));},timeout);
      pending.set(id,(reply)=>{
        clearTimeout(timer);pending.delete(id);
        if(!reply || reply.error) reject(new Error(reply?.error || "Missing reply"));
        else resolve(reply.data);
      });
      child.stdin.write(JSON.stringify({id,command})+"\n");
    });
  }
  const evaluate=(expression,timeout)=>send({op:"eval",expression},timeout);
  async function until(expression,timeout=10000,delay=20){
    const stop=performance.now()+timeout;
    let error;
    do{
      try {
        const result=await evaluate(expression,Math.min(timeout,300));
        if(result) return result;
      } catch(e){error=e;}
      if(child.exitCode!==null || child.signalCode!==null) throw new Error("QA process stopped");
      await wait(delay);
    }while(performance.now()<stop);
    throw error ?? new Error("Unmet UI condition: "+expression.slice(0,170));
  }
  async function inPage(body,timeout=30000){
    const slot="__qaResult"+(++sequence);
    await evaluate('(()=>{(async()=>{'+body+'})().then(data=>window.'+slot+'={data},e=>window.'+slot+'={error:String(e?.code??e)});return true})()');
    const result=await until("window."+slot,timeout,10);
    await evaluate("delete window."+slot);
    if(result.error) throw new Error(result.error);
    return result.data;
  }
  async function invoke(name,params={},timeout){
    return inPage("return await window.__TAURI_INTERNALS__.invoke("+JSON.stringify(name)+","+JSON.stringify(params)+");",timeout);
  }
  function terminate(){
    if(child.exitCode===null && child.signalCode===null) child.kill("SIGTERM");
    return exited;
  }
  try {
    await until('document.querySelector(".mjb-page") && !!window.__TAURI_INTERNALS__',30000);
    return {send,evaluate,until,inPage,invoke,exited,terminate,pid:child.pid,data,launchMs:performance.now()-started};
  }catch(e){await terminate();throw e;}
}
