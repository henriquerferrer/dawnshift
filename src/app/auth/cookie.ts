/** Holds the token of a paired device. */
export const DEVICE_COOKIE = "dawnshift_device";

const YEAR = 365 * 24 * 60 * 60;

export const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
  maxAge: YEAR,
} as const;
