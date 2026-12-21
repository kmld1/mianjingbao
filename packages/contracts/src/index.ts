/**
 * MJB-NEXT IPC 契约（TypeScript 侧唯一事实来源）。
 *
 * 规则：
 * - 所有 Tauri Command 的入参/返回值必须在此定义；
 * - Rust 侧 `src-tauri/src/contracts.rs` 的 serde 结构必须与这里逐字段一致；
 * - 修改契约视为版本变更：同步更新两处并补契约测试。
 *
 * 错误分类沿用旧版 `packages/ai/src/errors.ts` 的 AI 错误码，并补充数据/权限/平台错误。
 */

export const CONTRACT_VERSION = "mjb-next/2" as const;

/* ------------------------------------------------------------------ 错误 */

export const AI_ERROR_CODES = [
  "AI_NOT_CONFIGURED",
  "AI_PROVIDER_UNREACHABLE",
  "AI_AUTH_FAILED",
  "AI_MODEL_NOT_FOUND",
  "AI_TIMEOUT",
  "AI_OUTPUT_INVALID",
  "AI_RATE_LIMIT",
  "AI_PROVIDER_ERROR",
  "AI_ABORTED",
  "AI_STREAM_INTERRUPTED",
] as const;

export type AiErrorCode = (typeof AI_ERROR_CODES)[number];

export const APP_ERROR_CODES = [
  ...AI_ERROR_CODES,
  "AI_OUTPUT_TRUNCATED",
  "AI_OUTPUT_INCOMPLETE",
  "AUTH_REQUIRED",
  "AI_PERMISSION_REQUIRED",
  "PERMISSION_DENIED",
  "VALIDATION_ERROR",
  "NOT_FOUND",
  "CONFLICT",
  "DATABASE_ERROR",
  "MIGRATION_ERROR",
  "DATA_CORRUPTED",
  "BACKUP_INVALID",
  "RESTORE_FAILED",
  "PLATFORM_ERROR",
  "CANCELLED",
  "INTERNAL_ERROR",
  "WORKSPACE_READ_ONLY",
  "WORKSPACE_INVALID",
  "AGENT_RUN_UNAVAILABLE",
  "AGENT_TOOL_DENIED",
  "ALREADY_IMPORTED",
  "ALREADY_INITIALIZED",
  "BACKUP_ASSET_MISMATCH",
  "BACKUP_DATABASE_INVALID",
  "BACKUP_HASH_MISMATCH",
  "BACKUP_INTEGRITY_FAILED",
  "BACKUP_MANIFEST_MISMATCH",
  "BACKUP_PASSPHRASE_INVALID",
  "BACKUP_SOURCE_CHANGED",
  "BACKUP_TARGET_EXISTS",
  "BACKUP_TARGET_NOT_EMPTY",
  "BACKUP_UNSUPPORTED_VERSION",
  "CREDENTIAL_RESTORE_PENDING",
  "CREDENTIAL_ROLLBACK_FAILED",
  "DB_NEWER_THAN_APP",
  "EXPORT_TARGET_EXISTS",
  "EXTERNAL_MODIFICATION",
  "FOREIGN_KEY_VIOLATIONS",
  "IMPORT_BUSY",
  "INTEGRITY_CHECK_FAILED",
  "LEGACY_RANGE_WARNING",
  "LIBRARY_IDENTITY_MISMATCH",
  "LIBRARY_NOT_FOUND",
  "LIBRARY_PATH_MISSING",
  "LIBRARY_REGISTRY_NEWER",
  "LIBRARY_REGISTRY_READ_ONLY",
  "MEMORY_EVIDENCE_MISSING",
  "MEMORY_WITHOUT_EVIDENCE",
  "MIGRATION_FAILED",
  "MIGRATION_INVALID_JSON",
  "MIGRATION_INVALID_TIME",
  "MIGRATION_JSON_INVALID",
  "MIGRATION_NULL_REQUIRED",
  "REPORT_DELETED",
  "REPORT_FILE_MISMATCH",
  "REPORT_FILE_MISSING",
  "REPORT_PATH_UNSAFE",
  "RESTORE_INTENT_INVALID",
  "SCORE_INTEGRITY_ERROR",
  "SECURE_STORAGE_UNAVAILABLE",
  "SOURCE_OWNER_MISSING",
] as const;

export type AppErrorCode = (typeof APP_ERROR_CODES)[number];

export interface AppError {
  code: AppErrorCode;
  /** 面向用户的中文/英文可操作提示；不得包含密钥、绝对路径或 provider 原始正文。 */
  message: string;
  /** 内部诊断用的请求编号，便于日志关联。 */
  requestId?: string;
  /** 可选的结构化细节（字段名、限制值等），不得包含敏感内容。 */
  details?: Record<string, string | number | boolean>;
}

export type CommandResult<T> = { ok: true; data: T } | { ok: false; error: AppError };

/* ------------------------------------------------------------------ 基础命令 */

export interface AppInfo {
  name: string;
  version: string;
  tauriVersion: string;
  platform: "windows" | "macos" | "linux" | "unknown";
  arch: string;
  contractVersion: typeof CONTRACT_VERSION;
}

export interface HealthReport {
  status: "ok" | "degraded";
  database: "ready" | "not_initialized" | "error";
  dataDir: string | null;
  checkedAt: string;
}

export interface ThemePreference {
  mode: "system" | "light" | "dark";
}

export interface LocalePreference {
  locale: "zh-CN" | "en";
}

export type Accent = "ink" | "moss" | "stone" | "amber";

export interface AccentPreference {
  accent: Accent;
}

export interface WindowLayout {
  sidebarCollapsed: boolean;
  width: number;
  height: number;
}

/* ------------------------------------------------------------------ 工作区会话 */

export * from "./workspace";

/* ------------------------------------------------------------------ 命令名表 */

/** Tauri command 名与前端 invoke 名必须完全一致。 */
export * from "./coach";

export const COMMANDS = {
  pickLocalPath: "pick_local_path",
  exportMarkdown: "export_markdown",
  revealReport: "reveal_report",
  coachSources: "coach_sources",
  beginDictation: "begin_dictation",
  endDictation: "end_dictation",
  coachView: "coach_view",
  privatePractice: "private_practice",
  coachMemories: "coach_memories",
  coachAction: "coach_action",
  providerPurposes: "provider_purposes",
  appInfo: "app_info",
  health: "health_check",
  getTheme: "get_theme_preference",
  setTheme: "set_theme_preference",
  getLocale: "get_locale_preference",
  setLocale: "set_locale_preference",
  getAccent: "get_accent_preference",
  setAccent: "set_accent_preference",
  getWindowLayout: "get_window_layout",
  setWindowLayout: "set_window_layout",
  getWorkspaceSession: "get_workspace_session",
  setWorkspaceSession: "set_workspace_session",
} as const;

export type CommandName = (typeof COMMANDS)[keyof typeof COMMANDS];