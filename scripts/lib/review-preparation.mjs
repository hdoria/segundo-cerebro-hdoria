// Prepare phase of a routine with a human gate (ADR 0001): the executor reads
// the vault without writing, answers with a review payload, and the engine
// turns it into a Review Draft. Nothing here touches a vault note.
import { scheduledSlotsBetween } from './routine-protocol.mjs';
import { replaceReviewDraft } from './review-application.mjs';
import {
  DEFAULT_MAX_AGENT_QUESTIONS, buildReviewDraft, readReviewDraft, validateReviewDraft, writeReviewDraft,
} from './review-draft.mjs';

const DAY = 86_400_000;
const LOOKBACK = { daily: 2 * DAY, weekly: 8 * DAY, monthly: 62 * DAY };

// A scheduled routine reviews the period between its previous slot and the
// slot that triggered it, and the draft expires at the next slot. A manual run
// belongs to the latest slot, so it replaces that window's draft. A routine
// without a schedule reviews the UTC day.
export function reviewWindow(routineContract, { trigger, scheduledFor, now }) {
  const schedule = routineContract.trigger.schedule;
  if (!schedule) {
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const end = new Date(start + DAY).toISOString();
    return { window: { start: new Date(start).toISOString(), end }, expires_at: end };
  }
  const every = { ...schedule, not_before: new Date(0).toISOString() };
  const lookback = LOOKBACK[schedule.cadence];
  const end = trigger === 'schedule'
    ? new Date(scheduledFor).getTime()
    : Date.parse(scheduledSlotsBetween(every, now.getTime() - lookback, now).at(-1));
  const start = scheduledSlotsBetween(every, end - lookback, end - 60_000).at(-1);
  const next = scheduledSlotsBetween(every, end, end + lookback)[0];
  if (!start || !next) throw new Error('review-window-invalid');
  return { window: { start, end: new Date(end).toISOString() }, expires_at: next };
}

export function reviewWindowApplied(root, routineId, window, system) {
  try {
    return readReviewDraft(root, { routine_id: routineId, window }, { contract: system })?.draft.state === 'applied';
  } catch {
    return false;
  }
}

