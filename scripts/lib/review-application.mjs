// Apply phase of a human-gated routine (ADR 0001, ADR 0003): a confirmed
// Review Draft becomes vault writes, all of them or none, plus a private
// receipt. This module never runs git: the owner commits the vault.
import { randomUUID } from 'node:crypto';
import { readdirSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, posix, resolve, sep } from 'node:path';
import { REF_ID_RE, layout } from './system-protocol.mjs';
import { systemContract } from './context-snapshot-runtime.mjs';
import { loadExecutorBinding, loadRoutineContract } from './routine-protocol.mjs';
import { withLedgerLock } from './ledger-lock.mjs';
import { publicMarkdownParts } from './note-visibility.mjs';
import { contractNoteType } from './vault-contracts.mjs';
import {
  MAX_REVIEW_NOTE_BYTES, fillReviewDraftSlots, pendingReviewDraftQuestions, readReviewDraft, reviewDecisionsRecord,
  withReviewDecisions,
  resolveReviewDraftChanges, reviewDraftBaseDrift, reviewDraftEffectiveState, reviewDraftPath,
  transitionReviewDraft, writeReviewDraft,
} from './review-draft.mjs';
import {
  BLOCKED_DIRS, CREDENTIAL_NAME, isIsoTimestamp, isSafeVaultRef, safeLocalFiles, sha256Hex,
} from './safe-local-files.mjs';

const PREFIX = 'review-application-';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const RECEIPT_ID = /^review-application-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SECRET = /Bearer\s+|-----BEGIN .*PRIVATE KEY-----|\b(?:sk|ghp|xoxb)[-_A-Za-z0-9]{12,}/i;
const MAX_DRAFT_BYTES = 4 * 1024 * 1024;
const APPLICATIONS = '.cerebro/runtime/review-applications';
const RECEIPTS = '.cerebro/runtime/receipts/review-applications';

const fail = (code, details = {}) => { throw Object.assign(new Error(`${PREFIX}${code}`), details); };
const { chain, assertChain, readBounded, secureDirectory, writeExclusive, atomic } = safeLocalFiles({
  fail, maxBytes: MAX_REVIEW_NOTE_BYTES, tempPrefix: '.review-application-',
});
// Vault folders and new notes get the modes any folder or note the owner
// creates gets under the umask; runtime files keep the private defaults.
const VAULT_DIRECTORY_MODE = 0o777;
const VAULT_NOTE_MODE = 0o666;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const vaultPath = value => isSafeVaultRef(value, { unicode: true });
const hashOrNull = value => value === null || HASH.test(value ?? '');

function actor(value) { if (typeof value !== 'string' || !REF_ID_RE.test(value)) fail('actor-invalid'); return value; }
function clockNow(clock = () => new Date()) {
  const value = new Date(typeof clock === 'function' ? clock() : clock);
  if (!Number.isFinite(value.getTime())) fail('clock-invalid');
  return value;
}

// review-draft.mjs speaks its own namespace; callers of this module get one.
const DRAFT_CODES = { invalid: 'draft-invalid', 'state-invalid': 'draft-invalid', changed: 'draft-changed', 'id-invalid': 'key-invalid' };
function fromDraft(action) {
  try { return action(); } catch (error) {
    const match = /^review-draft-([a-z-]+)$/.exec(error?.message || '');
    if (!match) throw error;
    return fail(DRAFT_CODES[match[1]] || match[1], error.errors ? { errors: error.errors } : {});
  }
}

function keyPaths(root, key) {
  if (!object(key)) fail('key-invalid');
  const draft = fromDraft(() => reviewDraftPath(root, key));
  const parent = resolve(root, APPLICATIONS, key.routine_id);
  const name = basename(draft, '.json');
  return { draft, parent, name, journal: join(parent, name) };
}
const receiptPath = (root, draftId) => resolve(root, RECEIPTS, `${draftId}.json`);

// Every valid System Contract declares a human gate, so the gate alone cannot
// tell routines apart. What the review phase replaces is an unattended vault
// write: only a workspace-write routine of a gated System prepares a draft. A
// read-only routine already delivers a private output to the judgment queue.
export function reviewGateSystem(root, routineContract) {
  if (routineContract.permission_mode !== 'workspace-write') return null;
  let system;
  try {
    system = systemContract(root, routineContract.system_ref);
  } catch (error) {
    if (error?.message === 'context-system-contract-missing') return null;
    throw new Error('review-system-contract-invalid');
  }
  const questions = Array.isArray(system.eval?.human_questions) ? system.eval.human_questions : [];
  return system.result?.human_gate || questions.length ? system : null;
}

