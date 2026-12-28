/** Holds the place of a list while it loads, and says so. `label` is what is loading. */
export function Skeleton({ label }: { label: string }) {
  return (
    <div role="status" data-state="loading" className="flex flex-col gap-4">
      <p className="text-small text-muted">{label}</p>
      {["w-2/3", "w-full", "w-1/2"].map((width) => (
        <div key={width} aria-hidden="true" className="flex items-center gap-3">
          <div className="size-7.5 flex-none rounded-icon bg-line motion-safe:animate-wait" />
          <div className="flex-1">
            <div className={`h-3 rounded-tag bg-line motion-safe:animate-wait ${width}`} />
          </div>
        </div>
      ))}
    </div>
  );
}
