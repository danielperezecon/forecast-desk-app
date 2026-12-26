export const fields = [
  'version', 'accountId', 'periodStart', 'source', 'eventId', 'occurredAt', 'receivedAt',
  'environment', 'quantity', 'operation', 'target',
] as const
export type Format = 'csv' | 'ndjson'
export type Scope = { accountId: string; periodStart: string }
export type Delivery = Scope & {
  version: 1
  source: string
  eventId: string
  occurredAt: string
  receivedAt: string
  environment: 'production' | 'sandbox'
  quantity: number
  operation: 'usage' | 'void'
  target: string
}
export type Row = { line: number; event: Delivery }
export type Issue = { line: number; reason: string }
export const maxBytes = 5 * 1024 * 1024
const maxRecords = 10_000
const maxRecordBytes = 8192
const maxColumns = 16
class Limit extends Error {}

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

// Date.parse alone silently rolls invalid calendar dates into the next month.
function date(value: string) {
  return /^[1-9]\d{3}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value)
}
export function instant(value: string) {
  check(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)
    && date(value.slice(0, 10)), 'use a real ISO date and time with seconds and Z or ±HH:MM')
  const utc = new Date(value).toISOString()
  check(/^\d{4}-/.test(utc), 'UTC date outside supported range')
  return utc
}

function identifier(value: unknown, name: string) {
  check(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:," /-]{0,95}$/.test(value) && value === value.trim(),
    `${name}: use 1–96 characters. Start with a letter or digit. Allowed: ASCII letters, digits, internal spaces and ._:,"/-`)
  return value
}

function validate(data: Record<string, unknown>, format: Format): Delivery {
  for (const name of fields) {
    check(Object.hasOwn(data, name) && data[name] != null && (name === 'target' || data[name] !== ''), `Missing field: ${name}`)
  }
  check(Object.keys(data).length === fields.length, 'Unexpected field: use only the v1 sample columns')
  check(data.version === (format === 'csv' ? '1' : 1), 'version: expected 1')
  const { periodStart, environment, operation, target } = data
  check(typeof periodStart === 'string' && periodStart < '9999' && date(periodStart), 'periodStart: use a real YYYY-MM-DD date (1000–9998)')
  check(environment === 'production' || environment === 'sandbox', 'environment: use production or sandbox')
  check(operation === 'usage' || operation === 'void', 'operation: use usage or void')
  const quantity = format === 'csv' && typeof data.quantity === 'string' && /^\d+$/.test(data.quantity)
    ? Number(data.quantity) : data.quantity
  check(typeof quantity === 'number' && Number.isSafeInteger(quantity) && quantity >= 0,
    'quantity: use a nonnegative safe whole number')
  const eventId = identifier(data.eventId, 'eventId')
  if (operation === 'void') {
    check(quantity === 0 && environment === 'production', 'void: use production and quantity 0')
    check(identifier(target, 'target') !== eventId, 'target: a void needs its own fresh eventId')
  } else check(target === '', 'target: leave empty for usage')
  function time(name: string) {
    try { return instant(String(data[name])) }
    catch { throw new Error(`${name}: use a real ISO timestamp with seconds and Z or ±HH:MM`) }
  }
  const occurredAt = time('occurredAt'), receivedAt = time('receivedAt')
  check(receivedAt >= occurredAt, 'receivedAt: cannot precede occurredAt')
  return { version: 1, accountId: identifier(data.accountId, 'accountId'), periodStart,
    source: identifier(data.source, 'source'), eventId, occurredAt, receivedAt, environment,
    quantity, operation, target: operation === 'void' ? String(target) : '' }
}

