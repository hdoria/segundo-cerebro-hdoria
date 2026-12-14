// Review Draft V1: the private proposal a human-gated routine prepares and the
// Console session reviews. Validation and state rules are pure; filesystem
// access is limited to hashing base notes and reading/writing the draft file.
import { readdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { ID_RE, REF_ID_RE, VERSION_RE, layout } from './system-protocol.mjs';
import { isIsoTimestamp, isSafeVaultRef, safeLocalFiles, sha256Hex } from './safe-local-files.mjs';

export const REVIEW_DRAFT_STATES = Object.freeze(['prepared', 'in_review', 'applied', 'discarded', 'expired']);
export const REVIEW_DRAFT_TRANSITIONS = Object.freeze({
  prepared: Object.freeze(['in_review', 'discarded', 'expired']),
  in_review: Object.freeze(['applied', 'discarded', 'expired']),
  expired: Object.freeze(['discarded']),
  applied: Object.freeze([]),
  discarded: Object.freeze([]),
});
export const DEFAULT_MAX_AGENT_QUESTIONS = 3;
export const MAX_REVIEW_NOTE_BYTES = 512 * 1024;
const MAX_DRAFT_BYTES = 4 * 1024 * 1024;
const MAX_BASE = 200;
const DEFAULT_DIRECTORY = '.cerebro/runtime/review-drafts';
const HASH = /^[a-f0-9]{64}$/;
const PROPERTY = /^[a-z_][a-z0-9_-]{0,63}$/;
const EVENT_UID = /^[A-Za-z0-9][A-Za-z0-9_.@:+=-]{0,255}$/;
const SLOT = /<!-- cerebro:slot:([a-z0-9][a-z0-9-]{0,63}) -->/g;
const SLOT_PREFIX = '<!-- cerebro:slot';
const SECRET = /Bearer\s+|-----BEGIN .*PRIVATE KEY-----|\b(?:sk|ghp|xoxb)[-_A-Za-z0-9]{12,}/i;
const CHANGE_KEYS = {
  create: ['id', 'kind', 'target', 'after', 'reason', 'evidence'],
  edit: ['id', 'kind', 'target', 'before', 'after', 'reason', 'evidence'],
  move: ['id', 'kind', 'target', 'destination', 'reason', 'evidence'],
  mark: ['id', 'kind', 'target', 'property', 'before', 'after', 'reason', 'evidence'],
};
const QUESTION_KEYS = {
  choice: ['id', 'source', 'kind', 'text', 'evidence', 'options', 'allow_free_text'],
  items: ['id', 'source', 'kind', 'text', 'evidence', 'items', 'allow_free_text'],
  text: ['id', 'source', 'kind', 'text', 'evidence', 'fills', 'default'],
};

export const slotMarker = slotId => `<!-- cerebro:slot:${slotId} -->`;
const fail = code => { throw new Error(`review-draft-${code}`); };
const files = safeLocalFiles({ fail, maxBytes: MAX_REVIEW_NOTE_BYTES, tempPrefix: '.review-draft-' });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max, min = 1) => typeof value === 'string' && value.length >= min && value.length <= max && !value.includes('\u0000');
const content = (value, min) => typeof value === 'string' && value.length >= min && Buffer.byteLength(value) <= MAX_REVIEW_NOTE_BYTES && !value.includes('\u0000');
const vaultPath = value => isSafeVaultRef(value, { unicode: true });

function closed(errors, value, path, keys, required = keys) {
  if (!object(value)) { errors.push(`${path} precisa ser objeto`); return false; }
  for (const key of Object.keys(value)) if (!keys.includes(key)) errors.push(`${path}.${key} não é permitido`);
  for (const key of required) if (!(key in value)) errors.push(`${path}.${key} é obrigatório`);
  return true;
}
function list(errors, value, path, { min = 0, max }) {
  if (!Array.isArray(value)) { errors.push(`${path} precisa ser lista`); return []; }
  if (value.length < min || value.length > max) errors.push(`${path} precisa ter entre ${min} e ${max} itens`);
  return value;
}
function unique(errors, values, path) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) errors.push(`${path} repete ${value}`);
    seen.add(value);
  }
  return seen;
}

