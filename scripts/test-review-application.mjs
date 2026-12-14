#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { registerRoutineContract, saveExecutorBinding } from './lib/routine-protocol.mjs';
import {
  buildReviewDraft, readReviewDraft, reviewDraftBaseDrift, reviewDraftPath, slotMarker, writeReviewDraft,
} from './lib/review-draft.mjs';
import {
  applyReviewApplication, discardReviewDraft, previewReviewApplication, readReviewApplicationReceipt,
  validateReviewApplicationReceipt,
} from './lib/review-application.mjs';
import { listReviewSessions, readReviewSession } from './lib/review-session.mjs';
import { prepareReviewDraft } from './lib/review-preparation.mjs';

const example = name => JSON.parse(readFileSync(new URL(`../protocol/examples/${name}`, import.meta.url), 'utf8'));
const root = mkdtempSync(join(tmpdir(), 'fictional-review-application-'));
const sha = value => createHash('sha256').update(value).digest('hex');
const at = '2026-11-22T20:00:00.000Z';
const opts = { clock: () => new Date(at) };
const owner = 'role-owner';
const put = (ref, value) => {
  mkdirSync(dirname(join(root, ref)), { recursive: true });
  writeFileSync(join(root, ref), typeof value === 'string' ? value : JSON.stringify(value));
};
const read = ref => readFileSync(join(root, ref), 'utf8');
const refuses = (action, code, check = () => {}) => assert.throws(action, error => {
  assert.equal(error.message, `review-application-${code}`);
  check(error);
  return true;
});

function vaultTreeHash() {
  const entries = [];
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const ref = relative(root, path);
      if (ref === join('.cerebro', 'runtime')) continue;
      if (entry.isDirectory()) walk(path);
      else entries.push(`${ref}:${sha(readFileSync(path))}`);
    }
  };
  walk(root);
  return sha(entries.sort().join('\n'));
}

const Q1 = 'o foco da semana mudou?';
const system = { ...example('system-contract.v2.json'), system_id: 'revisao-semanal', version: '0.1.0' };
system.eval = { ...system.eval, human_questions: [Q1] };
const routine = {
  ...example('routine-contract.v1.json'),
  routine_id: 'revisao-semanal', name: 'Revisão semanal fictícia', system_ref: 'revisao-semanal',
  executor: { binding_ref: 'executor-local', requested_model: 'padrao-da-conta', reasoning_effort: 'high' },
  context: { prompt_ref: 'prompts/revisao.md', access_requests: [] },
  permission_mode: 'workspace-write',
  destination: { kind: 'runtime-output', ref: 'routine-output' },
};
const binding = {
  ...example('executor-binding.v1.json'), binding_id: 'executor-local', adapter: 'claude-code',
  permission_profile: 'workspace-write', model_policy: { default_model: 'padrao-da-conta', allowed_models: [] },
};
const NOTES = {
  'projects/site-ficticio.md': '---\ntype: Project\nstatus: Active\nupdated: 2026-11-02\n---\n\n# Site fictício\n',
  'projects/blog-ficticio.md': '---\ntype: Project\nstatus: Active\n---\n\n# Blog fictício\n',
  'projects/secreto-ficticio.md': '---\nvisibility: private\n---\n\n# Nota fictícia restrita\n\n- item\n',
  'journal/2026-11-17.md': '# Daily fictícia\n\n- item um\n- item dois\n',
  'journal/2026-11-18.md': '# Daily fictícia de quarta\n\n- pendência fictícia\n',
  'journal/2026-11-19.md': '# Daily fictícia de quinta\n\n- pendência fictícia\n',
  'journal/2026-11-20.md': '# Daily fictícia de sexta\n\n- pendência fictícia\n',
  'ideias/rascunho-antigo.md': '# Ideia antiga fictícia\n',
};

const evidence = [{ kind: 'note', ref: 'journal/2026-11-17.md' }];
const create = (id, target, after) => ({ id, kind: 'create', target, after, reason: 'Registra a revisão fictícia.', evidence });
const edit = (id, target, before, after) => ({ id, kind: 'edit', target, before, after, reason: 'Atualiza a daily fictícia.', evidence });
const mark = (id, target, property, before, after) => ({ id, kind: 'mark', target, property, before, after, reason: 'Marca o projeto fictício.', evidence });
const move = (id, target, destination) => ({ id, kind: 'move', target, destination, reason: 'Arquiva a ideia fictícia.', evidence });
const choice = (id, governed) => ({
  id, source: 'agent', kind: 'choice', text: `Aplicar ${id}?`, allow_free_text: false, evidence,
  options: [
    { id: 'sim', label: 'Sim', effect: { accept: governed, reject: [] } },
    { id: 'nao', label: 'Não', effect: { accept: [], reject: governed } },
  ],
});
const foco = {
  id: 'foco', source: 'contract', kind: 'choice', text: Q1, allow_free_text: true, evidence: [],
  options: [
    { id: 'sim', label: 'Sim', effect: { accept: [], reject: [] } },
    { id: 'nao', label: 'Não', effect: { accept: [], reject: [] } },
  ],
};
const payload = (changes, questions = [], read = []) => ({
  read, summary: [], delivery: { change_id: changes[0].id }, changes, questions: [foco, ...questions],
});

