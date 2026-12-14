import assert from 'node:assert/strict';
import { test } from 'node:test';
import { create, parseGrades, parseHomework, parseNumber, parseTimetable, tidySubject, wallTime } from '../src/adapters/pronote.js';
import { makeCtx, waitFor } from './adapters-helpers.js';

test('PRONOTE numbers accept French decimals and reject the words used instead of a grade', () => {
  assert.equal(parseNumber('2,5'), 2.5);
  assert.equal(parseNumber('13.44'), 13.44);
  assert.equal(parseNumber(12), 12);
  assert.equal(parseNumber('NonNote'), null);
  assert.equal(parseNumber('Absent'), null);
  assert.equal(parseNumber(null), null);
});

test('PRONOTE subjects lose a repeated sub-part and keep a real one', () => {
  assert.equal(tidySubject('ENSEIGN.SCIENTIFIQUE > ENSEIGN.SCIENTIFIQUE'), 'ENSEIGN.SCIENTIFIQUE');
  assert.equal(tidySubject('MATHEMATIQUES > ALGORITHMIQUE'), 'MATHEMATIQUES > ALGORITHMIQUE');
  assert.equal(tidySubject(null), '');
});

test('PRONOTE grades keep the newest numeric ones', () => {
  const grade = (subject, value, date, extra = {}) => ({ subject, grade: value, out_of: '20', average: '12,5', coefficient: '1.0', comment: '', date, ...extra });
  const parsed = parseGrades({
    period: 'Semestre 1',
    overall_average: '16',
    class_overall_average: '15',
    grades: [
      grade('Allemand', '2,5', '2026-11-28'),
      grade('Excluded', '0', '2026-11-29', { coefficient: '0,0' }),
      grade('Histoire', 'NonNote', '2026-11-26'),
      grade('NSI', '29,75', '2026-11-19', { out_of: '30', comment: 'DS' }),
      grade('Absent', 'Absent', '2026-11-19'),
    ],
  });
  assert.equal(parsed.period, 'Semestre 1');
  assert.equal(parsed.overallAverage, 16);
  assert.equal(parsed.classAverage, 15);
  assert.deepEqual(parsed.grades.map(({ subject, value, max, average }) => [subject, value, max, average]), [
    ['Allemand', 2.5, 20, 12.5],
    ['NSI', 29.75, 30, 12.5],
  ]);
  assert.equal(parsed.grades[1].comment, 'DS');
  assert.throws(() => parseGrades({ detail: 'not found' }), /unexpected grades/);
});

test('PRONOTE homework drops what is done and sorts by due date', () => {
  const item = (subject, due_date, done) => ({ subject, description: 'Exercice 5', due_date, done, attachments: [] });
  const parsed = parseHomework({ homework: [item('Maths', '2026-12-09', false), item('NSI', '2026-12-07', false), item('Anglais', '2026-12-07', true), item('Histoire', null, false)] }, '2026-12-06');
  assert.deepEqual(parsed.homework.map(({ subject, dueDate }) => [subject, dueDate]), [
    ['Histoire', '2026-12-06'],
    ['NSI', '2026-12-07'],
    ['Maths', '2026-12-09'],
  ]);
  assert.equal(parsed.homework[2].attachments, 0);
});

test('PRONOTE timetable shows today until its last lesson ends, then the next day with lessons', () => {
  const lesson = (start, end, extra = {}) => ({ subject: 'NSI', start, end, room: '7404 - Informatique', teacher: 'MIGNOT Y.', canceled: false, ...extra });
  const body = { lessons: [
    lesson('2026-12-07T10:00:00', '2026-12-07T12:00:00'),
    lesson('2026-12-08T14:00:00', '2026-12-08T15:00:00', { subject: 'Anglais' }),
    lesson('2026-12-08T08:00:00', '2026-12-08T09:00:00', { subject: 'Maths' }),
    lesson('2026-12-04T08:00:00', '2026-12-04T10:00:00', { canceled: true }),
  ] };

  /* School times carry no zone and must not depend on the server's clock zone. */
  assert.equal(wallTime('2026-12-07T08:00:00', 'Europe/Paris'), Date.UTC(2026, 11, 7, 7));
  assert.equal(wallTime('2026-07-07T08:00:00', 'Europe/Paris'), Date.UTC(2026, 6, 7, 6));
  assert.equal(wallTime('2026-12-07T08:00:00', 'Indian/Reunion'), Date.UTC(2026, 11, 7, 4));

  const evening = parseTimetable(body, Date.parse('2026-12-04T18:00:00+01:00'), 'Europe/Paris');
  assert.deepEqual(evening.day, {
    date: '2026-12-07',
    lessons: [{ subject: 'NSI', start: '10:00', end: '12:00', startMs: Date.UTC(2026, 11, 7, 9), endMs: Date.UTC(2026, 11, 7, 11), room: '7404 - Informatique', teacher: 'MIGNOT Y.', group: '', canceled: false, exempted: false, status: '' }],
  });
  /* The page shows next when the last lesson of day ends, so its lessons are in order too. */
  assert.deepEqual(evening.next.lessons.map(({ subject, start }) => [subject, start]), [['Maths', '08:00'], ['Anglais', '14:00']]);
  assert.equal(evening.next.date, '2026-12-08');
  /* The page needs the end of today even after a poll that no longer sends today. */
  assert.deepEqual(evening.todayEnd, { date: '2026-12-04', endMs: Date.UTC(2026, 11, 4, 9) });

  const morning = parseTimetable(body, Date.parse('2026-12-04T09:00:00+01:00'), 'Europe/Paris');
  assert.equal(morning.day.date, '2026-12-04');
  assert.equal(morning.day.lessons[0].start, '08:00');
  assert.equal(morning.day.lessons[0].canceled, true);
  assert.equal(morning.next.date, '2026-12-07');
  assert.deepEqual(morning.todayEnd, evening.todayEnd);
  /* A day without lessons has no end, so work due on it is not overdue. */
  const free = parseTimetable(body, Date.parse('2026-12-05T12:00:00+01:00'), 'Europe/Paris');
  assert.equal(free.todayEnd, null);
  assert.equal(free.day.date, '2026-12-07');
  /* The day changes at the end time itself. */
  const ended = parseTimetable(body, Date.parse('2026-12-04T10:00:00+01:00'), 'Europe/Paris');
  assert.equal(ended.day.date, '2026-12-07');
  assert.equal(ended.todayEnd.endMs, Date.parse('2026-12-04T10:00:00+01:00'));
  assert.equal(parseTimetable({ lessons: [lesson('2026-12-07T10:00:00', '2026-12-07T12:00:00')] }, Date.parse('2026-12-07T12:00:00+01:00'), 'Europe/Paris').next, null);
  assert.throws(() => parseTimetable({ error: 'Session closed' }, morning, 'Europe/Paris'), /unexpected timetable/);
});

