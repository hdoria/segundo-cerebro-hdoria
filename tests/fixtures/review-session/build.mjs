#!/usr/bin/env node
// Synthetic brain with one human-gated weekly review waiting in the Console.
// Fictional company and notes; the draft is the protocol example.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerRoutineContract, saveExecutorBinding } from '../../../scripts/lib/routine-protocol.mjs';
import { writeReviewDraft } from '../../../scripts/lib/review-draft.mjs';

const example = name => JSON.parse(readFileSync(new URL(`../../../protocol/examples/${name}.json`, import.meta.url), 'utf8'));
export const PREPARED_NOW = new Date('2026-11-22T20:00:00.000Z');
export const EXPIRED_NOW = new Date('2026-11-23T04:00:00.000Z');
export const reviewDraftExample = () => example('review-draft.v1');

export function buildReviewSessionFixture(root) {
  const write = (ref, text) => { const path = join(root, ref); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof text === 'string' ? text : JSON.stringify(text, null, 2)); };
  write('VERSION', 'fixture\n');
  write('COMECE-AQUI.md', '# Padaria Fictícia\n');
  write('.cerebro/layout.json', { version: 3, vault: { daily: 'journal' }, reviewDrafts: '.cerebro/runtime/review-drafts' });
  write('.cerebro/private-ignore.manifest', '.cerebro/runtime\noperacao/execucoes/\n');
  write('journal/2026-11-17.md', '# Daily fictícia 17\n');
  write('journal/2026-11-20.md', '# Daily fictícia 20\n');
  write('projects/site-ficticio.md', '---\nstatus: Active\nupdated: 2026-11-02\n---\n\n# Site fictício\n');

  const draft = reviewDraftExample();
  const system = example('system-contract.v2');
  const contract = {
    ...system, system_id: draft.origin.system_id, version: draft.origin.system_version, name: 'Revisão semanal fictícia',
    eval: { ...system.eval, human_questions: draft.questions.filter(question => question.source === 'contract').map(question => question.text) },
  };
  write(`.cerebro/contracts/systems/${contract.system_id}.json`, contract);

  const routine = example('routine-contract.v1');
  Object.assign(routine, {
    routine_id: draft.origin.routine_id, version: draft.origin.routine_version, name: 'Revisão semanal', system_ref: contract.system_id,
    destination: { kind: 'runtime-output', ref: 'routine-output' }, permission_mode: 'workspace-write',
  });
  routine.trigger.schedule = { ...routine.trigger.schedule, cadence: 'weekly', time: '19:00', weekdays: ['SU'] };
  routine.context = { ...routine.context, prompt_ref: 'operacao/rotinas/revisao-semanal.prompt.md', access_requests: [] };
  write(routine.context.prompt_ref, 'Prepare a fictional weekly review draft.');
  registerRoutineContract(root, routine);
  saveExecutorBinding(root, { ...example('executor-binding.v1'), permission_profile: 'workspace-write' });

  writeReviewDraft(root, draft, { contract, expectedSha256: null, now: PREPARED_NOW });
  return { draft, contract, routine };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) { console.error('uso: build.mjs <pasta-vazia>'); process.exit(1); }
  buildReviewSessionFixture(resolve(target));
  console.log(`✓ fixture de sessão de revisão em ${resolve(target)}`);
}
