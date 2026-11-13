"use client";

import { JOB_OPTIONS, type JobType } from "@/lib/types";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useTranslations } from "next-intl";

interface JobSelectorProps {
  value: JobType;
  onChange: (value: JobType) => void;
}

export function JobSelector({ value, onChange }: JobSelectorProps) {
  const t = useTranslations("input");
  const tJobTypes = useTranslations("jobTypes");
  const tJobTypeDesc = useTranslations("jobTypeDesc");

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
      <span className="text-sm font-medium sm:whitespace-nowrap">{t("jobType")}</span>
      <Select value={value} onValueChange={(v) => onChange(v as JobType)}>
        <SelectTrigger className="w-full sm:w-[180px]">
          <SelectValue placeholder={t("selectJobType")} />
        </SelectTrigger>
        <SelectContent>
          {JOB_OPTIONS.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              <div className="flex flex-col">
                <span>{tJobTypes(opt.value)}</span>
                <span className="text-xs text-muted-foreground">{tJobTypeDesc(opt.value)}</span>
              </div>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
