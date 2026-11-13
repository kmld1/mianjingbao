import { getRequestConfig } from "next-intl/server";
import { hasLocale } from "next-intl";
import { routing } from "./routing";
import zhCN from "@/messages/zh-CN.json";
import en from "@/messages/en.json";

const messages: Record<string, typeof zhCN> = {
  "zh-CN": zhCN,
  en,
};

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = hasLocale(routing.locales, requested)
    ? requested
    : routing.defaultLocale;

  return {
    locale,
    messages: messages[locale],
  };
});
