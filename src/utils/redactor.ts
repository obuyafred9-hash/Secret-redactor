import nlp from 'compromise'

export type MatchType =
  | 'AWS Access Key' | 'Stripe Key' | 'GitHub Token' | 'OpenAI Key'
  | 'JWT' | 'OAuth Token' | 'Private Key' | 'Database URL'
  | 'Environment Variable' | 'Labeled Credential' | 'High Entropy Secret'
  | 'IBAN' | 'SWIFT / BIC' | 'Routing / Sort Code' | 'Bank Account'
  | 'Credit Card' | 'Card Expiry' | 'CVV' | 'Transaction Reference' | 'Monetary Amount'
  | 'SSN / National ID' | 'Passport Number' | 'Driver License'
  | 'Tax ID' | 'Date of Birth'
  | 'Email' | 'Phone' | 'Street Address' | 'PO Box'
  | 'IPv4' | 'IPv6' | 'MAC Address' | 'GPS Coordinates'
  | 'Person Name' | 'Organization' | 'Place'
  | 'Custom Rule'

export type SensitiveCategory =
  | 'secrets' | 'financial' | 'identity' | 'contact'
  | 'people' | 'organizations' | 'places' | 'monetary'

export interface RedactionMatch {
  id: string
  type: MatchType
  category: SensitiveCategory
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

export type SensitivityPreset = 'standard' | 'strict' | 'custom'

export const STANDARD_CATEGORIES: SensitiveCategory[] = ['secrets', 'financial', 'identity', 'contact']
export const STRICT_CATEGORIES: SensitiveCategory[] = [
  ...STANDARD_CATEGORIES, 'people', 'organizations', 'places', 'monetary',
]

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
  const map: Partial<Record<MatchType, string>> = {
    'AWS Access Key': '[REDACTED_AWS_KEY]', 'Stripe Key': '[REDACTED_STRIPE_KEY]',
    'GitHub Token': '[REDACTED_GITHUB_TOKEN]', 'OpenAI Key': '[REDACTED_OPENAI_KEY]',
    JWT: '[REDACTED_JWT]', 'OAuth Token': '[REDACTED_OAUTH_TOKEN]',
    'Private Key': '[REDACTED_PRIVATE_KEY]', 'Database URL': '[REDACTED_DATABASE_URL]',
    'Environment Variable': '[REDACTED_ENV_VALUE]', 'Labeled Credential': '[REDACTED_CREDENTIAL]',
    'High Entropy Secret': '[REDACTED_SECRET]', IBAN: '[REDACTED_IBAN]',
    'SWIFT / BIC': '[REDACTED_SWIFT]', 'Routing / Sort Code': '[REDACTED_ROUTING_CODE]',
    'Bank Account': '[REDACTED_BANK_ACCOUNT]', 'Credit Card': '[REDACTED_CARD]',
    'Card Expiry': '[REDACTED_EXPIRY]', CVV: '[REDACTED_CVV]',
    'Transaction Reference': '[REDACTED_TRANSACTION]', 'Monetary Amount': '[REDACTED_AMOUNT]',
    'SSN / National ID': '[REDACTED_NATIONAL_ID]', 'Passport Number': '[REDACTED_PASSPORT]',
    'Driver License': '[REDACTED_DRIVER_LICENSE]', 'Tax ID': '[REDACTED_TAX_ID]',
    'Date of Birth': '[REDACTED_DOB]', Email: '[REDACTED_EMAIL]',
    Phone: '[REDACTED_PHONE]', 'Street Address': '[REDACTED_ADDRESS]',
    'PO Box': '[REDACTED_PO_BOX]', IPv4: '[REDACTED_IP]', IPv6: '[REDACTED_IP]',
    'MAC Address': '[REDACTED_MAC]', 'GPS Coordinates': '[REDACTED_LOCATION]',
    'Person Name': '[REDACTED_PERSON]', Organization: '[REDACTED_ORGANIZATION]',
    Place: '[REDACTED_PLACE]', 'Custom Rule': '[REDACTED_CUSTOM]',
  }
  return map[type] || '[REDACTED]'
}

