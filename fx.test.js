// 계산 로직 테스트 (실행: node --test fx-dashboard/)
const test = require('node:test');
const assert = require('node:assert/strict');
const Fx = require('./fx.js');

const pts = (arr) => arr.map(([date, value]) => ({ date, value }));

test('월 빼기: 말일 보정과 연도 넘김', () => {
  assert.equal(Fx.subtractMonths('2026-03-31', 1), '2026-02-28');
  assert.equal(Fx.subtractMonths('2024-03-31', 1), '2024-02-29');
  assert.equal(Fx.subtractMonths('2026-01-15', 1), '2025-12-15');
  assert.equal(Fx.subtractMonths('2026-11-27', 36), '2023-11-27');
  assert.equal(Fx.subtractMonths('2028-02-29', 12), '2027-02-28');
});

test('요청 기간: 오늘 − 5년 − 14일 ~ 오늘, URL 구성', () => {
  assert.deepEqual(Fx.requestRange('2026-11-30'), { start: '2021-11-16', end: '2026-11-30' });
  assert.equal(
    Fx.buildUrl('2026-11-30'),
    'https://api.frankfurter.dev/v1/2021-11-16..2026-11-30?base=KRW&symbols=USD,JPY,EUR,CNY,GBP'
  );
});

test('응답 변환: 역수, JPY×100, 날짜 정렬, 잘못된 값 건너뛰기', () => {
  const s = Fx.parseRates({
    rates: {
      '2026-11-27': { USD: 0.00075, JPY: 0.1, EUR: 0, CNY: 'x' },
      '2026-11-26': { USD: 0.0008, JPY: 0.125, GBP: -1 },
      'bad-date': { USD: 1 },
      '2026-11-25': null,
    },
  });
  assert.deepEqual(s.USD.map((p) => p.date), ['2026-11-26', '2026-11-27']);
  assert.ok(Math.abs(s.USD[0].value - 1250) < 1e-9);
  assert.ok(Math.abs(s.USD[1].value - 1333.3333333) < 1e-6);
  assert.ok(Math.abs(s.JPY[0].value - 800) < 1e-9); // 100엔당 원화
  assert.ok(Math.abs(s.JPY[1].value - 1000) < 1e-9);
  assert.deepEqual(s.EUR, []);
  assert.deepEqual(s.CNY, []);
  assert.deepEqual(s.GBP, []);
});

test('응답 형식 오류: rates가 객체가 아니면 예외', () => {
  assert.throws(() => Fx.parseRates(null));
  assert.throws(() => Fx.parseRates({}));
  assert.throws(() => Fx.parseRates({ rates: [] }));
  assert.throws(() => Fx.parseRates({ rates: 'x' }));
});

test('기간 자르기: 마지막 기준일 − 기간 이상만, 빈 시계열', () => {
  const all = pts([
    ['2021-11-26', 1], ['2021-11-29', 2], ['2026-10-27', 3], ['2026-10-28', 4], ['2026-11-27', 5],
  ]);
  assert.deepEqual(Fx.sliceByPeriod(all, 60).map((p) => p.value), [2, 3, 4, 5]); // 2021-11-27 이후 첫 영업일 포함
  assert.deepEqual(Fx.sliceByPeriod(all, 1).map((p) => p.value), [3, 4, 5]); // 경계일(10-27) 포함
  assert.deepEqual(Fx.sliceByPeriod(all.slice(0, 4), 1).map((p) => p.value), [3, 4]); // 기준일 10-28 → 09-28 이후
  assert.deepEqual(Fx.sliceByPeriod([], 36), []);
});

test('요약 통계: 전일 대비, 기간 변화, 최고·최저·평균', () => {
  const all = pts([['2026-11-20', 1000], ['2026-11-23', 1100], ['2026-11-24', 900], ['2026-11-25', 1000]]);
  const period = all.slice(1);
  const s = Fx.summarize(period, all);
  assert.equal(s.last.value, 1000);
  assert.equal(s.dayChange.diff, 100);
  assert.ok(Math.abs(s.dayChange.pct - 11.1111) < 1e-3);
  assert.equal(s.periodChange.diff, -100);
  assert.equal(s.max.date, '2026-11-23');
  assert.equal(s.min.date, '2026-11-24');
  assert.equal(s.avg, 1000);
});

