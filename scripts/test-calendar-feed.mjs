#!/usr/bin/env node
// Agenda da tela Hoje com ICS sintético: recorrência, exceção, EXDATE, dia inteiro, outro fuso,
// cancelado, falha de rede e endereço que nunca vaza.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  calendarRef, calendarUrl, createCalendarCache, expandCalendar, calendarDays, loadCalendarAgenda,
  readCalendars, writeCalendars, CALENDARS_FILE, calendarSecretProvider, SECRET_READ_TIMEOUT_MS,
} from './lib/calendar-feed.mjs';
import { createSecretProvider } from './lib/secret-provider.mjs';
import { createConsoleServer } from './console-server.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

process.env.TZ = 'America/Sao_Paulo';

const SAO_PAULO = `BEGIN:VTIMEZONE
TZID:America/Sao_Paulo
BEGIN:STANDARD
DTSTART:19700101T000000
TZOFFSETFROM:-0300
TZOFFSETTO:-0300
TZNAME:-03
END:STANDARD
END:VTIMEZONE`;
const NEW_YORK = `BEGIN:VTIMEZONE
TZID:America/New_York
BEGIN:DAYLIGHT
TZOFFSETFROM:-0500
TZOFFSETTO:-0400
TZNAME:EDT
DTSTART:19700308T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:-0400
TZOFFSETTO:-0500
TZNAME:EST
DTSTART:19701101T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
END:STANDARD
END:VTIMEZONE`;
const event = (lines) => `BEGIN:VEVENT\r\n${lines.join('\r\n')}\r\nEND:VEVENT`;
const ics = (...events) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Teste sintético//PT', SAO_PAULO, NEW_YORK, ...events, 'END:VCALENDAR',
].join('\r\n').replace(/\r?\n/g, '\r\n');

const FEED = ics(
  // Semanal às quartas, desde setembro: cai hoje (quarta, 2035-10-03) às 09:00.
  event(['UID:semanal', 'SUMMARY:Reunião semanal fictícia', 'DTSTART;TZID=America/Sao_Paulo:20350905T090000', 'DTEND;TZID=America/Sao_Paulo:20350905T093000', 'RRULE:FREQ=WEEKLY;BYDAY=WE']),
  // Diária às 08:00, com amanhã removido por EXDATE e a de hoje remarcada para 10:30.
  event(['UID:diaria', 'SUMMARY:Rotina diária fictícia', 'DTSTART;TZID=America/Sao_Paulo:20350901T080000', 'DTEND;TZID=America/Sao_Paulo:20350901T081500', 'RRULE:FREQ=DAILY', 'EXDATE;TZID=America/Sao_Paulo:20351004T080000']),
  event(['UID:diaria', 'RECURRENCE-ID;TZID=America/Sao_Paulo:20351003T080000', 'SUMMARY:Rotina remarcada', 'DTSTART;TZID=America/Sao_Paulo:20351003T103000', 'DTEND;TZID=America/Sao_Paulo:20351003T104500']),
  // Dia inteiro amanhã.
  event(['UID:dia-inteiro', 'SUMMARY:Feriado fictício', 'DTSTART;VALUE=DATE:20351004', 'DTEND;VALUE=DATE:20351005']),
  // Outro fuso: 10:00 em Nova York (EDT, UTC-4) é 11:00 em São Paulo.
  event(['UID:ny', 'SUMMARY:Call em Nova York', 'DTSTART;TZID=America/New_York:20351003T100000', 'DTEND;TZID=America/New_York:20351003T110000']),
  // UTC: 23:30Z é 20:30 em São Paulo.
  event(['UID:utc', 'SUMMARY:Evento em UTC', 'DTSTART:20351003T233000Z', 'DTEND:20351004T000000Z']),
  // Cancelado e passado ficam de fora.
  event(['UID:cancelado', 'SUMMARY:Cancelado', 'STATUS:CANCELLED', 'DTSTART;TZID=America/Sao_Paulo:20351003T150000', 'DTEND;TZID=America/Sao_Paulo:20351003T160000']),
  event(['UID:ontem', 'SUMMARY:Ontem', 'DTSTART;TZID=America/Sao_Paulo:20351002T150000', 'DTEND;TZID=America/Sao_Paulo:20351002T160000']),
  // Descrição, local e convidados nunca saem.
  event(['UID:privado', 'SUMMARY:Com detalhes', 'DESCRIPTION:senha 1234 e link privado', 'LOCATION:Sala secreta', 'ATTENDEE:mailto:pessoa@example.com', 'DTSTART;TZID=America/Sao_Paulo:20351004T140000', 'DTEND;TZID=America/Sao_Paulo:20351004T150000']),
);

