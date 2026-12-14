// Agenda do dia na tela Hoje: lê endereços iCal guardados no cofre do sistema e devolve só hora,
// título e rótulo dos eventos de hoje e de amanhã. Nada é gravado no vault; o endereço nunca sai
// deste módulo, nem em erro nem em log.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ICAL from './ical.bundle.mjs';
import { createSecretProvider } from './secret-provider.mjs';
import { localDate } from './note-tasks.mjs';
import { GOOGLE_CALENDAR_REF, loadGoogleAgenda } from './google-calendar.mjs';

export const CALENDARS_FILE = '.cerebro/runtime/calendars.json';
export const CALENDAR_CACHE_MS = 600_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_CALENDARS = 10;
const MAX_OCCURRENCES_SCANNED = 50_000;
const MAX_REDIRECTS = 5;
const LABEL_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u;

// O cofre é lido dentro da requisição do Console: com tempo-limite, um Keychain bloqueado vira erro da
// agenda em vez de travar o servidor.
export const SECRET_READ_TIMEOUT_MS = 5000;
export function calendarSecretProvider(root, { spawn = spawnSync, ...options } = {}) {
  return createSecretProvider({ root, ...options, spawn: (command, args, spawnOptions) => spawn(command, args, { ...spawnOptions, timeout: SECRET_READ_TIMEOUT_MS }) });
}

export function calendarRef(label) {
  const slug = label.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!slug) throw new Error('calendar-label-invalid');
  return `ical:${slug}`;
}

export function assertCalendarLabel(label) {
  if (typeof label !== 'string' || !LABEL_RE.test(label.trim())) throw new Error('calendar-label-invalid');
  return label.trim();
}

export function readCalendars(root) {
  const path = join(root, CALENDARS_FILE);
  if (!existsSync(path)) return [];
  let data;
  try { data = JSON.parse(readFileSync(path, 'utf8')); } catch { throw new Error('calendar-config-invalid'); }
  if (!Array.isArray(data?.calendars)) throw new Error('calendar-config-invalid');
  return data.calendars
    .filter((entry) => typeof entry?.label === 'string' && LABEL_RE.test(entry.label) && (entry.kind === 'google'
      ? entry.credential_ref === GOOGLE_CALENDAR_REF
      : entry.kind === undefined && entry.credential_ref === calendarRef(entry.label)))
    .slice(0, MAX_CALENDARS)
    .map(({ label, kind, credential_ref }) => (kind === 'google' ? { label, kind, credential_ref } : { label, credential_ref }));
}

export function writeCalendars(root, calendars) {
  const path = join(root, CALENDARS_FILE);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ schema_version: 1, calendars }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

// Aceita https e webcal (o mesmo endereço servido por https). Recusa todo o resto.
export function calendarUrl(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { throw new Error('calendar-url-invalid'); }
  if (url.protocol === 'webcal:') url = new URL(`https:${url.href.slice('webcal:'.length)}`);
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) throw new Error('calendar-url-invalid');
  return url.href;
}

