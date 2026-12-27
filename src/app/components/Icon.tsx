/** Line icon in the colour of the text around it. `strokes` is an SVG path on a 20 by 20 grid. */
export function Icon({ strokes }: { strokes: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className="size-4.5 flex-none fill-none stroke-current"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={strokes} />
    </svg>
  );
}
