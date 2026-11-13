import type { PrismaClient } from "../src/generated/prisma/client";
import {
  AI_TRAINING_ITEMS,
  COMPANIES,
  CONCERNS,
  INTERVIEW_QUESTIONS,
  ROLE_PACKS,
  TASKS,
} from "./seed-data";

export const SYSTEM_USER_ID = "system_seed_001";
export const SYSTEM_USER_EMAIL = "system@mianjingbao.local";

const APP_CONFIG_DEFAULTS = [
  {
    key: "features.flags",
    category: "features",
    value: {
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
    },
  },
];

function json(value: unknown): string {
  return JSON.stringify(value);
}

export async function runSeed(prisma: PrismaClient): Promise<void> {
  await prisma.user.upsert({
    where: { id: SYSTEM_USER_ID },
    update: { email: SYSTEM_USER_EMAIL, name: "System Seed" },
    create: { id: SYSTEM_USER_ID, email: SYSTEM_USER_EMAIL, name: "System Seed" },
  });

  for (const c of CONCERNS) {
    await prisma.interviewerConcern.upsert({
      where: { concernKey: c.concernKey },
      update: {
        labelZh: c.labelZh,
        labelEn: c.labelEn,
        description: c.description,
        category: c.category,
        correctionAdvice: c.correctionAdvice,
        trainingPrompt: c.trainingPrompt,
      },
      create: {
        concernKey: c.concernKey,
        labelZh: c.labelZh,
        labelEn: c.labelEn,
        description: c.description,
        category: c.category,
        correctionAdvice: c.correctionAdvice,
        trainingPrompt: c.trainingPrompt,
      },
    });
  }

  for (const r of ROLE_PACKS) {
    await prisma.roleExpressionPack.upsert({
      where: { roleKey: r.roleKey },
      update: {
        labelZh: r.labelZh,
        labelEn: r.labelEn,
        capabilityModel: json(r.capabilityModel),
        jdKeywords: json(r.jdKeywords),
        questionTypes: json(r.questionTypes),
        focusPoints: json(r.focusPoints),
        typicalFailures: json(r.typicalFailures),
        starTemplate: r.starTemplate,
        projectTemplate: r.projectTemplate,
      },
      create: {
        roleKey: r.roleKey,
        labelZh: r.labelZh,
        labelEn: r.labelEn,
        capabilityModel: json(r.capabilityModel),
        jdKeywords: json(r.jdKeywords),
        questionTypes: json(r.questionTypes),
        focusPoints: json(r.focusPoints),
        typicalFailures: json(r.typicalFailures),
        starTemplate: r.starTemplate,
        projectTemplate: r.projectTemplate,
      },
    });
  }

  for (const item of AI_TRAINING_ITEMS) {
    const existing = await prisma.aiUsageTrainingItem.findFirst({ where: { question: item.question } });
    const data = {
      question: item.question,
      category: item.category,
      intent: item.intent,
      answerFramework: item.answerFramework,
      followUpDirs: json(item.followUpDirs),
      scoringCriteria: json(item.scoringCriteria),
    };
    if (existing) {
      await prisma.aiUsageTrainingItem.update({ where: { id: existing.id }, data });
    } else {
      await prisma.aiUsageTrainingItem.create({ data });
    }
  }

  for (const q of INTERVIEW_QUESTIONS) {
    const existing = await prisma.interviewQuestion.findFirst({
      where: { question: q.question, userId: SYSTEM_USER_ID },
    });
    const data = {
      category: q.category,
      question: q.question,
      intent: q.intent,
      answerFramework: q.answerFramework,
      followUpDirs: json(q.followUpDirs),
      hints: json(q.hints),
      scoringCriteria: json(q.scoringCriteria),
    };
    if (existing) {
      await prisma.interviewQuestion.update({ where: { id: existing.id }, data });
    } else {
      await prisma.interviewQuestion.create({ data: { ...data, userId: SYSTEM_USER_ID } });
    }
  }

  for (const c of COMPANIES) {
    const existing = await prisma.companyInterviewProfile.findFirst({
      where: { companyName: c.name, userId: SYSTEM_USER_ID },
    });
    const data = {
      companyName: c.name,
      industry: c.industry,
      commonRoles: c.roles,
      interviewStyle: c.style,
      questionTypes: c.qtypes,
      followUpPatterns: c.followup,
      focusPoints: c.focus,
      typicalFailures: c.failures,
      cultureKeywords: c.culture,
      scoringWeights: c.weights,
      source: c.source,
      sourceNote: c.note,
      credibility: c.cred,
      userId: SYSTEM_USER_ID,
    };
    if (existing) {
      await prisma.companyInterviewProfile.update({ where: { id: existing.id }, data });
    } else {
      await prisma.companyInterviewProfile.create({ data });
    }
  }

  for (const t of TASKS) {
    // (roleKey, taskType) 在源数据中存在不同标题的变体，去重键必须含 titleZh 才能保留全部内容
    const existing = await prisma.roleTask.findFirst({
      where: { roleKey: t.roleKey, taskType: t.taskType, titleZh: t.titleZh },
    });
    const data = {
      roleKey: t.roleKey,
      taskType: t.taskType,
      titleZh: t.titleZh,
      titleEn: t.titleEn,
      scenarioZh: t.scenarioZh,
      scenarioEn: t.scenarioEn,
      businessGoalZh: t.businessGoalZh,
      businessGoalEn: t.businessGoalEn,
      knownInfoZh: t.knownInfoZh,
      knownInfoEn: t.knownInfoEn,
      constraintsZh: t.constraintsZh,
      constraintsEn: t.constraintsEn,
      outputReqZh: t.outputReqZh,
      outputReqEn: t.outputReqEn,
      followUpZh: t.followUpZh,
      followUpEn: t.followUpEn,
      scoreDimensions: t.scoreDimensions,
      difficulty: t.difficulty,
    };
    if (existing) {
      await prisma.roleTask.update({ where: { id: existing.id }, data });
    } else {
      await prisma.roleTask.create({ data });
    }
  }

  for (const config of APP_CONFIG_DEFAULTS) {
    const existing = await prisma.appConfig.findUnique({ where: { key: config.key } });
    if (!existing) {
      await prisma.appConfig.create({
        data: { key: config.key, category: config.category, value: JSON.stringify(config.value) },
      });
    }
  }
}
