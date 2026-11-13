import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getAppConfig } from "./config-service";
import { getEditionPolicy } from "./edition-service";

vi.mock("./config-service", () => ({ getAppConfig: vi.fn() }));

const LOCAL_POLICY = {
  edition: "community",
  quotaEnabled: false,
  paymentsEnabled: false,
  subscriptionsEnabled: false,
  commercialAnalyticsEnabled: false,
  proGatesEnabled: false,
};

beforeEach(() => {
  vi.mocked(getAppConfig).mockResolvedValue(null);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("edition policy", () => {
  test("community is the default with all commercial capabilities disabled", async () => {
    const policy = await getEditionPolicy();
    expect(policy).toEqual(LOCAL_POLICY);
  });

  test("ignores a legacy hosted environment setting", async () => {
    vi.stubEnv("MIANJINGBAO_EDITION", "hosted");
    expect(await getEditionPolicy()).toEqual(LOCAL_POLICY);
  });

  test("ignores a legacy hosted database setting without reading config", async () => {
    vi.mocked(getAppConfig).mockResolvedValue("hosted");
    expect(await getEditionPolicy()).toEqual(LOCAL_POLICY);
    expect(getAppConfig).not.toHaveBeenCalled();
  });
});
