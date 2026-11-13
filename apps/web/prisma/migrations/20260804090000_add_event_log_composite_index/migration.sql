-- 计次查询优化：EventLog 组合索引（userId + event + createdAt）
-- quota-service 按 userId + event=quota_action_consumed + 月度窗口统计，此索引覆盖该查询。
-- 回滚：DROP INDEX "EventLog_userId_event_createdAt_idx";

-- CreateIndex
CREATE INDEX "EventLog_userId_event_createdAt_idx" ON "EventLog"("userId", "event", "createdAt");
