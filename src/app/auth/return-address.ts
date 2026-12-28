/**
 * Where a device goes once it is paired: the address it asked for first. Anybody can write a link
 * to /pair with an address of their own in it, so one that leads to another site is ignored.
 */
export function returnAddress(to: string | undefined, origin: string): string {
  const start = `${origin}/`;
  if (!to?.startsWith("/") || !URL.canParse(to, origin)) return start;
  // The whole address, because a path such as `//evil.example` leads elsewhere on its own.
  const url = new URL(to, origin);
  return url.origin === origin ? url.href : start;
}