let windows = 0;
function stage(changes, { questions = [], read = [], answers = {}, rejected = [], state = 'in_review', routineId = 'revisao-semanal', expires = '2026-11-29T21:00:00.000Z' } = {}) {
  windows += 1;
  const day = Date.UTC(2026, 9, 1) + (windows - 1) * 86_400_000;
  const window = { start: new Date(day).toISOString(), end: new Date(day + 23 * 3_600_000).toISOString() };
  const origin = {
    routine_id: routineId, routine_version: routine.version, run_id: `routine-run-${windows}`,
    system_id: 'revisao-semanal', system_version: '0.1.0', window, prepared_at: '2026-11-22T19:00:00.000Z', expires_at: expires,
  };
  const draft = buildReviewDraft(root, payload(changes, questions, read), { contract: system, origin, draftId: `review-draft-${windows}` });
  const first = writeReviewDraft(root, draft, { contract: system, now: new Date(at) });
  if (state !== 'prepared') {
    writeReviewDraft(root, { ...draft, state, answers: { foco: { option_id: 'nao', answered_at: at }, ...answers }, rejected_changes: rejected },
      { contract: system, expectedSha256: first.sha256, now: new Date(at) });
  }
  return { routine_id: routineId, window };
}
const draftOf = key => readReviewDraft(root, key, { contract: system }).draft;
const reviewDraftBaseDriftOf = key => reviewDraftBaseDrift(root, draftOf(key));
const preview = (key, extra = opts) => previewReviewApplication(root, key, extra);
const apply = (key, digest) => applyReviewApplication(root, key, { approved_by: owner, plan_digest: digest }, opts);
const journalOf = key => join(root, '.cerebro/runtime/review-applications', key.routine_id);
const pendingJournals = key => (existsSync(journalOf(key)) ? readdirSync(journalOf(key)).filter(name => !name.endsWith('.lock') && !name.endsWith('.conflict.json')) : []);

