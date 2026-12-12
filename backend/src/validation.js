export function recordId(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id <= 2147483647 ? id : null;
}

export function invalidText(body, limits) {
  return Object.keys(limits).find(key => body[key] != null &&
    (typeof body[key] !== 'string' || body[key].length > limits[key]));
}

export function smsNumber(value) {
  if (typeof value !== 'string' || !/^\+?[\d(). -]+$/.test(value.trim())) return null;
  const digits = value.replace(/\D/g, '');
  if (value.trim().startsWith('+')) return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  return /^1\d{10}$/.test(digits) ? `+${digits}` : null;
}