// Fixed engine instruction, appended after the routine's canonical prompt so it
// is the last word on what the run may do.
export function reviewPreparationInstruction(system) {
  const questions = system.eval.human_questions.map((text, i) => `${i + 1}. ${text}`).join('\n');
  return `

# Fase de preparo: Rascunho de revisão

Este Sistema tem gate humano. Nesta execução você só lê o vault e propõe. Não crie, edite, mova
nem apague arquivo algum. O motor grava a sua proposta como Rascunho de revisão privado, o dono
responde às perguntas no Console e só a confirmação dele aplica as mudanças no vault.

Use as instruções da rotina acima para decidir o que a entrega deve conter. Em vez de gravar,
responda apenas com um objeto JSON, sem texto antes ou depois, com exatamente estas chaves:

- "read": caminhos de todas as notas que você leu para preparar a proposta.
- "summary": lista de { "id", "label", "value", "evidence" } com números e destaques do período.
  "label" tem até 120 caracteres e "value" até 200: é um número ou uma frase curta, não um parágrafo.
- "changes": mudanças propostas. Cada uma tem "id", "kind", "target", "reason" e "evidence", mais:
  - "create": "after" com a nota inteira. O alvo ainda não existe.
  - "edit": "before" com um trecho exato que aparece uma única vez no alvo e "after" com o texto
    que o substitui.
  - "move": "destination", um caminho que ainda não existe.
  - "mark": "property", "before" (valor atual ou null) e "after" de uma propriedade escalar do
    frontmatter.
- "delivery": { "change_id" } da mudança "create" ou "edit" que grava a nota entregue.
- "questions": perguntas ao dono, na ordem em que ele deve responder. Toda pergunta tem as chaves
  "id", "source", "kind", "text" e "evidence" (lista; pode ser vazia numa pergunta do contrato), mais
  as do seu "kind". O nome da chave é "kind", nunca "type".

Evidência é { "kind", "ref", "excerpt" (opcional) }. Com "kind" "note" ou "task", "ref" é um
caminho do vault com "#âncora" opcional; com "event", é o uid do evento. Toda mudança e todo item
do resumo têm ao menos uma evidência.

Tipos de pergunta:
- "choice": "options" (2 a 6), cada uma { "id", "label", "effect": { "accept": [], "reject": [] } }
  com ids de mudanças, e "allow_free_text".
- "items": "items" com { "id", "label", "target" (opcional), "options" } e "allow_free_text".
- "text": "fills": { "change_id", "slot_id" } aponta para o marcador <!-- cerebro:slot:<slot_id> -->,
  que aparece uma única vez no "after" daquela mudança, e "default" traz o seu rascunho de resposta.
Todas as opções de uma pergunta governam o mesmo conjunto de mudanças, e cada mudança é governada
por no máximo uma pergunta. Pergunta não cria mudança nova.

Como perguntar. O dono responde em poucos minutos, clicando. Pergunta boa já oferece a resposta
provável como opção, tirada das evidências, e deixa o texto livre só como saída:
- Pergunta sobre um conjunto de notas (projetos parados, notas desatualizadas, tarefas vencidas)
  vira "items": um item por nota, com "target", e opções que aceitam ou recusam as mudanças "mark"
  que você propõe para ela, como status Paused ou Done. Proponha essas mudanças.
- Pergunta de decisão ou de opinião vira "choice" com 2 a 4 opções concretas, de até uma linha
  cada, e "allow_free_text": true. Se nenhuma mudança depende da resposta, os efeitos ficam vazios:
  a escolha é gravada na nota entregue.
- "text" fica para o que só o dono escreve, como prioridades, e sempre traz "default" montado a
  partir das evidências. Nunca deixe o dono diante de uma caixa vazia.
- Opção genérica não serve quando cabe uma concreta: "Retomar na segunda, depois da call com o
  cliente" diz mais que "Sim".

Perguntas do contrato. Use "source": "contract" e o texto idêntico. Todas entram na sua resposta,
como "items", "choice" ou "text" com "default":
${questions}

Perguntas suas usam "source": "agent", vêm depois das do contrato, são de 1 a ${DEFAULT_MAX_AGENT_QUESTIONS} e trazem
ao menos uma evidência. Procure o que ficou em aberto na janela e só o dono decide: compromisso
sem data, prazo vencido, projeto sem próximo passo, prioridade escrita que não aconteceu.

Formato de uma pergunta de cada tipo:
{ "id": "proposta", "source": "agent", "kind": "choice", "text": "...", "evidence": [{ "kind": "note", "ref": "journal/2026-01-05.md" }],
  "options": [{ "id": "segunda", "label": "Enviar na segunda, depois da call", "effect": { "accept": ["mudanca-a"], "reject": [] } },
              { "id": "adiar", "label": "Adiar para a outra semana", "effect": { "accept": [], "reject": ["mudanca-a"] } }], "allow_free_text": true }
{ "id": "parados", "source": "contract", "kind": "items", "text": "...", "evidence": [],
  "items": [{ "id": "projeto-x", "label": "Projeto X", "target": "projects/projeto-x.md", "options": [...] }], "allow_free_text": false }
{ "id": "prioridades", "source": "contract", "kind": "text", "text": "...", "evidence": [],
  "fills": { "change_id": "nota-da-semana", "slot_id": "prioridades" }, "default": "1. ...\\n2. ..." }

Caminhos são relativos ao vault, sem "..", sem barra invertida e sem pasta oculta ou privada.
Ids usam letras minúsculas, números e hífen.
`;
}

// The whole answer must be the JSON object, optionally inside one code fence.
// Anything else is refused instead of guessed at.
export function parseReviewPayload(output) {
  const trimmed = String(output).trim();
  const fenced = /^```(?:json)?\n([\s\S]*)\n```$/.exec(trimmed);
  try {
    return JSON.parse(fenced ? fenced[1] : trimmed);
  } catch {
    return null;
  }
}

