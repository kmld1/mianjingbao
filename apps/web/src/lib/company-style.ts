import type { CompanyProfile, CompanyStyleType } from "./types";

const COMPANY_PROFILES_KEY = "mianjingbao_company_profiles";
const COMPANY_SESSIONS_KEY = "mianjingbao_company_sessions";

export const COMPANY_STYLE_LABELS: Record<CompanyStyleType, { zh: string; en: string; desc: string }> = {
  big_tech: { zh: "大厂风格", en: "Big Tech", desc: "重项目细节、技术深度、系统设计" },
  startup: { zh: "创业公司风格", en: "Startup", desc: "重全面性、主动性、解决问题能力" },
  soe: { zh: "国企/稳定型风格", en: "SOE/Stable", desc: "重稳定性、合规性、团队协作" },
  foreign: { zh: "外企风格", en: "Foreign", desc: "重沟通、清晰度、结构化表达" },
  tech_driven: { zh: "技术导向型", en: "Tech-Driven", desc: "重逻辑、深度、技术原理" },
  business_driven: { zh: "业务导向型", en: "Business-Driven", desc: "重业务理解、结果导向、数据驱动" },
  strict_pressure: { zh: "严格压力型", en: "Strict Pressure", desc: "重临场反应、稳定性、抗压能力" },
  casual: { zh: "轻松交流型", en: "Casual", desc: "重沟通能力、文化匹配、潜力" },
};

export const DEFAULT_SCORING_WEIGHTS: Record<CompanyStyleType, { logic: number; expression: number; professionalism: number; structure: number; depth: number }> = {
  big_tech: { logic: 25, expression: 15, professionalism: 25, structure: 15, depth: 20 },
  startup: { logic: 20, expression: 20, professionalism: 15, structure: 15, depth: 30 },
  soe: { logic: 20, expression: 25, professionalism: 20, structure: 25, depth: 10 },
  foreign: { logic: 20, expression: 30, professionalism: 15, structure: 25, depth: 10 },
  tech_driven: { logic: 30, expression: 10, professionalism: 25, structure: 15, depth: 20 },
  business_driven: { logic: 15, expression: 25, professionalism: 25, structure: 20, depth: 15 },
  strict_pressure: { logic: 25, expression: 20, professionalism: 15, structure: 20, depth: 20 },
  casual: { logic: 15, expression: 30, professionalism: 15, structure: 20, depth: 20 },
};

export function saveCompanyProfile(profile: CompanyProfile): void {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(COMPANY_PROFILES_KEY);
    const arr: CompanyProfile[] = raw ? JSON.parse(raw) : [];
    const idx = arr.findIndex((p) => p.companyName === profile.companyName);
    if (idx >= 0) {
      arr[idx] = profile;
    } else {
      arr.unshift(profile);
    }
    if (arr.length > 30) arr.splice(30);
    localStorage.setItem(COMPANY_PROFILES_KEY, JSON.stringify(arr));
  } catch {}
}

export function getCompanyProfiles(): CompanyProfile[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(COMPANY_PROFILES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export function getCompanyProfileByName(name: string): CompanyProfile | null {
  const profiles = getCompanyProfiles();
  return profiles.find((p) => p.companyName.toLowerCase() === name.toLowerCase()) || null;
}

export function deleteCompanyProfile(name: string): void {
  try {
    const raw = localStorage.getItem(COMPANY_PROFILES_KEY);
    const arr: CompanyProfile[] = raw ? JSON.parse(raw) : [];
    const filtered = arr.filter((p) => p.companyName !== name);
    localStorage.setItem(COMPANY_PROFILES_KEY, JSON.stringify(filtered));
  } catch {}
}

export interface CompanySession {
  ts: number;
  companyName: string;
  styleType: CompanyStyleType;
  score: number;
  dimensions: { logic: number; expression: number; professionalism: number; structure: number; depth: number };
}

export function saveCompanySession(session: CompanySession): void {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(COMPANY_SESSIONS_KEY);
    const arr: CompanySession[] = raw ? JSON.parse(raw) : [];
    arr.unshift(session);
    if (arr.length > 50) arr.splice(50);
    localStorage.setItem(COMPANY_SESSIONS_KEY, JSON.stringify(arr));
  } catch {}
}

export function getCompanySessions(): CompanySession[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(COMPANY_SESSIONS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}
