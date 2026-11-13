"use client";

import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  RadarChart,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  Radar,
} from "recharts";

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name: string; value: number; color: string }>; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="max-w-[200px] rounded-md border border-border bg-popover px-3 py-2 text-popover-foreground">
      {label && <p className="text-[10px] text-muted-foreground mb-1.5 font-medium tracking-wide">{label}</p>}
      <div className="space-y-1">
        {payload.map((item, i) => (
          <div key={i} className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: item.color }} />
              <span className="text-[11px] text-muted-foreground truncate">{item.name}</span>
            </div>
            <span className="text-[11px] font-semibold tabular-nums">{item.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AbilityRadarChart({ data, seriesName }: {
  data: Array<{ dimension: string; score: number; fullMark: number }>;
  seriesName: string;
}) {
  return <ResponsiveContainer width="100%" height="100%">
    <RadarChart data={data} cx="50%" cy="50%" outerRadius="72%">
      <PolarGrid stroke="var(--border)" />
      <PolarAngleAxis dataKey="dimension" tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} stroke="var(--border)" />
      <PolarRadiusAxis domain={[0, 100]} tick={{ fontSize: 8, fill: "var(--muted-foreground)" }} stroke="var(--border)" axisLine={false} />
      <Radar name={seriesName} dataKey="score" stroke="var(--primary)" fill="var(--primary)" fillOpacity={0.15} strokeWidth={1.5} />
      <Tooltip content={<ChartTooltip />} />
    </RadarChart>
  </ResponsiveContainer>;
}

export function GrowthTrendChart({ data, seriesName }: {
  data: Array<{ index: number; score: number; date: string }>;
  seriesName: string;
}) {
  return <ResponsiveContainer width="100%" height="100%">
    <LineChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 8 }}>
      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
      <XAxis dataKey="date" tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} stroke="var(--border)" tickLine={false} axisLine={false} />
      <YAxis domain={[0, 100]} tick={{ fontSize: 9, fill: "var(--muted-foreground)" }} stroke="var(--border)" tickLine={false} axisLine={false} width={28} />
      <Tooltip content={<ChartTooltip />} />
      <Line type="monotone" dataKey="score" name={seriesName} stroke="var(--primary)" strokeWidth={2} dot={{ r: 2.5, fill: "var(--primary)", strokeWidth: 0 }} activeDot={{ r: 4, strokeWidth: 0 }} />
    </LineChart>
  </ResponsiveContainer>;
}