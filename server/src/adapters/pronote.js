/* PRONOTE grades, timetable and homework, read through the read-only Pronote MCP tool
   published by MCPO. Calls go one after the other: the tool keeps a single school session. */
const POLL_MS = 30 * 60_000;
const RETRY_MS = 5 * 60_000;
const TIMEOUT_MS = 90_000;
const DAY_MS = 24 * 60 * 60_000;
const LOOKAHEAD_DAYS = 14;
const GRADE_COUNT = 10;
const HOMEWORK_COUNT = 12;

const text = (value) => (typeof value === 'string' ? value.trim() : value == null ? '' : String(value));

/* PRONOTE repeats a subject as "NAME > NAME" when the sub-part is the subject itself. */
export function tidySubject(value) {
  const name = text(value);
  const parts = name.split(' > ').map((part) => part.trim());
  return parts.length === 2 && parts[0] === parts[1] ? parts[0] : name;
}

/* PRONOTE writes French decimals and words where a number is missing. */
export function parseNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const match = /^(\d+)(?:[.,](\d+))?$/.exec(text(value).replace(/\u00a0/g, ''));
  return match ? Number(`${match[1]}.${match[2] ?? ''}`) : null;
}

/* PRONOTE gives school wall-clock times without a zone. The server may run in UTC,
   so the text is read as the school zone's local time instead of the machine's. */
export function wallTime(value, timeZone) {
  if (typeof value !== 'string') return NaN;
  if (/T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) return Date.parse(value);
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::(\d{2}))?)?(?:\.\d+)?$/.exec(value);
  if (!match) return NaN;
  const asUtc = Date.parse(`${match[1]}T${match[2] ?? '00:00'}:${match[3] ?? '00'}Z`);
  if (!Number.isFinite(asUtc)) return NaN;
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(asUtc)
    .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  const offset = /^(?:GMT|UTC)([+-])(\d{2})(?::?(\d{2}))?$/.exec(name);
  const minutes = offset ? (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * (offset[1] === '-' ? -1 : 1) : 0;
  return asUtc - minutes * 60_000;
}

export function parseGrades(body, timeZone = 'Europe/Paris') {
  if (!body || !Array.isArray(body.grades)) throw new Error('unexpected grades response');
  const grades = body.grades.map((grade) => ({
    subject: tidySubject(grade.subject) || 'Subject',
    grade: text(grade.grade),
    value: parseNumber(grade.grade),
    outOf: text(grade.out_of),
    max: parseNumber(grade.out_of),
    average: parseNumber(grade.average),
    coefficient: parseNumber(grade.coefficient),
    comment: text(grade.comment),
    date: /^\d{4}-\d{2}-\d{2}$/.test(grade.date) ? grade.date : null,
    at: Number.isNaN(Date.parse(grade.date)) ? null : wallTime(grade.date, timeZone),
  })).filter((grade) => grade.value !== null && grade.max > 0 && grade.coefficient !== 0);
  grades.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return {
    period: text(body.period),
    overallAverage: parseNumber(body.overall_average),
    classAverage: parseNumber(body.class_overall_average),
    grades: grades.slice(0, GRADE_COUNT),
  };
}

export function parseHomework(body, today) {
  if (!body || !Array.isArray(body.homework)) throw new Error('unexpected homework response');
  const open = body.homework
    .filter((item) => !item.done)
    .map((item) => ({
      subject: tidySubject(item.subject) || 'Subject',
      description: text(item.description),
      dueDate: /^\d{4}-\d{2}-\d{2}$/.exec(item.due_date)?.[0] ?? today,
      attachments: Array.isArray(item.attachments) ? item.attachments.length : 0,
    }));
  /* A stable sort keeps the school's order inside one due date. */
  open.sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
  // Overdue work should not push the next due assignments off the dashboard.
  const upcoming = open.filter(item => item.dueDate >= today);
  const overdue = open.filter(item => item.dueDate < today);
  const remaining = Math.max(0, HOMEWORK_COUNT - upcoming.length);
  return { homework: [...overdue.slice(Math.max(0, overdue.length - remaining)), ...upcoming.slice(0, HOMEWORK_COUNT)] };
}

