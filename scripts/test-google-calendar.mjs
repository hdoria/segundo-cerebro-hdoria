#!/usr/bin/env node
// Agenda do Google na tela Hoje com o Google simulado: client, PKCE e `state`, troca do código,
// escopo desmarcado, renovação, mapeamento de eventos, falha por agenda, rotas do Console e cofre.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createGoogleAuthFlows, exchangeGoogleCode, googleClient, googleEvent, loadGoogleAgenda,
  GOOGLE_CALENDAR_REF, GOOGLE_SCOPES,
} from './lib/google-calendar.mjs';
import { loadCalendarAgenda, readCalendars, writeCalendars, CALENDARS_FILE } from './lib/calendar-feed.mjs';
import { createSecretProvider, SecretProviderError } from './lib/secret-provider.mjs';
import { createConsoleServer } from './console-server.mjs';
import { runInNewContext } from 'node:vm';

process.env.TZ = 'America/Sao_Paulo';

const CLIENT = { client_id: 'cliente-ficticio-123.apps.googleusercontent.com', client_secret: 'GOCSPX-ficticio_abc' };
const REFRESH = '1//refresh-ficticio_xyz';
const ACCESS = 'ya29.acesso-ficticio';
const now = new Date(2035, 9, 3, 12, 0); // quarta, 3 de outubro de 2035, 12:00 em São Paulo
const from = new Date(2035, 9, 3);
const to = new Date(2035, 9, 5);

const jsonResponse = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

// Google simulado: token, revogação, lista de agendas e eventos por agenda.
function fakeGoogle({ scope = GOOGLE_SCOPES.join(' '), refreshError = null, failingCalendar = null, rateLimitedCalendar = null } = {}) {
  const calls = [];
  const fetchImpl = async (href, options = {}) => {
    const url = new URL(href);
    const body = options.body ? new URLSearchParams(options.body) : null;
    calls.push({ url, body, headers: options.headers || {} });
    if (url.href === 'https://oauth2.googleapis.com/token') {
      if (body.get('grant_type') === 'authorization_code') {
        return jsonResponse(200, { access_token: ACCESS, refresh_token: REFRESH, scope, expires_in: 3599, token_type: 'Bearer' });
      }
      const currentRefreshError = typeof refreshError === 'function' ? refreshError() : refreshError;
      if (currentRefreshError) return jsonResponse(400, { error: currentRefreshError });
      return jsonResponse(200, { access_token: ACCESS, expires_in: 3599, scope, token_type: 'Bearer' });
    }
    if (url.href.startsWith('https://oauth2.googleapis.com/revoke')) return new Response('', { status: 200 });
    assert.equal(options.headers?.authorization, `Bearer ${ACCESS}`, 'a API recebe o access token renovado');
    if (url.pathname === '/calendar/v3/users/me/calendarList') {
      return jsonResponse(200, { items: [
        { id: 'pessoa@example.com', summary: 'pessoa@example.com', primary: true, selected: true },
        { id: 'equipe@group.calendar.google.com', summary: 'Equipe', summaryOverride: 'Equipe fictícia', selected: true },
        { id: 'escondida@group.calendar.google.com', summary: 'Escondida', selected: true, hidden: true },
        { id: 'desmarcada@group.calendar.google.com', summary: 'Desmarcada' },
      ] });
    }
    const calendarId = decodeURIComponent(url.pathname.split('/')[4] || '');
    if (calendarId === failingCalendar) return jsonResponse(403, { error: { message: 'Forbidden' } });
    if (calendarId === rateLimitedCalendar) return jsonResponse(403, { error: { errors: [{ reason: 'rateLimitExceeded' }] } });
    if (calendarId === 'pessoa@example.com') {
      if (!url.searchParams.get('pageToken')) {
        return jsonResponse(200, { nextPageToken: 'pagina-2', items: [
          { summary: 'Reunião fictícia', start: { dateTime: '2035-10-03T09:00:00-03:00' }, end: { dateTime: '2035-10-03T09:30:00-03:00' } },
          { summary: 'Call em Nova York', start: { dateTime: '2035-10-03T10:00:00-04:00', timeZone: 'America/New_York' }, end: { dateTime: '2035-10-03T11:00:00-04:00' } },
          { summary: 'Cancelada', status: 'cancelled', start: { dateTime: '2035-10-03T13:00:00-03:00' }, end: { dateTime: '2035-10-03T14:00:00-03:00' } },
          { summary: 'Recusada', attendees: [{ email: 'outra@example.com' }, { self: true, responseStatus: 'declined' }], start: { dateTime: '2035-10-03T15:00:00-03:00' }, end: { dateTime: '2035-10-03T16:00:00-03:00' } },
        ] });
      }
      return jsonResponse(200, { items: [
        { summary: 'Feriado fictício', start: { date: '2035-10-04' }, end: { date: '2035-10-05' } },
        { summary: 'Em casa', eventType: 'workingLocation', start: { date: '2035-10-03' }, end: { date: '2035-10-04' } },
        { start: { dateTime: '2035-10-03T17:00:00-03:00' }, end: { dateTime: '2035-10-03T17:30:00-03:00' } },
      ] });
    }
    if (calendarId === 'equipe@group.calendar.google.com') {
      return jsonResponse(200, { items: [
        { summary: 'Viagem de dois dias', start: { date: '2035-10-03' }, end: { date: '2035-10-05' } },
      ] });
    }
    throw new Error(`chamada inesperada: ${url.href}`);
  };
  return { fetchImpl, calls };
}

