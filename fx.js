/*
 * 환율 계산 로직 (순수 함수)
 * - 브라우저: 전역 객체 window.Fx 로 사용
 * - Node: require('./fx.js') 로 사용
 * 날짜는 모두 'YYYY-MM-DD' 문자열로 다룬다(시간대 영향을 받지 않도록).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.Fx = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const API_BASE = 'https://api.frankfurter.dev/v1/';

  // 표시 통화 (unit: 몇 단위당 원화로 표시할지)
  const CURRENCIES = [
    { code: 'USD', label: 'USD', name: '미국 달러', unit: 1 },
    { code: 'JPY', label: 'JPY 100', name: '일본 엔 (100엔)', unit: 100 },
    { code: 'EUR', label: 'EUR', name: '유로', unit: 1 },
    { code: 'CNY', label: 'CNY', name: '중국 위안', unit: 1 },
    { code: 'GBP', label: 'GBP', name: '영국 파운드', unit: 1 },
  ];

  // 기간 버튼 (개월 수)
  const PERIODS = [
    { id: '1m', label: '1개월', months: 1 },
    { id: '6m', label: '6개월', months: 6 },
    { id: '1y', label: '1년', months: 12 },
    { id: '3y', label: '3년', months: 36 },
    { id: '5y', label: '5년', months: 60 },
  ];
  const DEFAULT_PERIOD = '3y';
  const MAX_MONTHS = 60;
  const MARGIN_DAYS = 14; // 주말·연휴 여유 구간

  /* ---------- 날짜 ---------- */

  const pad2 = (n) => String(n).padStart(2, '0');

  function parseISO(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return { y, m, d };
  }

  function makeISO(y, m, d) {
    return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  function daysInMonth(y, m) {
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  /** Date 객체의 로컬 날짜를 'YYYY-MM-DD'로 */
  function toLocalISO(date) {
    return makeISO(date.getFullYear(), date.getMonth() + 1, date.getDate());
  }

  /** 월 단위로 빼기. 말일 보정: 03-31 − 1개월 = 02-28(윤년 02-29) */
  function subtractMonths(iso, months) {
    const { y, m, d } = parseISO(iso);
    const total = y * 12 + (m - 1) - months;
    const ny = Math.floor(total / 12);
    const nm = (total % 12) + 1;
    return makeISO(ny, nm, Math.min(d, daysInMonth(ny, nm)));
  }

  function subtractDays(iso, days) {
    const { y, m, d } = parseISO(iso);
    const t = new Date(Date.UTC(y, m - 1, d - days));
    return makeISO(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }

  /** API 요청 기간: 오늘 − 5년 − 14일 ~ 오늘 */
  function requestRange(todayISO) {
    return { start: subtractDays(subtractMonths(todayISO, MAX_MONTHS), MARGIN_DAYS), end: todayISO };
  }

  function buildUrl(todayISO) {
    const { start, end } = requestRange(todayISO);
    const symbols = CURRENCIES.map((c) => c.code).join(',');
    return `${API_BASE}${start}..${end}?base=KRW&symbols=${symbols}`;
  }

  /* ---------- 응답 변환 ---------- */

  const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  /**
   * API 응답 → { USD: [{date, value}], ... } (날짜 오름차순, 외화 unit당 원화)
   * rates가 객체가 아니면 Error를 던진다. 잘못된 개별 값은 건너뛴다.
   */
  function parseRates(json) {
    if (!isPlainObject(json) || !isPlainObject(json.rates)) {
      throw new Error('응답 형식 오류');
    }
    const series = {};
    CURRENCIES.forEach((c) => (series[c.code] = []));
    const dates = Object.keys(json.rates).filter((d) => DATE_RE.test(d)).sort();
    for (const date of dates) {
      const day = json.rates[date];
      if (!isPlainObject(day)) continue;
      for (const c of CURRENCIES) {
        const raw = day[c.code];
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) continue;
        series[c.code].push({ date, value: (1 / raw) * c.unit });
      }
    }
    return series;
  }

  /* ---------- 기간·통계 ---------- */

  /** 선택 통화의 마지막 기준일 − months 이상인 데이터만 */
  function sliceByPeriod(points, months) {
    if (points.length === 0) return [];
    const from = subtractMonths(points[points.length - 1].date, months);
    return points.filter((p) => p.date >= from);
  }

  function change(from, to) {
    const diff = to - from;
    return { diff, pct: (diff / from) * 100 };
  }

  /**
   * 요약 통계. points: 기간 데이터, all: 전체 시계열(전일 대비용).
   * 데이터가 없으면 null. 비교값이 부족한 항목은 null.
   */
  function summarize(points, all) {
    if (points.length === 0) return null;
    const last = points[points.length - 1];
    const full = all || points;
    const idx = full.findIndex((p) => p.date === last.date);
    const prev = idx > 0 ? full[idx - 1] : null;
    let max = points[0];
    let min = points[0];
    let sum = 0;
    for (const p of points) {
      if (p.value > max.value) max = p;
      if (p.value < min.value) min = p;
      sum += p.value;
    }
    return {
      last,
      dayChange: prev ? change(prev.value, last.value) : null,
      periodChange: points.length > 1 ? change(points[0].value, last.value) : null,
      first: points[0],
      max,
      min,
      avg: sum / points.length,
    };
  }

  /** 최근 n행 (최신이 위). 각 행에 직전 관측값 대비 변화. 직전 값이 없으면 change=null */
  function recentRows(all, n) {
    const count = n || 10;
    const tail = all.slice(-(count + 1));
    const rows = [];
    const start = Math.max(0, tail.length - count);
    for (let i = tail.length - 1; i >= start; i--) {
      rows.push({
        date: tail[i].date,
        value: tail[i].value,
        change: i > 0 ? change(tail[i - 1].value, tail[i].value) : null,
      });
    }
    return rows;
  }

  /* ---------- 축 눈금 ---------- */

  /** y축 범위와 눈금(4~6개 목표) */
  function yAxis(minV, maxV) {
    let lo;
    let hi;
    if (maxV === minV) {
      const padV = Math.max(Math.abs(minV) * 0.005, 1);
      lo = minV - padV;
      hi = maxV + padV;
    } else {
      const padV = (maxV - minV) * 0.05;
      lo = minV - padV;
      hi = maxV + padV;
    }
    const range = hi - lo;
    const mags = [1, 2, 2.5, 5];
    let best = null;
    const base = Math.pow(10, Math.floor(Math.log10(range)) - 2);
    for (let k = 0; k < 6 && !best; k++) {
      for (const mag of mags) {
        const step = mag * base * Math.pow(10, k);
        const ticks = ticksFor(lo, hi, step);
        if (ticks.length >= 4 && ticks.length <= 6) {
          best = { step, ticks };
          break;
        }
      }
    }
    if (!best) {
      const step = range / 4;
      best = { step, ticks: [0, 1, 2, 3, 4].map((i) => lo + step * i) };
    }
    return { lo, hi, step: best.step, ticks: best.ticks };
  }

  function ticksFor(lo, hi, step) {
    const out = [];
    const first = Math.ceil(lo / step - 1e-9) * step;
    for (let v = first; v <= hi + 1e-9; v += step) {
      out.push(Math.round(v / step) * step);
      if (out.length > 50) break;
    }
    return out;
  }

  /** x축 날짜 눈금: [{date, label}] */
  function xTicks(firstISO, lastISO, months) {
    const out = [];
    if (months <= 1) {
      // 1개월: 7일 간격, 기간 첫날부터
      let d = firstISO;
      const step = 7;
      while (d <= lastISO) {
        const { m, d: day } = parseISO(d);
        out.push({ date: d, label: `${pad2(m)}/${pad2(day)}` });
        d = subtractDays(d, -step);
      }
      return out;
    }
    const stepMonths = months <= 6 ? 1 : months <= 12 ? 2 : months <= 36 ? 6 : 12;
    const f = parseISO(firstISO);
    let total = f.y * 12 + (f.m - 1);
    if (f.d > 1) total += 1; // 첫날 이후의 첫 월초
    while (total % stepMonths !== 0) total += 1;
    for (;; total += stepMonths) {
      const y = Math.floor(total / 12);
      const m = (total % 12) + 1;
      const iso = makeISO(y, m, 1);
      if (iso > lastISO) break;
      out.push({ date: iso, label: stepMonths === 12 ? `${y}` : `${y}.${pad2(m)}` });
    }
    return out;
  }

  /* ---------- 표시 ---------- */

  function formatRate(v) {
    return v.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function formatSigned(v) {
    const r = Math.round(v * 100) / 100;
    if (r === 0) return '0.00';
    return (r > 0 ? '+' : '−') + formatRate(Math.abs(r));
  }

  function formatPct(p) {
    const r = Math.round(p * 100) / 100;
    if (r === 0) return '0.00%';
    return (r > 0 ? '+' : '−') + Math.abs(r).toFixed(2) + '%';
  }

  /** 소수 둘째 자리 기준 방향: 1 상승, -1 하락, 0 보합 */
  function direction(diff) {
    const r = Math.round(diff * 100);
    return r > 0 ? 1 : r < 0 ? -1 : 0;
  }

  return {
    API_BASE,
    CURRENCIES,
    PERIODS,
    DEFAULT_PERIOD,
    toLocalISO,
    subtractMonths,
    subtractDays,
    requestRange,
    buildUrl,
    parseRates,
    sliceByPeriod,
    summarize,
    recentRows,
    yAxis,
    xTicks,
    formatRate,
    formatSigned,
    formatPct,
    direction,
  };
});
