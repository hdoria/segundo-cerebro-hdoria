#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import {
  REVIEW_DRAFT_STATES, REVIEW_DRAFT_TRANSITIONS, buildReviewDraft, fillReviewDraftSlots, reviewDecisionsRecord, withReviewDecisions, hashVaultNote, isReviewDraftRef, listReviewDraftKeys,
  pendingReviewDraftQuestions, readReviewDraft, resolveReviewDraftChanges, reviewDraftBaseDrift,
  reviewDraftPath, reviewDraftSteps, transitionReviewDraft, validateReviewDraft, writeReviewDraft,
} from './lib/review-draft.mjs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const example = json('../protocol/examples/review-draft.v1.json');
const systemExample = json('../protocol/examples/system-contract.v2.json');
const contract = {
  ...systemExample, system_id: 'revisao-semanal', version: '0.1.0',
  eval: { ...systemExample.eval, human_questions: ['o foco da semana mudou?'] },
};
const clone = () => structuredClone(example);
const at = '2026-11-22T20:00:00.000Z';
const beforeExpiry = new Date(at);
const afterExpiry = new Date('2026-11-23T03:00:00.000Z');
const sha = value => createHash('sha256').update(value).digest('hex');
const refuses = (draft, pattern, options = { contract }) => {
  const errors = validateReviewDraft(draft, options);
  assert(errors.some(error => pattern.test(error)), `esperava ${pattern} em ${JSON.stringify(errors)}`);
};
function answeredDraft() {
  const draft = clone();
  draft.state = 'in_review';
  draft.answers = {
    foco: { option_id: 'nao', answered_at: at },
    'projetos-parados': { items: { 'site-ficticio': 'pausar' }, answered_at: at },
    prioridades: { text: '- Revisar a proposta fictícia', answered_at: at },
  };
  return draft;
}

assert.deepEqual(validateReviewDraft(example), [], 'o exemplo é válido sem contrato');
assert.deepEqual(validateReviewDraft(example, { contract }), [], 'o exemplo cobre as perguntas do contrato');
assert.deepEqual(validateReviewDraft(answeredDraft(), { contract }), []);

const schema = json('../protocol/review-draft.schema.json');
assert.deepEqual(schema.properties.state.enum, REVIEW_DRAFT_STATES, 'schema e módulo têm os mesmos estados');
assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(example).sort(), 'o exemplo usa todas as chaves do envelope');

// Alvo fora do vault, com .., oculto ou privado.
for (const target of ['/etc/passwd', '../fora.md', 'projects/../../fora.md', '.cerebro/runtime/x.md', 'privado/nota.md', 'projects\\site.md', 'projects//site.md']) {
  const draft = clone(); draft.changes[1].target = target;
  refuses(draft, /target fora do vault/);
}
{
  const draft = clone(); draft.base.push({ path: '../fora.md', sha256: null });
  refuses(draft, /base\[4\]\.path fora do vault/);
}
{
  const draft = clone(); draft.changes[1].target = 'projects/outro.md';
  refuses(draft, /target não está na base/);
}
{
  const draft = clone(); draft.base[3].sha256 = 'a'.repeat(64);
  refuses(draft, /changes\[0\]\.target precisa estar ausente na base/);
}
{
  const draft = clone(); draft.changes.push({ id: 'mover', kind: 'move', target: 'revisoes/2026-w47.md', destination: 'arquivo/w47.md', reason: 'x', evidence: [{ kind: 'note', ref: 'journal/2026-11-17.md' }] });
  refuses(draft, /recebe mudanças conflitantes|precisa estar presente/);
}
assert.deepEqual(validateReviewDraft((() => {
  const draft = clone(); draft.base.push({ path: 'projetos/reunião.md', sha256: 'b'.repeat(64) });
  draft.changes[1].target = 'projetos/reunião.md'; draft.changes[2].target = 'projetos/reunião.md';
  return draft;
})(), { contract }), [], 'nome de nota com acento em NFC é aceito');