function evidenceProblem(item) {
  if (!object(item) || Object.keys(item).some(key => !['kind', 'ref', 'excerpt'].includes(key))) return 'formato inválido';
  if (typeof item.ref !== 'string' || !item.ref) return 'sem referência';
  if (item.excerpt !== undefined && !text(item.excerpt, 500, 0)) return 'trecho inválido';
  if (item.kind === 'event') return EVENT_UID.test(item.ref) ? null : 'uid de evento inválido';
  if (item.kind !== 'note' && item.kind !== 'task') return 'tipo inválido';
  const [path, anchor, extra] = item.ref.split('#');
  if (extra !== undefined || !vaultPath(path)) return 'caminho fora do vault';
  if (anchor !== undefined && !(anchor.length >= 1 && anchor.length <= 200 && !/[\r\n\u0000]/.test(anchor))) return 'âncora inválida';
  return null;
}
function evidence(errors, value, path, { min }) {
  list(errors, value, path, { min, max: 20 }).forEach((item, i) => {
    const problem = evidenceProblem(item);
    if (problem) errors.push(`${path}[${i}] ${problem}`);
  });
}

function validateOrigin(errors, origin) {
  if (!closed(errors, origin, 'origin', ['routine_id', 'routine_version', 'run_id', 'system_id', 'system_version', 'window', 'prepared_at', 'expires_at'])) return;
  if (!ID_RE.test(origin.routine_id || '')) errors.push('origin.routine_id inválido');
  if (!VERSION_RE.test(origin.routine_version || '')) errors.push('origin.routine_version inválido');
  if (!REF_ID_RE.test(origin.run_id || '')) errors.push('origin.run_id inválido');
  if (!ID_RE.test(origin.system_id || '')) errors.push('origin.system_id inválido');
  if (!VERSION_RE.test(origin.system_version || '')) errors.push('origin.system_version inválido');
  if (closed(errors, origin.window, 'origin.window', ['start', 'end'])) {
    if (!isIsoTimestamp(origin.window.start) || !isIsoTimestamp(origin.window.end)
      || Date.parse(origin.window.end) <= Date.parse(origin.window.start)) errors.push('origin.window inválida');
  }
  if (!isIsoTimestamp(origin.prepared_at) || !isIsoTimestamp(origin.expires_at)
    || Date.parse(origin.expires_at) <= Date.parse(origin.prepared_at)) errors.push('origin.prepared_at e origin.expires_at inválidos');
}

function validateBase(errors, base) {
  const byPath = new Map();
  list(errors, base, 'base', { max: MAX_BASE }).forEach((entry, i) => {
    if (!closed(errors, entry, `base[${i}]`, ['path', 'sha256'])) return;
    if (!vaultPath(entry.path)) errors.push(`base[${i}].path fora do vault`);
    if (entry.sha256 !== null && !HASH.test(entry.sha256 || '')) errors.push(`base[${i}].sha256 inválido`);
    if (byPath.has(entry.path)) errors.push(`base repete ${entry.path}`);
    byPath.set(entry.path, entry.sha256);
  });
  return byPath;
}

function validateChanges(errors, changes, base) {
  const byId = new Map();
  const touched = new Map();
  list(errors, changes, 'changes', { min: 1, max: 100 }).forEach((change, i) => {
    const path = `changes[${i}]`;
    const keys = Object.hasOwn(CHANGE_KEYS, change?.kind) ? CHANGE_KEYS[change.kind] : null;
    if (!keys) { errors.push(`${path}.kind inválido`); return; }
    if (!closed(errors, change, path, keys)) return;
    if (!ID_RE.test(change.id || '')) errors.push(`${path}.id inválido`);
    if (byId.has(change.id)) errors.push(`changes repete ${change.id}`);
    byId.set(change.id, change);
    if (!text(change.reason, 1000)) errors.push(`${path}.reason inválido`);
    evidence(errors, change.evidence, `${path}.evidence`, { min: 1 });
    if (!vaultPath(change.target)) { errors.push(`${path}.target fora do vault`); return; }
    if (!base.has(change.target)) errors.push(`${path}.target não está na base`);
    else if ((base.get(change.target) === null) !== (change.kind === 'create')) {
      errors.push(`${path}.target precisa estar ${change.kind === 'create' ? 'ausente' : 'presente'} na base`);
    }
    touched.set(change.target, [...(touched.get(change.target) || []), change.kind]);
    if (change.kind === 'create' && !content(change.after, 1)) errors.push(`${path}.after inválido`);
    if (change.kind === 'edit') {
      if (!content(change.before, 1)) errors.push(`${path}.before inválido`);
      if (!content(change.after, 0)) errors.push(`${path}.after inválido`);
      if (change.before === change.after) errors.push(`${path} não muda nada`);
      if (String(change.before).includes(SLOT_PREFIX)) errors.push(`${path}.before contém marcador de slot`);
    }
    if (change.kind === 'mark') {
      if (!PROPERTY.test(change.property || '')) errors.push(`${path}.property inválida`);
      if (change.before !== null && !text(change.before, 200, 0)) errors.push(`${path}.before inválido`);
      if (!text(change.after, 200) || /[\r\n]/.test(change.after)) errors.push(`${path}.after inválido`);
      if (change.before === change.after) errors.push(`${path} não muda nada`);
    }
    if (change.kind === 'move') {
      if (!vaultPath(change.destination)) errors.push(`${path}.destination fora do vault`);
      else if (!base.has(change.destination) || base.get(change.destination) !== null) errors.push(`${path}.destination precisa estar ausente na base`);
      else touched.set(change.destination, [...(touched.get(change.destination) || []), 'move-destination']);
    }
  });
  for (const [target, kinds] of touched) {
    if (kinds.length > 1 && kinds.some(kind => kind !== 'edit' && kind !== 'mark')) errors.push(`${target} recebe mudanças conflitantes`);
  }
  return byId;
}