function loadContext(root, key) {
  const paths = keyPaths(root, key);
  let routine;
  try { routine = loadRoutineContract(root, key.routine_id).contract; } catch { fail('routine-missing'); }
  let system;
  try { system = reviewGateSystem(root, routine); } catch { fail('system-invalid'); }
  if (!system) fail('routine-not-gated');
  const stored = fromDraft(() => readReviewDraft(root, key, { contract: system }));
  if (!stored) fail('draft-missing');
  return { paths, routine, system, draft: stored.draft, draftSha256: stored.sha256 };
}

// A workspace-write routine writes only inside its executor workspace, and the
// review phase keeps that boundary for the writes it defers. Access requests
// govern external sources, which a draft never touches.
function writeScope(root, routine, origin, now) {
  if (routine.version !== origin.routine_version || routine.system_ref !== origin.system_id) fail('routine-changed');
  if (routine.lifecycle !== 'approved' || Date.parse(routine.approval.approved_at) > now.getTime()) fail('grant-denied');
  let binding;
  try { binding = loadExecutorBinding(root, routine.executor.binding_ref).binding; } catch { fail('grant-denied'); }
  if (binding.workspace_ref !== routine.placement.workspace_ref || binding.permission_profile !== 'workspace-write') fail('grant-denied');
  const brain = resolve(root);
  const workspace = resolve(root, binding.workspace_path);
  if (workspace !== brain && !workspace.startsWith(`${brain}${sep}`)) fail('grant-denied');
  return path => workspace === brain || resolve(root, path).startsWith(`${workspace}${sep}`);
}

// A routine writes only an ordinary Markdown note the owner keeps. Entry files
// the engine projects, the `sistema/` folder of canonical notes (at the vault
// root and at the knowledge root the contract compiler reads), folders the note
// browser hides and credential-like names stay out of reach, whatever the
// grant allows. `.cerebro/` never passes isSafeVaultRef. A note the compiler
// selects by its `type` is refused wherever it lives, in buildPlan.
const PROJECTED_NOTES = new Set(['agents.md', 'claude.md', 'gemini.md']);
function systemFolders(root) {
  const knowledge = posix.normalize(String(layout(root).knowledgeRoot || '.')).replace(/\/+$/, '').toLowerCase();
  return knowledge === '.' ? ['sistema/'] : ['sistema/', `${knowledge}/sistema/`];
}
function writableNote(path, folders) {
  const parts = path.split('/');
  return /\.md$/i.test(path) && !PROJECTED_NOTES.has(parts.at(-1).toLowerCase())
    && !folders.some(folder => path.toLowerCase().startsWith(folder))
    && !parts.some(part => BLOCKED_DIRS.has(part.toLowerCase()) || CREDENTIAL_NAME.test(part));
}

function contentAllowed(text) {
  try { publicMarkdownParts(text); } catch { fail('content-private'); }
  if (SECRET.test(text)) fail('content-secret');
}

function applyEdit(text, change, after) {
  const parts = text.split(change.before);
  if (parts.length !== 2) fail('edit-mismatch', { change_id: change.id });
  return parts[0] + after + parts[1];
}