test('요약 통계: 빈 시계열은 null, 1건이면 비교값 null', () => {
  assert.equal(Fx.summarize([], []), null);
  const one = pts([['2026-11-27', 1400]]);
  const s = Fx.summarize(one, one);
  assert.equal(s.dayChange, null);
  assert.equal(s.periodChange, null);
  assert.equal(s.max.value, 1400);
  assert.equal(s.min.value, 1400);
  assert.equal(s.avg, 1400);
});

test('요약 통계: 기간 첫날이어도 전체 시계열의 직전 값으로 전일 대비 계산', () => {
  const all = pts([['2026-11-26', 1000], ['2026-11-27', 1010]]);
  const s = Fx.summarize(all.slice(1), all);
  assert.equal(s.dayChange.diff, 10);
  assert.equal(s.periodChange, null);
});

test('최근 표: 11개 이상이면 10행 모두 전일 대비, 부족하면 가장 오래된 행만 null', () => {
  const all = pts(Array.from({ length: 15 }, (_, i) => [`2026-11-${String(i + 1).padStart(2, '0')}`, 1000 + i]));
  const rows = Fx.recentRows(all, 10);
  assert.equal(rows.length, 10);
  assert.equal(rows[0].date, '2026-11-15');
  assert.equal(rows[9].date, '2026-11-06');
  assert.ok(rows.every((r) => r.change && r.change.diff === 1));

  const few = Fx.recentRows(all.slice(0, 3), 10);
  assert.equal(few.length, 3);
  assert.equal(few[2].change, null);
  assert.equal(few[1].change.diff, 1);
  assert.deepEqual(Fx.recentRows([], 10), []);
});

test('y축: 범위 여백 5%, 눈금 4~6개가 범위 안', () => {
  for (const [a, b] of [[1300, 1480], [9.1, 9.9], [180, 200], [1400, 1401], [0.5, 100000]]) {
    const ax = Fx.yAxis(a, b);
    const pad = (b - a) * 0.05;
    assert.ok(Math.abs(ax.lo - (a - pad)) < 1e-9 && Math.abs(ax.hi - (b + pad)) < 1e-9);
    assert.ok(ax.ticks.length >= 4 && ax.ticks.length <= 6, `${a}~${b}: ${ax.ticks}`);
    assert.ok(ax.ticks.every((t) => t >= ax.lo - 1e-9 && t <= ax.hi + 1e-9));
  }
});

test('y축: 동일값이면 ±0.5%(최소 ±1원)', () => {
  const a = Fx.yAxis(1400, 1400);
  assert.equal(a.lo, 1393);
  assert.equal(a.hi, 1407);
  const b = Fx.yAxis(9.5, 9.5);
  assert.equal(b.lo, 8.5);
  assert.equal(b.hi, 10.5);
  assert.ok(a.ticks.length >= 4 && b.ticks.length >= 4);
});

test('x축: 기간별 눈금 개수와 라벨', () => {
  const cases = [
    ['2026-10-27', '2026-11-27', 1, 4, 6],
    ['2026-05-27', '2026-11-27', 6, 4, 7],
    ['2025-11-27', '2026-11-27', 12, 4, 7],
    ['2023-11-27', '2026-11-27', 36, 4, 7],
    ['2021-11-29', '2026-11-27', 60, 4, 6],
  ];
  for (const [f, l, m, lo, hi] of cases) {
    const t = Fx.xTicks(f, l, m);
    assert.ok(t.length >= lo && t.length <= hi, `${m}개월: ${t.length}`);
    assert.ok(t.every((x) => x.date >= f && x.date <= l));
  }
  assert.equal(Fx.xTicks('2021-11-29', '2026-11-27', 60)[0].label, '2022');
  assert.equal(Fx.xTicks('2023-11-27', '2026-11-27', 36)[0].label, '2024.01');
  assert.equal(Fx.xTicks('2026-10-27', '2026-11-27', 1)[0].label, '10/27');
});

test('표시: 천 단위 쉼표, 부호, 방향', () => {
  assert.equal(Fx.formatRate(1469.4), '1,469.40');
  assert.equal(Fx.formatSigned(3.456), '+3.46');
  assert.equal(Fx.formatSigned(-1234.5), '−1,234.50');
  assert.equal(Fx.formatSigned(0.001), '0.00');
  assert.equal(Fx.formatPct(-0.234), '−0.23%');
  assert.equal(Fx.direction(0.004), 0);
  assert.equal(Fx.direction(0.006), 1);
  assert.equal(Fx.direction(-2), -1);
});
