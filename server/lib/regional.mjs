const MINUTE = 60_000;
const DAY = 86_400_000;
const formatters = new Map();

function clock(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }));
  }
  return formatters.get(timeZone);
}

export function localDateTime(value, timeZone) {
  if (!value) return '';
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return '';
  const p = Object.fromEntries(clock(timeZone).formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

function wallTimeCandidates(value, timeZone) {
  const wall = Date.parse(value + ':00Z');
  const offsets = new Set(
    [-DAY, 0, DAY].map((delta) => Date.parse(localDateTime(new Date(wall + delta), timeZone) + ':00Z') - wall - delta)
  );
  return [...offsets].map((offset) => wall - offset).sort((a, b) => a - b);
}

/** Reject skipped wall times. On a repeated wall time, retain an existing occurrence if supplied. */
export function localDateTimeToIso(value, timeZone, existingValue) {
  if (!value) return '';
  if (localDateTime(existingValue, timeZone) === value) return new Date(existingValue).toISOString();
  const match = wallTimeCandidates(value, timeZone).find((candidate) => localDateTime(new Date(candidate), timeZone) === value);
  if (match === undefined) throw new Error(`${value} is not a valid local time in ${timeZone}.`);
  return new Date(match).toISOString();
}

function boundary(date, time, timeZone, closing) {
  const requested = date + 'T' + time;
  const candidates = wallTimeCandidates(requested, timeZone);
  const exact = candidates.filter((ms) => localDateTime(new Date(ms), timeZone) === requested);
  if (exact.length) return closing ? exact.at(-1) : exact[0];
  // A calendar boundary in a skipped hour moves forward by the clock change.
  return candidates.find((ms) => localDateTime(new Date(ms), timeZone) > requested);
}

export function localDayStart(date, timeZone) {
  return new Date(boundary(date, '00:00', timeZone, false));
}

export function formatStructuredAddress({ address, street, houseNumber }, convention) {
  if (!street || !houseNumber || !['number_first', 'street_first'].includes(convention)) return address;
  const numberFirst = `${houseNumber} ${street}`;
  const streetFirst = `${street} ${houseNumber}`;
  const normalized = (value) => value.normalize('NFC').replace(/[,\s]+/g, ' ').trim();
  if (![numberFirst, streetFirst].map(normalized).includes(normalized(address))) return address;
  const preferred = convention === 'number_first' ? numberFirst : streetFirst;
  return normalized(address) === normalized(preferred) ? address : preferred;
}

export function deadline(startAt, minutes, timeZone, calendar) {
  if (!minutes) return '';
  const start = Date.parse(startAt);
  if (!calendar) return new Date(start + minutes * MINUTE).toISOString();
  const firstDay = Date.parse(localDateTime(new Date(start), timeZone).slice(0, 10) + 'T00:00Z');
  const closed = new Set(calendar.closedDates);
  const workingDays = new Set(calendar.days);
  let remaining = minutes * MINUTE;
  for (let day = firstDay - DAY; ; day += DAY) {
    const date = new Date(day).toISOString().slice(0, 10);
    if (!workingDays.has(new Date(day).getUTCDay()) || closed.has(date)) continue;
    const endsTomorrow = calendar.end <= calendar.start;
    const nextDate = new Date(day + DAY).toISOString().slice(0, 10);
    const from = Math.max(start, boundary(date, calendar.start, timeZone, false));
    const overnightEnd = closed.has(nextDate) ? '00:00' : calendar.end;
    const to = endsTomorrow
      ? boundary(nextDate, overnightEnd, timeZone, true)
      : boundary(date, calendar.end, timeZone, true);
    if (to <= from) continue;
    if (remaining <= to - from) return new Date(from + remaining).toISOString();
    remaining -= to - from;
  }
}

const metricUnits = { distance: [1, 'm', 'м'], volume: [1, 'm³', 'м³'], pressure: [1, 'kPa', 'кПа'] };
const imperialUnits = { distance: [3.2808399, 'ft', 'фут'], volume: [264.1720524, 'US gal', 'галл. США'], pressure: [0.1450377377, 'psi', 'psi'] };

export function quantityEditor(kind, units, language = 'en') {
  const [factor, en, ru] = (units === 'imperial' ? imperialUnits : metricUnits)[kind];
  return {
    unit: language === 'ru' ? ru : en,
    toDisplay(value) {
      return value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
        ? '' : String(Number((Number(value) * factor).toPrecision(9)));
    },
    toMetric(value) {
      const numeric = Number(value) / factor;
      if (!Number.isFinite(numeric) || numeric < 0) throw new Error('Quantity must be a valid nonnegative number.');
      return Number(numeric.toPrecision(12));
    }
  };
}

export function formatQuantity(value, kind, units, language = 'en') {
  if (value === null || value === '' || !Number.isFinite(Number(value))) return '—';
  let [factor, en, ru] = (units === 'imperial' ? imperialUnits : metricUnits)[kind];
  if (kind === 'distance' && Math.abs(Number(value) * factor) >= (units === 'imperial' ? 5280 : 1000)) {
    [factor, en, ru] = units === 'imperial' ? [1 / 1609.344, 'mi', 'мили'] : [0.001, 'km', 'км'];
  }
  const converted = new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(Number(value) * factor);
  return `${converted} ${language === 'ru' ? ru : en}`;
}
