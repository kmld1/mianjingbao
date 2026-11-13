import { prisma } from "@/lib/prisma";

const TASKS = [
  ["product_manager", "business_analysis", "新用户次日留存下降分析", "New User Next-Day Retention Drop Analysis", "某App新用户次日留存从32%降到24%，持续2周。", "An app's next-day new-user retention dropped from 32% to 24% for two weeks.", "定位留存下降原因并提出改善方案", "Find the retention drop cause and propose improvements", "Android端下降更明显；渠道未变；核心功能使用率稳定", "Drop is stronger on Android; channels unchanged; core feature usage stable", "预算有限，2周内要见效", "Limited budget; need impact within two weeks", "分析思路、关键假设、验证方法、改善方案", "Analysis approach, hypotheses, validation, action plan"],
  ["product_manager", "project_review", "功能上线后使用率低", "Low Adoption After Feature Launch", "新功能上线3周，使用率只有8%，低于预期25%。", "A new feature launched three weeks ago has only 8% adoption versus a 25% target.", "判断是否继续迭代以及如何决策", "Decide whether to keep iterating and how to decide", "满意度高但用户反馈不知道入口", "Satisfaction is high but users say they cannot find it", "不能再投入大开发资源", "No major engineering investment", "分析框架、数据验证计划、决策建议", "Framework, validation plan, decision recommendation"],
  ["product_manager", "solution_design", "评估AI功能是否值得做", "Evaluating Whether to Build an AI Feature", "老板要求加入AI功能，但调研显示核心需求不是AI。", "Leadership asks for AI features, but research says core needs are not AI-related.", "判断AI功能是否值得投入并向老板汇报", "Decide if AI is worth investment and present to leadership", "用户关注速度、稳定性、价格；竞品使用率未知", "Users care about speed, stability, price; competitor usage unknown", "不能直接拒绝，需要数据支撑", "Cannot simply reject; need data-backed reasoning", "评估框架、数据需求、沟通策略", "Evaluation framework, data needs, communication strategy"],
  ["operations", "business_analysis", "活动曝光高转化低", "High Exposure Low Conversion Campaign", "拉新活动曝光100万+，转化率只有0.3%。", "A campaign got 1M+ impressions but only 0.3% conversion.", "复盘活动问题并提出优化方案", "Review campaign issues and propose optimization", "CTR正常；落地页跳出率78%；注册完成率12%", "CTR is normal; landing bounce is 78%; registration completion is 12%", "预算已花60%，还有1周结束", "60% budget spent; one week left", "问题定位、优化方案、预期效果", "Diagnosis, optimization, expected impact"],
  ["operations", "solution_design", "用户增长停滞", "User Growth Stagnation", "用户增长连续3个月停滞在50万DAU。", "User growth has stagnated at 500K DAU for three months.", "设计一轮拉新实验", "Design a user acquisition experiment", "核心用户留存85%；NPS 30；竞品DAU 80万", "Core retention 85%; NPS 30; competitor DAU 800K", "预算20万，需要可量化结果", "Budget 200K; need measurable results", "实验设计、渠道选择、预算分配、成功指标", "Experiment design, channel choice, budget allocation, success metrics"],
  ["operations", "problem_diagnosis", "社群活跃度下降", "Community Engagement Decline", "核心社群日活从5000降到2000，发帖量下降60%。", "Core community DAU fell from 5K to 2K, posts down 60%.", "定位活跃下降原因并提出恢复方案", "Find engagement decline causes and propose recovery", "沉默用户占比升到65%；内容频率未变", "Silent users rose to 65%; content frequency unchanged", "不能靠补贴激活，需要可持续方案", "No subsidy-based activation; need sustainability", "问题分析、根因假设、验证计划、恢复方案", "Problem analysis, hypotheses, validation, recovery plan"],
  ["frontend", "problem_diagnosis", "页面首屏加载慢", "Slow First Screen Load", "核心页面首屏从1.2s升到3.8s，投诉增加。", "Core page first-screen load rose from 1.2s to 3.8s, complaints rising.", "定位性能问题并优化", "Diagnose and optimize performance", "新组件上线；JS bundle从200KB增到450KB", "New component launched; JS bundle grew from 200KB to 450KB", "不能回滚新功能，1周内优化到2s以内", "Cannot roll back; optimize below 2s in one week", "排查思路、优化方案、预期效果", "Diagnosis approach, optimization plan, expected impact"],
  ["frontend", "solution_design", "表单转化率优化", "Form Conversion Optimization", "注册表单转化率15%，行业平均35%，表单有8个字段。", "Registration form conversion is 15% versus 35% industry average with 8 fields.", "从前端体验角度优化转化率", "Optimize conversion from frontend UX", "第3个字段后流失最多；移动端转化率8%", "Most drop-off after field 3; mobile conversion is 8%", "后端必填字段不能减少，需要兼容旧数据", "Backend required fields cannot be removed; old data compatible", "优化策略、技术方案、A/B测试设计", "Optimization strategy, technical plan, A/B test design"],
  ["frontend", "problem_diagnosis", "线上兼容性问题", "Production Compatibility Issue", "Safari上部分功能不可用，Chrome正常，影响约15%用户。", "Some features fail on Safari but work in Chrome, affecting about 15% users.", "排查并修复兼容性问题", "Diagnose and fix compatibility issues", "问题集中在日期选择器和文件上传", "Issues center on date picker and file upload", "不能要求用户换浏览器，2天内修复", "Cannot ask users to switch browsers; fix in two days", "排查方法、修复方案、预防措施", "Diagnosis method, fix plan, prevention"],
  ["java_backend", "problem_diagnosis", "订单接口高峰期响应变慢", "Slow Order API During Peak Hours", "订单接口高峰期P99从200ms升到2s。", "Order API P99 rose from 200ms to 2s during peak hours.", "定位性能瓶颈并优化", "Identify and optimize bottlenecks", "数据库CPU 90%；连接池85%；无慢SQL告警", "DB CPU 90%; pool usage 85%; no slow SQL alert", "不能停服，需要渐进式优化", "No downtime; need incremental optimization", "排查思路、优化方案、容量规划", "Diagnosis, optimization, capacity planning"],
  ["java_backend", "problem_diagnosis", "用户投诉重复扣款", "Duplicate Charge Complaints", "3天内收到12起重复扣款投诉。", "12 duplicate charge complaints received in three days.", "定位重复扣款原因并修复", "Find and fix duplicate charge cause", "支付服务无重试日志；订单表有重复记录", "No retry logs; duplicate records exist in orders", "先止血再修复，资金问题必须谨慎", "Stop bleeding first; financial issues need caution", "问题定位、止血方案、根因修复、预防措施", "Diagnosis, stopgap, root fix, prevention"],
  ["java_backend", "problem_diagnosis", "消息队列堆积", "Message Queue Backlog", "Kafka消费者lag从1000升到50000。", "Kafka consumer lag rose from 1K to 50K.", "处理消息堆积问题", "Resolve message backlog", "消费者数量未变；生产速率增加30%；错误率0.5%", "Consumer count unchanged; production up 30%; error rate 0.5%", "不能丢消息，不能影响在线业务", "No message loss; no online business impact", "问题分析、紧急处理、长期方案", "Analysis, emergency handling, long-term plan"],
  ["data_analyst", "data_judgment", "付费转化率下降分析", "Declining Payment Conversion Analysis", "付费转化率从4.2%降到2.8%，持续1个月。", "Payment conversion dropped from 4.2% to 2.8% for one month.", "拆解转化率下降原因", "Break down conversion decline causes", "流量来源未变；客单价稳定；新用户下降更明显", "Traffic unchanged; AOV stable; new-user conversion dropped more", "只有内部数据可用，需要可执行结论", "Only internal data available; need actionable conclusions", "分析框架、关键指标、拆解方法、结论建议", "Framework, key metrics, breakdown method, recommendations"],
  ["data_analyst", "data_judgment", "A/B实验结果不显著", "Inconclusive A/B Test Results", "关键功能A/B实验跑了2周，结果不显著(p=0.15)。", "A key feature A/B test ran two weeks with p=0.15.", "判断下一步行动", "Decide next action", "实验组略优2%；样本量足够；无SRM问题", "Treatment +2%; sample enough; no SRM", "不能无限跑实验，产品需要决策", "Cannot run forever; product needs a decision", "分析判断、决策建议、后续实验设计", "Analysis judgment, decision, follow-up experiment"],
  ["data_analyst", "data_judgment", "留存下降原因拆解", "Retention Decline Root Cause Breakdown", "7日留存从45%降到38%，持续3周。", "7-day retention dropped from 45% to 38% for three weeks.", "拆解留存下降原因", "Break down retention decline causes", "新功能3周前上线；核心用户留存未变", "New feature launched three weeks ago; core retention unchanged", "不能直接下线新功能，需要数据支撑", "Cannot directly remove the feature; need data support", "拆解框架、假设验证、归因分析、建议", "Breakdown, validation, attribution, recommendations"],
  ["ai_product_manager", "solution_design", "客服机器人回答不稳定", "Unstable Chatbot Responses", "客服机器人对同一问题给出不同答案，准确率从92%降到78%。", "Chatbot gives inconsistent answers; accuracy dropped from 92% to 78%.", "设计优化方案提升稳定性", "Design optimization to improve stability", "问题集中在3个业务场景；知识库最近更新；模型未变", "Issues in three scenarios; KB updated; model unchanged", "不能更换模型，1周内改善到85%+", "Cannot switch model; improve to 85%+ in one week", "问题分析、优化方案、评估方法", "Problem analysis, optimization, evaluation"],
  ["ai_product_manager", "solution_design", "提升AI总结可信度", "Improving AI Summary Trustworthiness", "AI总结功能使用率低，用户不信任AI输出。", "AI summary adoption is low because users distrust AI outputs.", "提升用户对AI输出的信任度", "Increase user trust in AI outputs", "AI准确率88%；用户更信任人工总结", "AI accuracy 88%; users trust human summaries more", "不能完全依赖人工审核，需要可扩展方案", "Cannot rely fully on manual review; need scalable solution", "信任度分析、产品方案、验证指标", "Trust analysis, product solution, validation metrics"],
  ["ai_product_manager", "ai_collaboration", "设计有安全边界的AI助手", "Designing an AI Assistant with Safety Boundaries", "为公司内部设计AI助手，涉及敏感数据和合规要求。", "Design an internal AI assistant involving sensitive data and compliance.", "设计既有用又安全的AI助手方案", "Design a useful and safe AI assistant", "涉及客户和财务数据；行业有监管要求", "Involves customer and financial data; industry is regulated", "不能泄露敏感数据，需要合规审计", "No sensitive data leakage; compliance audit required", "安全架构、功能设计、合规方案、推广策略", "Security architecture, feature design, compliance, rollout"],
] as const;