// `mark` edits one top-level scalar line of the frontmatter and nothing else.
// Anything this reader cannot read back with certainty is refused, not guessed.
const FRONTMATTER = /^---[ \t]*\r?\n((?:[\s\S]*?\r?\n)?)---[ \t]*(?:\r?\n|$)/;
// Plain scalars YAML 1.1 or 1.2 resolves to something other than the text:
// booleans, null, numbers and dates.
const YAML_KEYWORD = /^(?:true|false|yes|no|on|off|y|n|null|~)$/i;
const YAML_NUMBER = /^[-+]?(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[-+]?\d+)?$|^0x[\da-f_]+$|^0o?[0-7_]+$|^0b[01_]+$|^[-+]?\.(?:inf|nan)$/i;
const YAML_DATE = /^\d{4}-\d{1,2}-\d{1,2}(?:$|[Tt \t])/;
const retyped = value => YAML_KEYWORD.test(value) || YAML_NUMBER.test(value) || YAML_DATE.test(value);
function frontmatter(text) {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const source = text.slice(bom.length);
  const match = FRONTMATTER.exec(source);
  if (!match && /^---[ \t]*\r?\n/.test(source)) return null;
  if (!match) return { bom, head: '', body: '', tail: source, present: false };
  const head = source.slice(0, source.indexOf('\n') + 1);
  return { bom, head, body: match[1], tail: source.slice(head.length + match[1].length), present: true };
}
function propertyLine(body, property) {
  const lines = body.split(/(?<=\n)/);
  const at = lines.flatMap((line, i) => (new RegExp(`^(["']?)${property}\\1[ \\t]*:`).test(line) ? [i] : []));
  if (at.length > 1) return null;
  return { lines, index: at[0] ?? -1 };
}
// The value as YAML reads it: `text`, and whether it is a string. A trailing
// comment, a block or flow value, or a nested line is unsupported.
function scalarValue(line, next) {
  const raw = line.slice(line.indexOf(':') + 1).replace(/\r?\n$/, '').trim();
  if (!raw || /^[|>[{&*!#%@`]/.test(raw) || (next !== undefined && /^[ \t-]/.test(next))) return undefined;
  if (raw.startsWith('"')) { try { const value = JSON.parse(raw); return typeof value === 'string' ? { text: value, string: true } : undefined; } catch { return undefined; } }
  if (raw.startsWith("'")) return /^'(?:[^']|'')*'$/.test(raw) ? { text: raw.slice(1, -1).replaceAll("''", "'"), string: true } : undefined;
  if (/\s#|:\s/.test(raw)) return undefined;
  return { text: raw, string: !retyped(raw) };
}
function readProperty(text, property) {
  const parts = frontmatter(text);
  if (!parts) return undefined;
  const found = propertyLine(parts.body, property);
  if (!found) return undefined;
  if (found.index < 0) return null;
  return scalarValue(found.lines[found.index], found.lines[found.index + 1]);
}
function formatScalar(value) {
  return /^[\p{L}\p{N}][\p{L}\p{N} _./-]*$/u.test(value) && value === value.trim() && !retyped(value) ? value : JSON.stringify(value);
}
// Plain numbers, booleans and dates in the forms every YAML version reads alike.
const PORTABLE_KINDS = [/^[-+]?(?:0|[1-9]\d*)(?:\.\d+)?$/, /^(?:true|false|True|False|TRUE|FALSE)$/, /^\d{4}-\d{2}-\d{2}$/];
const sameKind = (before, after) => PORTABLE_KINDS.some(kind => kind.test(before) && kind.test(after));
// `before` is matched on the text the preparing model read; the line written
// back must read as exactly `after`. A plain number, boolean or date stays one
// when `after` is of the same kind; any other value is written as a string.
function markProperty(text, change) {
  const current = readProperty(text, change.property);
  if (current === undefined) fail('mark-unsupported', { change_id: change.id });
  if ((current?.text ?? null) !== change.before) fail('mark-mismatch', { change_id: change.id });
  const parts = frontmatter(text);
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const { lines, index } = propertyLine(parts.body, change.property);
  const typed = current !== null && !current.string && sameKind(current.text, change.after);
  const line = `${change.property}: ${typed ? change.after : formatScalar(change.after)}`;
  if (index >= 0) lines[index] = `${line}${/\r?\n$/.exec(lines[index])?.[0] ?? ''}`;
  else lines.push(`${line}${newline}`);
  const head = parts.present ? parts.head : `---${newline}`;
  const tail = parts.present ? parts.tail : `---${newline}${parts.tail}`;
  const result = `${parts.bom}${head}${lines.join('')}${tail}`;
  const written = readProperty(result, change.property);
  if (!written || written.string === typed || written.text !== change.after) fail('mark-unsupported', { change_id: change.id });
  return result;
}

// One entry per vault file, in write order: creates and updates in the order
// their first change appears, deletions (move sources) last, so a crash never
// leaves a moved note in neither place.
function fileOperations(root, accepted, afterById, { delivery, record }) {
  const files = new Map();
  const entry = path => {
    if (!files.has(path)) {
      const before = readBounded(root, resolve(root, path), { optional: true });
      files.set(path, { path, before, after: before.hash === null ? null : before.text, mode: before.hash === null ? VAULT_NOTE_MODE : before.mode, changes: [] });
    }
    return files.get(path);
  };
  for (const change of accepted) {
    const file = entry(change.target);
    file.changes.push({ id: change.id, kind: change.kind, reason: change.reason });
    if (change.kind === 'create') file.after = afterById[change.id];
    if (change.kind === 'edit') file.after = applyEdit(file.after, change, afterById[change.id]);
    if (change.kind === 'mark') file.after = markProperty(file.after, change);
    if (change.kind === 'move') {
      const destination = entry(change.destination);
      destination.after = file.after; destination.mode = file.before.mode;
      destination.changes.push({ id: change.id, kind: change.kind, reason: change.reason });
      file.after = null;
    }
  }
  // The owner's choices close the delivered note, after every change to it.
  const delivered = accepted.find(change => change.id === delivery);
  const deliveredFile = delivered && files.get(delivered.target);
  if (deliveredFile && deliveredFile.after !== null) deliveredFile.after = withReviewDecisions(deliveredFile.after, record);
  return [...files.values()].map(file => ({
    ...file,
    operation: file.before.hash === null ? 'create' : file.after === null ? 'delete' : 'update',
    after_sha256: file.after === null ? null : sha256Hex(file.after),
  })).sort((a, b) => (a.operation === 'delete') - (b.operation === 'delete'));
}

function missingDirectories(root, files) {
  const missing = new Set();
  for (const file of files.filter(item => item.operation === 'create')) {
    const { paths, identities } = chain(root, resolve(root, file.path));
    for (const path of paths.slice(identities.length, -1)) missing.add(path.slice(resolve(root).length + 1));
  }
  return [...missing].sort((a, b) => a.split('/').length - b.split('/').length);
}

function buildPlan(root, context, now) {
  const { draft } = context;
  const state = reviewDraftEffectiveState(draft, now);
  if (state !== 'in_review') fail({ applied: 'already-applied', discarded: 'discarded', expired: 'expired' }[state] || 'not-in-review');
  const conflict = readConflict(root, context.paths.journal);
  if (conflict?.draft_id === draft.draft_id) fail('recovery-conflict', { paths: conflict.paths });
  const pending = pendingReviewDraftQuestions(draft);
  if (pending.length) fail('answers-pending', { questions: pending });
  const changed = fromDraft(() => reviewDraftBaseDrift(root, draft));
  if (changed.length) fail('base-changed', { changed: changed.map(entry => entry.path) });
  const status = resolveReviewDraftChanges(draft);
  const accepted = draft.changes.filter(change => status[change.id] === 'accepted');
  const rejected = draft.changes.filter(change => status[change.id] === 'rejected').map(change => change.id);
  const written = [...new Set(accepted.flatMap(change => [change.target, change.destination]).filter(Boolean))];
  const folders = systemFolders(root);
  const refused = written.filter(path => !writableNote(path, folders));
  if (refused.length) fail('target-not-allowed', { paths: refused });
  const inScope = writeScope(root, context.routine, draft.origin, now);
  const outside = written.filter(path => !inScope(path));
  if (outside.length) fail('target-outside-grant', { paths: outside });
  const files = fileOperations(root, accepted, fillReviewDraftSlots(draft), {
    delivery: draft.delivery.change_id, record: reviewDecisionsRecord(draft),
  });
  const contracts = files.filter(file => [file.before.text, file.after].some(text => typeof text === 'string' && contractNoteType(text)));
  if (contracts.length) fail('target-not-allowed', { paths: contracts.map(file => file.path) });
  for (const file of files) {
    if (file.before.hash !== null) contentAllowed(file.before.text);
    if (file.after !== null) {
      contentAllowed(file.after);
      if (Buffer.byteLength(file.after) > MAX_REVIEW_NOTE_BYTES) fail('file-too-large', { paths: [file.path] });
    }
  }
  const binding = {
    protocol_version: 1, draft_id: draft.draft_id, draft_sha256: context.draftSha256,
    files: files.map(file => ({ path: file.path, operation: file.operation, before_sha256: file.before.hash, after_sha256: file.after_sha256 })),
  };
  return {
    ...context, files, accepted: accepted.map(change => change.id), rejected,
    directories: missingDirectories(root, files), plan_digest: sha256Hex(JSON.stringify(binding)),
  };
}

function answersForReceipt(draft) {
  return Object.fromEntries(Object.entries(draft.answers).map(([id, answer]) => [id, {
    answered_at: answer.answered_at,
    ...(answer.option_id !== undefined ? { option_id: answer.option_id } : {}),
    ...(answer.items !== undefined ? { items: answer.items } : {}),
    ...(answer.text !== undefined ? { text_sha256: sha256Hex(answer.text) } : {}),
  }]));
}

// draft_sha256 is filled in once the draft reaches its final state, which
// writeReviewDraft then keeps immutable.
function receiptBody(draft, { outcome, approvedBy, now, plan = null }) {
  return {
    protocol_version: 1,
    receipt_id: `review-application-${randomUUID()}`,
    outcome,
    decided_at: now.toISOString(),
    approved_by: approvedBy,
    draft_id: draft.draft_id,
    draft_sha256: null,
    origin: draft.origin,
    plan_digest: plan ? plan.plan_digest : null,
    accepted_changes: plan ? plan.accepted : [],
    rejected_changes: plan ? plan.rejected : [],
    answers: answersForReceipt(draft),
    files: plan ? plan.files.map(file => ({
      path: file.path, operation: file.operation, before_sha256: file.before.hash, after_sha256: file.after_sha256,
    })) : [],
    privacy: { content_shared_with_community: false, private_runtime_only: true },
  };
}

export function validateReviewApplicationReceipt(value) {
  const errors = [];
  const keys = ['protocol_version', 'receipt_id', 'outcome', 'decided_at', 'approved_by', 'draft_id', 'draft_sha256',
    'origin', 'plan_digest', 'accepted_changes', 'rejected_changes', 'answers', 'files', 'privacy'];
  if (!object(value)) return ['review application receipt precisa ser objeto'];
  for (const key of Object.keys(value)) if (!keys.includes(key)) errors.push(`${key} não é permitido`);
  for (const key of keys) if (!(key in value)) errors.push(`${key} é obrigatório`);
  if (value.protocol_version !== 1) errors.push('protocol_version precisa ser 1');
  if (!RECEIPT_ID.test(value.receipt_id || '')) errors.push('receipt_id inválido');
  if (!['applied', 'discarded'].includes(value.outcome)) errors.push('outcome inválido');
  if (!isIsoTimestamp(value.decided_at)) errors.push('decided_at inválido');
  if (!REF_ID_RE.test(value.approved_by || '')) errors.push('approved_by inválido');
  if (!REF_ID_RE.test(value.draft_id || '')) errors.push('draft_id inválido');
  if (!HASH.test(value.draft_sha256 || '')) errors.push('draft_sha256 inválido');
  if (!object(value.origin) || !ID.test(value.origin.routine_id || '') || !REF_ID_RE.test(value.origin.run_id || '')
    || !object(value.origin.window)) errors.push('origin inválida');
  if (value.outcome === 'applied' ? !HASH.test(value.plan_digest || '') : value.plan_digest !== null) errors.push('plan_digest inválido');
  for (const field of ['accepted_changes', 'rejected_changes']) {
    if (!Array.isArray(value[field]) || value[field].some(id => !ID.test(id || ''))) errors.push(`${field} inválido`);
  }
  if (!object(value.answers)) errors.push('answers precisa ser objeto');
  else for (const [id, answer] of Object.entries(value.answers)) {
    if (!ID.test(id) || !object(answer) || !isIsoTimestamp(answer.answered_at)
      || Object.keys(answer).some(key => !['answered_at', 'option_id', 'items', 'text_sha256'].includes(key))
      || (answer.option_id !== undefined && !ID.test(answer.option_id))
      || (answer.items !== undefined && (!object(answer.items) || Object.values(answer.items).some(option => !ID.test(option || ''))))
      || (answer.text_sha256 !== undefined && !HASH.test(answer.text_sha256))) errors.push(`answers.${id} inválida`);
  }
  if (!Array.isArray(value.files)) errors.push('files precisa ser lista');
  else value.files.forEach((file, i) => {
    if (!object(file) || Object.keys(file).length !== 4 || !vaultPath(file.path)
      || !['create', 'update', 'delete'].includes(file.operation)
      || !hashOrNull(file.before_sha256) || !hashOrNull(file.after_sha256)
      || (file.before_sha256 === null) !== (file.operation === 'create')
      || (file.after_sha256 === null) !== (file.operation === 'delete')) errors.push(`files[${i}] inválido`);
  });
  if (value.outcome === 'discarded' && (value.files?.length || value.accepted_changes?.length || value.rejected_changes?.length)) {
    errors.push('descarte não aplica nem recusa mudança');
  }
  if (!object(value.privacy) || value.privacy.content_shared_with_community !== false || value.privacy.private_runtime_only !== true
    || Object.keys(value.privacy).length !== 2) errors.push('privacy inválida');
  if (SECRET.test(JSON.stringify(value))) errors.push('recibo parece conter segredo');
  return errors;
}

export function readReviewApplicationReceipt(root, draftId) {
  if (!REF_ID_RE.test(draftId || '')) fail('id-invalid');
  const stored = readBounded(root, receiptPath(root, draftId), { optional: true });
  if (stored.hash === null) return null;
  let value;
  try { value = JSON.parse(stored.text); } catch { fail('state-invalid'); }
  if (validateReviewApplicationReceipt(value).length || value.draft_id !== draftId) fail('state-invalid');
  return value;
}

function storedDraft(root, path) {
  const stored = readBounded(root, path, { optional: true, max: MAX_DRAFT_BYTES });
  if (stored.hash === null) return null;
  try { return { value: JSON.parse(stored.text), sha256: stored.hash }; } catch { return fail('draft-invalid'); }
}

// Receipts are write-once: a retry after a crash converges on the first one.
function writeReceipt(root, receipt, draftPath) {
  const existing = readReviewApplicationReceipt(root, receipt.draft_id);
  if (existing) return existing;
  const final = storedDraft(root, draftPath);
  if (final?.value.draft_id !== receipt.draft_id || final.value.state !== receipt.outcome) fail('state-invalid');
  const value = { ...receipt, draft_sha256: final.sha256 };
  if (validateReviewApplicationReceipt(value).length) fail('state-invalid');
  const path = receiptPath(root, receipt.draft_id);
  secureDirectory(root, dirname(path));
  atomic(root, path, `${JSON.stringify(value, null, 2)}\n`);
  return value;
}

function removeDirectory(root, directory) {
  const authorized = chain(root, directory);
  if (authorized.identities.length < authorized.paths.length) return;
  for (const name of readdirSync(directory)) unlinkSync(join(directory, name));
  assertChain(root, directory, authorized);
  rmdirSync(directory);
}

function readJournal(root, directory) {
  const stored = readBounded(root, join(directory, 'journal.json'), { optional: true, max: MAX_DRAFT_BYTES });
  if (stored.hash === null) return null;
  let journal;
  try { journal = JSON.parse(stored.text); } catch { fail('state-invalid'); }
  if (!object(journal) || journal.protocol_version !== 1 || !REF_ID_RE.test(journal.draft_id || '')
    || !Array.isArray(journal.files) || !Array.isArray(journal.directories) || !object(journal.receipt)
    || journal.files.some(file => !object(file) || !vaultPath(file.path) || !hashOrNull(file.before_sha256)
      || !hashOrNull(file.after_sha256) || !Number.isInteger(file.before_mode))
    || journal.directories.some(path => !vaultPath(path))) fail('state-invalid');
  return journal;
}

function assertUnchanged(root, path, expected) {
  const current = readBounded(root, path, { optional: true });
  if (current.hash !== expected.hash) fail('target-changed');
  assertChain(root, path, expected.identity);
}

// A conflict a recovery finds outlives the journal in a small private record
// beside it (draft id and paths, never note content), because the recovery
// may run in a call that cannot show it: the Hoje list or a new preparation.
// The draft it interrupted stays blocked by it until the owner discards that
// draft or, once its own view has shown the conflict, a new preparation
// replaces it.
const conflictFile = directory => `${directory}.conflict.json`;
function readConflict(root, directory) {
  const stored = readBounded(root, conflictFile(directory), { optional: true });
  if (stored.hash === null) return null;
  let value;
  try { value = JSON.parse(stored.text); } catch { fail('state-invalid'); }
  if (!object(value) || Object.keys(value).length !== 5 || value.protocol_version !== 1 || !REF_ID_RE.test(value.draft_id || '')
    || value.reason_code !== `${PREFIX}recovery-conflict` || !Array.isArray(value.paths) || !value.paths.length
    || value.paths.some(path => !vaultPath(path)) || typeof value.reported !== 'boolean') fail('state-invalid');
  return value;
}
function clearConflict(directory) {
  try { unlinkSync(conflictFile(directory)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
function writeConflict(root, directory, value) {
  atomic(root, conflictFile(directory), `${JSON.stringify({ protocol_version: 1, reason_code: `${PREFIX}recovery-conflict`, ...value })}\n`);
}

// Undo an uncommitted application from its snapshots, one file at a time.
// A file still at its before hash needs nothing. A file at its after hash is
// put back. Any other content is the owner's: a file this apply never wrote is
// left alone silently, and a file it wrote and the owner edited afterwards is
// kept as the owner left it, recorded as a conflict and returned. The journal
// goes either way.
const doneMarker = (directory, i) => join(directory, `${i}.done`);
function rollBack(root, directory, journal) {
  const conflicts = [];
  for (let i = journal.files.length - 1; i >= 0; i--) {
    const file = journal.files[i];
    const path = resolve(root, file.path);
    const wrote = readBounded(root, doneMarker(directory, i), { optional: true }).hash !== null;
    const keep = () => { if (wrote) conflicts.unshift(file.path); };
    const ownersFile = error => { if (!error?.message?.startsWith(PREFIX)) throw error; keep(); };
    let current;
    try { current = readBounded(root, path, { optional: true }); } catch (error) { ownersFile(error); continue; }
    if (current.hash === file.before_sha256) continue;
    if (current.hash !== file.after_sha256) { keep(); continue; }
    const snapshot = file.before_sha256 === null ? null : readBounded(root, join(directory, `${i}.before`));
    if (snapshot && snapshot.hash !== file.before_sha256) fail('state-invalid');
    try {
      if (!snapshot) { assertUnchanged(root, path, current); unlinkSync(path); continue; }
      secureDirectory(root, dirname(path), VAULT_DIRECTORY_MODE);
      atomic(root, path, snapshot.text, file.before_mode, () => assertUnchanged(root, path, current));
    } catch (error) { ownersFile(error); }
  }
  for (const path of [...journal.directories].reverse()) {
    try { rmdirSync(resolve(root, path)); } catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
  }
  if (conflicts.length) writeConflict(root, directory, { draft_id: journal.draft_id, paths: conflicts, reported: false });
  removeDirectory(root, directory);
  return conflicts;
}

// The draft turning `applied` is the commit point. A journal left behind by a
// crash rolls back before it and rolls forward (receipt only) after it.
function recover(root, paths) {
  for (const name of readdirSync(paths.parent)) {
    if (name.startsWith(`${paths.name}.stage-`)) removeDirectory(root, join(paths.parent, name));
  }
  const journal = readJournal(root, paths.journal);
  if (!journal) return;
  const draft = storedDraft(root, paths.draft)?.value;
  if (draft?.draft_id === journal.draft_id && draft.state === 'applied') {
    writeReceipt(root, journal.receipt, paths.draft);
    removeDirectory(root, paths.journal);
  } else rollBack(root, paths.journal, journal);
}

function withReviewKeyLock(root, key, action) {
  const paths = keyPaths(root, key);
  secureDirectory(root, paths.parent);
  try {
    return withLedgerLock(paths.journal, () => { recover(root, paths); return action(); });
  } catch (error) {
    if (error?.code === 'ledger-lock-timeout') fail('busy');
    throw error;
  }
}

// A new preparation replaces the draft at its key. A conflict that draft's own
// view has not shown yet refuses that, so a conflict is never replaced unseen;
// once shown, the new draft takes the key and the record goes with the old one.
export function replaceReviewDraft(root, key, action) {
  return withReviewKeyLock(root, key, () => {
    const { journal } = keyPaths(root, key);
    const conflict = readConflict(root, journal);
    if (conflict && !conflict.reported) fail('recovery-conflict', { paths: conflict.paths });
    const result = action();
    clearConflict(journal);
    return result;
  });
}

// The conflict a recovery recorded for this draft, for its own view to show.
// Showing it is what lets a new preparation replace the draft.
export function reviewApplicationConflict(root, key, draftId) {
  const { journal } = keyPaths(root, key);
  const conflict = readConflict(root, journal);
  if (conflict?.draft_id !== draftId) return null;
  if (!conflict.reported) {
    withReviewKeyLock(root, key, () => {
      const current = readConflict(root, journal);
      if (current?.draft_id === draftId) writeConflict(root, journal, { ...current, reported: true });
    });
  }
  return conflict;
}

// Run crash recovery for one draft key. Views call it before they read the
// receipt or the state, so a crash is reconciled whenever the owner looks,
// whatever state the draft is in. Without a leftover journal it takes no lock.
export function reconcileReviewApplication(root, key) {
  const paths = keyPaths(root, key);
  let names;
  try { names = readdirSync(paths.parent); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!names.some(name => name === paths.name || name.startsWith(`${paths.name}.stage-`))) return;
  withReviewKeyLock(root, key, () => {});
}

function writeFile(root, file) {
  const path = resolve(root, file.path);
  if (file.after !== null) secureDirectory(root, dirname(path), VAULT_DIRECTORY_MODE);
  const current = readBounded(root, path, { optional: true });
  if (current.hash !== file.before.hash) fail('base-changed', { changed: [file.path] });
  if (file.after === null) { assertChain(root, path, current.identity); unlinkSync(path); }
  else atomic(root, path, file.after, file.mode, () => assertUnchanged(root, path, current));
}

function commit(root, plan, approvedBy, now) {
  const { paths, draft } = plan;
  const journal = {
    protocol_version: 1, draft_id: draft.draft_id, draft_sha256: plan.draftSha256, plan_digest: plan.plan_digest,
    files: plan.files.map(file => ({ path: file.path, before_sha256: file.before.hash, before_mode: file.before.mode, after_sha256: file.after_sha256 })),
    directories: plan.directories,
    receipt: receiptBody(draft, { outcome: 'applied', approvedBy, now, plan }),
  };
  const stage = join(paths.parent, `${paths.name}.stage-${randomUUID()}`);
  secureDirectory(root, stage);
  plan.files.forEach((file, i) => { if (file.before.hash !== null) writeExclusive(root, join(stage, `${i}.before`), file.before.text); });
  writeExclusive(root, join(stage, 'journal.json'), JSON.stringify(journal));
  const authorized = chain(root, paths.parent);
  renameSync(stage, paths.journal);
  assertChain(root, paths.parent, authorized);
  try {
    plan.files.forEach((file, i) => { writeFile(root, file); writeExclusive(root, doneMarker(paths.journal, i), ''); });
    fromDraft(() => writeReviewDraft(root, transitionReviewDraft(draft, 'applied', { now }), {
      contract: plan.system, expectedSha256: plan.draftSha256, now,
    }));
  } catch (error) {
    let conflicts;
    try { conflicts = rollBack(root, paths.journal, journal); } catch { fail('recovery-required'); }
    if (conflicts.length) fail('recovery-conflict', { paths: conflicts });
    if (error?.message?.startsWith(PREFIX)) throw error;
    fail('persistence-failed');
  }
  try {
    const receipt = writeReceipt(root, journal.receipt, paths.draft);
    removeDirectory(root, paths.journal);
    return receipt;
  } catch { return fail('recovery-required'); }
}

function previewView(plan) {
  return {
    draft_id: plan.draft.draft_id,
    draft_sha256: plan.draftSha256,
    origin: plan.draft.origin,
    plan_digest: plan.plan_digest,
    accepted_changes: plan.accepted,
    rejected_changes: plan.rejected,
    files: plan.files.map(file => ({
      path: file.path, operation: file.operation, changes: file.changes,
      before_sha256: file.before.hash, after_sha256: file.after_sha256,
      before: file.before.hash === null ? null : file.before.text, after: file.after,
    })),
  };
}

// Read-only on the vault, except that it first reconciles a journal a crash
// left behind, so what it shows is the vault the apply will see.
export function previewReviewApplication(root, key, { clock } = {}) {
  const now = clockNow(clock);
  return withReviewKeyLock(root, key, () => previewView(buildPlan(root, loadContext(root, key), now)));
}

// Confirming twice applies once: an applied draft answers with its receipt,
// whatever digest the caller sends. A discarded draft never applies.
export function applyReviewApplication(root, key, { approved_by, plan_digest } = {}, { clock } = {}) {
  actor(approved_by);
  if (!HASH.test(plan_digest || '')) fail('preview-invalid');
  const now = clockNow(clock);
  return withReviewKeyLock(root, key, () => {
    const context = loadContext(root, key);
    if (context.draft.state === 'applied') {
      const receipt = readReviewApplicationReceipt(root, context.draft.draft_id);
      if (!receipt) fail('receipt-missing');
      return { status: 'already-applied', receipt };
    }
    const plan = buildPlan(root, context, now);
    if (plan.plan_digest !== plan_digest) fail('preview-stale');
    return { status: 'applied', receipt: commit(root, plan, approved_by, now) };
  });
}

export function discardReviewDraft(root, key, { approved_by } = {}, { clock } = {}) {
  actor(approved_by);
  const now = clockNow(clock);
  return withReviewKeyLock(root, key, () => {
    const context = loadContext(root, key);
    const { draft } = context;
    if (draft.state === 'applied') fail('already-applied');
    const existing = readReviewApplicationReceipt(root, draft.draft_id);
    const again = draft.state === 'discarded' && existing;
    if (draft.state !== 'discarded') {
      fromDraft(() => writeReviewDraft(root, transitionReviewDraft(draft, 'discarded', { now }), {
        contract: context.system, expectedSha256: context.draftSha256, now,
      }));
    }
    const receipt = again ? existing : writeReceipt(root, receiptBody(draft, { outcome: 'discarded', approvedBy: approved_by, now }), context.paths.draft);
    clearConflict(context.paths.journal);
    return { status: again ? 'already-discarded' : 'discarded', receipt };
  });
}
