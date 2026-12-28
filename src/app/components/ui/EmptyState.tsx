import type { ReactNode } from "react";

/** For a read that worked and found nothing. A read that failed is a `Notice` with Retry. */
export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div
      data-state="empty"
      className="flex flex-col items-center gap-4 rounded-card bg-panel px-gutter py-10 text-center text-reading text-body"
    >
      <p>{children}</p>
      {action}
    </div>
  );
}
