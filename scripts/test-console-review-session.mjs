#!/usr/bin/env node
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { createConsoleServer } from './console-server.mjs';
import { reviewDraftPath } from './lib/review-draft.mjs';
import { reduceReviewSession } from './lib/review-session.mjs';
import { EXPIRED_NOW, PREPARED_NOW, buildReviewSessionFixture } from '../tests/fixtures/review-session/build.mjs';

const root = mkdtempSync(join(tmpdir(), 'fictional-review-session-'));
const vaultFiles = () => {
  const files = {};
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { if (entry.name !== '.cerebro') walk(path); } else files[relative(root, path)] = readFileSync(path, 'utf8');
    }
  };
  walk(root);
  return files;
};

async function open(clock) {
  const instance = createConsoleServer({ root, clock: () => clock, spawn: () => { throw new Error('model-must-not-run'); } });
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${instance.server.address().port}`;
  const page = await fetch(`${base}/revisao?rotina=revisao-semanal`);
  assert.equal(page.status, 200, 'a rota própria da sessão serve o Console');
  assert.match(await page.text(), /<html/i);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const { csrf_token: csrf } = await (await fetch(`${base}/api/session`, { headers: { Cookie: cookie } })).json();
  const get = ref => fetch(base + ref, { headers: { Cookie: cookie } });
  const post = (ref, payload, headers = {}) => fetch(base + ref, {
    method: 'POST', body: JSON.stringify({ confirm: true, ...payload }),
    headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/json', 'X-Cerebro-CSRF': csrf, ...headers },
  });
  return { instance, base, get, post };
}

let console1, console2;
try {
  const { draft } = buildReviewSessionFixture(root);
  const window = draft.origin.window;
  const query = `?start=${encodeURIComponent(window.start)}&end=${encodeURIComponent(window.end)}`;
  const vaultBefore = vaultFiles();
  console1 = await open(PREPARED_NOW);
  const { get, post, base } = console1;
  const read = async () => (await get(`/api/review-drafts/revisao-semanal${query}`)).json();
  const answer = (view, question_id, value) => post('/api/review-drafts/revisao-semanal/session', {
    start: window.start, end: window.end, expected_sha256: view.sha256, action: { type: 'answer', question_id, answer: value },
  });
  const reject = (view, change_id, rejected) => post('/api/review-drafts/revisao-semanal/session', {
    start: window.start, end: window.end, expected_sha256: view.sha256, action: { type: 'reject', change_id, rejected },
  });

  assert.equal((await fetch(`${base}/api/review-drafts`)).status, 403, 'a lista de rascunhos exige a sessão local');
  assert.equal((await fetch(`${base}/api/review-drafts/revisao-semanal${query}`)).status, 403, 'o rascunho exige a sessão local');
  const listed = await (await get('/api/review-drafts')).json();
  assert.equal(listed.unreadable, 0);
  assert.deepEqual(listed.sessions.map(item => [item.key.routine_id, item.routine_name, item.state, item.pending_questions, item.questions]),
    [['revisao-semanal', 'Revisão semanal', 'prepared', 3, 3]], 'a tela Hoje recebe o rascunho esperando com a contagem de perguntas pendentes');
  assert.equal((await get('/api/review-drafts/revisao-semanal?start=x&end=y')).status, 400, 'janela malformada é recusada');
  assert.equal((await get('/api/review-drafts/revisao-semanal?start=2026-01-01T00:00:00.000Z&end=2026-01-02T00:00:00.000Z')).status, 404);

  let view = await read();
  assert.equal(view.state, 'prepared');
  assert.equal(view.editable, true);
  assert.deepEqual(view.steps.map(step => step.kind), ['summary', 'choice', 'items', 'text', 'final-review'], 'os passos vêm do rascunho');
  assert.equal(view.resume_step, 0, 'rascunho preparado abre no começo');
  assert.equal(view.changes.status['pausar-site'], 'pending', 'mudança governada espera resposta');

  const noCsrf = await post('/api/review-drafts/revisao-semanal/session', { start: window.start, end: window.end, expected_sha256: view.sha256, action: { type: 'answer', question_id: 'foco', answer: { option_id: 'nao' } } }, { 'X-Cerebro-CSRF': '' });
  assert.equal(noCsrf.status, 403);
  const body = { start: window.start, end: window.end, expected_sha256: view.sha256, action: { type: 'answer', question_id: 'foco', answer: { option_id: 'nao' } } };
  assert.equal((await post('/api/review-drafts/revisao-semanal/session', body, { Origin: 'http://evil.example' })).status, 403, 'outra origem não grava');
  assert.equal((await post('/api/review-drafts/revisao-semanal/session', { ...body, confirm: false })).status, 400, 'gravar exige confirm');
  const noSha = await post('/api/review-drafts/revisao-semanal/session', { ...body, expected_sha256: undefined });
  assert.equal(noSha.status, 409, 'gravar sem o hash lido é conflito');
  assert.equal((await read()).state, 'prepared', 'nenhuma das recusas acima gravou');
  assert.equal(reduceReviewSession(draft, { type: 'answer', question_id: 'foco', answer: {} }, { now: PREPARED_NOW }).state, 'prepared', 'limpar uma pergunta não começa a revisão');
  const tooLong = await answer(view, 'prioridades', { text: 'x'.repeat(4001) });
  assert.equal(tooLong.status, 400);
  assert.equal((await tooLong.json()).reason_code, 'review-draft-answer-invalid', 'texto recusado pelo validador tem erro próprio, não de contrato');
  const misplaced = { start: '2026-11-09T03:00:00.000Z', end: '2026-11-16T03:00:00.000Z' };
  const misplacedPath = reviewDraftPath(root, { routine_id: 'revisao-semanal', window: misplaced });
  mkdirSync(dirname(misplacedPath), { recursive: true });
  copyFileSync(reviewDraftPath(root, draft.origin), misplacedPath);
  assert.equal((await get(`/api/review-drafts/revisao-semanal?start=${encodeURIComponent(misplaced.start)}&end=${encodeURIComponent(misplaced.end)}`)).status, 404, 'arquivo fora do lugar da própria origem não abre');
  rmSync(misplacedPath);

  let refused = await (await reject(view, 'nota-da-revisao', true)).json();
  assert.equal(refused.state, 'in_review', 'a primeira recusa também coloca o rascunho em revisão');
  view = await (await reject(refused, 'nota-da-revisao', false)).json();
  assert.deepEqual(view.draft.rejected_changes, []);

  const stale = await answer({ sha256: 'f'.repeat(64) }, 'foco', { option_id: 'nao' });
  assert.equal(stale.status, 409, 'aba velha recebe conflito');
  assert.equal((await stale.json()).reason_code, 'review-draft-changed');
  assert.equal((await read()).sha256, view.sha256, 'o conflito não grava nada');
  assert.equal((await answer(view, 'inventada', { option_id: 'nao' })).status, 400);
  assert.equal((await answer(view, 'foco', { option_id: 'talvez' })).status, 400, 'opção fora do rascunho é recusada pelo validador');

  let response = await answer(view, 'foco', { option_id: 'nao', text: 'Seguimos no orçamento.' });
  assert.equal(response.status, 200);
  view = await response.json();
  assert.equal(view.state, 'in_review', 'a resposta mantém o rascunho em revisão');
  assert.deepEqual(view.draft.answers.foco, { option_id: 'nao', text: 'Seguimos no orçamento.', answered_at: PREPARED_NOW.toISOString() });
  assert.deepEqual(view.pending_questions, ['projetos-parados', 'prioridades']);
  assert.equal((await read()).resume_step, 2, 'sair e voltar retoma na primeira pergunta pendente');

  view = await (await answer(view, 'projetos-parados', { items: {} })).json();
  assert.equal(view.draft.answers['projetos-parados'], undefined, 'resposta vazia limpa a pergunta');
  view = await (await answer(view, 'projetos-parados', { items: { 'site-ficticio': 'pausar' } })).json();
  assert.equal(view.changes.status['pausar-site'], 'accepted');
  assert.equal(view.changes.status['encerrar-site'], 'rejected', 'a opção escolhida decide as mudanças que governa');
  view = await (await answer(view, 'prioridades', { text: '- Entregar o cardápio fictício' })).json();
  assert.match(view.changes.after['nota-da-revisao'], /- Entregar o cardápio fictício/, 'o texto do dono preenche o slot da nota');
  assert.doesNotMatch(view.changes.after['nota-da-revisao'], /cerebro:slot/);
  assert.deepEqual(view.pending_questions, []);
  assert.equal(view.resume_step, view.steps.length - 1, 'tudo respondido retoma na revisão final');

  view = await (await reject(view, 'pausar-site', true)).json();
  assert.deepEqual(view.draft.rejected_changes, ['pausar-site']);
  assert.equal(view.changes.status['pausar-site'], 'rejected', 'a recusa na revisão final vence a resposta');
  assert.equal(view.changes.status_from_answers['pausar-site'], 'accepted', 'a tela ainda sabe o que a resposta decidiu');
  view = await (await reject(view, 'pausar-site', false)).json();
  assert.deepEqual(view.draft.rejected_changes, []);
  assert.equal(view.changes.status['pausar-site'], 'accepted', 'desfazer a recusa volta ao efeito da resposta');
  view = await (await reject(view, 'nota-da-revisao', true)).json();
  assert.equal((await reject(view, 'inexistente', true)).status, 400);
  assert.equal((await post('/api/review-drafts/revisao-semanal/session', { start: window.start, end: window.end, expected_sha256: view.sha256, action: { type: 'apply' } })).status, 400, 'aplicar exige quem confirma e o digest da prévia');

  const waiting = await (await get('/api/review-drafts')).json();
  assert.deepEqual(waiting.sessions.map(item => [item.state, item.pending_questions]), [['in_review', 0]]);
  await new Promise(resolve => console1.instance.server.close(resolve)); console1 = null;

  console2 = await open(EXPIRED_NOW);
  const expired = await (await console2.get(`/api/review-drafts/revisao-semanal${query}`)).json();
  assert.equal(expired.state, 'expired', 'depois da janela o rascunho conta como vencido');
  assert.equal(expired.editable, false);
  assert.equal(expired.draft.answers.foco.option_id, 'nao', 'o vencido continua legível com as respostas');
  const late = await console2.post('/api/review-drafts/revisao-semanal/session', { start: window.start, end: window.end, expected_sha256: expired.sha256, action: { type: 'answer', question_id: 'foco', answer: { option_id: 'sim' } } });
  assert.equal(late.status, 409);
  assert.equal((await late.json()).reason_code, 'review-draft-expired', 'vencido não aceita resposta nova');
  assert.deepEqual((await (await console2.get('/api/review-drafts')).json()).sessions.map(item => item.state), ['expired']);

  assert.deepEqual(vaultFiles(), vaultBefore, 'nenhuma nota do vault muda durante a sessão');
  console.log('✓ sessão de revisão: lista, leitura, respostas, recusas, conflito, retomada e vencido sem tocar no vault');
} finally {
  for (const instance of [console1, console2]) if (instance) await new Promise(resolve => instance.instance.server.close(resolve));
  rmSync(root, { recursive: true, force: true });
}
