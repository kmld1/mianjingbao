import type { ReactNode } from "react";

export interface MetadataItem {
  label: string;
  value: ReactNode;
  /** 路径、ID、版本等使用等宽字体；可换行、可复制。 */
  mono?: boolean;
}

/** 两列 `dl/dt/dd`；无默认缩进；长路径必须换行且可复制。 */
export function MetadataList({ items }: { items: MetadataItem[] }) {
  return (
    <dl className="mjb-ui-metadata">
      {items.map((item) => (
        <div key={item.label} style={{ display: "contents" }}>
          <dt>{item.label}</dt>
          <dd className={item.mono ? "mjb-mono" : undefined}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}