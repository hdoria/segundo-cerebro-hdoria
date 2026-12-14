// Agenda context for the prepare phase of a gated routine. The engine reads the
// owner's events through the Console's calendar connection, only when the
// routine holds a granted read on the calendar source, and hands the executor a
// compact read-only block: what happened in the reviewed window, what is booked
// in the period ahead and where that period has free time.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calendarSecretProvider, loadCalendarEvents } from './calendar-feed.mjs';
import { googleClient } from './google-calendar.mjs';

export const CALENDAR_SOURCE_REF = 'google-calendar';
const ENGINE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const EVENT_UID = /^[A-Za-z0-9][A-Za-z0-9_.@:+=-]{0,255}$/;
const MAX_EVENTS = 300;
const WORKDAY = { start: 8 * 60, end: 19 * 60 };
const MIN_FREE_MINUTES = 30;
const WEEKDAY = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

// Same decisions the routine runtime lets through: an agent-direct grant is
// receipt-audited and answers file-only.
export function calendarAccessGranted(accessResults) {
  return accessResults.some(result => result.source_ref === CALENDAR_SOURCE_REF && ['allowed', 'file-only'].includes(result.decision));
}

export async function loadReviewCalendarEvents(root, { from, to, fetchImpl } = {}) {
  return loadCalendarEvents(root, {
    from, to, fetchImpl,
    secrets: calendarSecretProvider(root),
    googleClient: googleClient({ roots: [ENGINE_ROOT] }),
  });
}

const pad = value => String(value).padStart(2, '0');
const clock = minutes => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const dayLabel = date => `${WEEKDAY[date.getDay()]} ${pad(date.getDate())}/${pad(date.getMonth() + 1)}`;
const minutesInto = (date, day) => Math.round((date.getTime() - day.getTime()) / 60_000);
const oneLine = value => String(value).replace(/\s+/g, ' ').trim().slice(0, 80);

function days(from, to) {
  const out = [];
  for (let day = new Date(from.getFullYear(), from.getMonth(), from.getDate()); day < to;
    day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) out.push(day);
  return out;
}

function eventLine(event, day, next) {
  const uid = EVENT_UID.test(event.uid || '') ? ` [${event.uid}]` : '';
  if (event.all_day) return `- dia todo: ${oneLine(event.title)}${uid}`;
  const start = event.start < day ? '00:00' : clock(minutesInto(event.start, day));
  const end = event.end > next ? '24:00' : clock(minutesInto(event.end, day));
  return `- ${start}-${end} ${oneLine(event.title)}${uid}`;
}

// Gaps of at least half an hour inside the workday.
function freeSlots(events, day) {
  const busy = events.filter(event => !event.all_day)
    .map(event => [Math.max(WORKDAY.start, minutesInto(event.start, day)), Math.min(WORKDAY.end, minutesInto(event.end, day))])
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  const free = [];
  let cursor = WORKDAY.start;
  for (const [start, end] of busy) {
    if (start - cursor >= MIN_FREE_MINUTES) free.push([cursor, start]);
    cursor = Math.max(cursor, end);
  }
  if (WORKDAY.end - cursor >= MIN_FREE_MINUTES) free.push([cursor, WORKDAY.end]);
  return free.map(([start, end]) => `${clock(start)}-${clock(end)}`);
}

function section(events, from, to, { withFree }) {
  return days(from, to).map(day => {
    const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
    const today = events.filter(event => event.start < next && event.end > day)
      .sort((a, b) => (b.all_day - a.all_day) || (a.start - b.start));
    const weekday = day.getDay() !== 0 && day.getDay() !== 6;
    const free = withFree && weekday ? freeSlots(today, day) : null;
    const lines = [
      ...today.map(event => eventLine(event, day, next)),
      ...(free ? [`- livre: ${free.length ? free.join(', ') : 'nada entre 08:00 e 19:00'}`] : []),
    ];
    return `${dayLabel(day)}\n${lines.length ? lines.join('\n') : '- sem eventos'}`;
  }).join('\n\n');
}

// `window` is the reviewed period; `until` closes the period the review plans.
export function reviewCalendarBlock(events, { window, until }) {
  const start = new Date(window.start);
  const end = new Date(window.end);
  const stop = new Date(until);
  const ahead = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
  const kept = [...events].sort((a, b) => a.start - b.start).slice(0, MAX_EVENTS);
  const truncated = events.length > kept.length
    ? `\nA lista foi cortada nos primeiros ${MAX_EVENTS} eventos.\n` : '';
  return `

# Agenda do dono (somente leitura)

O motor leu a agenda conectada ao Console. Use-a para perguntas sobre tempo: quando encaixar o que
ficou pendente, o que conflita com uma prioridade, onde há espaço livre. Ao perguntar quando fazer
algo, ofereça como opções horários livres reais do período seguinte. Evidência de evento é
{ "kind": "event", "ref": "<uid>" }, com o uid que aparece entre colchetes.
${truncated}
## Janela revisada

${section(kept, start, end, { withFree: false })}

## Período seguinte

${section(kept, ahead, stop, { withFree: true })}
`;
}