const now = new Date('2035-10-03T12:00:00-03:00');
const from = new Date('2035-10-03T00:00:00-03:00');
const to = new Date('2035-10-05T00:00:00-03:00');

const days = calendarDays(expandCalendar(FEED, { from, to, label: 'Fictícia' }), now);
assert.deepEqual(days.map((day) => [day.date, day.label]), [['2035-10-03', 'hoje'], ['2035-10-04', 'amanhã']]);
assert.deepEqual(days[0].events.map((e) => [e.start, e.end, e.title]), [
  ['09:00', '09:30', 'Reunião semanal fictícia'],
  ['10:30', '10:45', 'Rotina remarcada'],
  ['11:00', '12:00', 'Call em Nova York'],
  ['20:30', '21:00', 'Evento em UTC'],
], 'hoje: semanal, exceção remarcada, outro fuso e UTC, sem cancelado nem passado');
assert.deepEqual(days[1].events.map((e) => [e.all_day, e.start, e.title]), [
  [true, null, 'Feriado fictício'],
  [false, '14:00', 'Com detalhes'],
], 'amanhã: dia inteiro primeiro, EXDATE remove a diária');
assert.ok(days.flatMap((day) => day.events).every((e) => e.calendar === 'Fictícia'));
const serialized = JSON.stringify(days);
for (const leaked of ['senha', 'Sala secreta', 'pessoa@example.com']) assert.ok(!serialized.includes(leaked), `não vaza ${leaked}`);

assert.throws(() => expandCalendar('não é ics', { from, to, label: 'x' }), /calendar-invalid/);

// Ocorrência de hoje remarcada para a semana que vem não apaga a de amanhã; ocorrência da semana que
// vem remarcada para hoje aparece.
const moved = (lines) => ics(event(['UID:mov', 'SUMMARY:Diária', 'DTSTART;TZID=America/Sao_Paulo:20350901T090000', 'DTEND;TZID=America/Sao_Paulo:20350901T091500', 'RRULE:FREQ=DAILY']), ...lines);
const pushedAway = calendarDays(expandCalendar(moved([event(['UID:mov', 'RECURRENCE-ID;TZID=America/Sao_Paulo:20351003T090000', 'SUMMARY:Diária adiada', 'DTSTART;TZID=America/Sao_Paulo:20351010T090000', 'DTEND;TZID=America/Sao_Paulo:20351010T091500'])]), { from, to, label: 'x' }), now);
assert.deepEqual(pushedAway.map((day) => day.events.map((e) => `${e.start} ${e.title}`)), [[], ['09:00 Diária']], 'adiar a de hoje não encerra a série');
const pulledIn = calendarDays(expandCalendar(moved([event(['UID:mov', 'RECURRENCE-ID;TZID=America/Sao_Paulo:20351010T090000', 'SUMMARY:Diária antecipada', 'DTSTART;TZID=America/Sao_Paulo:20351003T160000', 'DTEND;TZID=America/Sao_Paulo:20351003T161500'])]), { from, to, label: 'x' }), now);
assert.deepEqual(pulledIn[0].events.map((e) => `${e.start} ${e.title}`), ['09:00 Diária', '16:00 Diária antecipada'], 'ocorrência futura trazida para hoje aparece');