function validateEffect(errors, effect, path, changes) {
  if (!closed(errors, effect, path, ['accept', 'reject'])) return null;
  const accept = list(errors, effect.accept, `${path}.accept`, { max: 100 });
  const reject = list(errors, effect.reject, `${path}.reject`, { max: 100 });
  for (const id of [...accept, ...reject]) if (!changes.has(id)) errors.push(`${path} cita mudança desconhecida ${id}`);
  const governed = [...accept, ...reject];
  if (new Set(governed).size !== governed.length) errors.push(`${path} repete mudança`);
  return new Set(governed);
}
// Every option of one choice governs the same changes, so any answer settles all of them.
function validateOptions(errors, options, path, changes, governed) {
  let shape = null;
  unique(errors, list(errors, options, path, { min: 2, max: 6 }).map((option, i) => {
    const at = `${path}[${i}]`;
    if (!closed(errors, option, at, ['id', 'label', 'effect'])) return null;
    if (!ID_RE.test(option.id || '')) errors.push(`${at}.id inválido`);
    if (!text(option.label, 120) || option.label.includes(SLOT_PREFIX)) errors.push(`${at}.label inválido`);
    const set = validateEffect(errors, option.effect, `${at}.effect`, changes);
    if (set) {
      const key = [...set].sort().join(',');
      if (shape === null) shape = key;
      else if (shape !== key) errors.push(`${path} precisa governar as mesmas mudanças em todas as opções`);
    }
    return option.id;
  }).filter(Boolean), `${path} id`);
  for (const id of shape ? shape.split(',') : []) {
    if (governed.has(id)) errors.push(`mudança ${id} governada por mais de uma pergunta`);
    governed.add(id);
  }
}

