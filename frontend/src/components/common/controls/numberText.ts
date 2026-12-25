const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** Reads typed text. Grouping such as "1,000" is accepted; anything that is not a finite number gives null. */
export const parseNumber = (text: string): number | null => {
  const cleaned = text.replace(/[^\w.+-]/g, '');
  if (!NUMBER.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
};

/** Saved settings may hold a number as text; an empty or unreadable value counts as "no value". */
export const toNumber = (value: number | string | null | undefined): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return value ? parseNumber(value) : null;
};

export const decimalsOf = (value: number): number => {
  const [mantissa, exponent = '0'] = String(value).split('e');
  return Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exponent));
};

export const roundTo = (value: number, digits?: number): number => {
  if (digits === undefined || !Number.isFinite(value) || decimalsOf(value) <= digits) return value;
  // Shifting by exponent avoids binary drift: 1.005 to 2 digits is 1.01, not 1.
  const [mantissa, exponent = '0'] = String(Math.abs(value)).split('e');
  const shifted = Math.round(Number(`${mantissa}e${Number(exponent) + digits}`));
  return Math.sign(value) * Number(`${shifted}e${-digits}`) || 0;
};

export const formatNumber = (value: number | null, precision?: number): string => {
  if (value === null) return '';
  return precision === undefined ? String(value) : roundTo(value, precision).toFixed(precision);
};