// TZID sem VTIMEZONE no arquivo: o fuso IANA vale pelo Intl. E um arquivo que define um fuso com o
// mesmo nome, errado, não contamina a leitura do outro.
const bare = (...lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Teste//PT', ...lines, 'END:VCALENDAR'].join('\r\n');
const noZone = bare(event(['UID:sem-fuso', 'SUMMARY:Sem VTIMEZONE', 'DTSTART;TZID=America/New_York:20351003T100000', 'DTEND;TZID=America/New_York:20351003T110000']));
const bogus = bare('BEGIN:VTIMEZONE', 'TZID:America/New_York', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0000', 'END:STANDARD', 'END:VTIMEZONE',
  event(['UID:outro', 'SUMMARY:Outro', 'DTSTART;TZID=America/New_York:20351003T100000', 'DTEND;TZID=America/New_York:20351003T110000']));
assert.equal(calendarDays(expandCalendar(noZone, { from, to, label: 'x' }), now)[0].events[0].start, '11:00', 'TZID sem definição usa o fuso IANA');
assert.equal(calendarDays(expandCalendar(bogus, { from, to, label: 'x' }), now)[0].events[0].start, '07:00', 'o fuso definido no próprio arquivo vale para ele');
assert.equal(calendarDays(expandCalendar(noZone, { from, to, label: 'x' }), now)[0].events[0].start, '11:00', 'e não vaza para a agenda seguinte');

// Série frequente demais estoura o orçamento e é recusada, em vez de sair pela metade.
const minutely = bare(event(['UID:minuto', 'SUMMARY:Toda hora', 'DTSTART:20350101T000000Z', 'DURATION:PT1M', 'RRULE:FREQ=MINUTELY']));
assert.throws(() => expandCalendar(minutely, { from, to, label: 'x' }), /calendar-too-large/);

// O cofre é lido com tempo-limite.
let spawnOptions = null;
const keychain = calendarSecretProvider('/tmp', { provider: 'macos-keychain', spawn: (command, args, options) => { spawnOptions = options; return { status: 0, stdout: 'https://agenda.example.com/x.ics\n' }; } });
if (keychain.available) {
  keychain.getSecret('ical:teste');
  assert.equal(spawnOptions.timeout, SECRET_READ_TIMEOUT_MS, 'leitura do Keychain com tempo-limite');
}
assert.equal(calendarUrl('webcal://agenda.example.com/x.ics'), 'https://agenda.example.com/x.ics');
for (const bad of ['http://agenda.example.com/x.ics', 'file:///etc/passwd', 'https://user:pw@agenda.example.com/x', 'lixo']) {
  assert.throws(() => calendarUrl(bad), /calendar-url-invalid/, bad);
}
assert.equal(calendarRef('Popcode Agência'), 'ical:popcode-agencia');

const root = mkdtempSync(join(tmpdir(), 'cerebro-agenda-'));
try {
  const secrets = createSecretProvider({ provider: 'memory', testOnly: true, memoryStore: new Map() });
  const empty = await loadCalendarAgenda(root, { now, secrets, fetchImpl: async () => { throw new Error('não deveria buscar'); } });
  assert.equal(empty.configured, false, 'sem agenda configurada, nada é buscado');

  writeCalendars(root, [
    { label: 'Fictícia', credential_ref: calendarRef('Fictícia') },
    { label: 'Fora do ar', credential_ref: calendarRef('Fora do ar') },
    { label: 'Sem segredo', credential_ref: calendarRef('Sem segredo') },
  ]);
  assert.equal(statSync(join(root, CALENDARS_FILE)).mode & 0o777, 0o600);
  assert.ok(!readFileSync(join(root, CALENDARS_FILE), 'utf8').includes('https'), 'o arquivo guarda só rótulo e referência');
  assert.equal(readCalendars(root).length, 3);
  secrets.setSecret(calendarRef('Fictícia'), 'https://agenda.example.com/privado-abc123.ics');
  secrets.setSecret(calendarRef('Fora do ar'), 'https://fora.example.com/privado-def456.ics');
  let fetches = 0;
  const fetchImpl = async (href) => {
    fetches += 1;
    if (href.includes('fora.example.com')) throw new TypeError(`fetch failed ${href}`);
    return new Response(FEED, { status: 200 });
  };
  const agenda = await loadCalendarAgenda(root, { now, secrets, fetchImpl });
  assert.equal(agenda.configured, true);
  assert.equal(agenda.days[0].events.length, 4, 'a agenda que respondeu aparece mesmo com outra falhando');
  assert.deepEqual(agenda.errors, [
    { calendar: 'Fora do ar', reason_code: 'calendar-unreachable' },
    { calendar: 'Sem segredo', reason_code: 'calendar-secret-missing' },
  ]);
  const body = JSON.stringify(agenda);
  assert.ok(!body.includes('example.com') && !body.includes('privado-'), 'o endereço não aparece na resposta');

  // Redirecionamento: https segue; troca para http é recusada.
  const hops = [];
  const redirecting = (target) => async (href) => {
    hops.push(href);
    if (href.includes('privado-abc123')) return new Response(null, { status: 302, headers: { location: target } });
    if (href.includes('fora.example.com')) throw new TypeError('fetch failed');
    return new Response(FEED, { status: 200 });
  };
  const followed = await loadCalendarAgenda(root, { now, secrets, fetchImpl: redirecting('https://destino.example.com/novo.ics') });
  assert.equal(followed.days[0].events.length, 4, 'segue redirecionamento https');
  assert.ok(hops.includes('https://destino.example.com/novo.ics'));
  const downgraded = await loadCalendarAgenda(root, { now, secrets, fetchImpl: redirecting('http://destino.example.com/novo.ics') });
  assert.equal(downgraded.errors.find((e) => e.calendar === 'Fictícia').reason_code, 'calendar-url-invalid', 'redirecionamento para http é recusado');
  assert.ok(!hops.includes('http://destino.example.com/novo.ics'), 'o endereço http nunca é buscado');

  const big = await loadCalendarAgenda(root, { now, secrets, fetchImpl: async () => new Response('x'.repeat(6 * 1024 * 1024)) });
  assert.equal(big.errors.find((e) => e.calendar === 'Fictícia').reason_code, 'calendar-too-large');

  let current = now;
  fetches = 0;
  const cache = createCalendarCache({ root, secrets: () => secrets, fetchImpl, clock: () => current });
  const [a, b] = await Promise.all([cache.get(), cache.get()]);
  assert.equal(a, b, 'pedidos simultâneos dividem o mesmo carregamento');
  assert.equal(fetches, 2, 'uma busca por agenda com segredo');
  await cache.get();
  assert.equal(fetches, 2, 'dentro de 10 minutos vem do cache');
  await cache.get({ refresh: true });
  assert.equal(fetches, 4, 'atualizar busca de novo');
  current = new Date(now.getTime() + 11 * 60_000);
  await cache.get();
  assert.equal(fetches, 6, 'depois de 10 minutos busca de novo');

  // Rota do Console: exige sessão, devolve a agenda e respeita ?refresh=1.
  mkdirSync(join(root, '.cerebro'), { recursive: true });
  writeFileSync(join(root, 'VERSION'), 'fixture');
  writeFileSync(join(root, 'COMECE-AQUI.md'), '# Fixture');
  writeFileSync(join(root, '.cerebro/layout.json'), JSON.stringify({ knowledgeRoot: '.' }));
  fetches = 0;
  const instance = createConsoleServer({ root, clock: () => now, calendarFetch: fetchImpl, calendarSecrets: () => secrets });
  try {
    await new Promise((done) => instance.server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${instance.server.address().port}`;
    const page = await fetch(base); await page.text();
    const cookie = page.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(`${base}/api/calendar`)).status, 403, 'a agenda exige sessão');
    const served = await (await fetch(`${base}/api/calendar`, { headers: { Cookie: cookie } })).json();
    assert.equal(served.days[0].events[0].title, 'Reunião semanal fictícia');
    assert.equal(served.errors.length, 2);
    await fetch(`${base}/api/calendar`, { headers: { Cookie: cookie } });
    assert.equal(fetches, 2, 'a segunda chamada vem do cache');
    await fetch(`${base}/api/calendar?refresh=1`, { headers: { Cookie: cookie } });
    assert.equal(fetches, 4, 'refresh=1 busca de novo');
  } finally {
    await new Promise((done) => instance.server.close(done));
    instance.stopAutoImport?.();
  }

  // Painel da tela Hoje: sem agenda mostra o comando; com agenda mostra hora, amanhã e falhas, escapando o título.
  const app = readFileSync(new URL('../console/app.js', import.meta.url), 'utf8');
  const source = app.slice(app.indexOf('const CALENDAR_ERRORS'), app.indexOf('async function loadCalendar('));
  const context = {
    state: { calendar: { data: null, loading: true, error: null } },
    escapeHtml: (value) => String(value ?? '').replace(/[&<>'"]/g, (c) => `&#${c.charCodeAt(0)};`),
    iconMarkup: () => '',
  };
  const panel = runInNewContext(`${source}\nagendaPanel`, context);
  assert.match(panel(), /Carregando a agenda/);
  context.state.calendar = { data: empty, loading: false, error: null };
  assert.match(panel(), /calendar add --label=Pessoal/, 'sem agenda, o painel ensina o comando');
  const shown = structuredClone(agenda);
  shown.days[0].events.push({ all_day: false, start: '22:00', end: '23:00', title: '<img src=x>', calendar: 'Outra' });
  context.state.calendar = { data: shown, loading: false, error: null };
  const html = panel();
  assert.match(html, /<b>09:00<\/b>/);
  assert.match(html, /Amanhã · 2 eventos/);
  assert.match(html, /Fora do ar não respondeu/);
  assert.match(html, /Sem segredo está sem endereço no cofre/);
  assert.ok(!html.includes('<img'), 'título é escapado');
  assert.match(html, /<small>Outra<\/small>/, 'com mais de uma agenda, cada evento mostra o rótulo');
  console.log('✓ agenda: recorrência, exceção, dia inteiro, fuso, falhas por agenda, cache e endereço protegido');
} finally {
  rmSync(root, { recursive: true, force: true });
}