test('PRONOTE adapter is off without a URL and publishes the three parts once', async (t) => {
  assert.equal(create(makeCtx({})).configured, false);

  const calls = [];
  const ctx = makeCtx({ PRONOTE_URL: 'http://mcpo.example/pronote/' });
  ctx.fetch = async (url, options) => {
    calls.push([url, JSON.parse(options.body)]);
    assert.equal(options.headers.authorization, 'Bearer k');
    const name = url.split('/').at(-1);
    return Response.json({
      get_grades: { period: 'Semestre 1', overall_average: '16', class_overall_average: '15', grades: [{ subject: 'Allemand', grade: '2,5', out_of: '20', average: '13,44', date: '2026-11-28' }] },
      get_homework: { homework: [{ subject: 'NSI', description: 'DS', due_date: '2026-12-07', done: false, attachments: [] }] },
      get_timetable: { lessons: [{ subject: 'NSI', start: '2099-01-06T10:00:00', end: '2099-01-06T12:00:00', room: '7404' }] },
    }[name]);
  };
  ctx.env.PRONOTE_API_KEY = 'k';
  const adapter = create(ctx);
  t.after(() => adapter.stop());
  adapter.start();
  assert.ok(await waitFor(() => ctx.published.length === 1));
  const { topic, value } = ctx.published[0];
  assert.equal(topic, 'pronote');
  assert.equal(value.period, 'Semestre 1');
  assert.equal(value.grades[0].value, 2.5);
  assert.deepEqual(value.homework.map(({ subject }) => subject), ['NSI']);
  assert.deepEqual(value.day.lessons.map(({ start }) => start), ['10:00']);
  assert.equal(value.next, null);
  assert.deepEqual(calls.slice(0, 3).map(([url]) => url), ['http://mcpo.example/pronote/get_grades', 'http://mcpo.example/pronote/get_homework', 'http://mcpo.example/pronote/get_timetable']);
  assert.equal(ctx.reports[0].ok, true);
  assert.equal(value.ages.homework, value.ages.day);
});

test('PRONOTE adapter keeps the last good data through a failed poll', async (t) => {
  let requests = 0;
  const ctx = makeCtx({ PRONOTE_URL: 'http://mcpo.example/pronote' }, { intervals: { pronote: 10 } });
  ctx.fetch = async (url) => {
    requests += 1;
    if (url.endsWith('get_grades')) return Response.json({ period: 'S1', grades: [{ subject: 'NSI', grade: '10', out_of: '10', date: '2026-11-28' }] });
    if (url.endsWith('get_timetable')) return Response.json({ lessons: [] });
    return requests === 2 ? Response.json({ homework: [] }) : new Response('bad gateway', { status: 502 });
  };
  const adapter = create(ctx);
  t.after(() => adapter.stop());
  adapter.start();
  assert.ok(await waitFor(() => ctx.reports.length >= 2));
  assert.deepEqual(ctx.reports.slice(0, 2).map(({ ok }) => ok), [true, false]);
  assert.match(ctx.reports.find(({ ok }) => !ok).msg, /^pronote homework: get_homework: HTTP 502$/);
  assert.deepEqual(ctx.published[1].value.stale, ['homework']);
  assert.deepEqual(ctx.published[1].value.homework, []);
  assert.equal(ctx.published[1].value.ages.homework, ctx.published[0].value.ages.homework);
  assert.ok(requests >= 6, 'the timetable still refreshes after a homework failure');
});

test('PRONOTE keeps an overlapping class until the latest end and accepts explicit offsets', () => {
  const lessons = [
    { start: '2026-12-07T08:00', end: '2026-12-07T12:00' },
    { start: '2026-12-07T09:00:00+01:00', end: '2026-12-07T10:00:00+01:00' },
    { start: '2026-12-07T14:00', end: null },
  ];
  const { day } = parseTimetable({ lessons }, Date.parse('2026-12-07T10:00:00Z'));
  assert.deepEqual(day.lessons.map(l => l.start), ['08:00', '09:00']);
  assert.equal(wallTime('2026-12-07T08:01:30', 'Europe/Paris'), Date.parse('2026-12-07T07:01:30Z'));
});

test('PRONOTE keeps upcoming work on the slides when the overdue list is long', () => {
  const homework = Array.from({ length: 14 }, () => ({ subject: 'History', due_date: '2026-12-01' }));
  homework.push({ subject: 'Maths', due_date: '2026-12-05' });
  const result = parseHomework({ homework }, '2026-12-04');
  assert.equal(result.homework.length, 12);
  assert.equal(result.homework.at(-1).subject, 'Maths');
});
