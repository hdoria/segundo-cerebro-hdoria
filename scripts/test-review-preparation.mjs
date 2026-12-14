#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { buildConsoleReadModel } from './lib/console-read-model.mjs';
import { registerRoutineContract, saveExecutorBinding } from './lib/routine-protocol.mjs';
import { activateRoutine, runRoutine, tickRoutines } from './lib/routine-runtime.mjs';
import { inspectRoutinePreflight } from './lib/routine-preflight.mjs';
import { registerAccessGrant } from './lib/access-runtime.mjs';
import { readReviewDraft, slotMarker, validateReviewDraft, writeReviewDraft } from './lib/review-draft.mjs';

const example = name => JSON.parse(readFileSync(new URL(`../protocol/examples/${name}`, import.meta.url), 'utf8'));
const root = mkdtempSync(join(tmpdir(), 'fictional-review-preparation-'));
const write = (ref, value) => {
  mkdirSync(dirname(join(root, ref)), { recursive: true });
  writeFileSync(join(root, ref), typeof value === 'string' ? value : JSON.stringify(value));
};
const sha = value => createHash('sha256').update(value).digest('hex');
const fixed = iso => () => new Date(iso);
const executorObserver = (_adapter, { now }) => ({ status: 'ready', observed_at: now.toISOString() });

// Everything except the private runtime counts as the vault for this test.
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
const Q2 = 'alguma prioridade saiu da lista?';
const system = {
  ...example('system-contract.v2.json'), system_id: 'revisao-semanal', version: '0.1.0',
};
system.eval = { ...system.eval, human_questions: [Q1, Q2] };
const routine = {
  ...example('routine-contract.v1.json'),
  routine_id: 'revisao-semanal', name: 'Revisão semanal fictícia', system_ref: 'revisao-semanal',
  trigger: { type: 'schedule', schedule: {
    cadence: 'weekly', time: '18:00', timezone: 'America/Sao_Paulo', weekdays: ['SU'], month_days: [],
    not_before: '2026-11-01T00:00:00.000Z', missed_run_policy: 'run-on-wake',
  } },
  executor: { binding_ref: 'executor-claude-local', requested_model: 'padrao-da-conta', reasoning_effort: 'high' },
  context: { prompt_ref: 'prompts/revisao.md', access_requests: [] },
  permission_mode: 'workspace-write',
  destination: { kind: 'runtime-output', ref: 'routine-output' },
};
routine.operations = { ...routine.operations, retry: { ...routine.operations.retry, max_attempts: 1, backoff_seconds: 0 } };
const binding = {
  ...example('executor-binding.v1.json'), binding_id: 'executor-claude-local', adapter: 'claude-code',
  permission_profile: 'workspace-write', model_policy: { default_model: 'padrao-da-conta', allowed_models: [] },
};
const NOTES = {
  'journal/2026-11-10.md': '# Daily fictícia de terça\n\n- [ ] revisar orçamento fictício ^tarefa-orcamento\n',
  'journal/2026-11-13.md': '# Daily fictícia de sexta\n',
  'projects/site-ficticio.md': '---\ntype: Project\nstatus: Active\nupdated: 2026-11-02\n---\n\n# Site fictício\n',
};
const payload = () => ({
  read: Object.keys(NOTES),
  summary: [{ id: 'dailies', label: 'Dailies da semana', value: '2 de 5', evidence: [{ kind: 'note', ref: 'journal/2026-11-10.md' }] }],
  delivery: { change_id: 'nota-da-revisao' },
  changes: [
    {
      id: 'nota-da-revisao', kind: 'create', target: 'revisoes/2026-w46.md',
      after: `---\ntype: Review\n---\n\n# Revisão fictícia\n\n## Prioridades\n\n${slotMarker('prioridades')}\n`,
      reason: 'A rotina registra a revisão da janela.', evidence: [{ kind: 'note', ref: 'journal/2026-11-13.md' }],
    },
    {
      id: 'pausar-site', kind: 'mark', target: 'projects/site-ficticio.md', property: 'status',
      before: 'Active', after: 'Paused', reason: 'O projeto não mudou na janela.',
      evidence: [{ kind: 'note', ref: 'projects/site-ficticio.md', excerpt: 'updated: 2026-11-02' }],
    },
  ],
  questions: [
    {
      id: 'site', source: 'agent', kind: 'choice', text: 'Pausar o site fictício?', allow_free_text: false,
      options: [
        { id: 'pausar', label: 'Pausa', effect: { accept: ['pausar-site'], reject: [] } },
        { id: 'manter', label: 'Continua', effect: { accept: [], reject: ['pausar-site'] } },
      ],
      evidence: [{ kind: 'note', ref: 'projects/site-ficticio.md' }],
    },
    {
      id: 'foco', source: 'contract', kind: 'choice', text: Q1, allow_free_text: true, evidence: [],
      options: [
        { id: 'sim', label: 'Sim', effect: { accept: [], reject: [] } },
        { id: 'nao', label: 'Não', effect: { accept: [], reject: [] } },
      ],
    },
    {
      id: 'prioridades', source: 'agent', kind: 'text', text: 'Quais são as prioridades?',
      fills: { change_id: 'nota-da-revisao', slot_id: 'prioridades' },
      evidence: [{ kind: 'task', ref: 'journal/2026-11-10.md#^tarefa-orcamento' }],
    },
  ],
});

