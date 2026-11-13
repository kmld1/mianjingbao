"use client";

import { useTranslations } from "next-intl";

type InterviewType = "first_round" | "technical" | "behavioral" | "case" | "final";

interface InterviewTypeSelectorProps {
  value: InterviewType;
  onChange: (value: InterviewType) => void;
}

export function InterviewTypeSelector({ value, onChange }: InterviewTypeSelectorProps) {
  const tTypes = useTranslations("interviewTypes");
  const tDesc = useTranslations("interviewTypeDesc");
  const types: InterviewType[] = ["first_round", "technical", "behavioral", "case", "final"];

  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as InterviewType)}
      className="w-full rounded-md border border-input bg-background px-3 py-2 text-[13px]"
    >
      {types.map((type) => (
        <option key={type} value={type}>
          {tTypes(type)} - {tDesc(type)}
        </option>
      ))}
    </select>
  );
}
