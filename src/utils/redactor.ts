export type MatchType =
  | 'AWS Access Key'
  | 'Stripe Key'
  | 'GitHub Token'
  | 'JWT'
  | 'Database URL'
  | 'Email'
  | 'Phone'
  | 'IPv4'
  | 'Credit Card'
  | 'Custom Rule'

export interface RedactionMatch {
  id: string
  type: MatchType
  value: string
  start: number
  end: number
  placeholder: string
  enabled: boolean
}

export interface CustomRule {
  id: string
  name: string
  pattern: string
  enabled: boolean
}

const luhnValid = (value: string) => {
  const digits = value.replace(/\D/g, '')
  if (digits.length < 13 || digits.length > 19) return false
  let sum = 0
  let doubleDigit = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i])
    if (doubleDigit) {
      digit *= 2
      if (digit > 9) digit -= 9
    }
    sum += digit
    doubleDigit = !doubleDigit
  }
  return sum % 10 === 0
}

const placeholderFor = (type: MatchType) => {
  const map: Record<MatchType, string> = {
    'AWS Access Key': '[REDACTED_AWS_KEY]',
    'Stripe Key': '[REDACTED_STRIPE_KEY]',
    'GitHub Token': '[REDACTED_GITHUB_TOKEN]',
    JWT: '[REDACTED_JWT]',
    'Database URL': '[REDACTED_DATABASE_URL]',
    Email: '[REDACTED_EMAIL]',
    Phone: '[REDACTED_PHONE]',
    IPv4: '[REDACTED_IP]',
    'Credit Card': '[REDACTED_CARD]',
    'Custom Rule': '[REDACTED_CUSTOM]',
  }
  return map[type]
}

export function detectSecrets(text: string, customRules: CustomRule[] = []): RedactionMatch[] {
  const patterns: Array<{ type: MatchType; regex: RegExp }> = [
    { type: 'AWS Access Key', regex: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
    { type: 'Stripe Key', regex: /\b(?:sk|pk)_live_[A-Za-z0-9]{12,}\b/g },
    { type: 'GitHub Token', regex: /\bghp_[A-Za-z0-9]{36,255}\b/g },
    { type: 'JWT', regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
    { type: 'Database URL', regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s'"<>]+/gi },
    { type: 'Email', regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b/gi },
    { type: 'Phone', regex: /(?<!\w)(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}(?!\w)/g },
    { type: 'IPv4', regex: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g },
  ]

  const matches: RedactionMatch[] = []
  for (const { type, regex } of patterns) {
    for (const match of text.matchAll(regex)) {
      const index = match.index ?? 0
      matches.push({
        id: `${type}-${index}-${match[0].length}`,
        type,
        value: match[0],
        start: index,
        end: index + match[0].length,
        placeholder: placeholderFor(type),
        enabled: true,
      })
    }
  }

  for (const cardMatch of text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const value = cardMatch[0]
    if (luhnValid(value)) {
      const index = cardMatch.index ?? 0
      matches.push({
        id: `Credit Card-${index}-${value.length}`,
        type: 'Credit Card',
        value,
        start: index,
        end: index + value.length,
        placeholder: placeholderFor('Credit Card'),
        enabled: true,
      })
    }
  }

  for (const rule of customRules.filter((item) => item.enabled)) {
    try {
      const regex = new RegExp(rule.pattern, 'gi')
      for (const match of text.matchAll(regex)) {
        const index = match.index ?? 0
        matches.push({
          id: `Custom-${rule.id}-${index}`,
          type: 'Custom Rule',
          value: match[0],
          start: index,
          end: index + match[0].length,
          placeholder: `[REDACTED_${rule.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_') || 'CUSTOM'}]`,
          enabled: true,
        })
      }
    } catch {
      // Invalid custom expressions are ignored until corrected in settings.
    }
  }

  const sorted = matches.sort((a, b) => a.start - b.start)
  return sorted.filter((match, index) =>
    index === 0 || match.start >= sorted[index - 1].end,
  )
}

export function redactText(text: string, matches: RedactionMatch[]): string {
  let output = ''
  let cursor = 0
  for (const match of matches.filter((item) => item.enabled).sort((a, b) => a.start - b.start)) {
    if (match.start < cursor) continue
    output += text.slice(cursor, match.start) + match.placeholder
    cursor = match.end
  }
  return output + text.slice(cursor)
}
