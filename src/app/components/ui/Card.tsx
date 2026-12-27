import type { ReactNode } from "react";

export function Card({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3.5 rounded-card border border-line bg-white p-4.5">
      {children}
    </div>
  );
}
