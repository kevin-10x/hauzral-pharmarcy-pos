const ALLERGY_PLACEHOLDERS = new Set([
  '',
  'none',
  'none known',
  'no known allergies',
  'no known drug allergies',
  'nkda',
  'n/a',
  'na',
  'nil',
  'no',
  '-',
  'unknown',
  'not known',
])

export function isMeaningfulAllergy(allergies?: string | null): boolean {
  if (!allergies || typeof allergies !== 'string') return false
  const cleaned = allergies.trim().toLowerCase().replace(/[.,;]+$/g, '')
  return !ALLERGY_PLACEHOLDERS.has(cleaned)
}

export function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '')
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str
  return `"${safe.replace(/"/g, '""')}"`
}

export function formatKSh(amount: number, decimals = 2): string {
  const num = Number.isFinite(Number(amount)) ? Number(amount) : 0
  return `KSh ${num.toLocaleString('en-KE', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`
}
