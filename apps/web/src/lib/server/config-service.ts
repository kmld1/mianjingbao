import { prisma } from "../prisma";

const API_FORBIDDEN_CATEGORIES = new Set(["auth", "secrets"]);

export function isApiForbiddenCategory(category: string): boolean {
  return API_FORBIDDEN_CATEGORIES.has(category);
}

export async function getAppConfig<T>(key: string, fallback: T): Promise<T> {
  const row = await prisma.appConfig.findUnique({ where: { key } });
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export async function setAppConfig(key: string, value: unknown, category = "general") {
  return prisma.appConfig.upsert({
    where: { key },
    create: { key, value: JSON.stringify(value), category },
    update: { value: JSON.stringify(value), category },
  });
}

export async function getSecretConfig(key: string) {
  const row = await prisma.appConfig.findUnique({ where: { key } });
  if (!row || !isApiForbiddenCategory(row.category)) return null;
  return row.value;
}

export async function getFeatureFlags() {
  return getAppConfig("features.flags", {
    globalAiEnabled: true,
    pressureInterview: true,
    companyStyle: true,
    rejectionDebrief: true,
    videoAnalysis: true,
    avatarAdvanced: true,
    deepAgent: true,
    voiceInput: true,
    voiceOutput: true,
    aiMemory: true,
  });
}
