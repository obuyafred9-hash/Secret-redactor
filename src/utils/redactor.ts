export type MatchType =
  | 'AWS Access Key'
  | 'Stripe Key'
  | 'GitHub Token'
  | 'OpenAI Key'
  | 'JWT'
  | 'Database URL'
  | 'Email'
  | 'Phone'
  | 'IPv4'
  | 'IPv6'
  | 'Credit Card'
  | 'SSN / National ID'
  | 'Credential'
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
    'OpenAI Key': '[REDACTED_OPENAI_KEY]',
    JWT: '[REDACTED_JWT]',
    'Database URL': '[REDACTED_DATABASE_URL]',
    Email: '[REDACTED_EMAIL]',
    Phone: '[REDACTED_PHONE]',
    IPv4: '[REDACTED_IP]',
    IPv6: '[REDACTED_IP]',
    'Credit Card': '[REDACTED_CARD]',
    'SSN / National ID': '[REDACTED_NATIONAL_ID]',
    Credential: '[REDACTED_CREDENTIAL]',
    'Custom Rule': '[REDACTED_CUSTOM]',
  }
  return map[type]
}

export function detectSecrets(text: string, customRules: CustomRule[] = []): RedactionMatch[] {
  const patterns: Array<{ type: MatchType; regex: RegExp }> = [
    { type: 'AWS Access Key', regex: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
    { type: 'Stripe Key', regex: /\b(?:sk|rk|pk)_live_[A-Za-z0-9]{12,}\b/g },
    { type: 'GitHub Token', regex: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{20,255})\b/g },
    { type: 'OpenAI Key', regex: /\b(?:sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}|sk_[A-Za-z0-9_-]{20,})\b/g },
    { type: 'JWT', regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
    { type: 'Database URL', regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s'"<>]+/gi },
    { type: 'Email', regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b/gi },
    { type: 'IPv4', regex: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g },
    { type: 'SSN / National ID', regex: /(?:\b\d{3}-\d{2}-\d{4}\b|\b\d{3}[\s-]\d{3}[\s-]\d{3}\b|\b\d{12}\b|\b[A-Z]{5}\d{4}[A-Z]\b)/g },
    { type: 'Credential', regex:
      /(?:\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)\b\s*[:=]\s*[^\s,;"'<>{}\]]+|Bearer\s+[A-Za-z0-9._~+\/=-]{8,})/gi },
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

  for (const phoneMatch of text.matchAll(/(?<![\w])(?:\+\s*)?(?:\(?\d{1,4}\)?[\s.-]*){2,6}\d(?![\w])/g)) {
    const value = phoneMatch[0]
    const digits = value.replace(/\D/g, '')
    if (digits.length >= 7 && digits.length <= 15) {
      const index = phoneMatch.index ?? 0
      matches.push({
        id: `Phone-${index}-${value.length}`,
        type: 'Phone',
        value,
        start: index,
        end: index + value.length,
        placeholder: placeholderFor('Phone'),
        enabled: true,
      })
    }
  }

  for (const ipv6Match of text.matchAll(/(?<![A-Za-z0-9])(?:[A-Fa-f0-9]{1,4}:){2,7}[A-Fa-f0-9]{0,4}(?![A-Za-z0-9])|(?<![A-Za-z0-9])(?:[A-Fa-f0-9]{1,4}:){1,7}:(?:[A-Fa-f0-9]{1,4}:){0,6}[A-Fa-f0-9]{0,4}(?![A-Za-z0-9])/g)) {
    const value = ipv6Match[0]
    const valid = (() => {
      if (!value.includes(':')) return false
      if (value === '::') return true
      const hextets = value.replace(/^:+|:+$/g, '').split(':').filter(Boolean)
      return value.includes('::') ? hextets.length < 8 : hextets.length === 8
    })()
    if (valid) {
      const index = ipv6Match.index ?? 0
      matches.push({
        id: `IPv6-${index}-${value.length}`,
        type: 'IPv6',
        value,
        start: index,
        end: index + value.length,
        placeholder: placeholderFor('IPv6'),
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