const root = mkdtempSync(join(tmpdir(), 'cerebro-google-'));
try {
  // Client: variável de ambiente vence; arquivo do motor como alternativa; formato errado é ignorado.
  mkdirSync(join(root, 'conexoes'), { recursive: true });
  writeFileSync(join(root, 'conexoes/google-oauth.json'), JSON.stringify(CLIENT));
  assert.deepEqual(googleClient({ roots: [root], env: {} }), CLIENT);
  assert.deepEqual(googleClient({ roots: [root], env: { CEREBRO_GOOGLE_CLIENT_ID: 'outro-1.apps.googleusercontent.com' } }),
    { client_id: 'outro-1.apps.googleusercontent.com', client_secret: null });
  assert.equal(googleClient({ roots: [], env: {} }), null, 'sem client, sem botão');
  assert.equal(googleClient({ roots: [], env: { CEREBRO_GOOGLE_CLIENT_ID: 'https://evil.example.com' } }), null);

  // PKCE e `state`: S256 confere com o verifier, `state` é de uso único e expira em 10 minutos.
  let clock = now;
  const flows = createGoogleAuthFlows({ clock: () => clock });
  const redirectUri = 'http://127.0.0.1:4782/api/calendar/google/callback';
  const begun = flows.begin({ client: CLIENT, redirectUri });
  const auth = new URL(begun.auth_url);
  assert.equal(auth.origin + auth.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(auth.searchParams.get('client_id'), CLIENT.client_id);
  assert.equal(auth.searchParams.get('redirect_uri'), redirectUri);
  assert.equal(auth.searchParams.get('scope'), GOOGLE_SCOPES.join(' '));
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(auth.searchParams.get('access_type'), 'offline');
  assert.ok(!auth.href.includes(CLIENT.client_secret), 'o secret nunca vai na URL de autorização');
  assert.ok(!auth.href.includes(begun.nonce), 'o nonce do navegador não vai para o Google');
  const state = auth.searchParams.get('state');
  const flow = flows.consume(state, begun.nonce);
  assert.equal(createHash('sha256').update(flow.verifier).digest('base64url'), auth.searchParams.get('code_challenge'));
  assert.throws(() => flows.consume(state, begun.nonce), /calendar-google-state-invalid/, '`state` não serve duas vezes');
  assert.throws(() => flows.consume(null), /calendar-google-state-invalid/);
  const stolen = flows.begin({ client: CLIENT, redirectUri });
  const stolenState = new URL(stolen.auth_url).searchParams.get('state');
  assert.throws(() => flows.consume(stolenState, 'outro-navegador'), /calendar-google-state-invalid/, '`state` vazado não serve sem o cookie do navegador');
  assert.throws(() => flows.consume(stolenState, stolen.nonce), /calendar-google-state-invalid/, 'tentativa errada queima o `state`');
  const lateFlow = flows.begin({ client: CLIENT, redirectUri });
  const late = new URL(lateFlow.auth_url).searchParams.get('state');
  clock = new Date(now.getTime() + 11 * 60_000);
  assert.throws(() => flows.consume(late, lateFlow.nonce), /calendar-google-state-invalid/, '`state` expira em 10 minutos');
  clock = now;

  // Troca do código: manda verifier, redirect e secret; devolve só o refresh token.
  const google = fakeGoogle();
  const token = await exchangeGoogleCode({ client: CLIENT, code: 'codigo-ficticio', verifier: 'verificador', redirectUri, fetchImpl: google.fetchImpl });
  assert.equal(token, REFRESH);
  const exchange = google.calls[0].body;
  assert.equal(exchange.get('code_verifier'), 'verificador');
  assert.equal(exchange.get('redirect_uri'), redirectUri);
  assert.equal(exchange.get('client_secret'), CLIENT.client_secret);

  // Escopo desmarcado na tela de consentimento: revoga e recusa.
  const partial = fakeGoogle({ scope: GOOGLE_SCOPES[0] });
  await assert.rejects(exchangeGoogleCode({ client: CLIENT, code: 'c', verifier: 'v', redirectUri, fetchImpl: partial.fetchImpl }), /calendar-google-scope-missing/);
  assert.ok(partial.calls.some((call) => call.url.href.startsWith('https://oauth2.googleapis.com/revoke')), 'token de escopo parcial é revogado');

  // Mapeamento: hora com fuso, dia inteiro, vários dias, cancelado, recusado, local de trabalho, sem título.
  assert.equal(googleEvent({ status: 'cancelled', start: { date: '2035-10-03' } }, 'X'), null);
  assert.equal(googleEvent({ eventType: 'workingLocation', start: { date: '2035-10-03' } }, 'X'), null);
  const allDay = googleEvent({ summary: 'Dia', start: { date: '2035-10-04' }, end: { date: '2035-10-05' } }, 'X');
  assert.equal(allDay.all_day, true);
  assert.equal(allDay.start.getTime(), new Date(2035, 9, 4).getTime(), 'dia inteiro é meia-noite local');

  // Leitura: só agendas marcadas e visíveis, principal primeiro, paginação seguida.
  const loaded = await loadGoogleAgenda({ client: CLIENT, refreshToken: REFRESH, from, to, fetchImpl: fakeGoogle().fetchImpl });
  assert.deepEqual(loaded.errors, []);
  const titles = loaded.events.map((event) => `${event.calendar}: ${event.title}`).sort();
  assert.deepEqual(titles, [
    'Equipe fictícia: Viagem de dois dias',
    'Principal: (sem título)',
    'Principal: Call em Nova York',
    'Principal: Feriado fictício',
    'Principal: Reunião fictícia',
  ]);
  const ny = loaded.events.find((event) => event.title === 'Call em Nova York');
  assert.equal(ny.start.getHours(), 11, '10:00 em Nova York (EDT) é 11:00 em São Paulo');

  // Uma agenda que falha vira erro só dela.
  const oneFails = await loadGoogleAgenda({ client: CLIENT, refreshToken: REFRESH, from, to, fetchImpl: fakeGoogle({ failingCalendar: 'equipe@group.calendar.google.com' }).fetchImpl });
  assert.deepEqual(oneFails.errors, [{ calendar: 'Equipe fictícia', reason_code: 'calendar-google-denied' }]);
  assert.ok(oneFails.events.length > 0, 'as outras agendas seguem aparecendo');
  const throttled = await loadGoogleAgenda({ client: CLIENT, refreshToken: REFRESH, from, to, fetchImpl: fakeGoogle({ rateLimitedCalendar: 'equipe@group.calendar.google.com' }).fetchImpl });
  assert.deepEqual(throttled.errors, [{ calendar: 'Equipe fictícia', reason_code: 'calendar-unreachable' }], 'cota estourada não parece acesso recusado');

  // Entrada Google no calendars.json, ao lado do iCal, com o cofre em memória.
  const secrets = createSecretProvider({ provider: 'memory', testOnly: true });
  writeCalendars(root, [{ label: 'Google', kind: 'google', credential_ref: GOOGLE_CALENDAR_REF }]);
  assert.deepEqual(readCalendars(root), [{ label: 'Google', kind: 'google', credential_ref: GOOGLE_CALENDAR_REF }]);
  writeFileSync(join(root, CALENDARS_FILE), JSON.stringify({ calendars: [{ label: 'Google', kind: 'google', credential_ref: 'ical:google' }] }));
  assert.deepEqual(readCalendars(root), [], 'entrada Google com ref errada é descartada');
  writeCalendars(root, [{ label: 'Google', kind: 'google', credential_ref: GOOGLE_CALENDAR_REF }]);

  const missing = await loadCalendarAgenda(root, { now, secrets, fetchImpl: fakeGoogle().fetchImpl, googleClient: CLIENT });
  assert.deepEqual(missing.errors, [{ calendar: 'Google', reason_code: 'calendar-secret-missing' }]);
  secrets.storeGeneratedSecret(GOOGLE_CALENDAR_REF, REFRESH);
  const unconfigured = await loadCalendarAgenda(root, { now, secrets, fetchImpl: fakeGoogle().fetchImpl, googleClient: null });
  assert.deepEqual(unconfigured.errors, [{ calendar: 'Google', reason_code: 'calendar-google-unconfigured' }]);
  const revoked = await loadCalendarAgenda(root, { now, secrets, fetchImpl: fakeGoogle({ refreshError: 'invalid_grant' }).fetchImpl, googleClient: CLIENT });
  assert.deepEqual(revoked.errors, [{ calendar: 'Google', reason_code: 'calendar-google-reconnect' }]);
  const agenda = await loadCalendarAgenda(root, { now, secrets, fetchImpl: fakeGoogle().fetchImpl, googleClient: CLIENT });
  assert.deepEqual(agenda.days[0].events.map((event) => `${event.start ?? 'dia'} ${event.title}`), [
    'dia Viagem de dois dias', '09:00 Reunião fictícia', '11:00 Call em Nova York', '17:00 (sem título)',
  ]);
  assert.deepEqual(agenda.days[1].events.map((event) => event.title), ['Feriado fictício', 'Viagem de dois dias']);
  assert.ok(!JSON.stringify(agenda).includes(REFRESH) && !JSON.stringify(agenda).includes(ACCESS), 'token nunca aparece na agenda');

  // Keychain do macOS: segredo gerado vai pela entrada padrão, nunca pelo argv; aspas são recusadas.
  const spawned = [];
  const keychainStore = new Map();
  const macSpawn = (command, args, options) => {
    spawned.push({ command, args, input: options?.input });
    if (args[0] === '-i') {
      const match = /-a "([^"]+)" -s "[^"]+" -U -w "([^"]+)"/.exec(options.input);
      keychainStore.set(match[1], match[2]);
      return { status: 0 };
    }
    if (args[0] === 'find-generic-password') return { status: 0, stdout: `${keychainStore.get(args[2])}\n` };
    return { status: 0 };
  };
  const mac = createSecretProvider({ provider: 'macos-keychain', spawn: macSpawn });
  if (mac.available) {
    mac.storeGeneratedSecret(GOOGLE_CALENDAR_REF, REFRESH);
    assert.ok(spawned.every((call) => !call.args.join(' ').includes(REFRESH)), 'o token não passa pelo argv');
    assert.match(spawned[0].input, /add-generic-password -a "google:calendar" -s "me\.hdoria\.cerebro" -U -w "/);
    assert.throws(() => mac.storeGeneratedSecret(GOOGLE_CALENDAR_REF, 'a" -s "outro'),
      (error) => error instanceof SecretProviderError && error.reasonCode === 'secret-invalid');
  }

  // Rotas do Console: iniciar exige sessão, CSRF e origem; o callback se autentica pelo `state`.
  writeFileSync(join(root, CALENDARS_FILE), JSON.stringify({ schema_version: 1, calendars: [] }));
  secrets.deleteSecret(GOOGLE_CALENDAR_REF);
  mkdirSync(join(root, '.cerebro'), { recursive: true });
  writeFileSync(join(root, 'VERSION'), 'fixture');
  writeFileSync(join(root, 'COMECE-AQUI.md'), '# Fixture');
  writeFileSync(join(root, '.cerebro/layout.json'), JSON.stringify({ knowledgeRoot: '.' }));
  let refreshError = null;
  const server = fakeGoogle({ refreshError: () => refreshError });
  const instance = createConsoleServer({
    root, clock: () => now, calendarFetch: server.fetchImpl, calendarSecrets: () => secrets, calendarGoogleClient: () => CLIENT,
  });
  try {
    await new Promise((done) => instance.server.listen(0, '127.0.0.1', done));
    const port = instance.server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const page = await fetch(base); await page.text();
    const cookie = page.headers.get('set-cookie').split(';')[0];
    const { csrf_token: csrf } = await (await fetch(`${base}/api/session`, { headers: { Cookie: cookie } })).json();
    const post = (path, { withCsrf = true } = {}) => fetch(`${base}${path}`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json', ...(withCsrf ? { 'X-Cerebro-CSRF': csrf } : {}) },
      body: JSON.stringify({ confirm: true }),
    });
    const callback = (query) => fetch(`${base}/api/calendar/google/callback?${query}`, { redirect: 'manual' });

    const flowCookie = (startResponse) => startResponse.headers.get('set-cookie').split(';')[0];
    const begin = async () => {
      const startResponse = await post('/api/calendar/google/start');
      const { auth_url: authUrl } = await startResponse.json();
      return { url: new URL(authUrl), cookie: flowCookie(startResponse), setCookie: startResponse.headers.get('set-cookie') };
    };
    const callbackWith = (query, flowCookieValue) => fetch(`${base}/api/calendar/google/callback?${query}`, {
      redirect: 'manual', headers: flowCookieValue ? { Cookie: flowCookieValue } : {},
    });

    const before = await (await fetch(`${base}/api/calendar`, { headers: { Cookie: cookie } })).json();
    assert.deepEqual(before.google, { available: true, vault: true, connected: false });
    assert.equal((await post('/api/calendar/google/start', { withCsrf: false })).status, 403, 'iniciar exige CSRF');

    const first = await begin();
    assert.equal(first.url.searchParams.get('redirect_uri'), `http://127.0.0.1:${port}/api/calendar/google/callback`, 'redirect usa o host e a porta reais do Console');
    assert.match(first.setCookie, /HttpOnly; SameSite=Lax; Path=\/api\/calendar\/google\/callback; Max-Age=600/);
    const firstState = encodeURIComponent(first.url.searchParams.get('state'));

    const forged = await callback('state=forjado&code=x');
    assert.equal(forged.status, 303);
    assert.equal(forged.headers.get('location'), '/?agenda=google-state-invalid');

    const noCookie = await begin();
    assert.equal((await callback(`state=${encodeURIComponent(noCookie.url.searchParams.get('state'))}&code=x`)).headers.get('location'),
      '/?agenda=google-state-invalid', 'sem o cookie do navegador que começou, o callback é recusado');

    const connected = await callbackWith(`state=${firstState}&code=codigo-ficticio`, first.cookie);
    assert.equal(connected.headers.get('location'), '/?agenda=google-connected');
    assert.match(connected.headers.get('set-cookie'), /Max-Age=0/, 'o cookie do fluxo é apagado');
    assert.equal(secrets.getSecret(GOOGLE_CALENDAR_REF), REFRESH, 'o refresh token vai para o cofre');
    const config = readFileSync(join(root, CALENDARS_FILE), 'utf8');
    assert.ok(!config.includes(REFRESH), 'o calendars.json guarda só o rótulo');
    assert.equal((await callbackWith(`state=${firstState}&code=codigo-ficticio`, first.cookie)).headers.get('location'), '/?agenda=google-state-invalid', 'callback não se repete');

    const after = await (await fetch(`${base}/api/calendar`, { headers: { Cookie: cookie } })).json();
    assert.equal(after.google.connected, true);
    assert.equal(after.days[0].events.length, 4);
    assert.ok(!JSON.stringify(after).includes(REFRESH), 'a resposta da agenda não traz token');

    // Token revogado fora do Console: o painel pede reconectar; reconectar limpa o erro na hora
    // (mesmo calendars.json). O token antigo não é revogado: revogar derruba a autorização inteira.
    secrets.storeGeneratedSecret(GOOGLE_CALENDAR_REF, 'token-antigo');
    refreshError = 'invalid_grant';
    const stale = await (await fetch(`${base}/api/calendar?refresh=1`, { headers: { Cookie: cookie } })).json();
    assert.deepEqual(stale.errors, [{ calendar: 'Google', reason_code: 'calendar-google-reconnect' }]);
    refreshError = null;
    const again = await begin();
    assert.equal((await callbackWith(`state=${encodeURIComponent(again.url.searchParams.get('state'))}&code=codigo-ficticio`, again.cookie)).headers.get('location'), '/?agenda=google-connected');
    const fresh = await (await fetch(`${base}/api/calendar`, { headers: { Cookie: cookie } })).json();
    assert.deepEqual(fresh.errors, [], 'reconectar não deixa o erro antigo no cache');
    assert.ok(!server.calls.some((call) => call.url.href.startsWith('https://oauth2.googleapis.com/revoke')), 'reconectar não revoga nada');
    assert.equal(secrets.getSecret(GOOGLE_CALENDAR_REF), REFRESH, 'o token novo substitui o antigo no cofre');

    const cancel = await begin();
    assert.equal((await callbackWith(`state=${encodeURIComponent(cancel.url.searchParams.get('state'))}&error=access_denied`, cancel.cookie)).headers.get('location'), '/?agenda=google-cancelled');

    // Cofre que falha depois da troca: o token novo é revogado e nada fica pela metade.
    const storeBefore = secrets.storeGeneratedSecret;
    secrets.storeGeneratedSecret = () => { throw new SecretProviderError('credential-store-failed', 'falhou'); };
    const failing = await begin();
    const revokesBefore = server.calls.filter((call) => call.url.href.startsWith('https://oauth2.googleapis.com/revoke')).length;
    assert.equal((await callbackWith(`state=${encodeURIComponent(failing.url.searchParams.get('state'))}&code=codigo-ficticio`, failing.cookie)).headers.get('location'), '/?agenda=google-vault-failed');
    assert.equal(server.calls.filter((call) => call.url.href.startsWith('https://oauth2.googleapis.com/revoke')).length, revokesBefore + 1, 'token que não chegou ao cofre é revogado');
    secrets.storeGeneratedSecret = storeBefore;
    // No Google real o token novo difere do guardado; aqui são iguais, então a limpeza levou o guardado junto.
    secrets.storeGeneratedSecret(GOOGLE_CALENDAR_REF, REFRESH);

    // Desconectar: revoga, apaga do cofre e tira a entrada, mesmo se o cofre falhar ao apagar.
    assert.equal((await post('/api/calendar/google/disconnect', { withCsrf: false })).status, 403, 'desconectar exige CSRF');
    const deleteBefore = secrets.deleteSecret;
    secrets.deleteSecret = () => { throw new SecretProviderError('credential-delete-failed', 'falhou'); };
    const halfway = await (await post('/api/calendar/google/disconnect')).json();
    assert.deepEqual(halfway, { status: 'disconnected', revoked: true, deleted: false });
    assert.deepEqual(readCalendars(root), [], 'a entrada sai mesmo com o cofre falhando');
    secrets.deleteSecret = deleteBefore;
    writeCalendars(root, [{ label: 'Google', kind: 'google', credential_ref: GOOGLE_CALENDAR_REF }]);
    const disconnected = await (await post('/api/calendar/google/disconnect')).json();
    assert.deepEqual(disconnected, { status: 'disconnected', revoked: true, deleted: true });
    assert.equal(secrets.hasSecret(GOOGLE_CALENDAR_REF), false, 'o token sai do cofre');
    assert.deepEqual(readCalendars(root), []);
    assert.ok(server.calls.some((call) => call.url.href.startsWith('https://oauth2.googleapis.com/revoke') && call.body?.get('token') === REFRESH), 'o token é revogado no Google');
  } finally {
    await new Promise((done) => instance.server.close(done));
    instance.stopAutoImport?.();
  }
  // Painel da tela Hoje: botão só com app configurado, travado sem cofre, Reconectar e confirmação.
  const app = readFileSync(new URL('../console/app.js', import.meta.url), 'utf8');
  const source = app.slice(app.indexOf('const CALENDAR_ERRORS'), app.indexOf('async function loadCalendar('));
  const context = {
    state: { calendar: { data: null, loading: false, error: null, connecting: false, confirmDisconnect: false } },
    escapeHtml: (value) => String(value ?? '').replace(/[&<>'"]/g, (c) => `&#${c.charCodeAt(0)};`),
    iconMarkup: () => '',
  };
  const panel = runInNewContext(`${source}\nagendaPanel`, context);
  const emptyDays = [{ events: [] }, { events: [] }];
  const view = (data) => { context.state.calendar.data = { generated_at: now.toISOString(), days: emptyDays, errors: [], ...data }; return panel(); };
  assert.ok(!view({ configured: false, google: { available: false, vault: true, connected: false } }).includes('data-google-connect'), 'sem app do Google, sem botão');
  const offer = view({ configured: false, google: { available: true, vault: true, connected: false } });
  assert.match(offer, /data-google-connect >Conectar Google Agenda/);
  assert.match(offer, /calendar add --label=Pessoal/, 'o iCal segue como alternativa');
  assert.match(view({ configured: false, google: { available: true, vault: false, connected: false } }), /data-google-connect disabled/, 'sem cofre, botão travado');
  const reconnect = view({ configured: true, errors: [{ calendar: 'Google', reason_code: 'calendar-google-reconnect' }], google: { available: true, vault: true, connected: true } });
  assert.match(reconnect, /Reconectar Google/);
  assert.match(reconnect, /Google perdeu a autorização do Google; reconecte/);
  context.state.calendar.confirmDisconnect = true;
  assert.match(view({ configured: true, google: { available: true, vault: true, connected: true } }), /data-google-disconnect-confirm>Desconectar e revogar o acesso/, 'desconectar pede confirmação');
  console.log('✓ agenda do Google: client, PKCE e state, escopo parcial, eventos, falha por agenda, rotas, cofre e painel');
} finally {
  rmSync(root, { recursive: true, force: true });
}
