// The numbers along a plot's axes.

/** The round step (1, 2 or 5 times a power of ten) that keeps axis numbers at least `room` px apart. */
export function tickStep(pxPerUnit: number, room: number): number {
  const least = room / pxPerUnit;
  if (!(least > 0) || !Number.isFinite(least)) return 1;
  const ten = 10 ** Math.floor(Math.log10(least));
  return [1, 2, 5, 10].map((m) => m * ten).find((s) => s >= least * (1 - 1e-9))!;
}
/** An axis number, free of rounding noise and with a real minus sign. */
export const tickText = (n: number) => String(Number(n.toPrecision(6))).replace('-', '−');