async function fetchCalendarText(href, fetchImpl) {
  // Redirecionamento seguido à mão: cada salto passa pela mesma regra de só https.
  let response;
  let current = href;
  for (let hop = 0; ; hop++) {
    try {
      response = await fetchImpl(current, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'manual', headers: { accept: 'text/calendar' } });
    } catch {
      throw new Error('calendar-unreachable');
    }
    if (response.status < 300 || response.status >= 400) break;
    const location = response.headers?.get?.('location');
    if (!location || hop >= MAX_REDIRECTS) throw new Error('calendar-unreachable');
    try { current = calendarUrl(new URL(location, current).href); } catch { throw new Error('calendar-url-invalid'); }
  }
  if (!response.ok) throw new Error('calendar-unreachable');
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (declared > MAX_BYTES) throw new Error('calendar-too-large');
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('calendar-too-large');
    return text;
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('calendar-too-large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

const pad = (value) => String(value).padStart(2, '0');
const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const title = (item) => String(item.getFirstPropertyValue('summary') || '').replace(/\s+/g, ' ').trim().slice(0, 200) || '(sem título)';
const cancelled = (item) => String(item.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED';

function localMidnight(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

// Diferença, em ms, entre o relógio do fuso e UTC no instante dado.
function zoneOffset(instant, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - instant;
}

function knownZone(zone) {
  if (!zone) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}

// Instante de um ICAL.Time. Data sem hora é meia-noite local. Hora com TZID que o próprio arquivo não
// define (o ical.js cai no horário local) usa o fuso IANA pelo Intl, como o calendário de origem faria.
function instant(time, tzid) {
  if (time.isDate) return new Date(time.year, time.month - 1, time.day);
  if (time.zone === ICAL.Timezone.localTimezone && knownZone(tzid)) {
    const wall = Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
    let at = wall - zoneOffset(wall, tzid);
    at = wall - zoneOffset(at, tzid);
    return new Date(at);
  }
  return time.toJSDate();
}

const startZone = (item) => item.getFirstProperty('dtstart')?.getParameter('tzid') || null;

// Os fusos definidos no arquivo valem só durante a leitura dele: o registro do ical.js é global, e uma
// agenda não pode mudar como outra é lida.
function withFeedZones(component, read) {
  const previous = new Map();
  for (const vtimezone of component.getAllSubcomponents('vtimezone')) {
    const tzid = vtimezone.getFirstPropertyValue('tzid');
    if (!tzid || previous.has(tzid)) continue;
    previous.set(tzid, ICAL.TimezoneService.has(tzid) ? ICAL.TimezoneService.get(tzid) : null);
    try { ICAL.TimezoneService.register(vtimezone); } catch { previous.delete(tzid); }
  }
  try {
    return read();
  } finally {
    for (const [tzid, zone] of previous) {
      if (zone) ICAL.TimezoneService.register(zone, tzid);
      else ICAL.TimezoneService.remove(tzid);
    }
  }
}

// Expande as ocorrências que cruzam a janela [início, fim). Exceções (RECURRENCE-ID) e EXDATE
// seguem o que o ical.js resolve; evento cancelado sai. O orçamento de ocorrências vale para o
// arquivo inteiro: estourou, a agenda é recusada em vez de sair pela metade.
export function expandCalendar(text, { from, to, label, budget = MAX_OCCURRENCES_SCANNED }) {
  let component;
  try { component = new ICAL.Component(ICAL.parse(text)); } catch { throw new Error('calendar-invalid'); }
  if (component.name !== 'vcalendar') throw new Error('calendar-invalid');
  return withFeedZones(component, () => {
    const masters = new Map();
    const exceptions = [];
    for (const vevent of component.getAllSubcomponents('vevent')) {
      const event = new ICAL.Event(vevent);
      if (!event.startDate) continue;
      if (event.isRecurrenceException()) exceptions.push(event);
      else masters.set(event.uid || `sem-uid-${masters.size}`, event);
    }
    for (const exception of exceptions) {
      const master = masters.get(exception.uid);
      if (master?.isRecurring()) master.relateException(exception);
      else masters.set(`${exception.uid}-${exception.recurrenceId}`, exception);
    }

    const out = [];
    const push = (item, start, end, tzid) => {
      if (cancelled(item)) return;
      const allDay = start.isDate;
      const startJs = instant(start, tzid);
      const endJs = end ? instant(end, tzid) : startJs;
      const effectiveEnd = endJs > startJs ? endJs
        : allDay ? new Date(startJs.getFullYear(), startJs.getMonth(), startJs.getDate() + 1) : new Date(startJs.getTime() + 1);
      if (effectiveEnd <= from || startJs >= to) return;
      out.push({ start: startJs, end: effectiveEnd, all_day: allDay, title: title(item), calendar: label, uid: item.getFirstPropertyValue('uid') || null });
    };
    let scanned = 0;
    for (const event of masters.values()) {
      const tzid = startZone(event.component);
      if (!event.isRecurring()) {
        push(event.component, event.startDate, event.endDate, tzid);
        continue;
      }
      const span = Math.max(0, event.duration?.toSeconds?.() || 0) * 1000 + 86_400_000;
      const iterator = event.iterator();
      for (let next = iterator.next(); next; next = iterator.next()) {
        if (++scanned > budget) throw new Error('calendar-too-large');
        // Para pelo horário original da série: uma ocorrência remarcada para longe não encerra a busca.
        const original = instant(next, tzid);
        if (original >= to) break;
        const moved = event.exceptions[next.toString()] || event.rangeExceptions.length;
        if (!moved && original.getTime() + span < from.getTime()) continue;
        const details = event.getOccurrenceDetails(next);
        push(details.item.component, details.startDate, details.endDate, startZone(details.item.component) || tzid);
      }
      // Ocorrências que vinham de depois da janela e foram remarcadas para dentro dela.
      for (const exception of Object.values(event.exceptions)) {
        if (instant(exception.recurrenceId, tzid) < to) continue;
        push(exception.component, exception.startDate, exception.endDate, startZone(exception.component) || tzid);
      }
    }
    return out;
  });
}

// Distribui os eventos pelos dias da janela: evento de vários dias aparece em cada dia que cruza.
export function calendarDays(events, now) {
  const today = localMidnight(now);
  const days = [0, 1].map((offset) => {
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset + 1);
    const items = events
      .filter((event) => event.start < end && event.end > start)
      .map((event) => ({
        all_day: event.all_day,
        start: event.all_day || event.start < start ? null : clock(event.start),
        end: event.all_day || event.end > end ? null : clock(event.end),
        title: event.title,
        calendar: event.calendar,
      }))
      .sort((a, b) => (a.all_day === b.all_day ? 0 : a.all_day ? -1 : 1)
        || String(a.start ?? '').localeCompare(String(b.start ?? ''))
        || a.title.localeCompare(b.title, 'pt-BR'));
    return { date: localDate(start), label: offset === 0 ? 'hoje' : 'amanhã', events: items };
  });
  return days;
}

async function loadGoogleEntry({ credential_ref }, { secrets, googleClient, from, to, fetchImpl }) {
  if (!googleClient) throw new Error('calendar-google-unconfigured');
  let refreshToken;
  try { refreshToken = secrets.getSecret(credential_ref); } catch { throw new Error('calendar-secret-missing'); }
  if (!refreshToken) throw new Error('calendar-secret-missing');
  return loadGoogleAgenda({ client: googleClient, refreshToken, from, to, fetchImpl });
}

// Eventos de todas as agendas configuradas num intervalo. `googleClient` é o client OAuth do app
// (ou null): sem ele, a entrada Google vira erro dela.
export async function loadCalendarEvents(root, { from, to, secrets, fetchImpl = globalThis.fetch, googleClient = null }) {
  const calendars = readCalendars(root);
  if (!calendars.length) return { configured: false, events: [], errors: [] };
  const results = await Promise.all(calendars.map(async (entry) => {
    const { label, credential_ref } = entry;
    try {
      if (entry.kind === 'google') return await loadGoogleEntry(entry, { secrets, googleClient, from, to, fetchImpl });
      let href;
      try { href = calendarUrl(secrets.getSecret(credential_ref)); }
      catch (error) { throw new Error(error.message === 'calendar-url-invalid' ? 'calendar-url-invalid' : 'calendar-secret-missing'); }
      const text = await fetchCalendarText(href, fetchImpl);
      return { events: expandCalendar(text, { from, to, label }) };
    } catch (error) {
      const code = /^calendar-[a-z-]+$/.test(error?.message || '') ? error.message : 'calendar-invalid';
      return { error: { calendar: label, reason_code: code } };
    }
  }));
  return {
    configured: true,
    events: results.flatMap((result) => result.events || []),
    errors: results.flatMap((result) => (result.error ? [result.error] : result.errors || [])),
  };
}

// Hoje e amanhã, para a tela Hoje.
export async function loadCalendarAgenda(root, { now = new Date(), ...options } = {}) {
  const from = localMidnight(now);
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 2);
  const loaded = await loadCalendarEvents(root, { ...options, from, to });
  return {
    configured: loaded.configured,
    generated_at: now.toISOString(),
    days: calendarDays(loaded.events, now),
    errors: loaded.errors,
  };
}

// Um carregamento por vez e resultado válido por 10 minutos, por dia e por configuração.
export function createCalendarCache({ root, secrets, fetchImpl, googleClient = () => null, clock: now = () => new Date() }) {
  let cached = null;
  let inflight = null;
  const key = () => {
    const path = join(root, CALENDARS_FILE);
    const config = existsSync(path) ? readFileSync(path, 'utf8') : '';
    return `${localDate(now())}\n${config}`;
  };
  return {
    // Conectar ou desconectar pode gravar o mesmo calendars.json; a próxima leitura não usa o cache.
    invalidate() { cached = null; },
    async get({ refresh = false } = {}) {
      const current = key();
      if (!refresh && cached && cached.key === current && now().getTime() - cached.at < CALENDAR_CACHE_MS) return cached.value;
      if (!inflight) {
        inflight = (async () => {
          try {
            const value = await loadCalendarAgenda(root, { now: now(), secrets: secrets(), fetchImpl, googleClient: googleClient() });
            cached = { key: current, at: now().getTime(), value };
            return value;
          } finally {
            inflight = null;
          }
        })();
      }
      return inflight;
    },
  };
}
