#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConsoleServer } from './console-server.mjs';
import { PREPARED_NOW, buildReviewSessionFixture } from '../tests/fixtures/review-session/build.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const roots = [];
const instances = [];

async function open() {
  const root = mkdtempSync(join(tmpdir(), 'fictional-review-apply-'));
  roots.push(root);
  const { draft } = buildReviewSessionFixture(root);
  const instance = createConsoleServer({ root, clock: () => PREPARED_NOW, spawn: () => { throw new Error('model-must-not-run'); } });
  instances.push(instance);
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${instance.server.address().port}`;
  const page = await fetch(`${base}/revisao?rotina=revisao-semanal`);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const { csrf_token: csrf } = await (await fetch(`${base}/api/session`, { headers: { Cookie: cookie } })).json();
  const { window } = draft.origin;
  const read = async () => (await fetch(`${base}/api/review-drafts/revisao-semanal?${new URLSearchParams(window)}`, { headers: { Cookie: cookie } })).json();
  const act = (view, action, { headers = {}, extra = {} } = {}) => fetch(`${base}/api/review-drafts/revisao-semanal/session`, {
    method: 'POST', body: JSON.stringify({ confirm: true, start: window.start, end: window.end, expected_sha256: view.sha256, action, ...extra }),
    headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/json', 'X-Cerebro-CSRF': csrf, ...headers },
  });
  const answerAll = async () => {
    let view = await read();
    for (const [question_id, answer] of [['foco', { option_id: 'nao' }], ['projetos-parados', { items: { 'site-ficticio': 'pausar' } }], ['prioridades', { text: '- Entregar o cardápio fictício' }]]) {
      view = await (await act(view, { type: 'answer', question_id, answer })).json();
    }
    return view;
  };
  return { root, read, act, answerAll };
}

try {
  // Confirm applies the accepted changes and the view turns applied.
  const one = await open();
  let view = await one.read();
  assert.deepEqual(view.application, { status: 'incomplete' }, 'nothing to confirm before the answers');
  view = await one.answerAll();
  assert.equal(view.application.status, 'ready');
  assert.deepEqual(view.application.files.map(file => [file.path, file.operation]), [['revisoes/2026-w47.md', 'create'], ['projects/site-ficticio.md', 'update']]);
  const apply = { type: 'apply', approved_by: 'role-owner', plan_digest: view.application.plan_digest };
  assert.equal((await one.act(view, apply, { headers: { Cookie: '' } })).status, 403, 'apply needs the session cookie');
  assert.equal((await one.act(view, { type: 'discard', approved_by: 'role-owner' }, { headers: { Cookie: '' } })).status, 403, 'discard needs the session cookie');
  assert.equal((await one.act(view, apply, { headers: { 'X-Cerebro-CSRF': '' } })).status, 403, 'apply needs the CSRF token');
  assert.equal((await one.act(view, apply, { headers: { Origin: 'http://evil.example' } })).status, 403, 'apply needs the local origin');
  assert.equal((await one.act(view, apply, { extra: { confirm: false } })).status, 400, 'apply needs explicit confirmation');
  assert.equal((await one.act({ sha256: 'f'.repeat(64) }, apply)).status, 409, 'apply needs the hash of the view the owner saw');
  const stale = await one.act(view, { ...apply, plan_digest: 'a'.repeat(64) });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).reason_code, 'review-application-preview-stale');
  assert.equal(existsSync(join(one.root, 'revisoes/2026-w47.md')), false, 'refused confirmations write nothing');

  const applied = await one.act(view, apply);
  assert.equal(applied.status, 200);
  const after = await applied.json();
  assert.equal(after.state, 'applied');
  assert.equal(after.editable, false);
  assert.equal(after.application.status, 'applied');
  assert.equal(after.application.receipt.approved_by, 'role-owner');
  assert.deepEqual(after.application.receipt.rejected_changes, ['encerrar-site']);
  const note = readFileSync(join(one.root, 'revisoes/2026-w47.md'), 'utf8');
  assert.match(note, /- Entregar o cardápio fictício/);
  assert.equal(after.application.receipt.files[0].after_sha256, sha(note));
  assert.match(readFileSync(join(one.root, 'projects/site-ficticio.md'), 'utf8'), /^---\nstatus: Paused\n/);
  const twice = await one.act(after, apply);
  assert.equal(twice.status, 200, 'confirming again from the applied view is harmless');
  assert.equal((await twice.json()).application.receipt.receipt_id, after.application.receipt.receipt_id);
  assert.equal((await one.act(view, apply)).status, 409, 'a stale tab cannot confirm again');

  // Drift: the view lists the changed notes and confirm is refused.
  const two = await open();
  view = await two.answerAll();
  appendFileSync(join(two.root, 'journal/2026-11-17.md'), '\nEdição manual fictícia.\n');
  view = await two.read();
  assert.deepEqual(view.application, { status: 'blocked', reason_code: 'review-application-base-changed', changed: ['journal/2026-11-17.md'], paths: [], change_id: null });
  const drifted = await two.act(view, { type: 'apply', approved_by: 'role-owner', plan_digest: 'b'.repeat(64) });
  assert.equal(drifted.status, 409);
  assert.equal((await drifted.json()).reason_code, 'review-application-base-changed');
  assert.equal(existsSync(join(two.root, 'revisoes/2026-w47.md')), false);

  // Discard ends the session without touching the vault.
  const site = readFileSync(join(two.root, 'projects/site-ficticio.md'), 'utf8');
  const discarded = await (await two.act(view, { type: 'discard', approved_by: 'role-owner' })).json();
  assert.equal(discarded.state, 'discarded');
  assert.equal(discarded.application.status, 'discarded');
  assert.equal(discarded.application.receipt.outcome, 'discarded');
  assert.equal(readFileSync(join(two.root, 'projects/site-ficticio.md'), 'utf8'), site);
  console.log('✓ confirmação da revisão: aplica com recibo, recusa aba velha e digest velho, mostra deriva e descarta');
} finally {
  for (const instance of instances) await new Promise(resolve => instance.server.close(resolve));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
}