function validateQuestions(errors, questions, changes, { contract, maxAgentQuestions }) {
  const byId = new Map();
  const governed = new Set();
  const claimedSlots = new Map();
  let agentSeen = false; let agentCount = 0;
  list(errors, questions, 'questions', { max: 20 }).forEach((question, i) => {
    const path = `questions[${i}]`;
    const keys = Object.hasOwn(QUESTION_KEYS, question?.kind) ? QUESTION_KEYS[question.kind] : null;
    if (!keys) { errors.push(`${path}.kind inválido`); return; }
    const required = keys.filter(key => key !== 'default');
    if (!closed(errors, question, path, keys, required)) return;
    if (!ID_RE.test(question.id || '')) errors.push(`${path}.id inválido`);
    if (byId.has(question.id)) errors.push(`questions repete ${question.id}`);
    byId.set(question.id, question);
    if (!text(question.text, 500) || question.text.includes(SLOT_PREFIX)) errors.push(`${path}.text inválido`);
    if (question.source === 'agent') { agentSeen = true; agentCount += 1; }
    else if (question.source === 'contract') { if (agentSeen) errors.push(`${path} do contrato precisa vir antes das perguntas do agente`); }
    else errors.push(`${path}.source inválido`);
    evidence(errors, question.evidence, `${path}.evidence`, { min: question.source === 'agent' ? 1 : 0 });
    if (question.kind !== 'text' && typeof question.allow_free_text !== 'boolean') errors.push(`${path}.allow_free_text inválido`);
    if (question.kind === 'choice') validateOptions(errors, question.options, `${path}.options`, changes, governed);
    if (question.kind === 'items') {
      unique(errors, list(errors, question.items, `${path}.items`, { min: 1, max: 30 }).map((item, j) => {
        const at = `${path}.items[${j}]`;
        if (!closed(errors, item, at, ['id', 'label', 'target', 'options'], ['id', 'label', 'options'])) return null;
        if (!ID_RE.test(item.id || '')) errors.push(`${at}.id inválido`);
        if (!text(item.label, 120) || item.label.includes(SLOT_PREFIX)) errors.push(`${at}.label inválido`);
        if (item.target !== undefined && !vaultPath(item.target)) errors.push(`${at}.target fora do vault`);
        validateOptions(errors, item.options, `${at}.options`, changes, governed);
        return item.id;
      }).filter(Boolean), `${path}.items id`);
    }
    if (question.kind === 'text') {
      if (question.default !== undefined && (!text(question.default, 4000, 0) || question.default.includes(SLOT_PREFIX))) errors.push(`${path}.default inválido`);
      if (closed(errors, question.fills, `${path}.fills`, ['change_id', 'slot_id'])) {
        const target = changes.get(question.fills.change_id);
        const key = `${question.fills.change_id}/${question.fills.slot_id}`;
        if (!target || (target.kind !== 'create' && target.kind !== 'edit')) errors.push(`${path}.fills precisa apontar para mudança create ou edit`);
        else if (String(target.after).split(slotMarker(question.fills.slot_id)).length !== 2) errors.push(`${path}.fills precisa de um marcador único no after`);
        if (claimedSlots.has(key)) errors.push(`${path}.fills repete o slot ${key}`);
        claimedSlots.set(key, question.id);
      }
    }
  });
  for (const change of changes.values()) {
    if (typeof change.after !== 'string') continue;
    const markers = change.after.split(SLOT_PREFIX).length - 1;
    const slots = [...change.after.matchAll(SLOT)].map(match => match[1]);
    if (markers !== slots.length) errors.push(`mudança ${change.id} tem marcador de slot malformado`);
    for (const slot of slots) if (!claimedSlots.has(`${change.id}/${slot}`)) errors.push(`slot ${slot} da mudança ${change.id} não tem pergunta`);
  }
  if (agentCount > maxAgentQuestions) errors.push(`perguntas do agente passam do limite de ${maxAgentQuestions}`);
  if (contract) {
    const expected = Array.isArray(contract.eval?.human_questions) ? contract.eval.human_questions : [];
    const declared = [...byId.values()].filter(question => question.source === 'contract').map(question => question.text);
    for (const missing of expected.filter(question => !declared.includes(question))) errors.push(`pergunta do contrato ausente: ${missing}`);
    for (const extra of declared.filter(question => !expected.includes(question))) errors.push(`pergunta marcada como do contrato não existe nele: ${extra}`);
  }
  return byId;
}

function answered(question, answer) {
  if (!answer) return false;
  if (question.kind === 'text') return typeof answer.text === 'string' && answer.text.trim().length > 0;
  // Free text is context; only a chosen option settles the changes a choice governs.
  if (question.kind === 'choice') return answer.option_id !== undefined;
  return question.items.every(item => answer.items?.[item.id] !== undefined);
}

function validateAnswers(errors, answers, questions) {
  if (!object(answers)) { errors.push('answers precisa ser objeto'); return; }
  for (const [id, answer] of Object.entries(answers)) {
    const path = `answers.${id}`;
    const question = questions.get(id);
    if (!question) { errors.push(`${path} responde pergunta desconhecida`); continue; }
    const keys = { choice: ['option_id', 'text'], items: ['items', 'text'], text: ['text'] }[question.kind];
    if (!closed(errors, answer, path, [...keys, 'answered_at'], ['answered_at'])) continue;
    if (!isIsoTimestamp(answer.answered_at)) errors.push(`${path}.answered_at inválido`);
    if (answer.text !== undefined) {
      if (!text(answer.text, 4000, 0) || answer.text.includes(SLOT_PREFIX)) errors.push(`${path}.text inválido`);
      if (question.kind !== 'text' && !question.allow_free_text) errors.push(`${path}.text não é aceito nesta pergunta`);
    }
    if (answer.option_id !== undefined && !(question.options || []).some(option => option?.id === answer.option_id)) errors.push(`${path}.option_id desconhecida`);
    if (answer.items !== undefined) {
      if (!object(answer.items)) errors.push(`${path}.items precisa ser objeto`);
      else for (const [itemId, optionId] of Object.entries(answer.items)) {
        const item = (Array.isArray(question.items) ? question.items : []).find(entry => entry?.id === itemId);
        if (!item) errors.push(`${path}.items.${itemId} desconhecido`);
        else if (!(Array.isArray(item.options) ? item.options : []).some(option => option?.id === optionId)) errors.push(`${path}.items.${itemId} com opção desconhecida`);
      }
    }
  }
}

