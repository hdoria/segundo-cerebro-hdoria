#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { answerOf, changeStatusOf, createReviewSessionController } from '../console/ui/review-session-state.js';
import { reduceReviewSession, reviewSessionView } from './lib/review-session.mjs';
import { PREPARED_NOW, reviewDraftExample } from '../tests/fixtures/review-session/build.mjs';

const routine = { name: 'Revisão semanal' };
const hash = draft => createHash('sha256').update(JSON.stringify(draft)).digest('hex');

// In-memory stand-in for the local API, with the same rules as the server.
function fakeServer({ now = PREPARED_NOW } = {}) {
  let draft = reviewDraftExample();
  const calls = [];
  let hold = null;
  const view = () => reviewSessionView({ draft, sha256: hash(draft), routine }, { now });
  return {
    calls,
    pause() { let release; hold = new Promise(resolve => { release = resolve; }); return () => { hold = null; release(); }; },
    edit(change) { draft = change(draft); },
    load: async () => view(),
    async save({ expected_sha256, action }) {
      calls.push(structuredClone(action));
      if (hold) await hold;
      if (expected_sha256 !== hash(draft)) throw new Error('review-draft-changed');
      draft = reduceReviewSession(draft, JSON.parse(JSON.stringify(action)), { now });
      return view();
    },
    get draft() { return draft; },
  };
}
const setup = options => {
  const server = fakeServer(options);
  const controller = createReviewSessionController({ key: { routine_id: 'revisao-semanal' }, load: server.load, save: payload => server.save(payload) });
  return { server, controller };
};
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

{
  const { server, controller } = setup();
  await controller.start();
  assert.equal(controller.getState().step, 0, 'rascunho preparado abre no resumo');
  controller.next();
  assert.equal(controller.getState().step, 1);
  assert.equal(server.calls.length, 0, 'passar pelo resumo não grava nada');

  const release = server.pause();
  controller.choose('foco', { option_id: 'sim' });
  controller.choose('foco', { option_id: 'nao' });
  controller.choose('foco', { option_id: 'sim' });
  assert.equal(answerOf(controller.getState(), 'foco').option_id, 'sim', 'a tela mostra a escolha antes da resposta do servidor');
  release();
  await controller.leave();
  assert.deepEqual(server.calls.map(call => call.answer.option_id), ['sim', 'sim'], 'cliques seguidos viram uma gravação em voo e a última escolha');
  assert.equal(server.draft.answers.foco.option_id, 'sim');
  assert.equal(server.draft.state, 'in_review');

  controller.type('foco', 'Mudou para o cardápio de verão.');
  assert.equal(answerOf(controller.getState(), 'foco').text, 'Mudou para o cardápio de verão.');
  assert.equal(server.calls.length, 2, 'digitar não grava a cada tecla');
  controller.next();
  await controller.leave();
  assert.deepEqual(server.draft.answers.foco, { option_id: 'sim', text: 'Mudou para o cardápio de verão.', answered_at: PREPARED_NOW.toISOString() }, 'sair do passo grava o texto junto com a opção');

  controller.choose('projetos-parados', { items: { 'site-ficticio': 'encerrar' } });
  await controller.leave();
  controller.next();
  assert.equal(controller.getState().step, 3);
  controller.back();
  assert.equal(controller.getState().step, 2);
  await controller.leave();
  assert.equal(server.draft.answers.prioridades, undefined, 'voltar de um texto não tocado não aceita o rascunho do agente');
  controller.next();
  controller.next();
  await controller.leave();
  assert.equal(server.draft.answers.prioridades.text, '- Fechar o orçamento fictício', 'avançar aceita o texto que o agente preencheu');
  assert.equal(controller.getState().step, 4);
  assert.deepEqual(controller.getState().view.pending_questions, []);

  assert.equal(changeStatusOf(controller.getState(), 'encerrar-site').status, 'accepted');
  controller.reject('encerrar-site', true);
  assert.equal(changeStatusOf(controller.getState(), 'encerrar-site').status, 'rejected', 'a recusa aparece antes da resposta do servidor');
  await controller.leave();
  assert.deepEqual(server.draft.rejected_changes, ['encerrar-site']);
  controller.reject('encerrar-site', false);
  await controller.leave();
  assert.equal(changeStatusOf(controller.getState(), 'encerrar-site').status, 'accepted', 'desfazer a recusa volta ao efeito da resposta');
  controller.goTo(1);
  assert.equal(answerOf(controller.getState(), 'foco').text, 'Mudou para o cardápio de verão.', 'voltar não perde resposta');
}

{
  const { server, controller } = setup();
  server.edit(draft => ({ ...draft, state: 'in_review', answers: { foco: { option_id: 'nao', answered_at: PREPARED_NOW.toISOString() } } }));
  await controller.start();
  assert.equal(controller.getState().step, 2, 'retoma na primeira pergunta pendente');
  server.edit(draft => ({ ...draft, answers: { ...draft.answers, foco: { option_id: 'sim', answered_at: PREPARED_NOW.toISOString() } } }));
  controller.choose('projetos-parados', { items: { 'site-ficticio': 'pausar' } });
  await controller.leave();
  assert.equal(controller.getState().conflict, true, 'outra aba gravou antes: a tela para no conflito');
  const calls = server.calls.length;
  controller.choose('projetos-parados', { items: { 'site-ficticio': 'manter' } });
  await settle();
  assert.equal(server.calls.length, calls, 'em conflito nada mais é enviado');
  await controller.reload();
  assert.equal(controller.getState().conflict, false);
  assert.equal(controller.getState().step, 2, 'recarregar mantém o passo');
  assert.equal(answerOf(controller.getState(), 'foco').option_id, 'sim', 'recarregar mostra o que a outra aba gravou');
}

