/** The time, in epoch milliseconds. Code outside the page takes it from here. */
export const clock = {
  now: (): number => Date.now(),
};
