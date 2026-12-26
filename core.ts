export type Usage = {
  id: string;
  day: number;
  kind: 'production' | 'sandbox';
  units: number;
};

export const fixture: Usage[] = [
  { id: 'evt-01', day: 5, kind: 'production', units: 48_000 },
  { id: 'evt-02', day: 12, kind: 'production', units: 36_000 },
  { id: 'evt-03', day: 19, kind: 'production', units: 36_000 },
  { id: 'evt-02', day: 12, kind: 'production', units: 36_000 },
  { id: 'evt-04', day: 20, kind: 'sandbox', units: 24_000 },
];

const ELAPSED_DAYS = 20;
const PERIOD_DAYS = 30;
const INCLUDED_UNITS = 200_000;
const LIST_CENTS = 20_000_000;
const BPS = 10_000;

type Line = Usage & { status: 'eligible' | 'duplicate' | 'sandbox' };

function validate(event: Usage, index: number) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw new TypeError(`Event at index ${index} must be a usage record`);
  }
  const { id, day, kind, units } = event;
  if (typeof id !== 'string' || !id || id !== id.trim() || /[\x00-\x1f\x7f]/.test(id)) {
    throw new TypeError(`Invalid event ID at index ${index}`);
  }
  if (!Number.isSafeInteger(day) || day < 1 || day > ELAPSED_DAYS) {
    throw new RangeError(`Event ${id} must have an integer day from 1 to ${ELAPSED_DAYS}`);
  }
  if (kind !== 'production' && kind !== 'sandbox') {
    throw new TypeError(`Invalid usage kind for event ${id}`);
  }
  if (!Number.isSafeInteger(units) || units < 0) {
    throw new RangeError(`Event ${id} units must be a nonnegative safe integer`);
  }
  return { id, day, kind, units };
}

// Round once, half up. Intermediate multiplication can exceed safe Number precision.
function project(units: number) {
  const elapsed = BigInt(ELAPSED_DAYS);
  const projected = (BigInt(units) * BigInt(PERIOD_DAYS) + elapsed / 2n) / elapsed;
  if (projected > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Forecast exceeds the safe integer range');
  }
  return Number(projected);
}

export function summarize(events: Usage[], discountBps: number) {
  if (!Array.isArray(events)) throw new TypeError('Expected an array of usage events');
  if (!Number.isSafeInteger(discountBps) || discountBps < 0 || discountBps > 2_500) {
    throw new RangeError('Discount must be an integer from 0 to 2500 basis points');
  }

  const seen = new Map<string, Usage>();
  const lines: Line[] = [];
  let raw = 0, duplicate = 0, sandbox = 0, eligible = 0;

  for (const [index, input] of events.entries()) {
    const event = validate(input, index);
    const { id, day, kind, units } = event;
    const previous = seen.get(id);
    if (previous && (previous.day !== day || previous.kind !== kind || previous.units !== units)) {
      throw new Error(`Conflicting usage records for event ${id}`);
    }

    raw += units;
    if (!Number.isSafeInteger(raw)) throw new RangeError('Raw usage exceeds the safe integer range');

    // Every delivered unit belongs to one bucket, even when a sandbox event retries.
    let status: Line['status'];
    if (previous) {
      duplicate += units;
      status = 'duplicate';
    } else {
      seen.set(id, event);
      if (kind === 'sandbox') {
        sandbox += units;
        status = 'sandbox';
      } else {
        eligible += units;
        status = 'eligible';
      }
    }
    lines.push({ ...event, status });
  }

  const naiveForecast = project(raw);
  const forecast = project(eligible);
  const { utilizationBps, quoteCents, approvalNeeded } = commercialTerms(forecast, discountBps);
  return { raw, duplicate, sandbox, eligible, naiveForecast, forecast,
    listCents: LIST_CENTS, quoteCents, discountBps, approvalNeeded, utilizationBps, lines };
}

export function commercialTerms(forecast: number, discountBps: number) {
  if (!Number.isSafeInteger(forecast) || forecast < 0 || !Number.isSafeInteger(discountBps) || discountBps < 0 || discountBps > 2500)
    throw new RangeError('Invalid commercial inputs');
  const discountLimit = 1000, utilizationFloor = 8000;
  // One basis point equals 20 units. Preserve partial bps when deciding approval.
  const utilizationBps = forecast / (INCLUDED_UNITS / BPS);
  const quoteCents = LIST_CENTS * (BPS - discountBps) / BPS;
  const approvalNeeded = discountBps > discountLimit || utilizationBps < utilizationFloor;
  return { utilizationBps, quoteCents, approvalNeeded, listCents: LIST_CENTS, commitment: INCLUDED_UNITS,
    discountLimit, utilizationFloor };
}
