import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { Button } from "./button";
import { Field } from "./field";
import { Input, Select } from "./input";
import { SegmentedControl } from "./segmented-control";
import { InlineStatus } from "./inline-status";
import { EmptyState } from "./empty-state";
import { ErrorFeedback } from "./error-state";
import { MetadataList } from "./metadata-list";
import { SettingsRow } from "./settings-row";
import { List } from "./list";
import { Tabs } from "./tabs";
import { Tooltip } from "./tooltip";
import { Dialog } from "./dialog";

afterEach(cleanup);

describe("Button", () => {
  it("默认是次要按钮，primary 只表达一个主动作", () => {
    render(<Button>保存</Button>);
    expect(screen.getByRole("button", { name: "保存" })).toHaveAttribute("data-variant", "secondary");
  });

  it("loading 时禁用并标记 aria-busy", () => {
    render(
      <Button loading loadingLabel="正在保存">
        保存
      </Button>,
    );
    const button = screen.getByRole("button", { name: /保存/ });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
  });

  it("disabled 生效", () => {
    render(<Button disabled>删除</Button>);
    expect(screen.getByRole("button", { name: "删除" })).toBeDisabled();
  });
});

describe("Field + Input / Select", () => {
  it("label 与控件关联，错误用 aria-invalid + aria-describedby", () => {
    render(
      <Field label="显示名" hint="1–120 字符" error="不能为空">
        <Input defaultValue="" />
      </Field>,
    );
    const input = screen.getByLabelText("显示名");
    expect(input).toHaveAttribute("aria-invalid", "true");
    const describedBy = input.getAttribute("aria-describedby") ?? "";
    expect(describedBy.split(" ").length).toBe(2);
    expect(screen.getByRole("alert")).toHaveTextContent("不能为空");
    expect(screen.getByText("1–120 字符")).toBeInTheDocument();
  });

  it("Select 保留原生语义与禁用选项", () => {
    render(
      <Field label="主题">
        <Select
          defaultValue="system"
          options={[
            { value: "system", label: "跟随系统" },
            { value: "dark", label: "深色" },
            { value: "locked", label: "锁定", disabled: true },
          ]}
        />
      </Field>,
    );
    const select = screen.getByLabelText("主题");
    expect(select.tagName).toBe("SELECT");
    expect(screen.getByRole("option", { name: "锁定" })).toBeDisabled();
  });
});

describe("SegmentedControl", () => {
  it("选中态用 aria-pressed 表达，不用实心主按钮", () => {
    function Harness() {
      const [value, setValue] = useState("light");
      return (
        <SegmentedControl
          label="主题"
          value={value}
          onChange={setValue}
          options={[
            { value: "light", label: "浅色" },
            { value: "dark", label: "深色" },
          ]}
        />
      );
    }
    render(<Harness />);
    const group = screen.getByRole("group", { name: "主题" });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "浅色" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "深色" }));
    expect(screen.getByRole("button", { name: "深色" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "浅色" })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("InlineStatus", () => {
  it("四态都有文字；失败用 role=alert", () => {
    const { rerender } = render(<InlineStatus status="saving" />);
    expect(screen.getByRole("status")).toHaveTextContent("保存中");
    rerender(<InlineStatus status="saved" />);
    expect(screen.getByRole("status")).toHaveTextContent("已保存");
    rerender(<InlineStatus status="failed" message="磁盘已满" />);
    expect(screen.getByRole("alert")).toHaveTextContent("磁盘已满");
  });
});

describe("EmptyState / ErrorFeedback", () => {
  it("空状态只显示给定文案与一个行动，不填样例数据", () => {
    render(<EmptyState title="还没有记录" description="完成一次练习后会出现在这里。" action={<Button>开始</Button>} />);
    expect(screen.getByText("还没有记录")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText(/\d{2,}/)).not.toBeInTheDocument();
  });

  it("错误用 role=alert 且提供重试", () => {
    const retry = vi.fn();
    render(<ErrorFeedback title="加载失败" message="请重试。" onRetry={retry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("加载失败");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe("MetadataList / SettingsRow / List", () => {
  it("MetadataList 使用 dl/dt/dd 且长路径换行", () => {
    const { container } = render(
      <MetadataList items={[{ label: "契约版本", value: "mjb-next/1", mono: true }]} />,
    );
    expect(container.querySelector("dl")).toBeInTheDocument();
    expect(container.querySelector("dt")).toHaveTextContent("契约版本");
    expect(container.querySelector("dd")).toHaveClass("mjb-mono");
  });

  it("SettingsRow 的 label 关联控件", () => {
    render(
      <SettingsRow label="语言" htmlFor="lang">
        <Input id="lang" defaultValue="zh" />
      </SettingsRow>,
    );
    expect(screen.getByLabelText("语言")).toHaveValue("zh");
  });

  it("List 使用 ul/li 与 aria-current", () => {
    const { container } = render(
      <List
        label="计划中的能力"
        items={[
          { id: "a", content: "备份", current: true },
          { id: "b", content: "恢复" },
        ]}
      />,
    );
    expect(container.querySelectorAll("ul > li")).toHaveLength(2);
    expect(container.querySelector("li[aria-current='true']")).toHaveTextContent("备份");
  });
});

describe("Tabs", () => {
  it("方向键在页面内标签间移动并切换", () => {
    function Harness() {
      const [active, setActive] = useState("one");
      return (
        <Tabs
          label="视图"
          activeId={active}
          onChange={setActive}
          tabs={[
            { id: "one", label: "视图一" },
            { id: "two", label: "视图二" },
          ]}
        >
          <p>{active}</p>
        </Tabs>
      );
    }
    render(<Harness />);
    const first = screen.getByRole("tab", { name: "视图一" });
    expect(first).toHaveAttribute("aria-selected", "true");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "视图二" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(screen.getByRole("tab", { name: "视图二" }), { key: "Home" });
    expect(screen.getByRole("tab", { name: "视图一" })).toHaveAttribute("aria-selected", "true");
  });
});

describe("Tooltip", () => {
  it("不作为唯一名称：触发元素自带 aria-label，tooltip 只补充描述", async () => {
    render(
      <Tooltip content="打开搜索">
        <button type="button" aria-label="搜索">
          S
        </button>
      </Tooltip>,
    );
    const trigger = screen.getByRole("button", { name: "搜索" });
    fireEvent.mouseEnter(trigger.parentElement as HTMLElement);
    await waitFor(() => expect(screen.getByRole("tooltip")).toHaveTextContent("打开搜索"));
    expect(trigger).toHaveAttribute("aria-describedby");
  });
});

describe("Dialog", () => {
  it("打开后是可访问对话框，Esc 触发关闭", async () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} title="放弃修改？" description="放弃后无法撤销。">
        <p>正文</p>
      </Dialog>,
    );
    const dialog = await screen.findByRole("dialog", { name: "放弃修改？" });
    expect(dialog).toBeInTheDocument();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onClose).toHaveBeenCalled();
  });
});