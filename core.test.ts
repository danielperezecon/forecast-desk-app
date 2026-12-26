import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, summarize, type Usage } from './core.ts';

function event(patch: Partial<Usage> = {}): Usage {
  return { id: 'a', day: 1, kind: 'production', units: 100, ...patch };
}

test('the renewal reconciles delivered units, quote cents and audit status', () => {
  const summary = summarize(fixture, 1500);
  assert.deepEqual(summary, {
    raw: 180_000, duplicate: 36_000, sandbox: 24_000, eligible: 120_000,
    naiveForecast: 270_000, forecast: 180_000, listCents: 20_000_000,
    quoteCents: 17_000_000, discountBps: 1500, approvalNeeded: true, utilizationBps: 9000,
    lines: fixture.map((e, i) => ({
      ...e, status: ['eligible','eligible','eligible','duplicate','sandbox'][i],
    })),
  });
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), summary);
});

function* permutations(rows: Usage[]): Generator<Usage[]> {
  if (!rows.length) yield [];
  for (let i = 0; i < rows.length; i++) {
    const rest = [...rows.slice(0, i), ...rows.slice(i + 1)];
    for (const tail of permutations(rest)) yield [rows[i], ...tail];
  }
}

test('all 120 delivery permutations preserve totals and audit lines follow input order', () => {
  const { lines: baseline, ...totals } = summarize(fixture, 1000);
  let count = 0;
  for (const input of permutations(fixture)) {
    const { lines, ...result } = summarize(input, 1000);
    assert.deepEqual(result, totals);
    assert.equal(lines.length, baseline.length);
    assert.deepEqual(lines.map(({ id }) => id), input.map(({ id }) => id));
    assert.equal(lines.filter(l => l.status === 'duplicate').length, 1);
    count++;
  }
  assert.equal(count, 120);
});

test('retrying the complete batch preserves eligible units, forecast and approval', () => {
  const original = summarize(fixture, 0);
  const replayed = summarize([...fixture, ...fixture], 0);
  assert.equal(replayed.forecast, original.forecast);
  assert.equal(replayed.approvalNeeded, original.approvalNeeded);
  assert.equal(replayed.eligible, original.eligible);
  assert.equal(replayed.sandbox, 24_000);
  assert.equal(replayed.duplicate, 216_000);
  assert.equal(replayed.raw, replayed.duplicate + replayed.sandbox + replayed.eligible);
  assert.ok(replayed.lines.slice(fixture.length).every(line => line.status === 'duplicate'));
});

test('IDs scope deduplication, including values inherited by ordinary JS objects', () => {
  const rows = ['__proto__', 'constructor', 'A', 'a', 'A'].map(id => event({ id }));
  const result = summarize(rows, 0);
  assert.equal(result.eligible, 400);
  assert.equal(result.duplicate, 100);
});

test('a same-ID change to any payload field fails in both orders', () => {
  const original = event();
  for (const changed of [event({ units: 101 }), event({ day: 20 }), event({ kind: 'sandbox' })]) {
    assert.throws(() => summarize([original, changed], 0), /conflicting/i);
    assert.throws(() => summarize([changed, original], 0), /conflicting/i);
  }
});

test('an empty or inactive period still has a fixed list price and needs review', () => {
  for (const rows of [[], [event({ units: 0 })], [event({ kind: 'sandbox' })]]) {
    const r = summarize(rows, 0);
    assert.equal(r.forecast, 0);
    assert.equal(r.utilizationBps, 0);
    assert.equal(r.quoteCents, 20_000_000);
    assert.equal(r.approvalNeeded, true);
  }
});

test('discount approval starts above 1000 bps and fixed quote uses exact cents', () => {
  for (const [bps, cents, approval] of [
    [0, 20_000_000, false], [1, 19_998_000, false], [1000, 18_000_000, false],
    [1001, 17_998_000, true], [2500, 15_000_000, true],
  ] as const) {
    const r = summarize(fixture, bps);
    assert.equal(r.quoteCents, cents);
    assert.equal(r.approvalNeeded, approval);
  }
});

test('partial bps cannot mask sub-80% utilization and overage is uncapped', () => {
  const low = summarize([event({ units: 106_666 })], 0);
  assert.equal(low.utilizationBps, 7999.95);
  assert.equal(low.approvalNeeded, true);
  const high = summarize([event({ units: 106_667 })], 1000);
  assert.equal(high.utilizationBps, 8000.05);
  assert.equal(high.approvalNeeded, false);
  assert.equal(summarize([event({ units: 200_000 })], 0).utilizationBps, 15_000);
});

test('projection rounds the aggregate once, including very large odd unit totals', () => {
  const one = event({ units: 1 });
  assert.equal(summarize([one], 0).forecast, 2);
  assert.equal(summarize([one, { ...one, id: 'b' }], 0).forecast, 3);
  assert.equal(summarize([event({ units: 6_000_000_000_000_001 })], 0).forecast, 9_000_000_000_000_002);
});

test('unsafe cumulative totals and projections fail even if the eligible forecast is small', () => {
  const huge = event({ kind: 'sandbox', units: Number.MAX_SAFE_INTEGER });
  assert.throws(() => summarize([huge, huge], 0), /raw usage/i);
  assert.throws(() => summarize([huge], 0), /forecast/i);
});

test('invalid input fails closed at the runtime boundary', () => {
  for (const bps of [-1, 2501, 1.5, NaN, Infinity, '0', null, undefined]) {
    assert.throws(() => summarize(fixture, bps as number), /discount/i);
  }
  for (const invalid of [null, {}, false, 'events', undefined]) {
    assert.throws(() => summarize(invalid as Usage[], 0), TypeError);
  }
  const badFields = [
    { id: '' }, { id: ' ' }, { id: 'a ' }, { id: 'a\nb' }, { id: 7 }, { id: null },
    { day: 0 }, { day: 21 }, { day: 3.1 }, { day: NaN }, { day: '5' },
    { kind: 'test' }, { kind: undefined }, { kind: null },
    { units: -1 }, { units: 0.01 }, { units: Infinity }, { units: NaN },
    { units: '100' }, { units: null }, { units: Number.MAX_SAFE_INTEGER + 1 },
  ];
  for (const patch of badFields) {
    const bad = { ...event(), ...patch } as Usage;
    assert.throws(() => summarize([event(), bad], 0), /id|day|kind|units/i);
  }
  for (const invalid of [null, 1, [], undefined, {}]) {
    assert.throws(() => summarize([invalid as Usage], 0), TypeError);
  }
});

test('input, returned lines and subsequent runs are isolated', () => {
  const input = [event()];
  Object.freeze(input[0]);
  Object.freeze(input);
  const first = summarize(input, 0);
  first.lines[0].units = 0;
  assert.equal(input[0].units, 100);
  assert.equal(summarize(input, 0).lines[0].units, 100);
});
