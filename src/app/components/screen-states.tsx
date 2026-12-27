import { useRouter } from "@tanstack/react-router";
import { Button } from "./ui/Button.tsx";
import { EmptyState } from "./ui/EmptyState.tsx";
import { Notice } from "./ui/Notice.tsx";
import { Skeleton } from "./ui/Skeleton.tsx";

export function ScreenLoading() {
  return <Skeleton label="Loading" />;
}

/** For the notice of a failed read. */
export function Retry({ onRetry }: { onRetry: () => void }) {
  return (
    <Button
      onClick={({ currentTarget }) => {
        // This button goes when the read works, and focus must not go with it.
        currentTarget.closest("main")?.querySelector("h1")?.focus();
        onRetry();
      }}
    >
      Retry
    </Button>
  );
}

/** For a screen whose data could not be read. */
export function ScreenFailed() {
  const router = useRouter();
  return (
    <div data-state="failed">
      <Notice kind="needs-you" action={<Retry onRetry={() => void router.invalidate()} />}>
        This screen could not be loaded.
      </Notice>
    </div>
  );
}

/** What a screen shows when its route says nothing else, for the options of the router. */
export const SCREEN_STATES = {
  defaultPendingComponent: ScreenLoading,
  defaultErrorComponent: ScreenFailed,
  defaultNotFoundComponent: () => <EmptyState>Nothing is at this address.</EmptyState>,
};