export function validateReviewDraft(value, { contract = null, root = null, maxAgentQuestions = DEFAULT_MAX_AGENT_QUESTIONS } = {}) {
  const errors = [];
  if (!closed(errors, value, 'review_draft', ['protocol_version', 'draft_id', 'state', 'origin', 'base', 'summary', 'delivery', 'changes', 'questions', 'answers', 'rejected_changes', 'privacy'])) return errors;
  if (value.protocol_version !== 1) errors.push('protocol_version precisa ser 1');
  if (!REF_ID_RE.test(value.draft_id || '')) errors.push('draft_id inválido');
  if (!REVIEW_DRAFT_STATES.includes(value.state)) errors.push('state inválido');
  validateOrigin(errors, value.origin);
  if (contract && (contract.system_id !== value.origin?.system_id || contract.version !== value.origin?.system_version)) {
    errors.push('origin diverge do System Contract');
  }
  const base = validateBase(errors, value.base);
  list(errors, value.summary, 'summary', { max: 20 }).forEach((item, i) => {
    const path = `summary[${i}]`;
    if (!closed(errors, item, path, ['id', 'label', 'value', 'evidence'])) return;
    if (!ID_RE.test(item.id || '')) errors.push(`${path}.id inválido`);
    if (!text(item.label, 120) || !text(item.value, 200)) errors.push(`${path} precisa de label e value`);
    evidence(errors, item.evidence, `${path}.evidence`, { min: 1 });
  });
  const changes = validateChanges(errors, value.changes, base);
  if (closed(errors, value.delivery, 'delivery', ['change_id'])) {
    const kind = changes.get(value.delivery.change_id)?.kind;
    if (kind !== 'create' && kind !== 'edit') errors.push('delivery.change_id precisa apontar para mudança create ou edit');
  }
  const questions = validateQuestions(errors, value.questions, changes, { contract, maxAgentQuestions });
  validateAnswers(errors, value.answers, questions);
  const rejected = list(errors, value.rejected_changes, 'rejected_changes', { max: 100 });
  unique(errors, rejected, 'rejected_changes');
  for (const id of rejected) if (!changes.has(id)) errors.push(`rejected_changes cita mudança desconhecida ${id}`);
  if (value.state === 'prepared' && ((object(value.answers) && Object.keys(value.answers).length) || rejected.length)) {
    errors.push('rascunho preparado ainda não tem resposta nem recusa');
  }
  if (value.state === 'applied' && !errors.length && pendingReviewDraftQuestions(value).length) {
    errors.push('rascunho aplicado precisa de todas as perguntas respondidas');
  }
  if (closed(errors, value.privacy, 'privacy', ['content_shared_with_community', 'private_runtime_only'])) {
    if (value.privacy.content_shared_with_community !== false) errors.push('conteúdo não pode ir à comunidade');
    if (value.privacy.private_runtime_only !== true) errors.push('rascunho vive só no runtime privado');
  }
  if (SECRET.test(JSON.stringify(value))) errors.push('rascunho parece conter segredo');
  if (root && !errors.length) {
    const paths = new Set([...base.keys(), ...value.changes.map(change => change.destination).filter(Boolean)]);
    for (const path of paths) {
      try { files.chain(root, resolve(root, path)); } catch (error) { errors.push(`${path}: ${error.message}`); }
    }
  }
  return [...new Set(errors)];
}

// The rest of the module trusts a draft that passed validateReviewDraft.

export function pendingReviewDraftQuestions(draft) {
  return draft.questions.filter(question => !answered(question, draft.answers[question.id])).map(question => question.id);
}

