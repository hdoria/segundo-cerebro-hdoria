// Agenda do Google na tela Hoje, por OAuth de app instalado (client Desktop, PKCE e redirect de
// loopback). Só o refresh token fica guardado, no cofre do sistema; o access token vive só durante a
// leitura. Nenhum token, código ou e-mail sai deste módulo em erro, log ou resposta.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const GOOGLE_CALENDAR_REF = 'google:calendar';
export const GOOGLE_CALENDAR_LABEL = 'Google';
export const GOOGLE_CLIENT_FILE = 'conexoes/google-oauth.json';
export const GOOGLE_CALLBACK_PATH = '/api/calendar/google/callback';
export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.readonly',
];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/calendar/v3';
const FETCH_TIMEOUT_MS = 10_000;
const FLOW_TTL_MS = 600_000;
const MAX_PENDING_FLOWS = 5;
const MAX_CALENDARS = 10;
const MAX_EVENT_PAGES = 4;
const CLIENT_ID_RE = /^[A-Za-z0-9-]{1,200}\.apps\.googleusercontent\.com$/;
const CLIENT_SECRET_RE = /^[A-Za-z0-9_-]{1,200}$/;

// Client do app: variáveis de ambiente para desenvolver; senão o arquivo do motor. Para client
// Desktop o Google não trata o secret como confidencial, por isso ele pode viajar com o código.
export function googleClient({ roots = [], env = process.env } = {}) {
  const fromEnv = { client_id: env.CEREBRO_GOOGLE_CLIENT_ID, client_secret: env.CEREBRO_GOOGLE_CLIENT_SECRET };
  const candidates = fromEnv.client_id ? [fromEnv] : roots
    .map((root) => join(root, GOOGLE_CLIENT_FILE))
    .filter((path) => existsSync(path))
    .map((path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } });
  const client = candidates.find(Boolean);
  if (!client || !CLIENT_ID_RE.test(client.client_id || '')) return null;
  if (client.client_secret !== undefined && !CLIENT_SECRET_RE.test(client.client_secret)) return null;
  return { client_id: client.client_id, client_secret: client.client_secret || null };
}

const base64url = (buffer) => buffer.toString('base64url');

const digest = (value) => createHash('sha256').update(String(value)).digest('base64url');

// Fluxos em andamento ficam só em memória: `state` de uso único, válido por 10 minutos. O callback
// volta do Google sem o cookie de sessão (SameSite=Strict); quem o autentica é o `state` mais um
// nonce em cookie Lax do mesmo navegador, para que um `state` vazado não sirva em outro lugar.
export function createGoogleAuthFlows({ clock = () => new Date(), random = randomBytes } = {}) {
  const pending = new Map();
  const prune = () => {
    const now = clock().getTime();
    for (const [state, flow] of pending) if (now - flow.at > FLOW_TTL_MS) pending.delete(state);
    while (pending.size > MAX_PENDING_FLOWS) pending.delete(pending.keys().next().value);
  };
  return {
    begin({ client, redirectUri }) {
      const state = base64url(random(32));
      const verifier = base64url(random(48));
      const nonce = base64url(random(32));
      const challenge = base64url(createHash('sha256').update(verifier).digest());
      pending.set(state, { verifier, redirectUri, nonce: digest(nonce), at: clock().getTime() });
      prune();
      const url = new URL(AUTH_URL);
      url.search = new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: GOOGLE_SCOPES.join(' '),
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        access_type: 'offline',
        prompt: 'consent',
      }).toString();
      return { auth_url: url.href, nonce };
    },
    consume(state, nonce) {
      prune();
      const flow = typeof state === 'string' ? pending.get(state) : undefined;
      if (!flow) throw new Error('calendar-google-state-invalid');
      pending.delete(state);
      if (typeof nonce !== 'string' || digest(nonce) !== flow.nonce) throw new Error('calendar-google-state-invalid');
      return flow;
    },
  };
}

async function googleFetch(fetchImpl, url, options = {}) {
  try {
    return await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    throw new Error('calendar-unreachable');
  }
}

async function json(response) {
  try { return await response.json(); } catch { return null; }
}

async function tokenRequest(client, params, fetchImpl) {
  const body = new URLSearchParams({ client_id: client.client_id, ...params });
  if (client.client_secret) body.set('client_secret', client.client_secret);
  const response = await googleFetch(fetchImpl, TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: body.toString(),
  });
  const value = await json(response);
  if (response.ok && value) return value;
  if (value?.error === 'invalid_grant') throw new Error('calendar-google-reconnect');
  throw new Error(response.status >= 500 ? 'calendar-unreachable' : 'calendar-google-denied');
}