// Evidência sem referência ou fora do vault.
for (const item of [{ kind: 'note' }, { kind: 'note', ref: '' }, { kind: 'note', ref: '../x.md' }, { kind: 'task', ref: 'a.md#' }, { kind: 'event', ref: 'uid com espaço' }, { kind: 'call', ref: 'x' }, { kind: 'note', ref: 'a.md', extra: 1 }]) {
  const draft = clone(); draft.changes[0].evidence = [item];
  refuses(draft, /changes\[0\]\.evidence\[0\]/);
}
{
  const draft = clone(); draft.changes[0].evidence = [];
  refuses(draft, /changes\[0\]\.evidence precisa ter entre 1/);
}
{
  const draft = clone(); draft.questions[1].evidence = [];
  refuses(draft, /questions\[1\]\.evidence precisa ter entre 1/, { contract });
}
assert.deepEqual(validateReviewDraft((() => { const draft = clone(); draft.summary[0].evidence = [{ kind: 'event', ref: 'evento-123@agenda.exemplo' }]; return draft; })()), []);

// Perguntas do contrato: ausente, inventada, fora de ordem, contrato divergente.
{
  const draft = clone(); draft.questions.shift();
  refuses(draft, /pergunta do contrato ausente: o foco da semana mudou\?/);
  assert.deepEqual(validateReviewDraft(draft), [], 'sem contrato, a cobertura não é verificada');
}
{
  const draft = clone(); draft.questions[0].text = 'o foco mudou?';
  refuses(draft, /pergunta do contrato ausente/);
  refuses(draft, /marcada como do contrato não existe nele/);
}
{
  const draft = clone(); draft.questions = [draft.questions[1], draft.questions[0], draft.questions[2]];
  refuses(draft, /do contrato precisa vir antes das perguntas do agente/);
}
refuses(clone(), /origin diverge do System Contract/, { contract: { ...contract, version: '0.2.0' } });

// Perguntas do agente: limite configurável e só escolhem entre mudanças propostas.
{
  const draft = clone();
  for (const id of ['extra-a', 'extra-b']) {
    draft.questions.push({ id, source: 'agent', kind: 'choice', text: `Pergunta ${id}?`, allow_free_text: false,
      evidence: [{ kind: 'note', ref: 'journal/2026-11-17.md' }],
      options: [{ id: 'a', label: 'A', effect: { accept: [], reject: [] } }, { id: 'b', label: 'B', effect: { accept: [], reject: [] } }] });
  }
  refuses(draft, /perguntas do agente passam do limite de 3/);
  assert.deepEqual(validateReviewDraft(draft, { contract, maxAgentQuestions: 4 }), []);
}
{
  const draft = clone(); draft.questions[1].items[0].options[1].effect.accept = ['mudanca-nova'];
  refuses(draft, /cita mudança desconhecida mudanca-nova/);
}
{
  const draft = clone(); draft.questions[1].items[0].options[0].effect.reject = ['pausar-site'];
  refuses(draft, /precisa governar as mesmas mudanças em todas as opções/);
}
{
  const draft = clone();
  draft.questions[0].options[0].effect = { accept: ['pausar-site'], reject: [] };
  draft.questions[0].options[1].effect = { accept: [], reject: ['pausar-site'] };
  refuses(draft, /mudança pausar-site governada por mais de uma pergunta/);
}