export function parseTimetable(body, now, timeZone = 'Europe/Paris') {
  if (!body || !Array.isArray(body.lessons)) throw new Error('unexpected timetable response');
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone });
  const days = new Map();
  for (const lesson of body.lessons) {
    const start = wallTime(lesson.start, timeZone);
    const end = wallTime(lesson.end, timeZone);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const date = calendar.format(start);
    if (!date) continue;
    if (!days.has(date)) days.set(date, []);
    days.get(date).push({
      subject: tidySubject(lesson.subject) || 'Lesson',
      start: clock.format(start),
      end: clock.format(end),
      startMs: start,
      endMs: end,
      room: text(lesson.room),
      teacher: text(lesson.teacher),
      group: text(lesson.group),
      canceled: Boolean(lesson.canceled),
      exempted: Boolean(lesson.exempted),
      status: text(lesson.status),
    });
  }
  /* Today while a lesson is still running, otherwise the next day that has one, and the day
     after it. The page changes to next when the last lesson of day ends, between two polls. */
  const upcoming = [...days].sort()
    .map(([date, lessons]) => ({ date, lessons: lessons.sort((a, b) => a.startMs - b.startMs) }))
    .filter(day => day.lessons.some(lesson => lesson.endMs > now));
  /* When the last lesson of today ends. The page counts work due today as overdue from then.
     A day without lessons has no end, so work due on such a day is never overdue that day. */
  const date = calendar.format(now);
  const todays = days.get(date);
  const todayEnd = todays ? { date, endMs: Math.max(...todays.map(lesson => lesson.endMs)) } : null;
  return { day: upcoming[0] ?? null, next: upcoming[1] ?? null, todayEnd };
}

export function create(ctx) {
  const env = ctx.env || {};
  const base = env.PRONOTE_URL?.trim().replace(/\/+$/, '') || null;
  const key = env.PRONOTE_API_KEY?.trim() || null;
  const timeZone = env.PRONOTE_TIMEZONE?.trim() || 'Europe/Paris';
  const httpFetch = ctx.fetch || globalThis.fetch;
  const pollMs = ctx.intervals?.pronote ?? POLL_MS;

  const parts = { grades: null, homework: null, day: null };
  const ages = { grades: null, homework: null, day: null };
  let timer = null;
  let stopped = false;

  async function call(tool, body) {
    const headers = { accept: 'application/json', 'content-type': 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    const response = await httpFetch(`${base}/${tool}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`${tool}: HTTP ${response.status}`);
    const data = await response.json();
    if (data?.error || data?.detail) throw new Error(`${tool}: ${text(data.error || data.detail)}`);
    return data;
  }

  async function refresh() {
    const failures = {};
    const now = Date.now();
    const isoDay = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const today = isoDay.format(now);
    const shift = days => new Date(Date.parse(today) + days * DAY_MS).toISOString().slice(0, 10);
    const until = shift(LOOKAHEAD_DAYS);

    for (const [name, tool, body, parse] of [
      ['grades', 'get_grades', {}, (data) => parseGrades(data, timeZone)],
      ['homework', 'get_homework', { date_from: shift(-7), date_to: until }, (data) => parseHomework(data, today)],
      ['day', 'get_timetable', { date: today, date_to: until }, (data) => parseTimetable(data, now, timeZone)],
    ]) {
      if (stopped) return;
      try {
        parts[name] = parse(await call(tool, body));
        ages[name] = now;
      } catch (error) {
        failures[name] = error.message;
      }
    }
    if (stopped) return;

    const failure = Object.entries(failures).map(([name, message]) => `${name}: ${message}`).join(', ');
    ctx.publish('pronote', {
      ...parts.grades, ...parts.homework, ...parts.day,
      timeZone, ages: { ...ages }, stale: Object.keys(failures),
    });
    ctx.report(!failure, failure ? `pronote ${failure}` : undefined);

    if (!stopped) timer = setTimeout(refresh, failure ? Math.min(RETRY_MS, pollMs) : pollMs);
  }

  return {
    name: 'pronote',
    configured: Boolean(base),
    start() { if (base) timer = setTimeout(refresh, 0); },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
