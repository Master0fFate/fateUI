const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6,
});

/** Per-token charges can be well below a cent. Never round a positive spend to zero. */
export function formatSpend(value: number): string {
  return value > 0 && value < 0.000001 ? '<$0.000001' : dollars.format(value);
}