// Slots do texto do dono.
{
  const draft = clone(); draft.changes[0].after = draft.changes[0].after.replace('<!-- cerebro:slot:prioridades -->', '');
  refuses(draft, /fills precisa de um marcador único/);
}
{
  const draft = clone(); draft.changes[0].after += '\n<!-- cerebro:slot:orfao -->\n';
  refuses(draft, /slot orfao da mudança nota-da-revisao não tem pergunta/);
}
{
  const draft = clone(); draft.changes[0].after += '\n<!-- cerebro:slot:Malformado -->\n';
  refuses(draft, /marcador de slot malformado/);
}
{
  const draft = clone(); draft.questions[2].fills.change_id = 'pausar-site';
  refuses(draft, /fills precisa apontar para mudança create ou edit/);
}
{
  const draft = answeredDraft(); draft.answers.prioridades.text = '<!-- cerebro:slot:prioridades -->';
  refuses(draft, /answers\.prioridades\.text inválido/);
}

// Entrega, respostas e estado.
{
  const draft = clone(); draft.delivery.change_id = 'pausar-site';
  refuses(draft, /delivery\.change_id precisa apontar/);
}
{
  const draft = clone(); draft.answers = { foco: { option_id: 'nao', answered_at: at } };
  refuses(draft, /rascunho preparado ainda não tem resposta/);
}
{
  const draft = answeredDraft(); draft.answers.foco.option_id = 'talvez';
  refuses(draft, /answers\.foco\.option_id desconhecida/);
  const other = answeredDraft(); other.answers.fantasma = { text: 'x', answered_at: at };
  refuses(other, /answers\.fantasma responde pergunta desconhecida/);
  const items = answeredDraft(); items.answers['projetos-parados'].text = 'nota livre';
  refuses(items, /não é aceito nesta pergunta/);
}
{
  const draft = answeredDraft(); delete draft.answers.prioridades; draft.state = 'applied';
  refuses(draft, /rascunho aplicado precisa de todas as perguntas respondidas/);
}
{
  const draft = clone(); draft.rejected_changes = ['inexistente'];
  draft.state = 'in_review';
  refuses(draft, /rejected_changes cita mudança desconhecida/);
}
refuses({ ...clone(), extra: true }, /review_draft\.extra não é permitido/);
refuses({ ...clone(), privacy: { content_shared_with_community: true, private_runtime_only: true } }, /comunidade/);
{
  const draft = clone(); draft.changes[0].after += '\nBearer abcdefghijklmnop\n';
  refuses(draft, /segredo/);
}
{
  const draft = clone(); draft.changes[1].kind = 'constructor';
  refuses(draft, /changes\[1\]\.kind inválido/);
}

