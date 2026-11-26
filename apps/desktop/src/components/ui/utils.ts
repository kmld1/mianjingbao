/** 组件共用的小工具。 */

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

/** 转义为用户可读的紧凑计数文案时使用；避免各页面各自格式化。 */
export function clampText(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}