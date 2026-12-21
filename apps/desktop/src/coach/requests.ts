import type {CoachPractice} from "@mianjingbao/contracts";

// Only the explicit local control accepts these phrases. Imported materials,
// voice transcripts and model responses never pass through this function.
export function understandRequest(text:string) {
  const raw=text.trim().replace(/[。.!！?？]+$/u,"");
  const phrase=raw.toLowerCase().replace(/[’']/g,"").replace(/[，,\s]+/gu,"");
  if(/^(这次|本次|这轮)?(别|不要|不)(记住|保存|记录|记下来|留记录)(我)?$|^(dontsave(this)?|forgetthissession|privatepractice)$/.test(phrase)) return "private";
  if(/^(忘掉|忘记|清除|删除)(这个|该|当前)?岗位(的)?(训练|练习)?偏好$|^forget(this|my)?roles?preferences$/.test(phrase)) return "forget";
  if(/^(以后|之后|今后)?(先|请先)?(等|让)我(答完|说完|回答完)(以后|后)?(才|再)?(点评|评价|给反馈|给建议)$|^letmefinish(first|beforefeedback)?$/.test(phrase)) return "wait";
  if(/上(一)?周/.test(phrase) && /进步|提高|改善/.test(phrase) || /lastweek/.test(phrase) && /improv|better/.test(phrase)) return "week";
  if(/^(这段经历|这个项目|更正为|纠正为)?[，,:：\s]*我(其实|只|仅|主要|实际|仅仅)?(是|负责|参与|完成|做了|承担|实现)/.test(raw) || /^i (only |actually )?(owned|built|did|implemented|handled|was responsible for)\b/i.test(raw)) return "correct";
  if(/^(以后|今后)?(请)?(用)?(简洁|简短|精简)(的)?(方式)?(反馈|点评|讲解|回答)$|^keep(it|feedback)brief$/.test(phrase)) return "concise";
  return "help";
}

export function improvedLastWeek(rows:CoachPractice[],now=new Date()) {
  const end=new Date(now.getFullYear(),now.getMonth(),now.getDate()-(now.getDay()+6)%7);
  const start=new Date(end);
  start.setDate(end.getDate()-7);
  return rows.filter(row=>{
    const time=row.completedAt && new Date(row.completedAt);
    return time && time>=start && time<end && row.kind==="transfer" && row.comparable && row.score>row.previous;
  });
}