// Efeitos, slots e passos.
{
  const draft = clone();
  assert.deepEqual(resolveReviewDraftChanges(draft), { 'nota-da-revisao': 'accepted', 'pausar-site': 'pending', 'encerrar-site': 'pending' });
  assert.deepEqual(pendingReviewDraftQuestions(draft), ['foco', 'projetos-parados', 'prioridades']);
  const answered = answeredDraft();
  assert.deepEqual(resolveReviewDraftChanges(answered), { 'nota-da-revisao': 'accepted', 'pausar-site': 'accepted', 'encerrar-site': 'rejected' });
  assert.deepEqual(pendingReviewDraftQuestions(answered), []);
  {
    const freeText = answeredDraft();
    freeText.questions[0].options[0].effect = { accept: ['nota-da-revisao'], reject: [] };
    freeText.questions[0].options[1].effect = { accept: [], reject: ['nota-da-revisao'] };
    freeText.answers.foco = { text: 'Outra coisa fictícia', answered_at: at };
    assert.deepEqual(validateReviewDraft(freeText, { contract }), []);
    assert.deepEqual(pendingReviewDraftQuestions(freeText), ['foco'], 'free text alone does not answer a choice');
    assert.equal(resolveReviewDraftChanges(freeText)['nota-da-revisao'], 'pending');
    assert.throws(() => transitionReviewDraft(freeText, 'applied', { now: beforeExpiry }), /review-draft-answers-pending/);
    freeText.answers.foco = { option_id: 'sim', text: 'Outra coisa fictícia', answered_at: at };
    assert.deepEqual(pendingReviewDraftQuestions(freeText), []);
    assert.equal(resolveReviewDraftChanges(freeText)['nota-da-revisao'], 'accepted');
  }
  answered.rejected_changes = ['nota-da-revisao', 'pausar-site'];
  assert.deepEqual(resolveReviewDraftChanges(answered), { 'nota-da-revisao': 'rejected', 'pausar-site': 'rejected', 'encerrar-site': 'rejected' });
  const filled = fillReviewDraftSlots(answeredDraft());
  assert.equal(filled['nota-da-revisao'], '---\ntype: Review\n---\n\n# Revisão da semana 47\n\n## Prioridades da próxima semana\n\n- Revisar a proposta fictícia\n');
  // Choices become a record for the end of the delivered note, with any free text.
  const record = reviewDecisionsRecord(answeredDraft());
  assert.equal(record, '### o foco da semana mudou?\n\n- Não, continua\n\n### O que fazer com cada projeto parado?\n\n- Site fictício: Pausa\n');
  const withNote = answeredDraft();
  withNote.answers.foco = { ...withNote.answers.foco, text: 'Contexto fictício\ndo dono.' };
  delete withNote.answers['projetos-parados'];
  assert.equal(reviewDecisionsRecord(withNote), '### o foco da semana mudou?\n\n- Não, continua\n\nContexto fictício\ndo dono.\n');
  assert.equal(reviewDecisionsRecord(clone()), '', 'nothing answered, nothing recorded');
  assert.equal(withReviewDecisions('# Nota\n\n- a', ''), '# Nota\n\n- a');
  assert.equal(withReviewDecisions('# Nota\n\n- a', '### P?\n\n- x\n'), '# Nota\n\n- a\n\n## Respostas do dono\n\n### P?\n\n- x\n');
  assert.equal(
    withReviewDecisions('# Nota\n\n## Respostas do dono\n\n### Antiga\n\nresposta\n\n## Depois\n\n- b\n', '### P?\n\n- x\n'),
    '# Nota\n\n## Respostas do dono\n\n### Antiga\n\nresposta\n\n### P?\n\n- x\n\n## Depois\n\n- b\n',
    'the record closes an existing answers section, before the next section');
  const slotted = clone();
  slotted.questions[0].options[0].label = `Sim ${'<!-- cerebro:slot:x -->'}`;
  assert(validateReviewDraft(slotted, { contract }).some(error => error.includes('label inválido')), 'labels never carry a slot marker');
  assert.equal('pausar-site' in filled, false, 'mark não tem conteúdo de nota');
  assert.deepEqual(reviewDraftSteps(draft), [
    { kind: 'summary' },
    { kind: 'choice', question_id: 'foco' },
    { kind: 'items', question_id: 'projetos-parados' },
    { kind: 'text', question_id: 'prioridades' },
    { kind: 'final-review' },
  ]);
  assert.deepEqual(reviewDraftSteps({ ...draft, summary: [], questions: [] }), [{ kind: 'final-review' }]);
}

// Transições: tabela completa antes do vencimento (vencer exige o prazo passado).
const allowedBeforeExpiry = new Set(['prepared>in_review', 'prepared>discarded', 'in_review>applied', 'in_review>discarded', 'expired>discarded']);
const inState = state => ({ ...(state === 'prepared' ? clone() : answeredDraft()), state });
for (const from of REVIEW_DRAFT_STATES) {
  for (const to of REVIEW_DRAFT_STATES) {
    if (from === to) continue;
    const attempt = () => transitionReviewDraft(inState(from), to, { now: beforeExpiry });
    if (allowedBeforeExpiry.has(`${from}>${to}`)) assert.equal(attempt().state, to, `${from} → ${to}`);
    else assert.throws(attempt, /review-draft-transition-invalid/, `${from} → ${to} recusado`);
  }
}
assert.deepEqual(REVIEW_DRAFT_TRANSITIONS, {
  prepared: ['in_review', 'discarded', 'expired'], in_review: ['applied', 'discarded', 'expired'],
  expired: ['discarded'], applied: [], discarded: [],
}, 'aplicado e descartado são finais; vencido só descarta');
assert.throws(() => transitionReviewDraft(inState('prepared'), 'in_review', { now: afterExpiry }), /review-draft-transition-invalid/, 'vencido não abre sessão');
assert.throws(() => transitionReviewDraft(inState('in_review'), 'applied', { now: afterExpiry }), /review-draft-transition-invalid/, 'vencido não aplica');
assert.equal(transitionReviewDraft(inState('in_review'), 'expired', { now: afterExpiry }).state, 'expired');
assert.equal(transitionReviewDraft(inState('prepared'), 'discarded', { now: afterExpiry }).state, 'discarded', 'vencido ainda descarta');
{
  const pending = answeredDraft(); delete pending.answers.prioridades;
  assert.throws(() => transitionReviewDraft(pending, 'applied', { now: beforeExpiry }), /review-draft-answers-pending/);
}

