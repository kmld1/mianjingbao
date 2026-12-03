import type { ReactNode } from "react";
import { useOptionalI18n } from "@/i18n";

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
}

export interface DataTableProps<T> {
  caption: string;
  columns: Column<T>[];
  rows: T[];
  getRowKey: (row: T) => string;
  emptyMessage?: string;
}

/** 语义表格：必须有 caption 与表头；空态只说明“暂无数据”，不填样例。 */
export function DataTable<T>({
  caption,
  columns,
  rows,
  getRowKey,
  emptyMessage,
}: DataTableProps<T>) {
  const { t } = useOptionalI18n();
  const empty = emptyMessage ?? t("common.noData");
  return (
    <div className="mjb-ui-table-frame">
    <table className="mjb-ui-table">
      <caption className="mjb-ui-visually-hidden">{caption}</caption>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.key} scope="col">
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={columns.length} data-empty>{empty}</td>
          </tr>
        ) : (
          rows.map((row) => (
            <tr key={getRowKey(row)}>
              {columns.map((column) => (
                <td key={column.key} data-column={column.key}>{column.render(row)}</td>
              ))}
            </tr>
          ))
        )}
      </tbody>
    </table>
    </div>
  );
}