// Building and writing run under the key lock that applying takes, after its
// crash recovery: the base hashes the vault recovery left, a new draft never
// lands between an apply's commit point and its receipt, and it never replaces
// a draft whose recovery conflict the owner has not been shown.
export function prepareReviewDraft(root, output, { system, origin, draftId }) {
  const payload = parseReviewPayload(output);
  if (payload === null) return { ok: false, reason_code: 'review-draft-payload-not-json', errors: [] };
  try {
    return replaceReviewDraft(root, origin, () => {
      const draft = buildReviewDraft(root, payload, { contract: system, origin, draftId });
      return { ok: true, path: writeReviewDraft(root, draft, { contract: system }).path };
    });
  } catch (error) {
    const reasonCode = error?.message === 'review-application-recovery-conflict' ? 'review-draft-recovery-conflict'
      : /^review-draft-[a-z-]{1,50}$/.test(error?.message || '') ? error.message : 'review-draft-write-failed';
    return { ok: false, reason_code: reasonCode, errors: error?.errors || [] };
  }
}

// What the validator accepts but leaves the owner with empty boxes: a contract
// question the engine had to append as bare text and a text question without
// the agent's draft answer. Those justify a revision. A draft without a
// question of the agent's own is only mentioned when a revision happens anyway,
// so a quiet week never pays a second call for an invented question.
function reviewShortfalls(payload, system) {
  const asked = payload.questions;
  const contractTexts = new Set(asked.filter(question => question.source === 'contract').map(question => question.text));
  const empty = [
    ...system.eval.human_questions.filter(text => !contractTexts.has(text)).map(text =>
      `A pergunta do contrato "${text}" ficou de fora. Inclua-a como "items" ou "choice" com opções concretas, ou como "text" com "default".`),
    ...asked.filter(question => question.kind === 'text' && !(typeof question.default === 'string' && question.default.trim()))
      .map(question => `A pergunta "${question.id}" é de texto e não traz "default". Escreva o seu rascunho de resposta.`),
  ];
  const quiet = asked.some(question => question.source === 'agent') ? []
    : ['Não há pergunta sua. Se algo ficou em aberto na janela, inclua uma "choice" com opções concretas e evidência.'];
  return { problems: [...empty, ...quiet], revise: empty.length > 0 };
}

const PAYLOAD_PROBLEM = {
  'review-draft-payload-invalid': 'O objeto precisa ter exatamente as chaves "read", "summary", "delivery", "changes" e "questions".',
  'review-draft-path-invalid': 'Algum caminho está fora do vault ou aponta para pasta oculta ou privada.',
};

// Judges one executor answer without writing anything: whether it builds a
// valid draft, and what it lacks for a session the owner answers by clicking.
export function assessReviewOutput(root, output, { system, origin, draftId }) {
  const payload = parseReviewPayload(output);
  if (payload === null) return { valid: false, revise: true, problems: ['A resposta não é só um objeto JSON. Responda com o JSON, sem texto antes ou depois.'] };
  let draft;
  try {
    draft = buildReviewDraft(root, payload, { contract: system, origin, draftId });
  } catch (error) {
    return { valid: false, revise: true, problems: [PAYLOAD_PROBLEM[error?.message] || 'O objeto não pôde virar Rascunho de revisão.'] };
  }
  const errors = validateReviewDraft(draft, { contract: system, root });
  if (errors.length) return { valid: false, revise: true, problems: errors };
  return { valid: true, ...reviewShortfalls(payload, system) };
}

// Appended to the original prompt for the single revision pass.
export function reviewRevisionInstruction(output, problems) {
  return `

# Revise a sua proposta

Você já respondeu a esta fase de preparo, e a resposta abaixo deixa o dono sem uma sessão boa.
Responda de novo com o objeto JSON completo e corrigido, sem texto antes ou depois.

Problemas:
${problems.slice(0, 20).map(problem => `- ${problem}`).join('\n')}

Sua resposta anterior:
${String(output).slice(0, 200_000)}
`;
}