// Troca o código do callback pelo refresh token. Na tela de consentimento a pessoa pode desmarcar um
// escopo; sem os dois, o token é revogado e a conexão é recusada.
export async function exchangeGoogleCode({ client, code, verifier, redirectUri, fetchImpl = globalThis.fetch }) {
  if (typeof code !== 'string' || !code || code.length > 2048) throw new Error('calendar-google-failed');
  const value = await tokenRequest(client, {
    grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
  }, fetchImpl);
  const granted = new Set(String(value.scope || '').split(/\s+/));
  const token = typeof value.refresh_token === 'string' ? value.refresh_token : '';
  if (!GOOGLE_SCOPES.every((scope) => granted.has(scope))) {
    await revokeGoogleToken({ token: token || value.access_token, fetchImpl });
    throw new Error('calendar-google-scope-missing');
  }
  if (!token) throw new Error('calendar-google-denied');
  return token;
}

async function accessToken(client, refreshToken, fetchImpl) {
  const value = await tokenRequest(client, { grant_type: 'refresh_token', refresh_token: refreshToken }, fetchImpl);
  if (typeof value.access_token !== 'string' || !value.access_token) throw new Error('calendar-google-denied');
  return value.access_token;
}

// Revogar é melhor esforço: o segredo local sai de qualquer jeito.
export async function revokeGoogleToken({ token, fetchImpl = globalThis.fetch }) {
  if (typeof token !== 'string' || !token) return false;
  try {
    const response = await googleFetch(fetchImpl, REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function apiGet(path, params, token, fetchImpl) {
  const url = new URL(`${API}${path}`);
  url.search = new URLSearchParams(params).toString();
  const response = await googleFetch(fetchImpl, url.href, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  const value = await json(response);
  if (response.ok && value) return value;
  throw new Error(response.status >= 500 || rateLimited(response.status, value) ? 'calendar-unreachable' : 'calendar-google-denied');
}

// Cota estourada é passageira: não pode parecer acesso recusado, senão a pessoa desconecta à toa.
function rateLimited(status, value) {
  if (status === 429) return true;
  const reason = value?.error?.errors?.[0]?.reason;
  return status === 403 && (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded');
}

const clean = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);

function calendarLabel(item) {
  if (item.primary) return 'Principal';
  return clean(item.summaryOverride || item.summary, 40) || 'Agenda';
}

// Data sem hora (dia inteiro) é meia-noite local; o fim do Google já é exclusivo.
function localDay(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
}

function when(value) {
  if (value?.dateTime) {
    const date = new Date(value.dateTime);
    return Number.isNaN(date.getTime()) ? null : { date, allDay: false };
  }
  const date = localDay(value?.date);
  return date ? { date, allDay: true } : null;
}

export function googleEvent(item, label) {
  if (item?.status === 'cancelled' || item?.eventType === 'workingLocation') return null;
  if (item?.attendees?.some((attendee) => attendee?.self && attendee.responseStatus === 'declined')) return null;
  const start = when(item?.start);
  const end = when(item?.end);
  if (!start) return null;
  const endDate = end && end.date > start.date ? end.date
    : start.allDay ? new Date(start.date.getFullYear(), start.date.getMonth(), start.date.getDate() + 1) : new Date(start.date.getTime() + 1);
  return { start: start.date, end: endDate, all_day: start.allDay, title: clean(item.summary, 200) || '(sem título)', calendar: label, uid: typeof item.id === 'string' ? item.id : null };
}

// Agendas marcadas no Google (as que a pessoa vê na tela dele) e os eventos de cada uma na janela.
// Uma agenda que falha vira erro só dela.
export async function loadGoogleAgenda({ client, refreshToken, from, to, fetchImpl = globalThis.fetch }) {
  const token = await accessToken(client, refreshToken, fetchImpl);
  const list = await apiGet('/users/me/calendarList', { minAccessRole: 'reader', maxResults: '250' }, token, fetchImpl);
  const calendars = (Array.isArray(list.items) ? list.items : [])
    .filter((item) => item?.selected && !item.hidden && !item.deleted && typeof item.id === 'string')
    .sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)))
    .slice(0, MAX_CALENDARS);
  const results = await Promise.all(calendars.map(async (item) => {
    const label = calendarLabel(item);
    try {
      const events = [];
      let pageToken = '';
      for (let page = 0; page < MAX_EVENT_PAGES; page++) {
        const value = await apiGet(`/calendars/${encodeURIComponent(item.id)}/events`, {
          singleEvents: 'true', orderBy: 'startTime', timeMin: from.toISOString(), timeMax: to.toISOString(), maxResults: '250',
          ...(pageToken ? { pageToken } : {}),
        }, token, fetchImpl);
        for (const raw of Array.isArray(value.items) ? value.items : []) {
          const event = googleEvent(raw, label);
          if (event && event.end > from && event.start < to) events.push(event);
        }
        pageToken = typeof value.nextPageToken === 'string' ? value.nextPageToken : '';
        if (!pageToken) break;
      }
      return { events };
    } catch (error) {
      const code = /^calendar-[a-z-]+$/.test(error?.message || '') ? error.message : 'calendar-invalid';
      return { error: { calendar: label, reason_code: code } };
    }
  }));
  return {
    events: results.flatMap((result) => result.events || []),
    errors: results.filter((result) => result.error).map((result) => result.error),
  };
}
