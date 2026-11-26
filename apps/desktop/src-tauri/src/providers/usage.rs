//! Token 用量与费用状态。
//!
//! - 部分样本求和是下界，状态 `partial`；全部缺失为 `unavailable`。
//! - 未知费用保持 null / unknown，绝不写 0。

use serde::Serialize;

use super::transport::ChatUsage;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum UsageStatus {
    Complete,
    Partial,
    Unavailable,
    #[serde(rename = "legacy_unknown")]
    LegacyUnknown,
}

impl UsageStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Complete => "complete",
            Self::Partial => "partial",
            Self::Unavailable => "unavailable",
            Self::LegacyUnknown => "legacy_unknown",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CostStatus {
    Estimated,
    Unknown,
}

impl CostStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Estimated => "estimated",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone)]
pub struct UsageTotals {
    pub prompt_tokens: Option<i64>,
    pub completion_tokens: Option<i64>,
    pub total_tokens: Option<i64>,
    pub status: UsageStatus,
    pub calls: u32,
    calls_with_usage: u32,
    calls_complete: u32,
    overflowed: [bool; 3],
}

impl Default for UsageTotals {
    fn default() -> Self {
        Self {
            prompt_tokens: None,
            completion_tokens: None,
            total_tokens: None,
            status: UsageStatus::Unavailable,
            calls: 0,
            calls_with_usage: 0,
            calls_complete: 0,
            overflowed: [false; 3],
        }
    }
}

impl UsageTotals {
    /// 记录一次调用（包括修复轮）。每次调用都计入 calls。
    pub fn add(&mut self, usage: &ChatUsage) {
        self.calls += 1;
        let prompt = usage.prompt_tokens.filter(|value| *value >= 0);
        let completion = usage.completion_tokens.filter(|value| *value >= 0);
        let total = usage.total_tokens.filter(|value| *value >= 0).or_else(|| {
            prompt
                .zip(completion)
                .and_then(|(input, output)| input.checked_add(output))
        });
        if prompt.is_some() || completion.is_some() || total.is_some() {
            self.calls_with_usage += 1;
            if prompt.is_some() && completion.is_some() && total.is_some() {
                self.calls_complete += 1;
            }
        }
        add_tokens(&mut self.prompt_tokens, &mut self.overflowed[0], prompt);
        add_tokens(
            &mut self.completion_tokens,
            &mut self.overflowed[1],
            completion,
        );
        add_tokens(&mut self.total_tokens, &mut self.overflowed[2], total);
        self.status = if self.calls_with_usage == 0 {
            UsageStatus::Unavailable
        } else if self.calls_complete == self.calls && !self.overflowed.contains(&true) {
            UsageStatus::Complete
        } else {
            UsageStatus::Partial
        };
    }

    pub fn cost(&self) -> (Option<f64>, CostStatus) {
        // 没有可信价格表：即使 usage 完整，也不得伪造费用。
        (None, CostStatus::Unknown)
    }
}

fn add_tokens(sum: &mut Option<i64>, overflowed: &mut bool, tokens: Option<i64>) {
    if let Some(tokens) = tokens.filter(|_| !*overflowed) {
        *sum = sum.unwrap_or(0).checked_add(tokens);
        *overflowed = sum.is_none();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usage(prompt: Option<i64>, completion: Option<i64>) -> ChatUsage {
        ChatUsage {
            prompt_tokens: prompt,
            completion_tokens: completion,
            total_tokens: prompt.zip(completion).map(|(p, c)| p + c),
        }
    }

    #[test]
    fn all_calls_complete_yields_complete_status() {
        let mut totals = UsageTotals::default();
        totals.add(&usage(Some(10), Some(5)));
        totals.add(&usage(Some(20), Some(8)));
        assert_eq!(totals.prompt_tokens, Some(30));
        assert_eq!(totals.completion_tokens, Some(13));
        assert_eq!(totals.total_tokens, Some(43));
        assert_eq!(totals.status, UsageStatus::Complete);
        assert_eq!(totals.calls, 2);
    }

    #[test]
    fn missing_usage_is_partial_not_zero() {
        let mut totals = UsageTotals::default();
        totals.add(&usage(Some(10), Some(5)));
        totals.add(&usage(None, None));
        assert_eq!(totals.calls, 2);
        assert_eq!(totals.prompt_tokens, Some(10));
        assert_eq!(totals.status, UsageStatus::Partial);
    }

    #[test]
    fn all_missing_is_unavailable() {
        let mut totals = UsageTotals::default();
        totals.add(&usage(None, None));
        assert_eq!(totals.status, UsageStatus::Unavailable);
        assert_eq!(totals.prompt_tokens, None);
    }

    #[test]
    fn only_totals_from_the_same_call_can_be_derived() {
        let mut totals = UsageTotals::default();
        totals.add(&usage(Some(10), None));
        totals.add(&usage(None, Some(5)));
        assert!(totals.total_tokens.is_none());
        assert_eq!(totals.status, UsageStatus::Partial);

        let call = ChatUsage {
            prompt_tokens: Some(20),
            completion_tokens: Some(8),
            total_tokens: None,
        };
        totals.add(&call);
        totals.add(&call);
        assert_eq!(totals.total_tokens, Some(56));
        assert_eq!(totals.status, UsageStatus::Partial);
    }

    #[test]
    fn out_of_range_tokens_remain_unknown() {
        let mut totals = UsageTotals::default();
        let large = ChatUsage {
            prompt_tokens: Some(i64::MAX),
            completion_tokens: Some(-1),
            total_tokens: None,
        };
        totals.add(&large);
        totals.add(&large);
        totals.add(&usage(Some(10), Some(5)));
        assert_eq!(totals.prompt_tokens, None);
        assert_eq!(totals.completion_tokens, Some(5));
        assert_eq!(totals.total_tokens, Some(15));
        assert_eq!(totals.status, UsageStatus::Partial);
    }

    #[test]
    fn unknown_cost_is_null_not_zero() {
        let mut totals = UsageTotals::default();
        totals.add(&usage(Some(10), Some(5)));
        let (cost, status) = totals.cost();
        assert_eq!(cost, None);
        assert_eq!(status, CostStatus::Unknown);
        assert_ne!(cost, Some(0.0));
    }
}