const entropy = (value: string) => {
  const chars = value.replace(/[^A-Za-z0-9]/g, '')
  if (chars.length < 16 || !/[A-Za-z]/.test(chars) || !/\d/.test(chars)) return 0
  const counts = new Map<string, number>()
  for (const char of chars) counts.set(char, (counts.get(char) || 0) + 1)
  let result = 0
  for (const count of counts.values()) {
    const p = count / chars.length
    result -= p * Math.log2(p)
  }
  return result
}

const ibanValid = (value: string) => {
  const compact = value.replace(/[\s-]/g, '').toUpperCase()
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false
  const rearranged = compact.slice(4) + compact.slice(0, 4)
  const numeric = rearranged.replace(/[A-Z]/g, (char) => String(char.charCodeAt(0) - 55))
  let remainder = 0
  for (const digit of numeric) remainder = (remainder * 10 + Number(digit)) % 97
  return remainder === 1
}

export function detectSecrets(
  text: string,
  customRules: CustomRule[] = [],
  enabledCategories: SensitiveCategory[] = STANDARD_CATEGORIES,
): RedactionMatch[] {
  const matches: RedactionMatch[] = []
  const enabled = new Set(enabledCategories)

  const add = (type: MatchType, category: SensitiveCategory, value: string, start: number, end = start + value.length) => {
    if (!enabled.has(category)) return
    matches.push({
      id: `${type}-${start}-${end}`,
      type, category, value: text.slice(start, end), start, end,
      placeholder: placeholderFor(type), enabled: true,
    })
  }

  const pattern = (type: MatchType, category: SensitiveCategory, regex: RegExp) => {
    if (!enabled.has(category)) return
    for (const match of text.matchAll(regex)) add(type, category, match[0], match.index ?? 0)
  }

  // Passwords, secrets, keys, and credentials
  pattern('AWS Access Key', 'secrets', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g)
  pattern('Stripe Key', 'secrets', /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g)
  pattern('GitHub Token', 'secrets', /\b(?:gh[pousr]|glpat|xoxb|xoxp|AIza)[A-Za-z0-9_-]{16,}\b/g)
  pattern('OpenAI Key', 'secrets', /\b(?:sk-[A-Za-z0-9_-]{20,}|(?:sk|pk|rk)_anthropic_[A-Za-z0-9_-]{20,})\b/g)
  pattern('JWT', 'secrets', /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g)
  pattern('OAuth Token', 'secrets', /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{8,}\b/gi)
  pattern('Private Key', 'secrets', /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----[\s\S]*?-----END(?: [A-Z0-9]+)* PRIVATE KEY-----/g)
  pattern('Database URL', 'secrets', /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|mssql|redis|amqp(?:s)?|cockroachdb):\/\/[^\s"'<>]+/gi)
  pattern('Environment Variable', 'secrets', /\b(?:[A-Z][A-Z0-9_]{2,}|[a-z][a-z0-9_]{2,})\s*=\s*(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,;]+)/g)
  pattern('Labeled Credential', 'secrets',
    /(?:\b(?:password|passwd|pwd|passcode|pin|secret|token|auth(?:entication)?|api[_ -]?key|access[_ -]?key|client[_ -]?secret|otp|verification[_ -]?code)\b\s*(?:[:=]|is)\s*)("[^"\r\n]+"|'[^'\r\n]+'|[^\s,;"'<>{}\]\)]+)/gi)

  // A sensitive label protects every token following it on the same line.
  if (enabled.has('secrets') || enabled.has('financial') || enabled.has('identity') || enabled.has('contact')) {
    const sensitiveLabel = /\b(password|passwd|pwd|pin|otp|code|secret|token|key|api|account|acct|iban|routing|ssn|passport|id|card|cvv|dob|phone|tel|email|address)\b\s*[:=]\s*/gi
    for (const lineMatch of text.matchAll(/[^\r\n]+/g)) {
      const line = lineMatch[0]
      const lineStart = lineMatch.index ?? 0
      sensitiveLabel.lastIndex = 0
      for (const labelMatch of line.matchAll(sensitiveLabel)) {
        const valueStart = (labelMatch.index ?? 0) + labelMatch[0].length
        const valueText = line.slice(valueStart).trim()
        if (!valueText) continue
        const valueEnd = valueText.length
        const absoluteStart = lineStart + valueStart
        add('Labeled Credential', 'secrets', valueText, absoluteStart, absoluteStart + valueEnd)
      }
    }
  }

  // Financial
  for (const ibanMatch of text.matchAll(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g)) {
    if (ibanValid(ibanMatch[0])) add('IBAN', 'financial', ibanMatch[0], ibanMatch.index ?? 0)
  }
  pattern('SWIFT / BIC', 'financial', /\b[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b/g)
  pattern('Routing / Sort Code', 'financial',
    /\b(?:routing(?:\s*(?:number|no\.?|#))?|sort(?:\s*(?:code|number|no\.?|#))?|ABA)\s*[:=#]?\s*(?:\d{2}-\d{2}-\d{4}|\d{6}-\d{4}|\d{9})\b/gi)
  pattern('Bank Account', 'financial',
    /\b(?:account(?:\s*(?:number|no\.?|#))?|acct(?:\s*(?:number|no\.?|#))?|IBAN)\s*[:=#]?\s*[A-Z0-9][A-Z0-9 -]{6,33}\b/gi)
  pattern('Card Expiry', 'financial', /\b(?:exp(?:iry)?(?:\s*date)?|valid\s*thru)\s*[:=#]?\s*(?:0?[1-9]|1[0-2])\s*[\/.-]\s*(?:\d{2}|\d{4})\b/gi)
  pattern('Card Expiry', 'financial', /\b(?:0?[1-9]|1[0-2])[\/.-](?:\d{2}|\d{4})\b/g)
  pattern('CVV', 'financial', /\b(?:CVV2?|CVC|CID|security\s*(?:code|number))\s*[:=#]?\s*\d{3,4}\b/gi)
  pattern('Transaction Reference', 'financial',
    /\b(?:transaction(?:\s*(?:id|number|ref(?:erence)?|no\.?|#))?|txn(?:\s*(?:id|ref(?:erence)?|no\.?|#))?|payment\s*ref(?:erence)?|trace\s*(?:number|id))\s*[:=#]?\s*[A-Z0-9][A-Z0-9._-]{4,40}\b/gi)
  pattern('Monetary Amount', 'monetary',
    /(?:[$€£¥₹]\s*\d+(?:[,.]\d{3})*(?:[,.]\d{1,2})?\b|\b\d+(?:[,.]\d{3})*(?:[,.]\d{1,2})?\s*(?:USD|EUR|GBP|JPY|KSh|KES|NGN|CAD|AUD)\b|\b(?:balance|amount|total|subtotal|tax)\s*[:=]\s*(?:[$€£¥₹]?\s*)?\d+(?:[,.]\d{1,2})?\b)/gi)
  for (const cardMatch of text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const value = cardMatch[0]
    if (luhnValid(value)) add('Credit Card', 'financial', value, cardMatch.index ?? 0)
  }

  // Government and legal identity
  pattern('SSN / National ID', 'identity',
    /(?:\b\d{3}-\d{2}-\d{4}\b|\b\d{3}\s\d{2}\s\d{4}\b|\b(?:NIN|national\s*(?:id|ID)|SSN)\s*[:=#]?\s*[A-Z0-9][A-Z0-9 -]{5,20}\b)/gi)
  pattern('Passport Number', 'identity',
    /\b(?:passport(?:\s*(?:number|no\.?|#))?|passport)\s*[:=#]?\s*[A-Z0-9][A-Z0-9 -]{5,14}\b/gi)
  pattern('Driver License', 'identity',
    /\b(?:driver(?:'s)?|driving)\s*(?:license|licence|permit)(?:\s*(?:number|no\.?|#))?\s*[:=#]?\s*[A-Z0-9][A-Z0-9 -]{4,24}\b/gi)
  pattern('Tax ID', 'identity',
    /\b(?:TIN|EIN|VAT|KRA|TAX\s*ID|TAXPAYER\s*ID|PAN)\s*[:=#]?\s*[A-Z0-9][A-Z0-9 -]{5,18}\b/gi)
  pattern('Date of Birth', 'identity',
    /\b(?:DOB|date\s+of\s+birth|birthdate|born)\s*[:=#]?\s*(?:\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|\d{4}[\/.-]\d{1,2}[\/.-]\d{1,2}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4})/gi)

  // Contact and network
  pattern('Email', 'contact', /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b/gi)
  pattern('Phone', 'contact',
    /\b(?:\+[1-9]\d{0,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?){2,5}\d{3,5}\b/g)
  pattern('Street Address', 'contact',
    /\b\d{1,6}\s+(?:[A-Z0-9.'-]+\s){1,5}(?:street|st\.?|avenue|ave\.?|road|rd\.?|boulevard|blvd\.?|lane|ln\.?|drive|dr\.?|court|ct\.?|way|parkway|pkwy\.?|highway|hwy\.?|close|crescent|place|terrace)\b(?:,\s*[A-Z0-9.' -]+(?:,\s*[A-Z]{2}\s*\d{5}(?:-\d{4})?)?)?/gi)
  pattern('PO Box', 'contact', /\b(?:P\.?\s*O\.?\s*Box|Post(?:al)?\s+Office\s+Box)\s*\d{1,10}\b/gi)
  pattern('IPv4', 'contact', /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g)
  pattern('MAC Address', 'contact', /\b(?:[A-F0-9]{2}[:-]){5}[A-F0-9]{2}\b/gi)
  pattern('GPS Coordinates', 'contact',
    /(?<!\w)[+-]?(?:90(?:\.0+)?|[0-8]?\d(?:\.\d+)?)[,\s]+[+-]?(?:180(?:\.0+)?|(?:(?:1[0-7]\d)|(?:[1-9]?\d))(?:\.\d+)?)(?!\w)/g)
  for (const ipv6Match of text.matchAll(/(?<![A-Za-z0-9])(?:[A-Fa-f0-9]{1,4}:){2,7}[A-Fa-f0-9]{0,4}(?![A-Za-z0-9])/g)) {
    const value = ipv6Match[0]
    if (value.includes(':') && (value.includes('::') || value.split(':').filter(Boolean).length === 8)) {
      add('IPv6', 'contact', value, ipv6Match.index ?? 0)
    }
  }

  // High-entropy random secrets
  if (enabled.has('secrets')) {
    for (const candidate of text.matchAll(/(?<![A-Za-z0-9])[A-Za-z0-9._~+\/=-]{16,}(?![A-Za-z0-9])/g)) {
      const value = candidate[0]
      if (value.replace(/[^A-Za-z0-9]/g, '').length >= 16 && entropy(value) >= 3.2) {
        add('High Entropy Secret', 'secrets', value, candidate.index ?? 0)
      }
    }
  }

  // Local NLP entities
  if (enabled.has('people') || enabled.has('organizations') || enabled.has('places')) {
    const doc = nlp(text)
    if (enabled.has('people')) for (const value of doc.people().out('array')) {
      const index = text.indexOf(value)
      if (index >= 0) add('Person Name', 'people', value, index)
    }
    if (enabled.has('organizations')) for (const value of doc.organizations().out('array')) {
      const index = text.indexOf(value)
      if (index >= 0) add('Organization', 'organizations', value, index)
    }
    if (enabled.has('places')) for (const value of doc.places().out('array')) {
      const index = text.indexOf(value)
      if (index >= 0) add('Place', 'places', value, index)
    }
  }

  if (enabled.has('financial')) {
    for (const cardMatch of text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
      const value = cardMatch[0]
      if (luhnValid(value)) add('Credit Card', 'financial', value, cardMatch.index ?? 0)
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
          category: 'secrets',
          value: match[0],
          start: index,
          end: index + match[0].length,
          placeholder: `[REDACTED_${rule.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_') || 'CUSTOM'}]`,
          enabled: true,
        })
      }
    } catch {
      // Invalid custom expressions are ignored until corrected.
    }
  }

  const sorted = matches.sort((a, b) => a.start - b.start)
  return sorted.filter((match, index) => index === 0 || match.start >= sorted[index - 1].end)
}

export const detectSensitiveData = detectSecrets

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
