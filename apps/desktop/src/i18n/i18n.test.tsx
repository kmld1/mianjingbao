import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { I18nProvider, useI18n } from "@/i18n";

function Probe() {
  const { t, locale } = useI18n();
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="nav">{t("nav.workbench")}</span>
      <span data-testid="missing">{t("does.not.exist")}</span>
    </div>
  );
}

describe("i18n", () => {
  it("默认中文，并缺失键时回退键名而不是空字符串", () => {
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId("locale").textContent).toBe("zh-CN");
    expect(screen.getByTestId("nav").textContent).toBe("工作台");
    expect(screen.getByTestId("missing").textContent).toBe("does.not.exist");
  });
});