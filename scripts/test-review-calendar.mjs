#!/usr/bin/env node
import assert from 'node:assert/strict';
import { calendarAccessGranted, reviewCalendarBlock } from './lib/review-calendar.mjs';

// Local dates, so the block reads the same in any time zone the test runs in.
const at = (day, hour, minute = 0) => new Date(2035, 9, day, hour, minute);
const events = [
  { start: at(2, 10), end: at(2, 11), all_day: false, title: 'Reunião fictícia da semana passada', calendar: 'A', uid: 'passada-1' },
  { start: at(8, 9), end: at(8, 10, 30), all_day: false, title: 'Call fictícia\ncom quebra', calendar: 'A', uid: 'call-1' },
  { start: at(8, 12), end: at(8, 14), all_day: false, title: 'Almoço fictício', calendar: 'A', uid: 'uid com espaço' },
  { start: at(9, 0), end: at(10, 0), all_day: true, title: 'Feriado fictício', calendar: 'A', uid: 'feriado-1' },
  { start: at(13, 9), end: at(13, 10), all_day: false, title: 'Sábado fictício', calendar: 'A', uid: null },
];
// Reviewed window: Sun 30/09 to Sun 07/10 at 18:00; the plan runs until Sun 14/10.
const block = reviewCalendarBlock(events, {
  window: { start: new Date(2035, 8, 30, 18).toISOString(), end: new Date(2035, 9, 7, 18).toISOString() },
  until: new Date(2035, 9, 14, 18).toISOString(),
});
assert.match(block, /# Agenda do dono \(somente leitura\)/);
assert.match(block, /## Janela revisada\n\ndom 30\/09\n- sem eventos/);
assert.match(block, /ter 02\/10\n- 10:00-11:00 Reunião fictícia da semana passada \[passada-1\]/);
const ahead = block.split('## Período seguinte')[1];
assert.match(ahead, /^\n\nseg 08\/10\n/, 'the period ahead starts the day after the window closes');
assert.match(ahead, /seg 08\/10\n- 09:00-10:30 Call fictícia com quebra \[call-1\]\n- 12:00-14:00 Almoço fictício\n- livre: 08:00-09:00, 10:30-12:00, 14:00-19:00/);
assert.match(ahead, /ter 09\/10\n- dia todo: Feriado fictício \[feriado-1\]\n- livre: 08:00-19:00/);
assert.match(ahead, /sáb 13\/10\n- 09:00-10:00 Sábado fictício\n\n/, 'weekends list events without free time');
assert.equal(block.includes('—'), false);

assert.equal(calendarAccessGranted([{ source_ref: 'google-calendar', decision: 'allowed' }]), true);
assert.equal(calendarAccessGranted([{ source_ref: 'google-calendar', decision: 'file-only' }]), true, 'an agent-direct grant counts');
assert.equal(calendarAccessGranted([{ source_ref: 'google-calendar', decision: 'denied' }, { source_ref: 'vault', decision: 'allowed' }]), false);
console.log('✓ agenda no preparo: janela revisada, período seguinte com horários livres e uid citável');