function bounded(value: string) {
  if (value.length > 128) throw new Limit('Field exceeds 128 characters')
  return value
}
function csv(line: string) {
  const result: string[] = []
  let i = 0
  while (true) {
    if (result.length >= maxColumns) throw new Limit('More than 16 columns')
    let value = ''
    if (line[i] === '"') {
      i++
      while (true) {
        if (i === line.length) throw new Limit('Unclosed quote: use one line per CSV record')
        if (line[i++] !== '"') value += line[i - 1]
        else if (line[i] === '"') { value += '"'; i++ }
        else break
      }
    } else {
      const start = i
      while (i < line.length && line[i] !== ',' && line[i] !== '"') i++
      value = line.slice(start, i)
    }
    result.push(bounded(value))
    if (i === line.length) return result
    check(line[i++] === ',', 'Malformed CSV: double embedded quotes and quote the whole field')
  }
}

// Read flat members before conversion: JSON.parse on an entire object would lose
// duplicate keys and could round a fractional numeric token to a safe integer.
function ndjson(line: string) {
  const data: Record<string, unknown> = Object.create(null)
  const member = /[ \t]*("(?:[^"\\]|\\.)*")[ \t]*:[ \t]*("(?:[^"\\]|\\.)*"|0|[1-9]\d*)[ \t]*([,}])/y
  const text = line.trim()
  check(!/[^\S \t]/.test(line), 'Malformed JSON: use spaces or tabs between fields')
  const malformed = 'Malformed JSON: use one flat object with strings and unsigned integers per line'
  check(text.startsWith('{'), malformed)
  member.lastIndex = 1
  for (let count = 0; ; count++) {
    if (count === maxColumns) throw new Limit('More than 16 fields')
    const match = member.exec(text)
    check(match, malformed)
    try {
      const name = bounded(JSON.parse(match[1]))
      check(!Object.hasOwn(data, name), 'Duplicate JSON field: supply each key once')
      const value = JSON.parse(match[2])
      data[name] = typeof value === 'string' ? bounded(value) : value
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error(malformed)
      throw error
    }
    if (match[3] === '}') {
      check(member.lastIndex === text.length, malformed)
      return data
    }
  }
}

export function parseFile(bytes: Uint8Array, format: Format) {
  if (bytes.length > maxBytes) throw new Limit('File exceeds 5 MiB')
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const rows: Row[] = [], issues: Issue[] = []
  let headers: string[] = [], line = 0
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(10, start)
    let end = newline < 0 ? bytes.length : newline
    if (newline >= 0 && bytes[end - 1] === 13) end--
    line++
    const header = format === 'csv' && line === 1
    if (line > maxRecords + Number(format === 'csv')) throw new Limit('More than 10,000 data rows')
    if (end - start > maxRecordBytes) throw new Limit(`Line ${line}: record exceeds 8 KiB`)
    let text: string
    try { text = decoder.decode(bytes.subarray(start, end)) }
    catch { throw new Error(`Line ${line}: save the file as UTF-8`) }
    start = newline < 0 ? bytes.length : newline + 1
    if (line === 1) text = text.replace(/^\uFEFF/, '')
    check(!text.includes('\r'), `Line ${line}: use LF or CRLF line breaks`)
    try {
      let data: Record<string, unknown>
      if (format === 'csv') {
        const values = csv(text)
        if (header) {
          check(new Set(values).size === values.length, 'Duplicate CSV header')
          for (const name of fields) check(values.includes(name), `Missing column: ${name}`)
          check(values.length === fields.length, 'Unexpected column: use only the v1 headers')
          headers = values
          continue
        }
        check(values.length === headers.length, `Malformed CSV: expected ${headers.length} columns`)
        data = Object.fromEntries(headers.map((name, i) => [name, values[i]]))
      } else data = ndjson(text)
      rows.push({ line, event: validate(data, format) })
    } catch (error) {
      if (!(error instanceof Error)) throw error
      if (header || error instanceof Limit) throw new Error(`Line ${line}: ${error.message}`)
      issues.push({ line, reason: error.message })
    }
  }
  check(rows.length + issues.length, 'Empty file: add data rows or try a sample')
  return { rows, issues }
}
