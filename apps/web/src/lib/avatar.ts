import type { CompanyStyleType, PressureMode, AvatarStateType, AvatarMoodType, AvatarStyleConfig, AvatarSession, AvatarFeedback } from "./types";

export type { AvatarStateType, AvatarMoodType, AvatarStyleConfig, AvatarSession, AvatarFeedback };

export const AVATAR_STYLE_CONFIGS: Record<CompanyStyleType, AvatarStyleConfig> = {
  big_tech: { styleType: "big_tech", name: "资深技术总监", nameEn: "Senior Tech Director", title: "大厂风格", titleEn: "Big Tech Style", colorPrimary: "#4f5f8f", colorSecondary: "#6f7fb0", iconEmoji: "企", toneStyle: "专业严谨，追问技术细节", paceStyle: "节奏紧凑，不拖泥带水", followUpIntensity: 8, debriefStyle: "逐条分析技术短板" },
  startup: { styleType: "startup", name: "创业合伙人", nameEn: "Startup Partner", title: "创业公司风格", titleEn: "Startup Style", colorPrimary: "#b5823b", colorSecondary: "#d2a664", iconEmoji: "创", toneStyle: "热情直接，关注结果", paceStyle: "快速切换话题", followUpIntensity: 6, debriefStyle: "指出最关键的1-2个问题" },
  soe: { styleType: "soe", name: "人事主管", nameEn: "HR Manager", title: "国企/稳定型", titleEn: "SOE / Stable Style", colorPrimary: "#4f8f6a", colorSecondary: "#79a985", iconEmoji: "稳", toneStyle: "温和但严谨，注重合规", paceStyle: "节奏平稳，给思考时间", followUpIntensity: 4, debriefStyle: "强调稳定性和团队协作" },
  foreign: { styleType: "foreign", name: "全球HR总监", nameEn: "Global HR Director", title: "外企风格", titleEn: "Multinational Style", colorPrimary: "#6f7fb0", colorSecondary: "#9aa4d6", iconEmoji: "沟", toneStyle: "开放包容，重视沟通", paceStyle: "节奏适中，鼓励互动", followUpIntensity: 5, debriefStyle: "关注沟通和结构化表达" },
  tech_driven: { styleType: "tech_driven", name: "首席架构师", nameEn: "Chief Architect", title: "技术导向型", titleEn: "Tech-Driven Style", colorPrimary: "#4f5f8f", colorSecondary: "#7f8796", iconEmoji: "技", toneStyle: "技术至上，深挖原理", paceStyle: "节奏快，追问密集", followUpIntensity: 9, debriefStyle: "技术深度逐条分析" },
  business_driven: { styleType: "business_driven", name: "业务VP", nameEn: "Business VP", title: "业务导向型", titleEn: "Business-Driven Style", colorPrimary: "#7f8796", colorSecondary: "#b5823b", iconEmoji: "业", toneStyle: "结果导向，关注数据", paceStyle: "节奏适中，关注逻辑", followUpIntensity: 7, debriefStyle: "业务理解和数据驱动分析" },
  strict_pressure: { styleType: "strict_pressure", name: "压力面试官", nameEn: "Pressure Interviewer", title: "压力型", titleEn: "Pressure Style", colorPrimary: "#b65f5f", colorSecondary: "#cf7d7d", iconEmoji: "压", toneStyle: "施压质疑，不轻易认可", paceStyle: "节奏快，连续追问", followUpIntensity: 10, debriefStyle: "压力下暴露的关键问题" },
  casual: { styleType: "casual", name: "团队Lead", nameEn: "Team Lead", title: "轻松交流型", titleEn: "Casual Style", colorPrimary: "#4f8f6a", colorSecondary: "#79a985", iconEmoji: "队", toneStyle: "轻松友好，像聊天", paceStyle: "节奏慢，给空间", followUpIntensity: 3, debriefStyle: "温和建议，鼓励为主" },
};

export const AVATAR_STATE_LABELS: Record<AvatarStateType, { zh: string; en: string }> = {
  welcome: { zh: "欢迎", en: "Welcome" },
  questioning: { zh: "提问中", en: "Questioning" },
  challenging: { zh: "质疑中", en: "Challenging" },
  approving: { zh: "认可中", en: "Approving" },
  pressuring: { zh: "施压中", en: "Pressuring" },
  summarizing: { zh: "总结中", en: "Summarizing" },
  listening: { zh: "倾听中", en: "Listening" },
  thinking: { zh: "思考中", en: "Thinking" },
};

