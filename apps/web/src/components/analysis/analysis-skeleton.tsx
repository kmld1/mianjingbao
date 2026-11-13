"use client";

import { Skeleton } from "@/components/ui/skeleton";

export function AnalysisSkeleton() {
  return (
    <div aria-hidden="true" className="max-w-[68ch]">
      <div className="space-y-2 pb-5">
        <Skeleton className="h-4 w-1/3 rounded-sm" />
        <Skeleton className="h-3 w-full rounded-sm" />
        <Skeleton className="h-3 w-3/4 rounded-sm" />
      </div>
      <div className="divide-y divide-border border-t border-border">
        {[1, 2].map((index) => (
          <div key={index} className="space-y-2 py-3">
            <Skeleton className="h-3 w-1/4 rounded-sm" />
            <Skeleton className="h-3 w-5/6 rounded-sm" />
          </div>
        ))}
      </div>
    </div>
  );
}