{
  const { server, controller } = setup({ now: new Date('2026-11-23T04:00:00.000Z') });
  await controller.start();
  assert.equal(controller.getState().view.state, 'expired');
  controller.choose('foco', { option_id: 'sim' });
  controller.type('foco', 'tarde demais');
  controller.next();
  await controller.leave();
  assert.equal(server.calls.length, 0, 'rascunho vencido não envia resposta');
}

{
  const { server, controller } = setup();
  await controller.start();
  controller.goTo(3);
  controller.type('prioridades', '- Texto que não pode sumir');
  const save = server.save;
  server.save = async () => { throw new Error('request-failed'); };
  controller.next();
  await controller.leave();
  assert.equal(controller.getState().error, 'request-failed');
  assert.equal(answerOf(controller.getState(), 'prioridades').text, '- Texto que não pode sumir', 'falha de rede devolve o texto ao campo');
  server.save = save;
  controller.goTo(3);
  await controller.leave();
  assert.equal(server.draft.answers.prioridades.text, '- Texto que não pode sumir', 'sair do passo de novo reenvia o texto');
}

{
  const { server, controller } = setup();
  await controller.start();
  controller.goTo(3);
  const release = server.pause();
  controller.type('prioridades', 'abc');
  controller.back();
  controller.goTo(3);
  controller.type('prioridades', '');
  controller.back();
  release();
  await controller.leave();
  assert.equal(server.draft.answers.prioridades, undefined, 'apagar o texto vence a gravação anterior ainda na fila');
}

{
  let loads = 0;
  const controller = createReviewSessionController({
    key: {}, load: async () => { loads += 1; return reviewSessionView({ draft: reviewDraftExample(), sha256: 'a'.repeat(64), routine }, { now: loads > 1 ? new Date('2026-11-23T04:00:00.000Z') : PREPARED_NOW }); },
    save: async () => { throw new Error('review-draft-expired'); },
  });
  await controller.start();
  controller.choose('foco', { option_id: 'sim' });
  await controller.leave();
  assert.equal(controller.getState().view.state, 'expired', 'vencer no meio da sessão recarrega o rascunho só para leitura');
  assert.equal(controller.getState().error, 'review-draft-expired');
}

{
  const { server, controller } = setup();
  const real = server.save;
  const shas = [];
  server.save = async payload => {
    shas.push([payload.action.type, payload.expected_sha256]);
    if (payload.action.type !== 'apply') return real(payload);
    server.calls.push(structuredClone(payload.action));
    if (payload.expected_sha256 !== hash(server.draft)) throw new Error('review-draft-changed');
    server.edit(draft => ({ ...draft, state: 'applied' }));
    return server.load();
  };
  await controller.start();
  const release = server.pause();
  controller.choose('foco', { option_id: 'sim' });
  const deciding = controller.decide({ type: 'apply', approved_by: 'role-owner', plan_digest: 'c'.repeat(64) });
  release();
  await deciding;
  assert.deepEqual(server.calls.map(call => call.type), ['answer', 'apply'], 'a decisão espera a resposta em voo');
  assert.equal(shas[1][1], hash({ ...server.draft, state: 'in_review' }), 'a decisão vai com o hash da vista depois da resposta');
  assert.equal(controller.getState().view.state, 'applied');
  assert.equal(controller.getState().announcement, 'Alterações gravadas no vault.');
}

{
  let loads = 0;
  const prepared = [];
  let reopened = 0;
  const controller = createReviewSessionController({
    key: { routine_id: 'revisao-semanal' },
    load: async () => { loads += 1; return reviewSessionView({ draft: reviewDraftExample(), sha256: 'a'.repeat(64), routine }, { now: PREPARED_NOW }); },
    save: async () => { throw new Error('review-application-base-changed'); },
    prepare: async key => { prepared.push(key.routine_id); },
    onPrepared: () => { reopened += 1; },
  });
  await controller.start();
  await controller.decide({ type: 'apply', approved_by: 'role-owner', plan_digest: 'c'.repeat(64) });
  assert.equal(loads, 2, 'base que mudou recarrega a vista para mostrar a deriva');
  assert.equal(controller.getState().error, 'review-application-base-changed');
  assert.equal(controller.getState().deciding, null);
  assert.equal(controller.canPrepare(), true);
  await controller.prepareAgain();
  assert.deepEqual(prepared, ['revisao-semanal'], 'preparar de novo roda a rotina da sessão');
  assert.equal(reopened, 1);
}

{
  // An interrupted write may have changed notes: the text never says nothing
  // was touched, and the alert shows in every state, closed drafts included.
  const source = readFileSync(new URL('../console/ui/review-session.jsx', import.meta.url), 'utf8');
  const message = code => new RegExp(`'review-application-${code}': '([^']+)'`).exec(source)?.[1] || '';
  for (const code of ['recovery-required', 'recovery-conflict']) {
    assert.ok(message(code), `${code} tem texto próprio`);
    assert.doesNotMatch(message(code), /Nada foi tocado|Nada mudou/, `${code} não promete que nada mudou`);
    assert.doesNotMatch(message(code), /[\u2014\u2013]/, `${code} sem travessão`);
  }
  assert.match(message('recovery-required'), /podem já ter mudado/);
  assert.match(message('recovery-conflict'), /prepare a revisão de novo ou descarte/);
  assert.match(source, /function Notice\(props\) \{\n[^\n]*\n[^\n]*\n[^\n]*<RecoveryNotice [^\n]*<StateNotice /, 'o aviso de gravação interrompida vem antes do aviso de estado, em qualquer estado');
}

console.log('✓ sessão de revisão no cliente: fila única com sha, retomada, voltar sem perder resposta, conflito, vencido, decisão e preparar de novo');