export const AVATAR_MOOD_LABELS: Record<AvatarMoodType, { zh: string; en: string }> = {
  neutral: { zh: "中性", en: "Neutral" },
  serious: { zh: "严肃", en: "Serious" },
  friendly: { zh: "友好", en: "Friendly" },
  stern: { zh: "严厉", en: "Stern" },
  impressed: { zh: "认可", en: "Impressed" },
  skeptical: { zh: "怀疑", en: "Skeptical" },
  encouraging: { zh: "鼓励", en: "Encouraging" },
};

export const AVATAR_STATE_COLORS: Record<AvatarStateType, string> = {
  welcome: "#4f5f8f",
  questioning: "#4f5f8f",
  challenging: "#b5823b",
  approving: "#4f8f6a",
  pressuring: "#b65f5f",
  summarizing: "#7f8796",
  listening: "#6f7fb0",
  thinking: "#7f8796",
};

export const AVATAR_MOOD_COLORS: Record<AvatarMoodType, string> = {
  neutral: "#7f8796",
  serious: "#4f5f8f",
  friendly: "#4f8f6a",
  stern: "#b65f5f",
  impressed: "#b5823b",
  skeptical: "#b5823b",
  encouraging: "#6f7fb0",
};

export function getAvatarState(params: {
  isAiTurn: boolean;
  isLoading: boolean;
  isUserSpeaking: boolean;
  followupType?: string;
  pressureMode: PressureMode;
  score?: number;
  isFinished: boolean;
}): { state: AvatarStateType; mood: AvatarMoodType } {
  if (params.isFinished) return { state: "summarizing", mood: "neutral" };
  if (params.isLoading) return { state: "thinking", mood: "neutral" };
  if (params.isUserSpeaking) return { state: "listening", mood: params.score && params.score >= 70 ? "impressed" : "serious" };
  if (params.isAiTurn) {
    if (params.followupType === "challenge" || params.followupType === "evidence" || params.followupType === "verify") {
      return { state: "challenging", mood: "skeptical" };
    }
    if (params.pressureMode === "pressure" || params.pressureMode === "brutal") {
      return { state: "pressuring", mood: "stern" };
    }
    if (params.score && params.score >= 80) return { state: "approving", mood: "impressed" };
    if (params.score && params.score < 50) return { state: "challenging", mood: "skeptical" };
    return { state: "questioning", mood: params.pressureMode === "gentle" ? "friendly" : "serious" };
  }
  return { state: "questioning", mood: "neutral" };
}

const AVATAR_SESSIONS_KEY = "mianjingbao_avatar_sessions";
const AVATAR_FEEDBACKS_KEY = "mianjingbao_avatar_feedbacks";

export function saveAvatarSession(session: AvatarSession): void {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(AVATAR_SESSIONS_KEY);
    const arr: AvatarSession[] = raw ? JSON.parse(raw) : [];
    arr.unshift(session);
    if (arr.length > 50) arr.splice(50);
    localStorage.setItem(AVATAR_SESSIONS_KEY, JSON.stringify(arr));
  } catch {}
}

export function getAvatarSessions(): AvatarSession[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(AVATAR_SESSIONS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export function saveAvatarFeedback(feedback: AvatarFeedback): void {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(AVATAR_FEEDBACKS_KEY);
    const arr: AvatarFeedback[] = raw ? JSON.parse(raw) : [];
    arr.unshift(feedback);
    if (arr.length > 20) arr.splice(20);
    localStorage.setItem(AVATAR_FEEDBACKS_KEY, JSON.stringify(arr));
  } catch {}
}

export function getAvatarFeedbacks(): AvatarFeedback[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(AVATAR_FEEDBACKS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export function getAvatarStats(): { totalSessions: number; bestStyle: string; worstStyle: string; avgScore: number } {
  const sessions = getAvatarSessions();
  if (sessions.length === 0) return { totalSessions: 0, bestStyle: "", worstStyle: "", avgScore: 0 };
  const styleScores: Record<string, { total: number; count: number }> = {};
  let totalScore = 0;
  for (const s of sessions) {
    totalScore += s.score;
    if (!styleScores[s.styleType]) styleScores[s.styleType] = { total: 0, count: 0 };
    styleScores[s.styleType].total += s.score;
    styleScores[s.styleType].count += 1;
  }
  let bestStyle = "";
  let worstStyle = "";
  let bestAvg = -1;
  let worstAvg = 101;
  for (const [style, data] of Object.entries(styleScores)) {
    const avg = data.total / data.count;
    if (avg > bestAvg) { bestAvg = avg; bestStyle = style; }
    if (avg < worstAvg) { worstAvg = avg; worstStyle = style; }
  }
  return { totalSessions: sessions.length, bestStyle, worstStyle, avgScore: Math.round(totalScore / sessions.length) };
}
