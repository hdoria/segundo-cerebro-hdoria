// Review session: what the Console reads from a Review Draft and the edits it
// may make to one (answers and final-review refusals), plus the two final
// decisions, apply and discard, which review-application.mjs carries out.
import { systemContract } from './context-snapshot-runtime.mjs';
import { loadRoutineContract } from './routine-protocol.mjs';
import {
  fillReviewDraftSlots, listReviewDraftKeys, reviewDecisionsRecord, pendingReviewDraftQuestions, readReviewDraft,
  resolveReviewDraftChanges, reviewDraftEffectiveState, reviewDraftSteps, transitionReviewDraft, writeReviewDraft,
} from './review-draft.mjs';
import {
  applyReviewApplication, discardReviewDraft, previewReviewApplication, readReviewApplicationReceipt,
  reconcileReviewApplication, reviewApplicationConflict,
} from './review-application.mjs';

const EDITABLE = new Set(['prepared', 'in_review']);
const ANSWER_KEYS = { choice: ['option_id', 'text'], items: ['items', 'text'], text: ['text'] };
const fail = code => { throw new Error(`review-draft-${code}`); };

function contractsFor(root, routineId) {
  let routine;
  try { routine = loadRoutineContract(root, routineId).contract; } catch { fail('contract-missing'); }
  try { return { routine, contract: systemContract(root, routine.system_ref) }; } catch (error) {
    fail(error?.message === 'context-system-contract-missing' ? 'contract-missing' : 'contract-invalid');
  }
}

// A draft is read only by the key its own origin points to, so every save of
// what was read lands on the same file.
function readStored(root, key) {
  const contracts = contractsFor(root, key.routine_id);
  const stored = readReviewDraft(root, key, { contract: contracts.contract });
  const origin = stored?.draft.origin;
  if (!stored || origin.routine_id !== key.routine_id || origin.window.start !== key.window.start || origin.window.end !== key.window.end) {
    throw new Error('not-found');
  }
  return { ...contracts, ...stored };
}

function resumeStep(draft, steps, pending) {
  if (draft.state === 'prepared') return 0;
  const next = steps.findIndex(step => pending.includes(step.question_id));
  return next === -1 ? steps.length - 1 : next;
}

const blocked = error => {
  if (!/^review-application-[a-z-]+$/.test(error?.message || '')) throw error;
  return {
    status: 'blocked', reason_code: error.message,
    changed: error.changed || [], paths: error.paths || [], change_id: error.change_id || null,
  };
};

// What confirming would do right now. The plan digest is what the apply action
// sends back, so the write is bound to the vault this view saw. A journal a
// crash left behind is reconciled first, in every state, and a conflict any
// recovery recorded for this draft is shown in every state but the final ones.
export function reviewApplicationView(root, key, draft, { now = new Date() } = {}) {
  try { reconcileReviewApplication(root, key); } catch (error) { return blocked(error); }
  if (draft.state === 'applied' || draft.state === 'discarded') {
    return { status: draft.state, receipt: readReviewApplicationReceipt(root, draft.draft_id) };
  }
  let conflict;
  try { conflict = reviewApplicationConflict(root, key, draft.draft_id); } catch (error) { return blocked(error); }
  if (conflict) return { status: 'blocked', reason_code: conflict.reason_code, changed: [], paths: conflict.paths, change_id: null };
  if (reviewDraftEffectiveState(draft, now) !== 'in_review' || pendingReviewDraftQuestions(draft).length) return { status: 'incomplete' };
  try {
    const plan = previewReviewApplication(root, key, { clock: () => now });
    return {
      status: 'ready', plan_digest: plan.plan_digest,
      files: plan.files.map(file => ({ path: file.path, operation: file.operation, change_ids: file.changes.map(change => change.id) })),
    };
  } catch (error) { return blocked(error); }
}

export function reviewSessionView({ draft, sha256, routine, application = null }, { now = new Date() } = {}) {
  const state = reviewDraftEffectiveState(draft, now);
  const steps = reviewDraftSteps(draft);
  const pending = pendingReviewDraftQuestions(draft);
  return {
    key: { routine_id: draft.origin.routine_id, window: draft.origin.window },
    routine_name: routine.name,
    sha256,
    state,
    editable: EDITABLE.has(state),
    draft,
    steps,
    pending_questions: pending,
    resume_step: resumeStep(draft, steps, pending),
    application,
    changes: {
      status: resolveReviewDraftChanges(draft),
      status_from_answers: resolveReviewDraftChanges({ ...draft, rejected_changes: [] }),
      after: fillReviewDraftSlots(draft),
      decisions: reviewDecisionsRecord(draft),
    },
  };
}

