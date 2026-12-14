// Client state of one review session. The server view is the truth; the client
// only holds the current step, text still being typed, and saves in flight.
// Saves run one at a time, each with the sha256 of the last view, so a stale tab
// stops at the first conflict instead of overwriting a newer draft.
const CONFLICT = 'review-draft-changed';
const READ_ONLY = new Set(['review-draft-expired', 'review-draft-final']);
// After these the vault or the draft moved: the fresh view says what to do next.
const RELOAD_AFTER_DECISION = new Set([
  'review-application-base-changed', 'review-application-preview-stale', 'review-application-busy',
  'review-application-already-applied', 'review-application-discarded', 'review-application-expired',
]);
const DECIDED = { apply: 'Alterações gravadas no vault.', discard: 'Rascunho descartado.' };

const sameAction = (left, right) => left.type === right.type
  && (left.type === 'answer' ? left.question_id === right.question_id : left.change_id === right.change_id);

export function createReviewSessionController({ key, load, save, prepare = null, onPrepared = () => {}, onChange = () => {}, onSaved = () => {} }) {
  let state = { status: 'loading', view: null, step: 0, typing: {}, pending: [], saving: false, deciding: null, conflict: false, error: '', announcement: '' };
  let queue = [];
  let running = false;
  let disposed = false;
  const set = patch => { if (disposed) return; state = { ...state, ...patch }; onChange(state); };

  async function fetchView({ keepStep, error = '' }) {
    try {
      const view = await load(key);
      const step = keepStep ? Math.min(state.step, view.steps.length - 1) : view.resume_step;
      set({ status: 'ready', view, step, typing: {}, pending: [], conflict: false, error });
    } catch (error) {
      set({ status: 'error', error: error.message || 'request-failed' });
    }
  }

  let drained = Promise.resolve();
  function pump() {
    if (!running) drained = drain();
    return drained;
  }
  async function drain() {
    running = true;
    set({ saving: true });
    while (queue.length && !disposed) {
      const action = queue.shift();
      try {
        const view = await save({ key, expected_sha256: state.view.sha256, action });
        set({ view, pending: state.pending.filter(item => item !== action), announcement: action.type === 'answer' ? 'Resposta salva no rascunho.' : 'Recusa salva no rascunho.' });
        onSaved(view);
      } catch (error) {
        // Text that did not reach the draft goes back to the field, so a retry
        // (leaving the step again) resends it instead of losing it.
        const unsent = [action, ...queue].filter(item => item.type === 'answer' && typeof item.answer?.text === 'string');
        const typing = { ...Object.fromEntries(unsent.map(item => [item.question_id, item.answer.text])), ...state.typing };
        queue = [];
        const code = error.message || 'request-failed';
        set({ pending: [], typing, conflict: code === CONFLICT, error: code === CONFLICT ? '' : code, announcement: '' });
        if (READ_ONLY.has(code)) await fetchView({ keepStep: true, error: code });
      }
    }
    running = false;
    set({ saving: false });
  }

  function enqueue(action) {
    if (!state.view?.editable || state.conflict) return;
    queue = [...queue.filter(item => !sameAction(item, action)), action];
    set({ pending: [...state.pending.filter(item => !sameAction(item, action)), action], error: '' });
    void pump();
  }

  // Text typed but not yet saved is sent when the owner leaves the step.
  function flushTyping({ acceptDefault = false } = {}) {
    const step = state.view?.steps[state.step];
    const question = step?.question_id && state.view.draft.questions.find(item => item.id === step.question_id);
    if (!question || !state.view.editable) return;
    const typed = state.typing[question.id];
    const saved = answerOf(state, question.id);
    const current = answerOf({ ...state, typing: {} }, question.id)?.text ?? '';
    if (typed !== undefined && typed !== current) {
      enqueue({ type: 'answer', question_id: question.id, answer: saved });
    } else if (acceptDefault && question.kind === 'text' && saved === undefined && question.default) {
      enqueue({ type: 'answer', question_id: question.id, answer: { text: question.default } });
    }
    const { [question.id]: _sent, ...typing } = state.typing;
    set({ typing });
  }

  return {
    getState: () => state,
    start: () => fetchView({ keepStep: false }),
    reload: () => { queue = []; return fetchView({ keepStep: true }); },
    goTo(index) {
      if (!state.view || index < 0 || index >= state.view.steps.length || index === state.step) return;
      flushTyping();
      set({ step: index, announcement: '' });
    },
    next() {
      if (!state.view || state.step >= state.view.steps.length - 1) return;
      flushTyping({ acceptDefault: true });
      set({ step: state.step + 1, announcement: '' });
    },
    back() {
      if (!state.view || state.step === 0) return;
      flushTyping();
      set({ step: state.step - 1, announcement: '' });
    },
    choose(questionId, patch) {
      const { [questionId]: typed, ...typing } = state.typing;
      const saved = answerOf(state, questionId) || {};
      const answer = { option_id: saved.option_id, items: saved.items, text: typed ?? saved.text, ...patch };
      if (patch.items) answer.items = { ...saved.items, ...patch.items };
      delete answer.answered_at;
      set({ typing });
      enqueue({ type: 'answer', question_id: questionId, answer });
    },
    type(questionId, text) {
      if (!state.view?.editable || state.conflict) return;
      set({ typing: { ...state.typing, [questionId]: text } });
    },
    reject(changeId, rejected) { enqueue({ type: 'reject', change_id: changeId, rejected }); },
    // Apply or discard: waits for answers still in flight, then sends the
    // decision with the hash of the view it was made on.
    async decide(action) {
      if (!state.view || state.deciding || state.conflict) return;
      set({ error: '' });
      flushTyping();
      await pump();
      if (state.conflict || state.error) return;
      set({ deciding: action.type, error: '', announcement: '' });
      try {
        const view = await save({ key, expected_sha256: state.view.sha256, action });
        set({ view, deciding: null, announcement: DECIDED[action.type] });
        onSaved(view);
      } catch (error) {
        const code = error.message || 'request-failed';
        set({ deciding: null, conflict: code === CONFLICT, error: code === CONFLICT ? '' : code });
        if (RELOAD_AFTER_DECISION.has(code)) await fetchView({ keepStep: true, error: code });
      }
    },
    canPrepare: () => typeof prepare === 'function',
    async prepareAgain() {
      if (!prepare || state.deciding) return;
      set({ deciding: 'prepare', error: '', announcement: '' });
      try {
        await prepare(key);
        set({ deciding: null });
        onPrepared();
      } catch (error) {
        set({ deciding: null, error: error.message || 'request-failed' });
      }
    },
    // Leaving keeps what was typed: it is saved before the screen goes away.
    leave() { flushTyping(); return drained; },
    hasUnsavedWork: () => Object.keys(state.typing).length > 0 || state.pending.length > 0,
    dispose() { disposed = true; queue = []; },
  };
}

// The answer the screen should show: what is being typed, then what is queued,
// then what the server holds.
export function answerOf(state, questionId) {
  const queued = [...state.pending].reverse().find(item => item.type === 'answer' && item.question_id === questionId);
  const base = queued ? queued.answer : state.view?.draft.answers[questionId];
  const typed = state.typing[questionId];
  if (typed === undefined) return base;
  return { ...base, text: typed };
}

export function changeStatusOf(state, changeId) {
  const queued = [...state.pending].reverse().find(item => item.type === 'reject' && item.change_id === changeId);
  const changes = state.view.changes;
  if (!queued) return { status: changes.status[changeId], byAnswers: changes.status_from_answers[changeId], refused: state.view.draft.rejected_changes.includes(changeId) };
  return { status: queued.rejected ? 'rejected' : changes.status_from_answers[changeId], byAnswers: changes.status_from_answers[changeId], refused: queued.rejected };
}