// Ungoverned changes start accepted; an answered option settles the changes it
// governs; a final-review refusal wins over both.
export function resolveReviewDraftChanges(draft) {
  const status = Object.fromEntries(draft.changes.map(change => [change.id, 'accepted']));
  const settle = (options, optionId) => {
    for (const id of [...options[0].effect.accept, ...options[0].effect.reject]) status[id] = 'pending';
    const chosen = options.find(option => option.id === optionId);
    if (!chosen) return;
    for (const id of chosen.effect.accept) status[id] = 'accepted';
    for (const id of chosen.effect.reject) status[id] = 'rejected';
  };
  for (const question of draft.questions) {
    const answer = draft.answers[question.id];
    if (question.kind === 'choice') settle(question.options, answer?.option_id);
    if (question.kind === 'items') for (const item of question.items) settle(item.options, answer?.items?.[item.id]);
  }
  for (const id of draft.rejected_changes) status[id] = 'rejected';
  return status;
}

export function fillReviewDraftSlots(draft) {
  const afterById = Object.fromEntries(draft.changes.filter(change => typeof change.after === 'string' && change.kind !== 'mark')
    .map(change => [change.id, change.after]));
  for (const question of draft.questions) {
    if (question.kind !== 'text') continue;
    const answer = draft.answers[question.id]?.text;
    if (answer === undefined) continue;
    const { change_id, slot_id } = question.fills;
    afterById[change_id] = afterById[change_id].split(slotMarker(slot_id)).join(answer);
  }
  return afterById;
}

const oneLine = value => String(value).replace(/\s+/g, ' ').trim();

// What the owner chose in a choice or items question, with any free text, as
// the block that lands in the delivered note: the decision lives in the vault
// and not only in the receipt.
export function reviewDecisionsRecord(draft) {
  const label = (options, id) => oneLine(options.find(option => option.id === id)?.label ?? id);
  return draft.questions.flatMap(question => {
    const answer = draft.answers[question.id];
    if (question.kind === 'text' || !answer) return [];
    const chosen = question.kind === 'choice'
      ? (answer.option_id !== undefined ? [`- ${label(question.options, answer.option_id)}`] : [])
      : question.items.filter(item => answer.items?.[item.id] !== undefined)
        .map(item => `- ${oneLine(item.label)}: ${label(item.options, answer.items[item.id])}`);
    const body = [chosen.join('\n'), answer.text?.trim()].filter(Boolean).join('\n\n');
    return body ? [`### ${oneLine(question.text)}\n\n${body}\n`] : [];
  }).join('\n');
}

// The record goes to the end of the owner's answers section when the final
// note already has one, otherwise to a new section at the end of the note.
export function withReviewDecisions(text, record) {
  if (!record) return text;
  const heading = new RegExp(`^## ${REVIEW_ANSWERS_SECTION}[ \\t]*$`, 'm').exec(text);
  if (!heading) return `${text.replace(/\n*$/, '\n')}\n## ${REVIEW_ANSWERS_SECTION}\n\n${record}`;
  const after = heading.index + heading[0].length;
  const next = /^#{1,2} /m.exec(text.slice(after));
  const end = next ? after + next.index : text.length;
  const tail = text.slice(end);
  return `${text.slice(0, end).replace(/\n*$/, '\n')}\n${record}${tail ? `\n${tail}` : ''}`;
}

// Session order comes from the draft: summary, questions in array order
// (contract before agent, enforced by the validator), then final review.
export function reviewDraftSteps(draft) {
  return [
    ...(draft.summary.length ? [{ kind: 'summary' }] : []),
    ...draft.questions.map(question => ({ kind: question.kind, question_id: question.id })),
    { kind: 'final-review' },
  ];
}

export function reviewDraftEffectiveState(draft, now = new Date()) {
  const expired = new Date(now).getTime() >= Date.parse(draft.origin.expires_at);
  return expired && (draft.state === 'prepared' || draft.state === 'in_review') ? 'expired' : draft.state;
}

function assertTransition(draft, next, now) {
  if (next === draft.state) {
    if (reviewDraftEffectiveState(draft, now) === 'expired' && next !== 'expired') fail('expired');
    return;
  }
  if (next === 'expired') {
    if (!REVIEW_DRAFT_TRANSITIONS[draft.state].includes('expired') || reviewDraftEffectiveState(draft, now) !== 'expired') fail('transition-invalid');
    return;
  }
  if (!REVIEW_DRAFT_TRANSITIONS[reviewDraftEffectiveState(draft, now)].includes(next)) fail('transition-invalid');
}

export function transitionReviewDraft(draft, next, { now = new Date() } = {}) {
  if (!REVIEW_DRAFT_STATES.includes(next)) fail('state-invalid');
  assertTransition(draft, next, now);
  if (next === 'applied' && pendingReviewDraftQuestions(draft).length) fail('answers-pending');
  return { ...draft, state: next };
}

