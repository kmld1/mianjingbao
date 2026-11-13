import { prisma } from "@/lib/prisma";
import { getAppConfig } from "@/lib/server/config-service";

export interface SetupState {
  completed: boolean;
  completedAt?: string;
  version?: number;
  ownerCreated: boolean;
  aiConfigured: boolean;
  privacyModeConfigured: boolean;
  /** schema 迁移已完成（AppConfig 表存在） */
  databaseReady: boolean;
  /** 数据库已 ready 但 setup 尚未完成 */
  requiresSetup: boolean;
}

/**
 * 探测 schema 是否已迁移：查询 sqlite_master 中是否存在 AppConfig 表。
 * fresh DB（未执行 migration）时 libsql 会自动创建空库文件，此时
 * sqlite_master 查询成功但无 AppConfig → false；文件损坏导致查询抛错
 * 则原样上抛（真实 error，不吞）。
 */
export async function isSchemaReady(): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ name: string }>>`
    SELECT name FROM sqlite_master WHERE type='table' AND name='AppConfig'
  `;
  return rows.length > 0;
}

export async function isSetupComplete(): Promise<boolean> {
  if (!(await isSchemaReady())) return false;
  const setup = await getAppConfig<{ completedAt?: string } | null>("system.setup", null);
  return Boolean(setup?.completedAt);
}

/** 非敏感安装状态（可匿名读取；绝不返回任何 secret/路径/身份信息）。 */
export async function getSetupState(): Promise<SetupState> {
  const databaseReady = await isSchemaReady();
  if (!databaseReady) {
    return {
      completed: false,
      ownerCreated: false,
      aiConfigured: false,
      privacyModeConfigured: false,
      databaseReady: false,
      requiresSetup: true,
    };
  }

  const [setup, localUser, providers, policy] = await Promise.all([
    getAppConfig<{ completedAt?: string; version?: number } | null>("system.setup", null),
    getAppConfig<string | null>("system.localUser", null),
    getAppConfig<unknown[]>("ai.providers", []),
    getAppConfig<{ mode?: string } | null>("ai.policy", null),
  ]);
  const ownerCreated = Boolean(localUser);
  const aiConfigured = Array.isArray(providers) && providers.length > 0;
  const privacyModeConfigured = Boolean(policy?.mode);
  const completed = Boolean(setup?.completedAt);
  return {
    completed,
    completedAt: setup?.completedAt,
    version: setup?.version,
    ownerCreated,
    aiConfigured,
    privacyModeConfigured,
    databaseReady,
    requiresSetup: !completed,
  };
}

export async function getLocalOwnerUser() {
  const ownerId = await getAppConfig<string | null>("system.localUser", null);
  if (!ownerId) return null;
  return prisma.user.findUnique({ where: { id: ownerId } });
}