const scoreDimensions = JSON.stringify(["问题理解", "结构化思维", "岗位专业度", "数据意识", "风险意识", "沟通表达", "AI协作能力"]);

export async function ensureRoleTaskSeeds() {
  const count = await prisma.roleTask.count({ where: { visible: true, status: "published" } });
  if (count >= TASKS.length) return;
  await prisma.$transaction(TASKS.map((task, index) => {
    const [roleKey, taskType, titleZh, titleEn, scenarioZh, scenarioEn, businessGoalZh, businessGoalEn, knownInfoZh, knownInfoEn, constraintsZh, constraintsEn, outputReqZh, outputReqEn] = task;
    return prisma.roleTask.upsert({
      where: { id: `seed_role_task_${index + 1}` },
      update: {
        roleKey,
        taskType,
        titleZh,
        titleEn,
        scenarioZh,
        scenarioEn,
        businessGoalZh,
        businessGoalEn,
        knownInfoZh,
        knownInfoEn,
        constraintsZh,
        constraintsEn,
        outputReqZh,
        outputReqEn,
        followUpZh: "[]",
        followUpEn: "[]",
        scoreDimensions,
        difficulty: index % 3 === 1 ? "hard" : "medium",
        source: "seeded_practice",
        credibility: "unverified",
        visible: true,
        status: "published",
      },
      create: {
        id: `seed_role_task_${index + 1}`,
        roleKey,
        taskType,
        titleZh,
        titleEn,
        scenarioZh,
        scenarioEn,
        businessGoalZh,
        businessGoalEn,
        knownInfoZh,
        knownInfoEn,
        constraintsZh,
        constraintsEn,
        outputReqZh,
        outputReqEn,
        followUpZh: "[]",
        followUpEn: "[]",
        scoreDimensions,
        difficulty: index % 3 === 1 ? "hard" : "medium",
        source: "seeded_practice",
        credibility: "unverified",
        visible: true,
        status: "published",
      },
    });
  }));
}