let answer = () => JSON.stringify(payload());
const calls = [];
const spawn = (command, args, options) => {
  calls.push({ command, args, input: options.input });
  return { status: 0, stdout: JSON.stringify({ result: answer() }) };
};
const run = (id, iso, extra = {}) => runRoutine(root, id, { spawn, executorObserver, clock: fixed(iso), ...extra });
const firstWindow = { start: '2026-11-08T21:00:00.000Z', end: '2026-11-15T21:00:00.000Z' };
const secondWindow = { start: '2026-11-15T21:00:00.000Z', end: '2026-11-22T21:00:00.000Z' };
const draftsOf = id => (existsSync(join(root, '.cerebro/runtime/review-drafts', id)) ? readdirSync(join(root, '.cerebro/runtime/review-drafts', id)) : []);

try {
  write('VERSION', 'fixture\n');
  write('COMECE-AQUI.md', '# Fixture fictícia\n');
  write('.cerebro/layout.json', { version: 3 });
  write('.cerebro/private-ignore.manifest', '.cerebro/runtime\n');
  write('.cerebro/contracts/systems/revisao-semanal.json', system);
  write('prompts/revisao.md', 'Escreva a revisão fictícia da semana em revisoes/ e marque projetos parados.\n');
  for (const [ref, content] of Object.entries(NOTES)) write(ref, content);
  saveExecutorBinding(root, binding);
  registerRoutineContract(root, routine);
  const plain = { ...routine, routine_id: 'leitura-solta', name: 'Leitura sem gate', system_ref: 'sem-contrato', trigger: { type: 'manual', schedule: null }, permission_mode: 'read-only' };
  registerRoutineContract(root, plain);
  registerRoutineContract(root, { ...plain, routine_id: 'leitura-do-sistema', system_ref: 'revisao-semanal' });
  registerRoutineContract(root, { ...plain, routine_id: 'sistema-quebrado', system_ref: 'quebrado', permission_mode: 'workspace-write' });
  write('.cerebro/contracts/systems/quebrado.json', { protocol_version: 2, system_id: 'quebrado' });
  const vaultBefore = vaultTreeHash();

  // A routine whose System has no contract keeps the single-phase output.
  answer = () => '# Relatório fictício\n';
  const single = await run('leitura-solta', '2026-11-22T18:00:00.000Z');
  assert.equal(single.status, 'completed');
  assert.equal(single.receipt.reason_code, 'executor-completed');
  assert.match(single.receipt.output_ref, /^\.cerebro\/runtime\/outputs\/routines\/.*\.md$/);
  assert.equal(readFileSync(join(root, single.receipt.output_ref), 'utf8'), '# Relatório fictício\n');
  assert.equal(calls.at(-1).input.includes('Fase de preparo'), false, 'routine without gate gets no review instruction');
  assert.deepEqual(draftsOf('leitura-solta'), [], 'routine without gate writes no review draft');

  // A read-only routine of a gated System keeps delivering to the judgment queue.
  const readOnly = await run('leitura-do-sistema', '2026-11-22T18:00:30.000Z');
  assert.equal(readOnly.status, 'completed');
  assert.equal(readOnly.receipt.reason_code, 'executor-completed');
  assert.match(readOnly.receipt.output_ref, /^\.cerebro\/runtime\/outputs\/routines\/.*\.md$/);
  assert.equal(calls.at(-1).input.includes('Fase de preparo'), false, 'read-only routine gets no review instruction');
  assert.deepEqual(draftsOf('leitura-do-sistema'), []);

  // An unreadable System Contract stops the run before any model call.
  const broken = await run('sistema-quebrado', '2026-11-22T18:01:00.000Z');
  assert.equal(broken.status, 'denied');
  assert.equal(broken.receipt.reason_code, 'review-system-contract-invalid');
  assert.equal(calls.length, 2, 'invalid System Contract never reaches the executor');

  // Manual prepare: read-only executor, valid draft, receipt points to it.
  answer = () => JSON.stringify(payload());
  const manual = await run('revisao-semanal', '2026-11-22T19:00:00.000Z');
  assert.equal(manual.status, 'completed');
  assert.equal(manual.receipt.reason_code, 'review-draft-prepared');
  const args = calls.at(-1).args;
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'plan', 'gated run ignores workspace-write and plans only');
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep');
  assert(calls.at(-1).input.includes('# Fase de preparo: Rascunho de revisão'));
  assert(calls.at(-1).input.includes(`2. ${Q2}`), 'instruction lists the contract questions');
  assert.match(manual.receipt.output_ref, /^\.cerebro\/runtime\/review-drafts\/revisao-semanal\/[^/]+\.json$/);
  const stored = readReviewDraft(root, { routine_id: 'revisao-semanal', window: firstWindow }, { contract: system });
  assert.equal(join(root, manual.receipt.output_ref), join(root, '.cerebro/runtime/review-drafts/revisao-semanal', draftsOf('revisao-semanal')[0]));
  const draft = stored.draft;
  assert.deepEqual(validateReviewDraft(draft, { contract: system, root }), []);
  assert.equal(draft.state, 'prepared');
  assert.deepEqual(draft.answers, {});
  assert.deepEqual(draft.origin, {
    routine_id: 'revisao-semanal', routine_version: routine.version, run_id: manual.receipt.run_id,
    system_id: 'revisao-semanal', system_version: '0.1.0', window: firstWindow,
    prepared_at: '2026-11-22T19:00:00.000Z', expires_at: '2026-11-22T21:00:00.000Z',
  });

  // Contract questions come first, with the omitted one materialized over a slot.
  assert.deepEqual(draft.questions.map(q => [q.source, q.text]), [
    ['contract', Q1], ['contract', Q2], ['agent', 'Pausar o site fictício?'], ['agent', 'Quais são as prioridades?'],
  ]);
  const added = draft.questions[1];
  assert.equal(added.kind, 'text');
  assert.deepEqual(added.fills, { change_id: 'nota-da-revisao', slot_id: added.id });
  const delivered = draft.changes.find(change => change.id === 'nota-da-revisao').after;
  assert(delivered.endsWith(`\n## Respostas do dono\n\n### ${Q2}\n\n${slotMarker(added.id)}\n`), delivered);

  // Base carries the engine's hash of each note read, and null for the new note.
  assert.deepEqual(draft.base, [
    ...Object.entries(NOTES).map(([path, content]) => ({ path, sha256: sha(content) })),
    { path: 'revisoes/2026-w46.md', sha256: null },
  ]);
  assert.equal(vaultTreeHash(), vaultBefore, 'manual prepare leaves the vault untouched');

  // Preparing again in the same window replaces the unapplied draft.
  const again = await run('revisao-semanal', '2026-11-22T19:10:00.000Z');
  assert.equal(again.status, 'completed');
  assert.equal(draftsOf('revisao-semanal').length, 1, 'one draft per window');
  const replaced = readReviewDraft(root, { routine_id: 'revisao-semanal', window: firstWindow }, { contract: system });
  assert.equal(replaced.draft.origin.run_id, again.receipt.run_id);
  assert.notEqual(replaced.draft.draft_id, draft.draft_id);

  // Invalid model output fails with a reason and writes nothing.
  const refusals = [
    ['texto solto antes do JSON', 'review-draft-payload-not-json'],
    [JSON.stringify({ ...payload(), origin: { run_id: 'forjado' } }), 'review-draft-payload-invalid'],
    [JSON.stringify({ ...payload(), questions: payload().questions.map(q => (q.id === 'foco' ? { ...q, text: 'o foco mudou?' } : q)) }), 'review-draft-invalid'],
    [JSON.stringify({ ...payload(), read: ['../fora.md'] }), 'review-draft-path-invalid'],
  ];
  for (const [output, reasonCode] of refusals) {
    answer = () => output;
    const refused = await run('revisao-semanal', '2026-11-22T19:20:00.000Z');
    assert.equal(refused.status, 'failed', reasonCode);
    assert.equal(refused.receipt.reason_code, reasonCode);
    assert.equal(refused.receipt.output_ref, null);
    assert.equal(readReviewDraft(root, { routine_id: 'revisao-semanal', window: firstWindow }, { contract: system }).sha256, replaced.sha256, `${reasonCode} keeps the previous draft`);
  }
  assert(calls.length > 0);
  answer = () => JSON.stringify(payload());

  // Scheduled prepare through tick covers the week that ends at the slot.
  activateRoutine(root, 'revisao-semanal', again.receipt_ref, 'pessoa-ficticia', { clock: fixed('2026-11-22T19:21:00.000Z') });
  const ticked = await tickRoutines(root, { spawn, executorObserver, clock: fixed('2026-11-22T21:00:30.000Z') });
  assert.equal(ticked.length, 1);
  assert.equal(ticked[0].status, 'completed');
  assert.equal(ticked[0].receipt.trigger, 'schedule');
  assert.equal(ticked[0].receipt.reason_code, 'review-draft-prepared');
  const scheduled = readReviewDraft(root, { routine_id: 'revisao-semanal', window: secondWindow }, { contract: system });
  assert.equal(scheduled.draft.origin.run_id, ticked[0].receipt.run_id);
  assert.equal(scheduled.draft.origin.expires_at, '2026-11-29T21:00:00.000Z');
  assert.equal(join(root, ticked[0].receipt.output_ref).endsWith('.json'), true);
  assert.equal(vaultTreeHash(), vaultBefore, 'scheduled prepare leaves the vault untouched');

  // An applied window does not prepare again and spends no model call.
  const answeredAt = '2026-11-22T21:05:00.000Z';
  const answers = Object.fromEntries(scheduled.draft.questions.map(q => [q.id, q.kind === 'text'
    ? { text: 'resposta fictícia', answered_at: answeredAt }
    : { option_id: q.options[0].id, answered_at: answeredAt }]));
  const inReview = writeReviewDraft(root, { ...scheduled.draft, state: 'in_review', answers }, { contract: system, now: new Date(answeredAt) });
  writeReviewDraft(root, { ...scheduled.draft, state: 'applied', answers }, { contract: system, expectedSha256: inReview.sha256, now: new Date(answeredAt) });
  const callsBefore = calls.length;
  const appliedRun = await run('revisao-semanal', '2026-11-22T22:00:00.000Z');
  assert.equal(appliedRun.status, 'denied');
  assert.equal(appliedRun.receipt.reason_code, 'review-window-already-applied');
  assert.equal(calls.length, callsBefore);

  // The judgment inbox only lists deliveries; review drafts go to the review session.
  assert.equal(buildConsoleReadModel(root).counts.judgments, 2);
  assert.equal(vaultTreeHash(), vaultBefore);
  // A gated routine may declare a vault folder as destination: prepare only writes the private draft.
  registerRoutineContract(root, { ...routine, routine_id: 'revisao-semanal-journal', destination: { kind: 'local-file', ref: 'journal' } });
  const journalCheck = inspectRoutinePreflight(root, 'revisao-semanal-journal').checks.find(check => check.id === 'destination');
  assert.equal(journalCheck.status, 'passed');
  assert.equal(journalCheck.reason_code, 'destination-review-draft');
  const beforeJournalRun = vaultTreeHash();
  const journalRun = await run('revisao-semanal-journal', '2026-11-22T22:30:00.000Z');
  assert.equal(journalRun.status, 'completed');
  assert.equal(journalRun.receipt.reason_code, 'review-draft-prepared');
  assert.equal(vaultTreeHash(), beforeJournalRun);

  // Revision pass: an answer that would leave the owner with empty boxes, or
  // that does not build a valid draft, gets exactly one more model call.
  const complete = () => {
    const full = payload();
    full.questions = full.questions.map(q => (q.id === 'prioridades' ? { ...q, default: '- Fechar o orçamento fictício' } : q));
    full.questions.push({
      id: 'saiu', source: 'contract', kind: 'choice', text: Q2, allow_free_text: true, evidence: [],
      options: [
        { id: 'nenhuma', label: 'Nenhuma saiu', effect: { accept: [], reject: [] } },
        { id: 'orcamento', label: 'O orçamento fictício saiu', effect: { accept: [], reject: [] } },
      ],
    });
    return JSON.stringify(full);
  };
  const reviseRun = async (outputs, iso) => {
    const start = calls.length; let n = 0;
    answer = () => outputs[Math.min(n++, outputs.length - 1)];
    const result = await run('revisao-semanal-journal', iso);
    answer = () => JSON.stringify(payload());
    const stored = readReviewDraft(root, { routine_id: 'revisao-semanal-journal', window: secondWindow }, { contract: system });
    return { result, inputs: calls.slice(start).map(call => call.input), draft: stored?.draft };
  };
  const REVISE = '# Revise a sua proposta';
  const good = await reviseRun([complete()], '2026-11-22T22:40:00.000Z');
  assert.equal(good.result.status, 'completed');
  assert.equal(good.inputs.length, 1, 'a complete answer spends one call');
  const lacking = await reviseRun([JSON.stringify(payload()), complete()], '2026-11-22T22:41:00.000Z');
  assert.equal(lacking.result.status, 'completed');
  assert.equal(lacking.inputs.length, 2);
  assert(lacking.inputs[1].includes(REVISE));
  assert(lacking.inputs[1].includes(`"${Q2}" ficou de fora`));
  assert(lacking.inputs[1].includes('A pergunta "prioridades" é de texto e não traz "default"'));
  assert.equal(lacking.draft.questions.find(q => q.text === Q2).kind, 'choice', 'the revised answer is adopted');
  const healed = await reviseRun(['texto solto antes do JSON', complete()], '2026-11-22T22:42:00.000Z');
  assert.equal(healed.result.status, 'completed', 'an invalid first answer heals on revision');
  assert(healed.inputs[1].includes('não é só um objeto JSON'));
  const worse = await reviseRun([JSON.stringify(payload()), 'texto solto antes do JSON'], '2026-11-22T22:43:00.000Z');
  assert.equal(worse.result.status, 'completed', 'a broken revision keeps the valid first answer');
  assert.equal(worse.draft.questions.find(q => q.text === Q2).kind, 'text');
  const unfixable = await reviseRun(['texto solto antes do JSON'], '2026-11-22T22:44:00.000Z');
  assert.equal(unfixable.result.status, 'failed');
  assert.equal(unfixable.inputs.length, 2, 'never more than one revision');
  const silent = JSON.parse(complete());
  silent.questions = silent.questions.filter(q => q.source === 'contract');
  silent.changes[0].after = silent.changes[0].after.replace(slotMarker('prioridades'), '- Fechar o orçamento fictício');
  const quiet = await reviseRun([JSON.stringify(silent), complete()], '2026-11-22T22:45:00.000Z');
  assert.equal(quiet.inputs.length, 1, 'a quiet week does not pay a second call for an invented question');
  const quietGap = JSON.parse(JSON.stringify(silent));
  quietGap.questions = quietGap.questions.filter(q => q.text !== Q2);
  const mixed = await reviseRun([JSON.stringify(quietGap), complete()], '2026-11-22T22:46:00.000Z');
  assert.equal(mixed.inputs.length, 2);
  assert(mixed.inputs[1].includes('Não há pergunta sua'), 'a revision that happens anyway mentions the missing agent question');
  // A valid revision that is not better keeps the first answer.
  const worseValid = await reviseRun([JSON.stringify(quietGap), JSON.stringify(payload())], '2026-11-22T22:47:00.000Z');
  assert.equal(worseValid.inputs.length, 2);
  assert.equal(worseValid.draft.questions.some(q => q.source === 'agent'), false, 'the first answer, with fewer gaps, stays');
  assert.equal(vaultTreeHash(), beforeJournalRun, 'revision passes leave the vault untouched');

  // Calendar: only a routine with a granted calendar read gets the agenda block,
  // and a calendar that fails leaves the prepare running without it.
  registerAccessGrant(root, {
    protocol_version: 1, grant_id: 'grant-revisao-agenda-ler-eventos',
    subject: { type: 'system', ref: 'revisao-semanal' },
    scope: { company_ref: 'empresa-ficticia', unit_ref: null, system_refs: ['revisao-semanal'], source_refs: ['google-calendar'], actions: ['ler-eventos'] },
    mode: 'read', assurance: 'receipt-audited', custody: 'agent-direct', reason: 'ler a agenda fictícia para a revisão',
    issued_at: '2026-11-01T00:00:00.000Z', expires_at: null, revoked_at: null, approved_by: 'pessoa-ficticia',
    credential_ref: null, receipts: { use_refs: [], revocation_ref: null },
  });
  registerRoutineContract(root, {
    ...routine, routine_id: 'revisao-com-agenda',
    context: { ...routine.context, access_requests: [{ grant_ref: 'grant-revisao-agenda-ler-eventos', source_ref: 'google-calendar', action: 'ler-eventos', mode: 'read' }] },
  });
  const ranges = [];
  const agenda = async (_root, range) => {
    ranges.push(range);
    return { configured: true, errors: [], events: [{ start: new Date('2026-11-24T12:00:00.000Z'), end: new Date('2026-11-24T13:00:00.000Z'), all_day: false, title: 'Call fictícia', calendar: 'A', uid: 'call-ficticia' }] };
  };
  answer = () => complete();
  const withAgenda = await run('revisao-com-agenda', '2026-11-22T22:50:00.000Z', { calendarEvents: agenda });
  assert.equal(withAgenda.status, 'completed');
  assert(calls.at(-1).input.includes('# Agenda do dono (somente leitura)'));
  assert(calls.at(-1).input.includes('Call fictícia [call-ficticia]'));
  assert(calls.at(-1).input.indexOf('# Agenda do dono') < calls.at(-1).input.indexOf('# Fase de preparo'), 'the engine instruction stays last');
  assert.deepEqual(ranges[0], { from: new Date(secondWindow.start), to: new Date('2026-11-29T21:00:00.000Z') });
  const withoutGrant = await run('revisao-semanal-journal', '2026-11-22T22:51:00.000Z', { calendarEvents: agenda });
  assert.equal(withoutGrant.status, 'completed');
  assert.equal(ranges.length, 1, 'no grant, no calendar read');
  assert.equal(calls.at(-1).input.includes('# Agenda do dono'), false);
  const failing = await run('revisao-com-agenda', '2026-11-22T22:52:00.000Z', { calendarEvents: async () => { throw new Error('rede fictícia caiu'); } });
  assert.equal(failing.status, 'completed', 'a calendar failure does not stop the prepare');
  assert.equal(calls.at(-1).input.includes('# Agenda do dono'), false);
  answer = () => JSON.stringify(payload());

  console.log('✓ workspace-write routines of a gated System prepare a review draft without touching the vault; others keep one phase');
} finally {
  rmSync(root, { recursive: true, force: true });
}
