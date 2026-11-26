import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { I18nProvider } from "@/i18n";
import { ReportView } from "./report-view";
import type { ReportDocument } from "@/services/ipc";

const report: ReportDocument = {
  id: "r1",
  kind: "training",
  sourceId: "t1",
  title: "训练报告 · 库存",
  fileName: "r1.md",
  markdown: "# 训练报告\n\n正文内容",
  revision: "abc",
  generatedRevision: "training.core.v2@2",
  sourceRoute: "/object/training/t1",
  relatedLinks: [],
  status: "active",
  titleCustomized: false,
  createdAt: "2026-01-01T00:00:00.000+00:00",
  updatedAt: "2026-01-01T00:00:00.000+00:00",
  externalModified: true,
};

it("renders the generated markdown and external modification state", () => {
  render(<I18nProvider><ReportView report={report} /></I18nProvider>);
  expect(screen.getByText(/文件已在外部修改/)).toBeInTheDocument();
  expect(screen.getByText((_, element) => element?.textContent === "# 训练报告\n\n正文内容")).toBeInTheDocument();
  expect(screen.getByLabelText("训练报告 · 库存")).toBeInTheDocument();
});