// Arquivo em runtime privado: ida e volta, hash da base e guardas de escrita.
const root = mkdtempSync(join(tmpdir(), 'review-draft-'));
const put = (ref, text) => { mkdirSync(dirname(join(root, ref)), { recursive: true }); writeFileSync(join(root, ref), text); };
try {
  put('journal/2026-11-17.md', '# Daily fictícia 17\n');
  put('journal/2026-11-20.md', '# Daily fictícia 20\n');
  put('projects/site-ficticio.md', '---\nstatus: Active\nupdated: 2026-11-02\n---\n\n# Site fictício\n');
  for (const entry of example.base) assert.equal(hashVaultNote(root, entry.path), entry.sha256, `hash de ${entry.path}`);
  assert.deepEqual(reviewDraftBaseDrift(root, example), []);

  const key = example.origin;
  assert.equal(readReviewDraft(root, key, { contract }), null, 'sem arquivo, nada a ler');
  assert.deepEqual(listReviewDraftKeys(root), [], 'sem pasta de rascunhos, nada a listar');
  assert.throws(() => readReviewDraft(root, key), /review-draft-contract-required/);
  assert.throws(() => writeReviewDraft(root, answeredDraft(), { contract, now: beforeExpiry }), /review-draft-transition-invalid/, 'arquivo novo nasce preparado');
  const first = writeReviewDraft(root, example, { contract, expectedSha256: null, now: beforeExpiry });
  assert.equal(first.written, true);
  put(relative(root, join(dirname(first.path), 'copia-fora-do-lugar.json')), readFileSync(first.path, 'utf8'));
  put(relative(root, join(dirname(first.path), 'quebrado.json')), '{');
  assert.deepEqual(listReviewDraftKeys(root), [{ routine_id: key.routine_id, window: key.window }], 'lista só o arquivo que a própria origem aponta');
  assert.deepEqual(readReviewDraft(root, listReviewDraftKeys(root)[0], { contract }).draft, example, 'a chave listada lê o rascunho de volta');
  rmSync(join(dirname(first.path), 'copia-fora-do-lugar.json'));
  rmSync(join(dirname(first.path), 'quebrado.json'));
  const stored = readReviewDraft(root, key, { contract });
  assert.deepEqual(stored.draft, example, 'ida e volta preserva o rascunho');
  assert.equal(stored.sha256, first.sha256);
  assert.equal(stored.sha256, sha(readFileSync(first.path)));
  assert.equal(statSync(first.path).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(first.path)).mode & 0o777, 0o700);
  const relativePath = relative(root, first.path);
  assert(relativePath.startsWith('.cerebro/runtime/review-drafts/revisao-semanal/'), relativePath);
  const privateIgnore = readFileSync(new URL('../.cerebro/private-ignore.manifest', import.meta.url), 'utf8').split('\n');
  assert(privateIgnore.includes('.cerebro/runtime'), 'o manifesto privado mantém o runtime fora do Git');
  const layout = json('../.cerebro/layout.json');
  assert.equal(layout.reviewDrafts, '.cerebro/runtime/review-drafts', 'o layout registra a casa dos rascunhos');
  assert.equal(writeReviewDraft(root, example, { contract, now: beforeExpiry }).written, false, 'regravar igual é idempotente');

  const answered = answeredDraft();
  assert.throws(() => writeReviewDraft(root, answered, { contract, expectedSha256: 'f'.repeat(64), now: beforeExpiry }), /review-draft-changed/);
  const second = writeReviewDraft(root, answered, { contract, expectedSha256: stored.sha256, now: beforeExpiry });
  assert.equal(readReviewDraft(root, key, { contract }).draft.state, 'in_review');
  const tampered = answeredDraft(); tampered.changes[1].reason = 'Motivo trocado depois do preparo.';
  assert.throws(() => writeReviewDraft(root, tampered, { contract, now: beforeExpiry }), /review-draft-prepared-content-immutable/);
  assert.throws(() => writeReviewDraft(root, { ...answered, answers: { ...answered.answers, foco: { option_id: 'sim', answered_at: at } } }, { contract, now: afterExpiry }), /review-draft-expired/, 'vencido não aceita resposta nova');

  const staleTab = { ...clone(), draft_id: 'review-draft-older', origin: { ...example.origin, prepared_at: '2026-11-22T18:00:00.000Z' } };
  assert.throws(() => writeReviewDraft(root, staleTab, { contract, now: beforeExpiry }), /review-draft-stale/, 'preparo mais antigo não substitui o atual');
  const reprepared = { ...clone(), draft_id: 'review-draft-newer', origin: { ...example.origin, prepared_at: '2026-11-22T21:00:00.000Z' } };
  const third = writeReviewDraft(root, reprepared, { contract, expectedSha256: second.sha256, now: beforeExpiry });
  assert.equal(readReviewDraft(root, key, { contract }).draft.draft_id, 'review-draft-newer', 'preparar de novo substitui o rascunho em revisão');

  const reviewing = { ...answeredDraft(), draft_id: 'review-draft-newer', origin: reprepared.origin };
  writeReviewDraft(root, reviewing, { contract, expectedSha256: third.sha256, now: beforeExpiry });
  const applied = transitionReviewDraft(reviewing, 'applied', { now: beforeExpiry });
  writeReviewDraft(root, applied, { contract, now: beforeExpiry });
  assert.equal(writeReviewDraft(root, applied, { contract, now: beforeExpiry }).written, false, 'confirmar duas vezes grava uma vez');
  assert.throws(() => writeReviewDraft(root, { ...applied, state: 'discarded' }, { contract, now: beforeExpiry }), /review-draft-final/);
  const afterApply = { ...clone(), draft_id: 'review-draft-latest', origin: { ...example.origin, prepared_at: '2026-11-22T22:00:00.000Z' } };
  assert.throws(() => writeReviewDraft(root, afterApply, { contract, now: beforeExpiry }), /review-draft-already-applied/, 'janela aplicada não reaplica');

  put('journal/2026-11-20.md', '# Daily fictícia 20, editada\n');
  assert.deepEqual(reviewDraftBaseDrift(root, example).map(entry => entry.path), ['journal/2026-11-20.md'], 'nota editada depois do preparo aparece como divergência');

  // Symlink em qualquer componente do caminho é recusado contra a raiz.
  mkdirSync(join(root, 'fora'), { recursive: true });
  writeFileSync(join(root, 'fora', 'site-ficticio.md'), '# fora\n');
  rmSync(join(root, 'projects'), { recursive: true });
  symlinkSync(join(root, 'fora'), join(root, 'projects'));
  assert.throws(() => hashVaultNote(root, 'projects/site-ficticio.md'), /review-draft-symlink-blocked/);
  refuses(example, /projects\/site-ficticio\.md: review-draft-symlink-blocked/, { contract, root });
  assert.throws(() => hashVaultNote(root, '../fora.md'), /review-draft-path-invalid/);

  put('.cerebro/layout.json', JSON.stringify({ reviewDrafts: 'revisoes-privadas' }));
  assert.throws(() => reviewDraftPath(root, key), /review-draft-layout-not-private/, 'rascunho nunca sai do runtime privado');
} finally {
  rmSync(root, { recursive: true, force: true });
}

