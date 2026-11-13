export type Edition = "community";

export interface EditionPolicy {
  edition: Edition;
  quotaEnabled: boolean;
  paymentsEnabled: boolean;
  subscriptionsEnabled: boolean;
  commercialAnalyticsEnabled: boolean;
  proGatesEnabled: boolean;
}

const COMMUNITY_POLICY: EditionPolicy = {
  edition: "community",
  quotaEnabled: false,
  paymentsEnabled: false,
  subscriptionsEnabled: false,
  commercialAnalyticsEnabled: false,
  proGatesEnabled: false,
};

export async function getEditionPolicy(): Promise<EditionPolicy> {
  return { ...COMMUNITY_POLICY };
}