export function hashVaultNote(root, path) {
  if (!vaultPath(path)) fail('path-invalid');
  return files.readBounded(root, resolve(root, path), { optional: true }).hash;
}

// What the preparing model may send. Everything else in the draft (origin,
// base hashes, ids, state, answers) belongs to the engine.
const REVIEW_PAYLOAD_KEYS = ['read', 'summary', 'delivery', 'changes', 'questions'];
export const REVIEW_ANSWERS_SECTION = 'Respostas do dono';

function payloadShapeValid(payload) {
  return object(payload)
    && Object.keys(payload).length === REVIEW_PAYLOAD_KEYS.length
    && REVIEW_PAYLOAD_KEYS.every(key => Object.hasOwn(payload, key))
    && ['read', 'summary', 'changes', 'questions'].every(key => Array.isArray(payload[key]))
    && payload.read.length <= MAX_BASE && payload.changes.length <= MAX_BASE
    && payload.changes.every(object) && payload.questions.every(object) && object(payload.delivery);
}

// A contract question the model left out becomes a text question whose answer
// fills a slot appended to the delivered note, so every draft covers the contract.
function withContractQuestions(payload, expected) {
  const isContract = question => question.source === 'contract';
  const delivery = payload.changes.find(change => change.id === payload.delivery.change_id);
  const fillable = (delivery?.kind === 'create' || delivery?.kind === 'edit') && typeof delivery.after === 'string';
  const taken = new Set([
    ...payload.questions.map(question => question.id),
    ...(fillable ? [...delivery.after.matchAll(SLOT)].map(match => match[1]) : []),
  ]);
  const freshId = n => {
    let id = `contrato-${n}`;
    for (let k = 2; taken.has(id); k++) id = `contrato-${n}-${k}`;
    taken.add(id);
    return id;
  };
  const added = [];
  const contractQuestions = expected.flatMap((text, i) => {
    const provided = payload.questions.filter(question => isContract(question) && question.text === text);
    if (provided.length || !fillable) return provided;
    const id = freshId(i + 1);
    added.push({ id, text });
    return [{ id, source: 'contract', kind: 'text', text, evidence: [], fills: { change_id: delivery.id, slot_id: id } }];
  });
  const stray = payload.questions.filter(question => isContract(question) && !expected.includes(question.text));
  const agent = payload.questions.filter(question => !isContract(question));
  const section = added.map(({ id, text }) => `### ${text.replace(/\s+/g, ' ').trim()}\n\n${slotMarker(id)}\n`).join('\n');
  const changes = added.length
    ? payload.changes.map(change => change === delivery
      ? { ...change, after: `${change.after.replace(/\n*$/, '\n')}\n## ${REVIEW_ANSWERS_SECTION}\n\n${section}` }
      : change)
    : payload.changes;
  return { changes, questions: [...contractQuestions, ...stray, ...agent] };
}

// The engine hashes every note the model says it read plus every change target
// and move destination, so `base` never depends on the model's word for a hash.
export function buildReviewDraft(root, payload, { contract, origin, draftId }) {
  if (!payloadShapeValid(payload)) fail('payload-invalid');
  const touched = payload.changes.flatMap(change => [change.target, change.destination]).filter(path => path !== undefined);
  const base = [...new Set([...payload.read, ...touched])].map(path => ({ path, sha256: hashVaultNote(root, path) }));
  const expected = Array.isArray(contract.eval?.human_questions) ? contract.eval.human_questions : [];
  const { changes, questions } = withContractQuestions(payload, expected);
  return {
    protocol_version: 1,
    draft_id: draftId,
    state: 'prepared',
    origin,
    base,
    summary: payload.summary,
    delivery: payload.delivery,
    changes,
    questions,
    answers: {},
    rejected_changes: [],
    privacy: { content_shared_with_community: false, private_runtime_only: true },
  };
}

export function reviewDraftBaseDrift(root, draft) {
  return draft.base.map(entry => ({ path: entry.path, expected: entry.sha256, actual: hashVaultNote(root, entry.path) }))
    .filter(entry => entry.expected !== entry.actual);
}

function draftsDirectory(root) {
  const privateRoot = resolve(root, '.cerebro', 'runtime');
  const directory = resolve(root, layout(root).reviewDrafts || DEFAULT_DIRECTORY);
  if (!directory.startsWith(`${privateRoot}${sep}`)) fail('layout-not-private');
  return directory;
}
const windowKey = window => `${window.start}--${window.end}`.replaceAll(':', '-');