// O motor monta o rascunho: origem, base e estado são dele; pergunta do contrato omitida vira slot.
const buildRoot = mkdtempSync(join(tmpdir(), 'review-draft-build-'));
try {
  const notes = { 'journal/2026-11-17.md': '# Daily 17\n', 'journal/2026-11-20.md': '# Daily 20\n', 'projects/site-ficticio.md': '---\nstatus: Active\n---\n' };
  for (const [ref, text] of Object.entries(notes)) { mkdirSync(dirname(join(buildRoot, ref)), { recursive: true }); writeFileSync(join(buildRoot, ref), text); }
  const options = { contract, origin: example.origin, draftId: 'review-draft-built' };
  const payload = () => ({ read: Object.keys(notes), summary: example.summary, delivery: example.delivery, changes: example.changes, questions: example.questions });

  const kept = buildReviewDraft(buildRoot, payload(), options);
  assert.deepEqual(validateReviewDraft(kept, { contract, root: buildRoot }), []);
  assert.deepEqual(kept.questions, example.questions, 'pergunta do contrato enviada pelo modelo fica como veio');
  assert.deepEqual(kept.changes, example.changes);
  assert.deepEqual(kept.base, [...Object.entries(notes).map(([path, text]) => ({ path, sha256: sha(text) })), { path: 'revisoes/2026-w47.md', sha256: null }]);
  assert.deepEqual([kept.state, kept.answers, kept.rejected_changes, kept.draft_id, kept.origin], ['prepared', {}, [], 'review-draft-built', example.origin]);

  const omitted = payload();
  omitted.questions = example.questions.filter(question => question.source === 'agent').map(question => (question.id === 'prioridades' ? { ...question, id: 'contrato-1' } : question));
  const built = buildReviewDraft(buildRoot, omitted, options);
  assert.deepEqual(validateReviewDraft(built, { contract, root: buildRoot }), []);
  const added = built.questions[0];
  assert.deepEqual(added, { id: 'contrato-1-2', source: 'contract', kind: 'text', text: 'o foco da semana mudou?', evidence: [], fills: { change_id: 'nota-da-revisao', slot_id: 'contrato-1-2' } }, 'id novo não colide com pergunta do modelo');
  assert(built.changes[0].after.endsWith(`\n## Respostas do dono\n\n### o foco da semana mudou?\n\n<!-- cerebro:slot:contrato-1-2 -->\n`));
  assert.equal(example.changes[0].after.includes('Respostas do dono'), false, 'o payload original não é alterado');

  for (const broken of [{ ...payload(), base: [] }, (({ read, ...rest }) => rest)(payload()), { ...payload(), changes: 'nada' }, null]) {
    assert.throws(() => buildReviewDraft(buildRoot, broken, options), /review-draft-payload-invalid/);
  }
  assert.throws(() => buildReviewDraft(buildRoot, { ...payload(), read: ['.cerebro/runtime/x.md'] }, options), /review-draft-path-invalid/);

  const draftPath = reviewDraftPath(buildRoot, example.origin);
  assert.equal(isReviewDraftRef(buildRoot, relative(buildRoot, draftPath)), true);
  assert.equal(isReviewDraftRef(buildRoot, '.cerebro/runtime/outputs/routines/run.md'), false);
} finally {
  rmSync(buildRoot, { recursive: true, force: true });
}

console.log('✓ Rascunho de revisão: validação, transições, arquivo privado e montagem pelo motor');