function crash(key, digest, stopAt) {
  const code = `
    import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    import { applyReviewApplication } from ${JSON.stringify(new URL('./lib/review-application.mjs', import.meta.url).href)};
    const input = JSON.parse(process.env.FICTITIOUS_REVIEW_CRASH);
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => { const value = rename(from, to); if (String(to) === input.stopAt) process.exit(73); return value; };
    syncBuiltinESMExports();
    applyReviewApplication(input.root, input.key, { approved_by: 'role-owner', plan_digest: input.digest }, { clock: () => new Date(input.at) });
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8', env: { ...process.env, FICTITIOUS_REVIEW_CRASH: JSON.stringify({ root, key, digest, stopAt, at }) },
  });
  assert.equal(child.status, 73, child.stderr);
}

// Staged drafts answer the contract choice; it is recorded right after the edited snippet.
const FOCUS_RECORD = '\n\n## Respostas do dono\n\n### o foco da semana mudou?\n\n- Não';

try {
  put('.cerebro/layout.json', { version: 3 });
  put('.cerebro/contracts/systems/revisao-semanal.json', system);
  for (const [ref, content] of Object.entries(NOTES)) put(ref, content);
  saveExecutorBinding(root, binding);
  registerRoutineContract(root, routine);
  saveExecutorBinding(root, { ...binding, binding_id: 'executor-restrito', workspace_path: 'revisoes' });
  registerRoutineContract(root, { ...routine, routine_id: 'revisao-restrita', executor: { ...routine.executor, binding_ref: 'executor-restrito' } });

  // Happy path: create with a filled slot, two edits in list order, marks,
  // a move, a refused option and a final-review refusal.
  const reviewAfter = `---\ntype: Review\n---\n\n# Revisão fictícia\n\n## Prioridades\n\n${slotMarker('prioridades')}\n`;
  const happy = stage([
    create('nota', 'revisoes/2026-w47.md', reviewAfter),
    edit('edit-1', 'journal/2026-11-17.md', '- item um', '- item um revisado'),
    edit('edit-2', 'journal/2026-11-17.md', '- item um revisado\n- item dois', '- item dois concluído'),
    mark('pausar-site', 'projects/site-ficticio.md', 'status', 'Active', 'Paused'),
    mark('revisar-site', 'projects/site-ficticio.md', 'revisado', null, '2026-w47'),
    mark('pausar-blog', 'projects/blog-ficticio.md', 'status', 'Active', 'Paused'),
    mark('marcar-revisado', 'projects/blog-ficticio.md', 'revisado', null, 'sim'),
    move('arquivar-ideia', 'ideias/rascunho-antigo.md', 'arquivo/rascunho-antigo.md'),
  ], {
    questions: [
      choice('site', ['pausar-site']), choice('blog', ['pausar-blog']),
      { id: 'prioridades', source: 'agent', kind: 'text', text: 'Quais são as prioridades?', evidence, fills: { change_id: 'nota', slot_id: 'prioridades' } },
    ],
    answers: {
      foco: { option_id: 'sim', text: 'Foco fictício mudou para o lançamento', answered_at: at },
      site: { option_id: 'sim', answered_at: at },
      blog: { option_id: 'nao', answered_at: at },
      prioridades: { text: '- Fechar a proposta fictícia', answered_at: at },
    },
    rejected: ['marcar-revisado'],
  });
  const vaultBefore = vaultTreeHash();
  const plan = preview(happy);
  assert.equal(vaultTreeHash(), vaultBefore, 'preview is read-only');
  assert.deepEqual(plan.accepted_changes, ['nota', 'edit-1', 'edit-2', 'pausar-site', 'revisar-site', 'arquivar-ideia']);
  assert.deepEqual(plan.rejected_changes, ['pausar-blog', 'marcar-revisado']);
  assert.deepEqual(plan.files.map(file => [file.path, file.operation]), [
    ['revisoes/2026-w47.md', 'create'], ['journal/2026-11-17.md', 'update'], ['projects/site-ficticio.md', 'update'],
    ['arquivo/rascunho-antigo.md', 'create'], ['ideias/rascunho-antigo.md', 'delete'],
  ], 'move source is deleted after every other write');
  assert.equal(preview(happy).plan_digest, plan.plan_digest, 'the same draft and vault give the same digest');

  const applied = apply(happy, plan.plan_digest);
  assert.equal(applied.status, 'applied');
  assert.equal(read('revisoes/2026-w47.md'), '---\ntype: Review\n---\n\n# Revisão fictícia\n\n## Prioridades\n\n- Fechar a proposta fictícia\n'
    + '\n## Respostas do dono\n\n### o foco da semana mudou?\n\n- Sim\n\nFoco fictício mudou para o lançamento\n'
    + '\n### Aplicar site?\n\n- Sim\n\n### Aplicar blog?\n\n- Não\n', 'text answer fills the slot and choices are recorded');
  assert.equal(read('journal/2026-11-17.md'), '# Daily fictícia\n\n- item dois concluído\n', 'edits on one target apply in list order');
  assert.equal(read('projects/site-ficticio.md'), '---\ntype: Project\nstatus: Paused\nupdated: 2026-11-02\nrevisado: 2026-w47\n---\n\n# Site fictício\n');
  assert.equal(read('projects/blog-ficticio.md'), NOTES['projects/blog-ficticio.md'], 'refused changes are not written');
  assert.equal(existsSync(join(root, 'ideias/rascunho-antigo.md')), false);
  assert.equal(read('arquivo/rascunho-antigo.md'), NOTES['ideias/rascunho-antigo.md'], 'move keeps the exact bytes');
  assert.equal(draftOf(happy).state, 'applied');
  assert.deepEqual(pendingJournals(happy), [], 'no journal is left after a clean apply');
  const umask = process.umask();
  const modeOf = ref => fs.statSync(join(root, ref)).mode & 0o777;
  assert.equal(modeOf('revisoes'), 0o777 & ~umask, 'a folder the apply creates gets the normal vault mode');
  assert.equal(modeOf('revisoes/2026-w47.md'), 0o666 & ~umask, 'a note the apply creates gets the normal vault mode');
  assert.equal(modeOf('arquivo/rascunho-antigo.md'), modeOf('journal/2026-11-17.md'), 'a moved note keeps the mode of the source');
  assert.equal(fs.statSync(join(root, '.cerebro/runtime/receipts/review-applications/review-draft-1.json')).mode & 0o777, 0o600, 'runtime files stay private');

  // Receipt: who, what, answers by id with free text hashed, final hash per file.
  const receipt = applied.receipt;
  assert.deepEqual(validateReviewApplicationReceipt(receipt), []);
  const schema = JSON.parse(readFileSync(new URL('../protocol/review-application-receipt.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(receipt).sort(), 'schema and receipt carry the same keys');
  assert.deepEqual(validateReviewApplicationReceipt(example('review-application-receipt.v1.json')), []);
  assert.deepEqual(readReviewApplicationReceipt(root, 'review-draft-1'), receipt);
  assert.equal(receipt.outcome, 'applied');
  assert.equal(receipt.approved_by, owner);
  assert.equal(receipt.draft_id, 'review-draft-1');
  assert.equal(receipt.draft_sha256, sha(readFileSync(reviewDraftPath(root, happy))), 'receipt binds the final draft bytes');
  assert.equal(receipt.plan_digest, plan.plan_digest);
  assert.deepEqual(receipt.accepted_changes, plan.accepted_changes);
  assert.deepEqual(receipt.rejected_changes, ['pausar-blog', 'marcar-revisado']);
  assert.deepEqual(receipt.answers, {
    foco: { answered_at: at, option_id: 'sim', text_sha256: sha('Foco fictício mudou para o lançamento') },
    site: { answered_at: at, option_id: 'sim' },
    blog: { answered_at: at, option_id: 'nao' },
    prioridades: { answered_at: at, text_sha256: sha('- Fechar a proposta fictícia') },
  });
  assert.equal(JSON.stringify(receipt).includes('Fechar a proposta'), false, 'free text stays out of the receipt');
  for (const file of receipt.files) {
    assert.equal(file.after_sha256, file.operation === 'delete' ? null : sha(readFileSync(join(root, file.path))), `final hash of ${file.path}`);
  }
  assert.equal(receipt.files.find(file => file.path === 'journal/2026-11-17.md').before_sha256, sha(NOTES['journal/2026-11-17.md']));

  // Idempotency: confirming again applies nothing and returns the same receipt.
  const afterApply = vaultTreeHash();
  const again = apply(happy, plan.plan_digest);
  assert.equal(again.status, 'already-applied');
  assert.equal(again.receipt.receipt_id, receipt.receipt_id);
  assert.equal(apply(happy, 'f'.repeat(64)).receipt.receipt_id, receipt.receipt_id, 'an applied draft answers with its receipt for any digest');
  assert.equal(vaultTreeHash(), afterApply);
  refuses(() => preview(happy), 'already-applied');
  refuses(() => discardReviewDraft(root, happy, { approved_by: owner }, opts), 'already-applied');

  // Drift in any base note, even one no change touches, blocks everything.
  const drift = stage([create('nota', 'revisoes/2026-w48.md', '# Revisão fictícia\n')], { read: ['projects/blog-ficticio.md'] });
  const driftPlan = preview(drift);
  put('projects/blog-ficticio.md', `${NOTES['projects/blog-ficticio.md']}\nEdição manual fictícia.\n`);
  refuses(() => preview(drift), 'base-changed', error => assert.deepEqual(error.changed, ['projects/blog-ficticio.md']));
  refuses(() => apply(drift, driftPlan.plan_digest), 'base-changed', error => assert.deepEqual(error.changed, ['projects/blog-ficticio.md']));
  assert.equal(existsSync(join(root, 'revisoes/2026-w48.md')), false);
  assert.equal(draftOf(drift).state, 'in_review');

  // A stale digest after the owner changes an answer is refused.
  const stale = stage([create('nota', 'revisoes/2026-w49.md', '# Revisão fictícia\n')]);
  const stalePlan = preview(stale);
  const staleStored = readReviewDraft(root, stale, { contract: system });
  writeReviewDraft(root, { ...staleStored.draft, answers: { foco: { option_id: 'sim', answered_at: at } } },
    { contract: system, expectedSha256: staleStored.sha256, now: new Date(at) });
  refuses(() => apply(stale, stalePlan.plan_digest), 'preview-stale');
  assert.equal(existsSync(join(root, 'revisoes/2026-w49.md')), false);

  // Grant: the restricted routine may only write inside its workspace.
  const restricted = { routineId: 'revisao-restrita', questions: [choice('site', ['pausar-site'])] };
  const outside = stage([
    create('nota', 'revisoes/2026-w50.md', '# Revisão fictícia\n'),
    mark('pausar-site', 'projects/site-ficticio.md', 'revisao', null, 'pendente'),
  ], { ...restricted, answers: { site: { option_id: 'sim', answered_at: at } } });
  refuses(() => preview(outside), 'target-outside-grant', error => assert.deepEqual(error.paths, ['projects/site-ficticio.md']));
  const inside = stage([
    create('nota', 'revisoes/2026-w50.md', '# Revisão fictícia\n'),
    mark('pausar-site', 'projects/site-ficticio.md', 'revisao', null, 'pendente'),
  ], { ...restricted, answers: { site: { option_id: 'nao', answered_at: at } } });
  assert.deepEqual(preview(inside).files.map(file => file.path), ['revisoes/2026-w50.md'], 'a refused change outside the grant does not block');

  // Path policy: a routine writes only ordinary Markdown notes. Projected
  // entry files, canonical System notes, folders the note browser hides,
  // credential-like names and other file types are refused, for targets and
  // move destinations alike, before anything is read or written.
  for (const [ref, text] of [
    ['AGENTS.md', '# Contrato fictício\n'], ['projects/CLAUDE.md', '# Contrato fictício\n'], ['GEMINI.md', '# Contrato fictício\n'],
    ['sistema/revisao-semanal.md', '# Sistema fictício\n'], ['node_modules/pacote/leia.md', '# Pacote fictício\n'],
    ['dist/nota.md', '# Saída fictícia\n'], ['notas/api-key.md', '# Nota fictícia\n'], ['dados/planilha.csv', 'coluna,valor\n'],
  ]) {
    put(ref, text);
    const managed = stage([edit('nota', ref, text.trimEnd(), `${text.trimEnd()} revisado`)]);
    refuses(() => preview(managed), 'target-not-allowed', error => assert.deepEqual(error.paths, [ref]));
    assert.equal(read(ref), text);
  }
  put('ideias/para-mover.md', '# Ideia fictícia\n');
  const toText = stage([
    create('nota', 'revisoes/2026-w55.md', '# Revisão fictícia\n'),
    move('mover', 'ideias/para-mover.md', 'arquivo/para-mover.txt'),
  ]);
  refuses(() => preview(toText), 'target-not-allowed', error => assert.deepEqual(error.paths, ['arquivo/para-mover.txt']));
  const intoSystem = stage([create('nota', 'sistema/nova-regra.md', '# Regra fictícia\n')]);
  refuses(() => preview(intoSystem), 'target-not-allowed', error => assert.deepEqual(error.paths, ['sistema/nova-regra.md']));
  assert.equal(existsSync(join(root, 'sistema/nova-regra.md')), false);

  // A note the contract compiler selects by its `type` is refused wherever it
  // lives, before or after the change, for every kind of change; a type the
  // compiler does not select (it compares case-sensitively) is an ordinary note.
  put('notas/sys.md', '---\ntype: System\n---\n\n# Sistema fictício\n\n- regra\n');
  put('notas/fonte.md', '---\ntype:   DataSource  \n---\n\n# Fonte fictícia\n');
  put('notas/projeto.md', '---\ntype: Project\n---\n\n# Projeto fictício\n');
  for (const [label, changes, paths] of [
    ['a created Routine', [create('nota', 'notas/nova-rotina.md', '---\ntype: Routine\nstatus: Aprovada\n---\n\n# Rotina fictícia\n')], ['notas/nova-rotina.md']],
    ['an edited System', [edit('nota', 'notas/sys.md', '- regra', '- regra nova')], ['notas/sys.md']],
    ['a moved DataSource', [create('nota', 'revisoes/2026-w58.md', '# R\n'), move('mover', 'notas/fonte.md', 'arquivo/fonte.md')], ['arquivo/fonte.md', 'notas/fonte.md']],
    ['a type marked into Routine', [create('nota', 'revisoes/2026-w58.md', '# R\n'), mark('m', 'notas/projeto.md', 'type', 'Project', 'Routine')], ['notas/projeto.md']],
    ['an edit that writes a System type', [edit('nota', 'notas/projeto.md', 'type: Project', 'type: System')], ['notas/projeto.md']],
  ]) {
    const vault = vaultTreeHash();
    refuses(() => preview(stage(changes)), 'target-not-allowed', error => assert.deepEqual(error.paths, paths, label));
    assert.equal(vaultTreeHash(), vault, `${label} writes nothing`);
  }
  const lowercase = stage([create('nota', 'notas/minuscula.md', '---\ntype: routine\n---\n\n# Nota fictícia\n')]);
  assert.deepEqual(preview(lowercase).files.map(file => file.path), ['notas/minuscula.md'], 'a type the compiler does not select is an ordinary note');

  // The `sistema/` folder counts at the knowledge root the compiler reads too.
  put('.cerebro/layout.json', { version: 3, knowledgeRoot: '01-nucleo' });
  put('01-nucleo/sistema/rotinas/r.md', '# Nota de rotina fictícia\n\n- passo\n');
  const nested = stage([edit('nota', '01-nucleo/sistema/rotinas/r.md', '- passo', '- passo novo')]);
  refuses(() => preview(nested), 'target-not-allowed', error => assert.deepEqual(error.paths, ['01-nucleo/sistema/rotinas/r.md']));
  const vaultRoot = stage([create('nota', 'sistema/outra-regra.md', '# Regra fictícia\n')]);
  refuses(() => preview(vaultRoot), 'target-not-allowed', error => assert.deepEqual(error.paths, ['sistema/outra-regra.md']));
  put('.cerebro/layout.json', { version: 3 });

  // A target swapped for a symlink or a hardlink after the preview is refused
  // and nothing is written, neither the target nor what it now points to.
  for (const [kind, swap] of [['symlink', fs.symlinkSync], ['hardlink', fs.linkSync]]) {
    const ref = `manual/troca-${kind}.md`;
    const elsewhere = `manual/alvo-${kind}.md`;
    put(ref, '# Nota fictícia trocada\n\n- antes\n');
    put(elsewhere, '# Outra nota fictícia\n\n- antes\n');
    const swapped = stage([edit('nota', ref, '- antes', '- depois')]);
    const swappedPlan = preview(swapped);
    rmSync(join(root, ref));
    swap(join(root, elsewhere), join(root, ref));
    assert.throws(() => apply(swapped, swappedPlan.plan_digest), /^Error: review-application-[a-z-]+$/, `a ${kind} target is refused`);
    assert.equal(read(elsewhere), '# Outra nota fictícia\n\n- antes\n', `a ${kind} never leads the write elsewhere`);
    assert.deepEqual(pendingJournals(swapped), []);
    rmSync(join(root, ref));
    put(ref, '# Nota fictícia trocada\n\n- antes\n');
    assert.equal(draftOf(swapped).state, 'in_review');
  }

  // Private content: a note marked private is never written by a routine.
  const secret = stage([edit('nota', 'projects/secreto-ficticio.md', '- item', '- item revisado')]);
  refuses(() => preview(secret), 'content-private');
  assert.equal(read('projects/secreto-ficticio.md'), NOTES['projects/secreto-ficticio.md']);

  // State and answers gate the plan.
  const prepared = stage([create('nota', 'revisoes/2026-w51.md', '# Revisão fictícia\n')], { state: 'prepared' });
  refuses(() => preview(prepared), 'not-in-review');
  const pending = stage([create('nota', 'revisoes/2026-w52.md', '# Revisão fictícia\n'), mark('m', 'projects/blog-ficticio.md', 'revisao', null, 'sim')],
    { questions: [choice('blog', ['m'])] });
  refuses(() => preview(pending), 'answers-pending', error => assert.deepEqual(error.questions, ['blog']));
  refuses(() => preview(pending, { clock: () => new Date('2026-11-30T00:00:00.000Z') }), 'expired');
  const mismatch = stage([edit('nota', 'journal/2026-11-20.md', '- texto fictício ausente', '- novo')]);
  refuses(() => preview(mismatch), 'edit-mismatch', error => assert.equal(error.change_id, 'nota'));
  const markMismatch = stage([create('nota', 'revisoes/2026-w53.md', '# R\n'), mark('m', 'projects/site-ficticio.md', 'status', 'Active', 'Done')]);
  refuses(() => preview(markMismatch), 'mark-mismatch', error => assert.equal(error.change_id, 'm'));

  // `mark` refuses a line it would rewrite without its trailing comment, and
  // quotes any value YAML would read back as something other than that text.
  put('projects/comentado.md', '---\nstatus: Active # revisar em dezembro\n---\n\n# Projeto fictício\n');
  const commented = stage([create('nota', 'revisoes/2026-w56.md', '# R\n'), mark('m', 'projects/comentado.md', 'status', 'Active', 'Paused')]);
  refuses(() => preview(commented), 'mark-unsupported', error => assert.equal(error.change_id, 'm'));
  put('projects/tipado.md', '---\ntype: Project\nupdated: 2026-11-02\n---\n\n# Projeto tipado fictício\n');
  const typed = stage([
    create('nota', 'revisoes/2026-w57.md', '# R\n'),
    mark('data', 'projects/tipado.md', 'updated', '2026-11-02', '2026-11-30'),
    mark('numero', 'projects/tipado.md', 'prioridade', null, '42'),
    mark('decimal', 'projects/tipado.md', 'peso', null, '1.5'),
    mark('booleano', 'projects/tipado.md', 'feito', null, 'y'),
    mark('nulo', 'projects/tipado.md', 'dono', null, 'Null'),
    mark('texto', 'projects/tipado.md', 'fase', null, 'revisao 2026-w47'),
  ]);
  apply(typed, preview(typed).plan_digest);
  assert.equal(read('projects/tipado.md'), '---\ntype: Project\nupdated: 2026-11-30\nprioridade: "42"\npeso: "1.5"\nfeito: "y"\ndono: "Null"\nfase: revisao 2026-w47\n---\n\n# Projeto tipado fictício\n',
    'a new value YAML would retype is written as a quoted string, and a date stays a date');

  // A plain number, boolean or date keeps its YAML type when `after` is of the
  // same kind; a value of another kind, or a form YAML versions read apart, is text.
  put('projects/numerado.md', '---\nnum: 1\nfeito: true\nnivel: 3\nordem: 1\nmarco: 2026-11-02\n---\n\n# Projeto numerado fictício\n');
  const numbered = stage([
    create('nota', 'revisoes/2026-w59.md', '# R\n'),
    mark('num', 'projects/numerado.md', 'num', '1', '2'),
    mark('feito', 'projects/numerado.md', 'feito', 'true', 'false'),
    mark('nivel', 'projects/numerado.md', 'nivel', '3', 'alto'),
    mark('ordem', 'projects/numerado.md', 'ordem', '1', '01'),
    mark('marco', 'projects/numerado.md', 'marco', '2026-11-02', 'adiado'),
  ]);
  apply(numbered, preview(numbered).plan_digest);
  assert.equal(read('projects/numerado.md'), '---\nnum: 2\nfeito: false\nnivel: alto\nordem: "01"\nmarco: adiado\n---\n\n# Projeto numerado fictício\n');

  // Atomicity: a failure on the second file restores the first and removes
  // the folder the apply created; the draft stays in review.
  const atomic = stage([
    edit('nota', 'journal/2026-11-18.md', '- pendência fictícia', '- pendência resolvida'),
    create('nova', 'novas/2026-w47.md', '# Nota nova fictícia\n'),
  ]);
  const atomicPlan = preview(atomic);
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (String(to) === join(root, 'novas/2026-w47.md')) throw Object.assign(new Error('disco fictício cheio'), { code: 'ENOSPC' });
    return rename(from, to);
  };
  syncBuiltinESMExports();
  try {
    refuses(() => apply(atomic, atomicPlan.plan_digest), 'persistence-failed');
  } finally { fs.renameSync = rename; syncBuiltinESMExports(); }
  assert.equal(read('journal/2026-11-18.md'), NOTES['journal/2026-11-18.md'], 'first file is restored byte for byte');
  assert.equal(existsSync(join(root, 'novas')), false, 'the folder the apply created is removed');
  assert.equal(draftOf(atomic).state, 'in_review');
  assert.equal(readReviewApplicationReceipt(root, draftOf(atomic).draft_id), null);
  assert.deepEqual(pendingJournals(atomic), []);
  assert.equal(apply(atomic, atomicPlan.plan_digest).status, 'applied', 'the same confirmation succeeds once the failure is gone');
  assert.equal(read('novas/2026-w47.md'), '# Nota nova fictícia\n');

  // Crash between files: recovery rolls the uncommitted application back.
  const between = stage([
    edit('nota', 'journal/2026-11-19.md', '- pendência fictícia', '- pendência resolvida'),
    create('nova', 'semanas/2026-w47.md', '# Semana fictícia\n'),
  ]);
  const betweenPlan = preview(between);
  crash(between, betweenPlan.plan_digest, join(root, 'journal/2026-11-19.md'));
  assert.equal(read('journal/2026-11-19.md'), `# Daily fictícia de quinta\n\n- pendência resolvida${FOCUS_RECORD}\n`, 'the crash left one file written');
  assert.equal(pendingJournals(between).length, 1, 'the crash left a journal');
  assert.equal(preview(between).plan_digest, betweenPlan.plan_digest, 'recovery restores the vault the preview saw');
  assert.equal(read('journal/2026-11-19.md'), NOTES['journal/2026-11-19.md']);
  assert.equal(existsSync(join(root, 'semanas')), false);
  assert.deepEqual(pendingJournals(between), []);
  assert.equal(apply(between, betweenPlan.plan_digest).status, 'applied');

  // Crash after the commit point: recovery rolls forward and writes the receipt.
  const committed = stage([edit('nota', 'journal/2026-11-20.md', '- pendência fictícia', '- pendência resolvida')]);
  const committedPlan = preview(committed);
  crash(committed, committedPlan.plan_digest, reviewDraftPath(root, committed));
  assert.equal(draftOf(committed).state, 'applied');
  assert.equal(readReviewApplicationReceipt(root, draftOf(committed).draft_id), null, 'the crash happened before the receipt');
  const resumed = apply(committed, committedPlan.plan_digest);
  assert.equal(resumed.status, 'already-applied');
  assert.equal(resumed.receipt.files[0].after_sha256, sha(read('journal/2026-11-20.md')));
  assert.equal(read('journal/2026-11-20.md'), `# Daily fictícia de sexta\n\n- pendência resolvida${FOCUS_RECORD}\n`);
  assert.deepEqual(pendingJournals(committed), []);

  // Crash recovery also runs on the views the owner opens, not only on the
  // final decisions: an applied draft gets its receipt, and a draft that
  // expired with a half-applied vault is rolled back.
  put('manual/g.md', '# Nota G fictícia\n\n- antes\n');
  const appliedView = stage([edit('nota', 'manual/g.md', '- antes', '- depois')]);
  crash(appliedView, preview(appliedView).plan_digest, reviewDraftPath(root, appliedView));
  const opened = readReviewSession(root, appliedView, { now: new Date(at) });
  assert.equal(opened.application.status, 'applied');
  assert.equal(opened.application.receipt?.outcome, 'applied', 'opening an applied draft completes its receipt');
  assert.deepEqual(pendingJournals(appliedView), [], 'and removes the journal with its note copies');

  const late = new Date('2026-11-30T00:00:00.000Z');
  for (const surface of ['session', 'list']) {
    const ref = `manual/expira-${surface}.md`;
    put(ref, '# Nota fictícia que vence\n\n- antes\n');
    const expiring = stage([
      edit('nota', ref, '- antes', '- depois'),
      create('nova', `manual/nova-${surface}.md`, '# Nota nova fictícia\n'),
    ]);
    crash(expiring, preview(expiring).plan_digest, join(root, ref));
    assert.equal(read(ref), `# Nota fictícia que vence\n\n- depois${FOCUS_RECORD}\n`);
    if (surface === 'session') assert.equal(readReviewSession(root, expiring, { now: late }).state, 'expired');
    else assert.ok(listReviewSessions(root, { now: late }).sessions.some(item => item.key.window.start === expiring.window.start && item.state === 'expired'));
    assert.equal(read(ref), '# Nota fictícia que vence\n\n- antes\n', `the ${surface} view rolls an expired half-applied draft back`);
    assert.deepEqual(pendingJournals(expiring), []);
  }

  // The Hoje list completes an applied draft's receipt but leaves an open
  // draft for its own view, where a conflict recovery reports is shown.
  put('manual/j.md', '# Nota J fictícia\n\n- antes\n');
  const listedApplied = stage([edit('nota', 'manual/j.md', '- antes', '- depois')]);
  crash(listedApplied, preview(listedApplied).plan_digest, reviewDraftPath(root, listedApplied));
  put('manual/k.md', '# Nota K fictícia\n\n- antes\n');
  const listedOpen = stage([edit('nota', 'manual/k.md', '- antes', '- depois')]);
  crash(listedOpen, preview(listedOpen).plan_digest, join(root, 'manual/k.md'));
  listReviewSessions(root, { now: new Date(at) });
  assert.equal(readReviewApplicationReceipt(root, draftOf(listedApplied).draft_id)?.outcome, 'applied');
  const journalLeft = key => existsSync(join(journalOf(key), basename(reviewDraftPath(root, key), '.json')));
  assert.equal(journalLeft(listedApplied), false);
  assert.equal(journalLeft(listedOpen), true, 'an open draft waits for its own view');
  assert.equal(readReviewSession(root, listedOpen, { now: new Date(at) }).application.status, 'ready');
  assert.equal(read('manual/k.md'), '# Nota K fictícia\n\n- antes\n');

  // Preparing again takes the same key lock as applying, after recovery: a
  // half-applied vault is rolled back before the new draft hashes its base,
  // and an applied draft gets its receipt before the new draft is refused.
  const prepareAgain = (key, changes, n) => prepareReviewDraft(root, JSON.stringify(payload(changes)), {
    system, draftId: `review-draft-novo-${n}`,
    origin: { ...draftOf(key).origin, run_id: `routine-run-novo-${n}`, prepared_at: '2026-11-22T19:30:00.000Z' },
  });
  put('manual/h.md', '# Nota H fictícia\n\n- antes\n');
  const reprepared = stage([edit('nota', 'manual/h.md', '- antes', '- depois')]);
  crash(reprepared, preview(reprepared).plan_digest, join(root, 'manual/h.md'));
  assert.equal(prepareAgain(reprepared, [edit('nota', 'manual/h.md', '- antes', '- agora')], 1).ok, true);
  assert.equal(read('manual/h.md'), '# Nota H fictícia\n\n- antes\n', 'the interrupted apply is undone before the new draft');
  assert.deepEqual(pendingJournals(reprepared), []);
  assert.equal(draftOf(reprepared).draft_id, 'review-draft-novo-1');
  assert.deepEqual(reviewDraftBaseDriftOf(reprepared), [], 'the new draft hashed the vault recovery left');

  put('manual/i.md', '# Nota I fictícia\n\n- antes\n');
  const appliedFirst = stage([edit('nota', 'manual/i.md', '- antes', '- depois')]);
  crash(appliedFirst, preview(appliedFirst).plan_digest, reviewDraftPath(root, appliedFirst));
  const appliedId = draftOf(appliedFirst).draft_id;
  assert.equal(prepareAgain(appliedFirst, [edit('nota', 'manual/i.md', '- depois', '- agora')], 2).reason_code, 'review-draft-already-applied');
  assert.equal(readReviewApplicationReceipt(root, appliedId)?.outcome, 'applied', 'the applied draft got its receipt first');
  assert.deepEqual(pendingJournals(appliedFirst), []);

  // A manual edit of a file the apply has not reached yet: the apply undoes
  // only what it wrote, leaves the owner's note alone and can still be left.
  put('manual/a.md', '# Nota A fictícia\n\n- antes\n');
  put('manual/b.md', '# Nota B fictícia\n\n- antes\n');
  const midway = stage([
    edit('nota', 'manual/a.md', '- antes', '- depois'),
    edit('outra', 'manual/b.md', '- antes', '- depois'),
  ]);
  const midwayPlan = preview(midway);
  const renameMidway = fs.renameSync;
  fs.renameSync = (from, to) => {
    const value = renameMidway(from, to);
    if (String(to) === join(root, 'manual/a.md')) writeFileSync(join(root, 'manual/b.md'), '# Nota B fictícia\n\n- editada à mão\n');
    return value;
  };
  syncBuiltinESMExports();
  try {
    refuses(() => apply(midway, midwayPlan.plan_digest), 'base-changed', error => assert.deepEqual(error.changed, ['manual/b.md']));
  } finally { fs.renameSync = renameMidway; syncBuiltinESMExports(); }
  assert.equal(read('manual/a.md'), '# Nota A fictícia\n\n- antes\n', 'the file this apply wrote is restored');
  assert.equal(read('manual/b.md'), '# Nota B fictícia\n\n- editada à mão\n', 'the file it never wrote keeps the manual edit');
  assert.deepEqual(pendingJournals(midway), [], 'nothing is left to recover');
  refuses(() => preview(midway), 'base-changed', error => assert.deepEqual(error.changed, ['manual/b.md']));
  assert.equal(discardReviewDraft(root, midway, { approved_by: owner }, opts).status, 'discarded', 'the owner can still leave the draft');

  // Crash, then a manual edit of a file the apply never reached: recovery
  // restores the written file and leaves the other one alone.
  put('manual/c.md', '# Nota C fictícia\n\n- antes\n');
  put('manual/d.md', '# Nota D fictícia\n\n- antes\n');
  const unreached = stage([
    edit('nota', 'manual/c.md', '- antes', '- depois'),
    edit('outra', 'manual/d.md', '- antes', '- depois'),
  ]);
  crash(unreached, preview(unreached).plan_digest, join(root, 'manual/c.md'));
  put('manual/d.md', '# Nota D fictícia\n\n- editada à mão\n');
  refuses(() => preview(unreached), 'base-changed', error => assert.deepEqual(error.changed, ['manual/d.md']));
  assert.equal(read('manual/c.md'), '# Nota C fictícia\n\n- antes\n');
  assert.equal(read('manual/d.md'), '# Nota D fictícia\n\n- editada à mão\n');
  assert.deepEqual(pendingJournals(unreached), []);
  assert.equal(discardReviewDraft(root, unreached, { approved_by: owner }, opts).status, 'discarded');

  // Crash, then a manual edit of a file the apply did write: the owner's
  // edit wins, the rest is undone, and the conflict is recorded for the
  // draft, without note content, until the owner discards it.
  const conflictFileOf = key => join(journalOf(key), `${basename(reviewDraftPath(root, key), '.json')}.conflict.json`);
  const conflictView = (key, now = new Date(at)) => readReviewSession(root, key, { now }).application;
  const shownConflict = paths => ({ status: 'blocked', reason_code: 'review-application-recovery-conflict', changed: [], paths, change_id: null });
  put('manual/e.md', '# Nota E fictícia\n\n- antes\n');
  put('manual/f.md', '# Nota F fictícia\n\n- antes\n');
  const overwritten = stage([
    edit('nota', 'manual/e.md', '- antes', '- depois'),
    edit('outra', 'manual/f.md', '- antes', '- depois'),
  ]);
  crash(overwritten, preview(overwritten).plan_digest, join(root, 'manual/f.md'));
  put('manual/e.md', '# Nota E fictícia\n\n- depois\n- editada à mão\n');
  refuses(() => preview(overwritten), 'recovery-conflict', error => assert.deepEqual(error.paths, ['manual/e.md']));
  assert.equal(read('manual/e.md'), '# Nota E fictícia\n\n- depois\n- editada à mão\n', 'a manual edit is never overwritten');
  assert.equal(read('manual/f.md'), '# Nota F fictícia\n\n- antes\n', 'the untouched written file is restored');
  assert.deepEqual(pendingJournals(overwritten), []);
  assert.deepEqual(JSON.parse(readFileSync(conflictFileOf(overwritten), 'utf8')), {
    protocol_version: 1, reason_code: 'review-application-recovery-conflict', draft_id: draftOf(overwritten).draft_id, paths: ['manual/e.md'], reported: false,
  }, 'the record keeps paths and reason, never note content');
  refuses(() => preview(overwritten), 'recovery-conflict', error => assert.deepEqual(error.paths, ['manual/e.md']));
  assert.deepEqual(conflictView(overwritten), shownConflict(['manual/e.md']), 'the draft view keeps showing the conflict');
  assert.deepEqual(conflictView(overwritten), shownConflict(['manual/e.md']));
  assert.equal(discardReviewDraft(root, overwritten, { approved_by: owner }, opts).status, 'discarded');
  assert.equal(existsSync(conflictFileOf(overwritten)), false, 'discarding the draft removes its conflict record');

  // Recovery that runs outside the draft's own view records the conflict:
  // the Hoje list, for an expired draft, and a new preparation, which then
  // refuses to replace the draft until its view has shown the conflict.
  put('manual/l.md', '# Nota L fictícia\n\n- antes\n');
  const expiredConflict = stage([edit('nota', 'manual/l.md', '- antes', '- depois'), create('nova', 'manual/nova-l.md', '# Nota nova fictícia\n')]);
  crash(expiredConflict, preview(expiredConflict).plan_digest, join(root, 'manual/nova-l.md'));
  put('manual/l.md', '# Nota L fictícia\n\n- depois\n- editada à mão\n');
  assert.ok(listReviewSessions(root, { now: late }).sessions.some(item => item.key.window.start === expiredConflict.window.start && item.state === 'expired'));
  assert.deepEqual(pendingJournals(expiredConflict), [], 'the list ran the recovery');
  assert.equal(existsSync(join(root, 'manual/nova-l.md')), false);
  assert.equal(readReviewSession(root, expiredConflict, { now: late }).state, 'expired');
  assert.deepEqual(conflictView(expiredConflict, late), shownConflict(['manual/l.md']), 'the expired draft view still shows the conflict');

  put('manual/m.md', '# Nota M fictícia\n\n- antes\n');
  const preparedConflict = stage([edit('nota', 'manual/m.md', '- antes', '- depois'), create('nova', 'manual/nova-m.md', '# Nota nova fictícia\n')]);
  const interruptedId = draftOf(preparedConflict).draft_id;
  crash(preparedConflict, preview(preparedConflict).plan_digest, join(root, 'manual/nova-m.md'));
  put('manual/m.md', '# Nota M fictícia\n\n- depois\n- editada à mão\n');
  const refusedPreparation = prepareAgain(preparedConflict, [edit('nota', 'manual/m.md', '- editada à mão', '- agora')], 3);
  assert.equal(refusedPreparation.reason_code, 'review-draft-recovery-conflict');
  assert.deepEqual(pendingJournals(preparedConflict), [], 'the preparation ran the recovery');
  assert.equal(prepareAgain(preparedConflict, [edit('nota', 'manual/m.md', '- editada à mão', '- agora')], 4).reason_code, 'review-draft-recovery-conflict',
    'an unshown conflict keeps refusing the replacement');
  assert.equal(draftOf(preparedConflict).draft_id, interruptedId, 'the interrupted draft stays at its key');
  assert.deepEqual(conflictView(preparedConflict), shownConflict(['manual/m.md']), 'the draft view still shows the conflict');
  assert.equal(prepareAgain(preparedConflict, [edit('nota', 'manual/m.md', '- editada à mão', '- agora')], 5).ok, true, 'once shown, a new preparation replaces the draft');
  assert.equal(draftOf(preparedConflict).draft_id, 'review-draft-novo-5');
  assert.equal(existsSync(conflictFileOf(preparedConflict)), false, 'the record goes with the replaced draft');

  // Discard: final, recorded, never applied, and idempotent.
  const discard = stage([create('nota', 'revisoes/2026-w54.md', '# Revisão fictícia\n')]);
  const beforeDiscard = vaultTreeHash();
  const discarded = discardReviewDraft(root, discard, { approved_by: owner }, opts);
  assert.equal(discarded.status, 'discarded');
  assert.equal(discarded.receipt.outcome, 'discarded');
  assert.deepEqual(discarded.receipt.files, []);
  assert.deepEqual(discarded.receipt.answers, { foco: { answered_at: at, option_id: 'nao' } });
  assert.deepEqual(validateReviewApplicationReceipt(discarded.receipt), []);
  assert.equal(draftOf(discard).state, 'discarded');
  assert.equal(discardReviewDraft(root, discard, { approved_by: owner }, opts).receipt.receipt_id, discarded.receipt.receipt_id);
  refuses(() => apply(discard, 'a'.repeat(64)), 'discarded');
  assert.equal(vaultTreeHash(), beforeDiscard, 'discard writes nothing in the vault');

  refuses(() => preview({ routine_id: 'revisao-semanal', window: { start: 'x', end: 'y' } }), 'key-invalid');
  refuses(() => applyReviewApplication(root, happy, { plan_digest: plan.plan_digest }, opts), 'actor-invalid');
  // An edit delivery inside the note, even in the frontmatter, keeps the
  // owner's choices out of the snippet: they close the note.
  put('journal/2026-11-24.md', '---\nstatus: open\n---\n\n# Daily fictícia\n\n- a\n- b\n\n## Outra seção\n');
  const middle = stage([edit('nota', 'journal/2026-11-24.md', 'status: open', 'status: done')]);
  apply(middle, preview(middle).plan_digest);
  assert.equal(read('journal/2026-11-24.md'),
    `---\nstatus: done\n---\n\n# Daily fictícia\n\n- a\n- b\n\n## Outra seção${FOCUS_RECORD}\n`);

  console.log('review application: ok');
} finally {
  rmSync(root, { recursive: true, force: true });
}