// A Routine Run Receipt of a review preparation points here instead of to a
// runtime output, so readers can route it to the review session.
export function isReviewDraftRef(root, ref) {
  if (typeof ref !== 'string' || !ref) return false;
  try { return resolve(root, ref).startsWith(`${draftsDirectory(root)}${sep}`); } catch { return false; }
}

// One file per routine and window, so a new preparation replaces the previous one.
export function reviewDraftPath(root, { routine_id, window }) {
  if (!ID_RE.test(routine_id || '') || !isIsoTimestamp(window?.start) || !isIsoTimestamp(window?.end)) fail('id-invalid');
  return join(draftsDirectory(root), routine_id, `${windowKey(window)}.json`);
}

function readStored(root, path) {
  const stored = files.readBounded(root, path, { optional: true, max: MAX_DRAFT_BYTES });
  if (stored.hash === null) return null;
  let value;
  try { value = JSON.parse(stored.text); } catch { fail('state-invalid'); }
  return { value, sha256: stored.hash };
}

export function readReviewDraft(root, key, { contract, maxAgentQuestions } = {}) {
  if (!contract) fail('contract-required');
  const stored = readStored(root, reviewDraftPath(root, key));
  if (!stored) return null;
  const errors = validateReviewDraft(stored.value, { contract, root, maxAgentQuestions });
  if (errors.length) throw Object.assign(new Error('review-draft-invalid'), { errors });
  return { draft: stored.value, sha256: stored.sha256 };
}

const preparedPart = ({ answers, rejected_changes, state, ...rest }) => JSON.stringify(rest);

// expectedSha256 is the hash returned by the last read (null when absent). It
// keeps a stale Console tab from overwriting a newer preparation.
export function writeReviewDraft(root, draft, { contract, expectedSha256, maxAgentQuestions, now = new Date() } = {}) {
  if (!contract) fail('contract-required');
  const errors = validateReviewDraft(draft, { contract, root, maxAgentQuestions });
  if (errors.length) throw Object.assign(new Error('review-draft-invalid'), { errors });
  const path = reviewDraftPath(root, draft.origin);
  files.secureDirectory(root, join(draftsDirectory(root), draft.origin.routine_id));
  const current = readStored(root, path);
  if (expectedSha256 !== undefined && (current?.sha256 ?? null) !== expectedSha256) fail('changed');
  const serialized = `${JSON.stringify(draft, null, 2)}\n`;
  if (current && JSON.stringify(current.value) === JSON.stringify(draft)) return { path, sha256: current.sha256, written: false };
  if (!current) {
    if (draft.state !== 'prepared') fail('transition-invalid');
  } else {
    if (validateReviewDraft(current.value).length) fail('state-invalid');
    const previous = current.value;
    if (previous.draft_id === draft.draft_id) {
      if (preparedPart(previous) !== preparedPart(draft)) fail('prepared-content-immutable');
      if (!REVIEW_DRAFT_TRANSITIONS[previous.state].length) fail('final');
      assertTransition(previous, draft.state, now);
      if (draft.state === 'applied' && pendingReviewDraftQuestions(draft).length) fail('answers-pending');
    } else {
      if (previous.state === 'applied') fail('already-applied');
      if (draft.state !== 'prepared' || Date.parse(draft.origin.prepared_at) <= Date.parse(previous.origin.prepared_at)) fail('stale');
    }
  }
  files.atomic(root, path, serialized);
  return { path, sha256: sha256Hex(serialized), written: true };
}

// Keys of every stored draft whose file sits where its own origin points, so a
// listed key always reads back through readReviewDraft. Content is unvalidated.
export function listReviewDraftKeys(root) {
  const directory = draftsDirectory(root);
  let routines;
  try { routines = readdirSync(directory, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const keys = [];
  for (const routine of routines) {
    if (!routine.isDirectory() || !ID_RE.test(routine.name)) continue;
    for (const entry of readdirSync(join(directory, routine.name), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const path = join(directory, routine.name, entry.name);
      let origin;
      try { origin = readStored(root, path)?.value?.origin; } catch { continue; }
      const key = { routine_id: origin?.routine_id, window: { start: origin?.window?.start, end: origin?.window?.end } };
      try { if (reviewDraftPath(root, key) === path) keys.push(key); } catch { /* origem inválida não vira chave */ }
    }
  }
  return keys;
}
