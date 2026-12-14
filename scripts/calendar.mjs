#!/usr/bin/env node
// Agendas da tela Hoje. O endereço iCal vai para o cofre do sistema (Keychain no Mac); o vault
// guarda só o rótulo, em .cerebro/runtime/calendars.json, fora do Git.
// Uso: node .cerebro/bin/cerebro.mjs calendar list | add --label=Rótulo | remove --label=Rótulo --confirm
// A conta Google se conecta pelo Console; aqui ela aparece na lista e sai com remove --label=Google.
import { resolve } from 'node:path';
import { assertCalendarLabel, calendarRef, calendarUrl, readCalendars, writeCalendars } from './lib/calendar-feed.mjs';
import { GOOGLE_CALENDAR_LABEL, revokeGoogleToken } from './lib/google-calendar.mjs';
import { readSecretHidden } from './lib/secret-input.mjs';
import { createSecretProvider } from './lib/secret-provider.mjs';
import { ensureBrain } from './lib/system-protocol.mjs';

const MESSAGES = {
  'calendar-label-invalid': 'rótulo inválido: use até 40 letras, números, espaço, ponto, hífen ou sublinhado',
  'calendar-url-invalid': 'o endereço precisa começar com https:// ou webcal://. Nada foi guardado.',
  'calendar-config-invalid': '.cerebro/runtime/calendars.json está ilegível; apague o arquivo e adicione as agendas de novo',
  'calendar-exists': 'já existe uma agenda com esse rótulo; remova antes de adicionar de novo',
  'calendar-not-found': 'não existe agenda com esse rótulo',
  'calendar-limit': 'o limite é de 10 agendas',
  'calendar-label-reserved': 'o rótulo Google é da conta conectada pelo Console; escolha outro',
  'confirmation-required': 'remover exige --confirm',
};

function fail(code) {
  console.error(`✗ ${MESSAGES[code] || code}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const action = args.find((arg) => !arg.startsWith('--')) || 'list';
const labelArg = args.find((arg) => arg.startsWith('--label='))?.slice('--label='.length) || '';
const root = resolve(process.env.CEREBRO_INSTALL_ROOT || process.cwd());

try {
  ensureBrain(root);
  const secrets = createSecretProvider({ root, provider: process.env.CEREBRO_SECRET_PROVIDER || 'auto' });
  const calendars = readCalendars(root);

  if (action === 'list') {
    if (!calendars.length) {
      console.log('Nenhuma agenda configurada. Adicione com: node .cerebro/bin/cerebro.mjs calendar add --label=Pessoal');
    } else {
      for (const { label, kind, credential_ref } of calendars) {
        const stored = secrets.hasSecret(credential_ref);
        if (kind === 'google') console.log(`${label}: conta Google, ${stored ? 'autorização guardada' : 'sem autorização no cofre, conecte de novo pelo Console'}`);
        else console.log(`${label}: ${stored ? 'endereço guardado' : 'sem endereço no cofre, adicione de novo'}`);
      }
    }
  } else if (action === 'add') {
    const label = assertCalendarLabel(labelArg);
    if (label.toLowerCase() === GOOGLE_CALENDAR_LABEL.toLowerCase()) fail('calendar-label-reserved');
    const ref = calendarRef(label);
    if (calendars.some((entry) => entry.credential_ref === ref)) fail('calendar-exists');
    if (calendars.length >= 10) fail('calendar-limit');
    if (!secrets.available) fail(secrets.status().reason_code);
    if (secrets.interactiveSet) {
      console.log('Cole o endereço iCal secreto quando o Keychain pedir (ele pede duas vezes). O endereço não aparece na tela.');
      secrets.setSecretInteractive(ref);
    } else {
      let secret = await readSecretHidden('Endereço iCal secreto (não será exibido): ');
      calendarUrl(secret);
      secrets.setSecret(ref, secret.trim());
      secret = '';
    }
    try { calendarUrl(secrets.getSecret(ref)); } catch {
      secrets.deleteSecret(ref);
      fail('calendar-url-invalid');
    }
    writeCalendars(root, [...calendars, { label, credential_ref: ref }]);
    console.log(`✓ agenda "${label}" adicionada. Ela aparece na tela Hoje do Console na próxima atualização.`);
  } else if (action === 'remove') {
    if (!args.includes('--confirm')) fail('confirmation-required');
    const label = assertCalendarLabel(labelArg);
    const google = calendars.find((entry) => entry.kind === 'google' && entry.label === label);
    const ref = google ? google.credential_ref : calendarRef(label);
    if (!calendars.some((entry) => entry.credential_ref === ref)) fail('calendar-not-found');
    if (google && secrets.hasSecret(ref)) {
      const revoked = await revokeGoogleToken({ token: secrets.getSecret(ref) });
      if (!revoked) console.log('O Google não confirmou a revogação; confira em myaccount.google.com/permissions.');
    }
    if (secrets.available) secrets.deleteSecret(ref);
    writeCalendars(root, calendars.filter((entry) => entry.credential_ref !== ref));
    console.log(google ? '✓ conta Google desconectada, junto com a autorização guardada no cofre.' : '✓ agenda removida, junto com o endereço guardado no cofre.');
  } else {
    fail('ação válida: list, add --label=Rótulo ou remove --label=Rótulo --confirm');
  }
} catch (error) {
  fail(error?.reasonCode || error?.message || 'falha');
}