// An answer with nothing chosen and nothing written clears the question.
function answerFor(question, raw, now) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('answer-invalid');
  const picked = Object.fromEntries(ANSWER_KEYS[question.kind].filter(key => raw[key] !== undefined).map(key => [key, raw[key]]));
  const empty = (picked.text === undefined || picked.text === '') && picked.option_id === undefined
    && (picked.items === undefined || (picked.items && typeof picked.items === 'object' && !Object.keys(picked.items).length));
  return empty ? null : { ...picked, answered_at: new Date(now).toISOString() };
}

// Pure: the next draft after one session action. The first answer or refusal
// moves a prepared draft into review; an expired or final draft refuses both.
export function reduceReviewSession(draft, action, { now = new Date() } = {}) {
  const state = reviewDraftEffectiveState(draft, now);
  if (state === 'expired') fail('expired');
  if (!EDITABLE.has(state)) fail('final');
  let next;
  if (action?.type === 'answer') {
    const question = draft.questions.find(item => item.id === action.question_id);
    if (!question) fail('question-unknown');
    const { [question.id]: _previous, ...answers } = draft.answers;
    const answer = answerFor(question, action.answer, now);
    next = { ...draft, answers: answer ? { ...answers, [question.id]: answer } : answers };
  } else if (action?.type === 'reject') {
    if (!draft.changes.some(change => change.id === action.change_id)) fail('change-unknown');
    if (typeof action.rejected !== 'boolean') fail('action-invalid');
    const others = draft.rejected_changes.filter(id => id !== action.change_id);
    next = { ...draft, rejected_changes: action.rejected ? [...others, action.change_id] : others };
  } else fail('action-invalid');
  const started = Object.keys(next.answers).length > 0 || next.rejected_changes.length > 0;
  return draft.state === 'prepared' && started ? transitionReviewDraft(next, 'in_review', { now }) : next;
}

export function readReviewSession(root, key, { now = new Date() } = {}) {
  const stored = readStored(root, key);
  return reviewSessionView({ ...stored, application: reviewApplicationView(root, key, stored.draft, { now }) }, { now });
}

// Apply and discard end the session. Both run under the application lock
// with their own hash check; expected_sha256 also ties them to this view.
const DECISIONS = {
  apply: (root, key, action, clock) => applyReviewApplication(root, key, { approved_by: action.approved_by, plan_digest: action.plan_digest }, { clock }),
  discard: (root, key, action, clock) => discardReviewDraft(root, key, { approved_by: action.approved_by }, { clock }),
};

export function updateReviewSession(root, key, { expectedSha256, action }, { now = new Date() } = {}) {
  const stored = readStored(root, key);
  if (stored.sha256 !== expectedSha256) fail('changed');
  if (Object.hasOwn(DECISIONS, action?.type ?? '')) {
    DECISIONS[action.type](root, key, action, () => now);
    return readReviewSession(root, key, { now });
  }
  const draft = reduceReviewSession(stored.draft, action, { now });
  // The stored draft was valid when read, so an invalid result comes from this
  // action (text too long, something that looks like a secret).
  let written;
  try { written = writeReviewDraft(root, draft, { contract: stored.contract, expectedSha256, now }); } catch (error) {
    if (error?.message === 'review-draft-invalid') fail('answer-invalid');
    throw error;
  }
  return reviewSessionView({ draft, sha256: written.sha256, routine: stored.routine, application: reviewApplicationView(root, key, draft, { now }) }, { now });
}

// Drafts the owner can still open: waiting for answers, or expired but readable.
// A draft the owner can no longer act on (applied, discarded, expired or
// unreadable) is reconciled here, so a crash never waits for a visit that may
// not come. A conflict that recovery finds is recorded for the draft's own
// view. An editable draft is reconciled when opened.
export function listReviewSessions(root, { now = new Date() } = {}) {
  const sessions = [];
  let unreadable = 0;
  for (const key of listReviewDraftKeys(root)) {
    let view = null;
    try { view = reviewSessionView(readStored(root, key), { now }); } catch { unreadable += 1; }
    if (!view || !EDITABLE.has(view.state)) {
      try { reconcileReviewApplication(root, key); } catch { /* left for the next call with this key */ }
    }
    if (!view || (!EDITABLE.has(view.state) && view.state !== 'expired')) continue;
    const { origin, questions, changes } = view.draft;
    sessions.push({
      key: view.key, routine_name: view.routine_name, state: view.state,
      prepared_at: origin.prepared_at, expires_at: origin.expires_at,
      questions: questions.length, pending_questions: view.pending_questions.length, changes: changes.length,
    });
  }
  sessions.sort((left, right) => Date.parse(left.expires_at) - Date.parse(right.expires_at));
  return { sessions, unreadable };
}
