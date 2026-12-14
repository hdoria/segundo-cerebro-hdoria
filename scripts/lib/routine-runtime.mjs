import { createHash, randomUUID } from 'node:crypto';
import { spawnSync as nodeSpawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { checkAccess } from './access-runtime.mjs';
import { appendCompletedRunRecord, prepareContextSnapshot } from './context-snapshot-runtime.mjs';
import { evaluateRoutineOutput } from './evaluation-runtime.mjs';
import { createExecutionTracer } from './execution-trace-runtime.mjs';
import { observeExecutor, runModelExecutor } from './model-executors.mjs';
import { inspectRoutinePreflight, verifyRoutinePreflight } from './routine-preflight.mjs';
import {
  assessReviewOutput,
  prepareReviewDraft,
  reviewPreparationInstruction,
  reviewRevisionInstruction,
  reviewWindow,
  reviewWindowApplied,
} from './review-preparation.mjs';
import { reviewGateSystem } from './review-application.mjs';
import {
  CALENDAR_SOURCE_REF, calendarAccessGranted, loadReviewCalendarEvents, reviewCalendarBlock,
} from './review-calendar.mjs';
import {
  createSlotKey,
  completeRoutineMigration,
  executorBindingPath,
  listRoutineContracts,
  listRoutineRunReceipts,
  loadExecutorBinding,
  loadCollectorBinding,
  loadRoutineContract,
  loadRoutineMigration,
  loadRoutineState,
  readRoutineRunReceipt,
  routineExternalSchedule,
  routineMigrationBlocker,
  routineOutputDirectory,
  routineStatePath,
  safeRoutineDestination,
  DESTINATION_REASON_CODES,
  saveRoutineState,
  scheduledSlotsBetween,
  writeRoutineRunReceipt,
} from './routine-protocol.mjs';
import { safeRelativePath } from './system-protocol.mjs';

const UNAVAILABLE_SECRET_PROVIDER = Object.freeze({
  available: false,
  status: () => ({ reason_code: 'secret-provider-unavailable' }),
});
const LOCAL_REF_RE = /^(?!\.?\.?$)(?!\.?\.?\/)(?!.*\/\.\.(?:\/|$))[A-Za-z0-9.][A-Za-z0-9_./:-]{0,255}$/;
const MAX_SUPPLEMENTAL_PROMPT_CHARS = 8 * 1024;
const ROUTINE_EXECUTION_ENVELOPE = `# Fronteira de execução do Runtime

Isto é um Run de uma Routine Contract já registrada e governada. Execute agora o trabalho
descrito nas instruções canônicas abaixo. Não crie, atualize, pause, exclua nem reagende
automações, cron jobs, contratos, bindings ou rotinas. Metadados de agenda e cutover são
somente contexto documental, nunca uma solicitação de configuração. Não declare conclusão
sem executar e verificar os comandos e efeitos pedidos.

# Instruções canônicas da rotina

`;

function clockValue(clock) {
  const value = typeof clock === 'function' ? clock() : clock;
  const date = value instanceof Date ? new Date(value) : new Date(value || Date.now());
  if (!Number.isFinite(date.getTime())) throw new Error('relógio inválido');
  return date;
}

function referencePath(root, absolute) {
  return relative(resolve(root), absolute).replaceAll('\\', '/');
}

function traceStepId(prefix, value = '') {
  const normalized = `${prefix}-${String(value)}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (/^[a-z0-9]/.test(normalized) && normalized.length <= 64) return normalized;
  const digest = createHash('sha256').update(`${prefix}:${value}`).digest('hex').slice(0, 16);
  return `${prefix}-${digest}`.slice(0, 64);
}

function permissionAllows(profile, requested) {
  return profile === 'workspace-write' || requested === 'read-only';
}

function buildReceipt(contract, binding, {
  runId,
  receiptId,
  trigger,
  slotKey,
  scheduledFor,
  attempts,
  status,
  reasonCode,
  startedAt,
  completedAt,
  outputRef = null,
  accessReceiptRefs = [],
  preparationInputRefs = [],
  supplementalInputRefs = [],
}) {
  return {
    protocol_version: 1,
    receipt_id: receiptId,
    run_id: runId,
    routine_ref: `routine:${contract.routine_id}:${contract.version}`,
    routine_id: contract.routine_id,
    routine_version: contract.version,
    system_ref: contract.system_ref,
    binding_ref: binding.binding_id,
    adapter: binding.adapter,
    requested_model: contract.executor.requested_model,
    model_observation: 'requested-not-verified',
    trigger,
    slot_key: slotKey,
    scheduled_for: scheduledFor,
    attempts,
    status,
    reason_code: reasonCode,
    started_at: startedAt.toISOString(),
    completed_at: completedAt.toISOString(),
    input_refs: [...new Set([
      contract.context.prompt_ref,
      ...preparationInputRefs,
      ...supplementalInputRefs,
      ...contract.context.access_requests.map((request) => `source:${request.source_ref}`),
    ])],
    output_ref: outputRef,
    access_receipt_refs: accessReceiptRefs,
    content_shared_with_provider: attempts > 0,
    privacy: {
      content_shared_with_community: false,
      prompt_recorded: false,
      output_recorded: false,
      raw_error_recorded: false,
    },
  };
}

function recordTerminal(root, contract, binding, context) {
  return writeRoutineRunReceipt(root, buildReceipt(contract, binding, context));
}

function acquireRoutineLock(root, routineId, timeoutSeconds, now) {
  const lockPath = `${routineStatePath(root, routineId)}.lock`;
  mkdirSync(dirname(lockPath), { recursive: true });
  try {
    const descriptor = openSync(lockPath, 'wx', 0o600);
    writeFileSync(descriptor, `${now.toISOString()}\n`);
    closeSync(descriptor);
    return { acquired: true, path: lockPath };
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const staleAfter = (timeoutSeconds + 60) * 1000;
    try {
      if (now.getTime() - statSync(lockPath).mtimeMs > staleAfter) {
        unlinkSync(lockPath);
        return acquireRoutineLock(root, routineId, timeoutSeconds, now);
      }
    } catch (statError) {
      if (statError?.code === 'ENOENT') return acquireRoutineLock(root, routineId, timeoutSeconds, now);
      throw statError;
    }
    return { acquired: false, path: lockPath };
  }
}

function releaseRoutineLock(lock) {
  if (!lock?.acquired) return;
  try { unlinkSync(lock.path); } catch { /* Another failure cannot make content less private. */ }
}

function assertPlacement(contract, binding) {
  if (binding.host_ref !== contract.placement.host_ref) throw new Error('executor-host-mismatch');
  if (binding.workspace_ref !== contract.placement.workspace_ref) throw new Error('executor-workspace-mismatch');
  if (!permissionAllows(binding.permission_profile, contract.permission_mode)) throw new Error('executor-permission-insufficient');
  const allowed = binding.model_policy.allowed_models;
  if (allowed.length > 0 && !allowed.includes(contract.executor.requested_model)) throw new Error('executor-model-not-allowed');
}

function resolveExecutorWorkspace(root, binding) {
  const brainRoot = resolve(root);
  const absolute = resolve(root, binding.workspace_path);
  const rel = relative(brainRoot, absolute);
  if (absolute !== brainRoot && (rel.startsWith('..') || rel.startsWith(sep))) {
    throw new Error('executor-workspace-outside-brain');
  }
  try {
    if (!statSync(absolute).isDirectory()) throw new Error('executor-workspace-missing');
  } catch {
    throw new Error('executor-workspace-missing');
  }
  return absolute;
}

function prepareRoutineInput(root, contract, workspacePath, startedAt, {
  spawnCollector = nodeSpawnSync,
  env = process.env,
} = {}) {
  const preparation = contract.extensions?.preparation;
  if (!preparation) return { ok: true, input_refs: [] };
  let binding;
  try {
    binding = loadCollectorBinding(root, preparation.binding_ref).binding;
  } catch {
    return { ok: false, reason_code: 'collector-binding-missing', input_refs: [] };
  }
  if (binding.status !== 'ready') return { ok: false, reason_code: `collector-${binding.status}`, input_refs: [] };
  if (binding.workspace_ref !== contract.placement.workspace_ref) {
    return { ok: false, reason_code: 'collector-workspace-mismatch', input_refs: [] };
  }
  const collectorWorkspace = resolve(root, binding.workspace_path);
  if (collectorWorkspace !== workspacePath) return { ok: false, reason_code: 'collector-workspace-mismatch', input_refs: [] };
  if (binding.output_ref !== preparation.output_ref) return { ok: false, reason_code: 'collector-output-mismatch', input_refs: [] };
  let outputRef;
  try {
    outputRef = safeRelativePath(root, binding.output_ref);
  } catch {
    return { ok: false, reason_code: 'collector-output-invalid', input_refs: [] };
  }
  let result;
  try {
    result = spawnCollector(binding.executable, binding.args, {
      cwd: collectorWorkspace,
      encoding: 'utf8',
      env,
      timeout: binding.timeout_seconds * 1000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
  } catch {
    return { ok: false, reason_code: 'collector-failed', input_refs: [] };
  }
  if (result?.error?.code === 'ETIMEDOUT' || result?.signal === 'SIGTERM') {
    return { ok: false, reason_code: 'collector-timeout', input_refs: [] };
  }
  if (result?.status !== 0 || result?.error) return { ok: false, reason_code: 'collector-failed', input_refs: [] };
  try {
    const output = statSync(resolve(root, outputRef));
    if (!output.isFile() || output.mtimeMs + 1000 < startedAt.getTime()) {
      return { ok: false, reason_code: 'collector-output-stale', input_refs: [] };
    }
  } catch {
    return { ok: false, reason_code: 'collector-output-missing', input_refs: [] };
  }
  return { ok: true, input_refs: [`collector-output:${outputRef}`] };
}

function runDestination(root, contract, runId) {
  if (contract.destination.kind === 'runtime-output') {
    const absolute = resolve(routineOutputDirectory(root), `${runId}.md`);
    return { absolute, ref: referencePath(root, absolute) };
  }
  const ref = safeRoutineDestination(root, contract.destination.ref);
  return { absolute: resolve(root, ref), ref };
}

function writePrivateOutput(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, content, { encoding: 'utf8', mode: 0o600 });
  renameSync(temporary, path);
}

function existingScheduledReceipt(root, routineId, slotKey) {
  return listRoutineRunReceipts(root, routineId)
    .find((receipt) => receipt.slot_key === slotKey && receipt.status === 'completed') || null;
}

function grantId(grantRef) {
  return grantRef.startsWith('access-grant:') ? grantRef.slice('access-grant:'.length) : grantRef;
}

function evaluateRoutineAccess(root, contract, now, provider) {
  const refs = [];
  const results = [];
  for (const request of contract.context.access_requests) {
    let result;
    try {
      result = checkAccess(root, grantId(request.grant_ref), {
        subject_ref: contract.system_ref,
        system_ref: contract.system_ref,
        source_ref: request.source_ref,
        action: request.action,
        mode: request.mode,
      }, provider, { now });
    } catch {
      return { ok: false, reason_code: 'access-check-failed', receipt_refs: refs, results };
    }
    refs.push(result.receipt_ref);
    results.push({
      source_ref: request.source_ref,
      assurance: result.assurance,
      decision: result.decision,
      receipt_ref: result.receipt_ref,
    });
    if (!['allowed', 'file-only'].includes(result.decision)) {
      return { ok: false, reason_code: result.reason_code, receipt_refs: refs, results };
    }
    if (result.assurance === 'runtime-enforced') {
      return { ok: false, reason_code: 'runtime-connector-not-bound', receipt_refs: refs, results };
    }
  }
  return { ok: true, receipt_refs: refs, results };
}

export async function runRoutine(root, routineId, {
  trigger = 'manual',
  scheduledFor = null,
  spawn,
  spawnCollector,
  executorObserver = observeExecutor,
  env = process.env,
  clock = () => new Date(),
  wait = (milliseconds) => new Promise((resolveWait) => setTimeout(resolveWait, milliseconds)),
  secretProvider = UNAVAILABLE_SECRET_PROVIDER,
  supplementalPrompt = '',
  supplementalInputRefs = [],
  chainId = null,
  mode = null,
  experimentRef = null,
  handoffRefs = [],
  calendarEvents = loadReviewCalendarEvents,
} = {}) {
  const { contract } = loadRoutineContract(root, routineId);
  const startedAt = clockValue(clock);
  const scheduledDate = trigger === 'schedule' ? new Date(scheduledFor) : null;
  if (trigger === 'schedule' && !Number.isFinite(scheduledDate.getTime())) throw new Error('scheduled_for inválido');
  const scheduledIso = trigger === 'schedule' ? scheduledDate.toISOString() : null;
  const slotKey = createSlotKey(routineId, trigger, scheduledIso);
  const runId = `routine-run-${randomUUID()}`;
  const receiptId = `routine-receipt-${randomUUID()}`;
  if (typeof supplementalPrompt !== 'string' || supplementalPrompt.length > MAX_SUPPLEMENTAL_PROMPT_CHARS
    || /\u0000|\r/.test(supplementalPrompt)) throw new Error('supplemental-prompt-invalid');
  if (!Array.isArray(supplementalInputRefs)
    || supplementalInputRefs.some((ref) => !LOCAL_REF_RE.test(ref || ''))) {
    throw new Error('supplemental-input-refs-invalid');
  }
  if (Boolean(supplementalPrompt) !== Boolean(supplementalInputRefs.length)) {
    throw new Error('supplemental-context-incomplete');
  }
  if (supplementalPrompt && trigger !== 'manual') throw new Error('supplemental-context-manual-only');
  if (chainId !== null && !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(chainId)) {
    throw new Error('chain-id-invalid');
  }
  if (chainId === null && mode !== null) throw new Error('mode-requires-chain-id');
  if (chainId !== null && !['replay', 'live'].includes(mode)) throw new Error('chain-mode-invalid');
  if (experimentRef !== null && !/^EXP-[A-Za-z0-9_-]{1,48}$/.test(experimentRef)) {
    throw new Error('experiment-ref-invalid');
  }
  if (experimentRef !== null && chainId === null) throw new Error('experiment-ref-requires-chain-id');
  if (!Array.isArray(handoffRefs)
    || handoffRefs.some((ref) => !LOCAL_REF_RE.test(ref || ''))
    || new Set(handoffRefs).size !== handoffRefs.length) throw new Error('handoff-refs-invalid');
  const base = {
    runId, receiptId, trigger, slotKey, scheduledFor: scheduledIso, startedAt, supplementalInputRefs,
  };

  if (trigger === 'schedule') {
    const existing = existingScheduledReceipt(root, routineId, slotKey);
    if (existing) return { status: 'no-change', receipt: existing, receipt_ref: `routine-receipt:${existing.receipt_id}` };
  }

  const routineRef = `routine:${contract.routine_id}:${contract.version}`;
  const tracer = createExecutionTracer(root, {
    runId,
    systemRef: contract.system_ref,
    routineRef,
    chainId,
    mode,
    experimentRef,
    handoffRefs,
    clock,
  });
  tracer.emit({
    stepId: 'run', stepType: 'run', state: 'running', parentStepId: null,
    inputRefs: [contract.context.prompt_ref],
  });
  const traceTerminal = (state, reasonCode, outputRefs = []) => tracer.emit({
    stepId: 'run', stepType: 'run', state, parentStepId: null, reasonCode, outputRefs,
  });

  let binding;
  try {
    binding = loadExecutorBinding(root, contract.executor.binding_ref).binding;
  } catch {
    const unresolved = { binding_id: contract.executor.binding_ref, adapter: 'unresolved' };
    const recorded = recordTerminal(root, contract, unresolved, {
      ...base, attempts: 0, status: 'denied', reasonCode: 'executor-binding-missing',
      completedAt: clockValue(clock),
    });
    traceTerminal('denied', 'executor-binding-missing');
    return { status: 'denied', receipt: recorded.value, receipt_ref: recorded.ref };
  }

  const deny = (reasonCode, accessReceiptRefs = []) => {
    const recorded = recordTerminal(root, contract, binding, {
      ...base, attempts: 0, status: 'denied', reasonCode,
      completedAt: clockValue(clock), accessReceiptRefs,
    });
    traceTerminal('denied', reasonCode);
    return { status: 'denied', receipt: recorded.value, receipt_ref: recorded.ref };
  };

  if (contract.lifecycle !== 'approved') return deny('routine-not-approved');
  if (Date.parse(contract.approval.approved_at) > startedAt.getTime()) return deny('routine-approval-not-active');
  if (binding.auth.status !== 'ready') return deny(`executor-${binding.auth.status}`);
  let workspacePath;
  try {
    assertPlacement(contract, binding);
    workspacePath = resolveExecutorWorkspace(root, binding);
  } catch (error) {
    return deny(error instanceof Error ? error.message : 'executor-binding-invalid');
  }
  if (trigger === 'schedule') {
    const { state } = loadRoutineState(root, routineId);
    if (state.status !== 'active') return deny(state.status === 'paused' ? 'routine-paused' : 'routine-not-active');
  }

  const staticPreflight = inspectRoutinePreflight(root, routineId, { now: startedAt, trigger, secretProvider });
  const configurationSha256 = createHash('sha256').update(JSON.stringify({ contract, binding })).digest('hex');
  if (staticPreflight.configuration_sha256 && staticPreflight.configuration_sha256 !== configurationSha256) {
    return deny('routine-configuration-changed');
  }
  const staticBlocker = staticPreflight.checks.find((check) => check.status === 'blocked'
    && check.id !== 'executor-session' && check.id !== 'concurrency');
  if (staticBlocker) {
    // Operational denials retain their access receipts; inspecting readiness does not create them.
    if (staticBlocker.id.startsWith('access:')) {
      const access = evaluateRoutineAccess(root, contract, startedAt, secretProvider);
      return deny(access.ok ? staticBlocker.reason_code : access.reason_code, access.receipt_refs);
    }
    return deny(staticBlocker.reason_code);
  }
  const skipConcurrentRun = () => {
    const recorded = recordTerminal(root, contract, binding, {
      ...base, attempts: 0, status: 'skipped', reasonCode: 'routine-already-running',
      completedAt: clockValue(clock),
    });
    traceTerminal('skipped', 'routine-already-running');
    return { status: 'skipped', receipt: recorded.value, receipt_ref: recorded.ref };
  };
  // An occupied observation is terminal for this invocation, even if that run releases
  // its lock immediately afterward. Every path that continues must verify authentication.
  if (staticPreflight.blocking_reason_codes.includes('routine-already-running')) return skipConcurrentRun();
  const verified = await verifyRoutinePreflight(root, routineId, {
    executorObserver, clock, env, trigger, secretProvider,
  });
  if (!verified.can_run) return deny(verified.reason_code);
  if (verified.configuration_sha256 !== configurationSha256) return deny('routine-configuration-changed');

  // A workspace-write routine of a System with a human gate runs the prepare
  // phase instead: read-only executor, a Review Draft, and no vault write.
  let review = null;
  try {
    const system = reviewGateSystem(root, contract);
    if (system) review = { system, ...reviewWindow(contract, { trigger, scheduledFor: scheduledIso, now: startedAt }) };
  } catch (error) {
    return deny(error?.message === 'review-system-contract-invalid' ? error.message : 'review-window-invalid');
  }
  if (review && reviewWindowApplied(root, routineId, review.window, review.system)) {
    return deny('review-window-already-applied');
  }

  const lock = acquireRoutineLock(root, routineId, contract.operations.timeout_seconds, startedAt);
  if (!lock.acquired) return skipConcurrentRun();

  try {
    // The prepare phase writes only the private Review Draft, never the declared destination.
    let destination = null;
    if (!review) {
      try {
        destination = runDestination(root, contract, runId);
      } catch (error) {
        return deny(DESTINATION_REASON_CODES.has(error?.message) ? error.message : 'destination-check-failed');
      }
    }

    const access = evaluateRoutineAccess(root, contract, startedAt, secretProvider);
    for (const result of access.results) {
      const allowed = ['allowed', 'file-only'].includes(result.decision);
      tracer.emit({
        stepId: traceStepId('access', result.source_ref),
        stepType: 'access',
        state: allowed ? 'completed' : 'denied',
        sourceRef: result.source_ref,
        outputRefs: [result.receipt_ref],
        reasonCode: allowed ? null : 'access-denied',
        extensions: { assurance: result.assurance, decision: result.decision },
      });
      if (allowed) tracer.emit({
        stepId: traceStepId('connector', result.source_ref),
        stepType: 'connector',
        state: 'completed',
        parentStepId: traceStepId('access', result.source_ref),
        sourceRef: result.source_ref,
        connectorRef: result.source_ref,
        assurance: result.assurance,
        outputRefs: [result.receipt_ref],
      });
    }
    if (!access.ok) return deny(access.reason_code, access.receipt_refs);

    if (contract.extensions?.preparation) {
      tracer.emit({
        stepId: 'collector', stepType: 'collector', state: 'running',
        inputRefs: [contract.extensions.preparation.binding_ref],
      });
    }
    const preparation = prepareRoutineInput(root, contract, workspacePath, startedAt, {
      spawnCollector, env,
    });
    if (!preparation.ok) {
      tracer.emit({
        stepId: 'collector', stepType: 'collector', state: 'failed',
        reasonCode: preparation.reason_code,
      });
      const recorded = recordTerminal(root, contract, binding, {
        ...base,
        attempts: 0,
        status: 'failed',
        reasonCode: preparation.reason_code,
        completedAt: clockValue(clock),
        accessReceiptRefs: access.receipt_refs,
      });
      traceTerminal('failed', preparation.reason_code);
      return { status: 'failed', receipt: recorded.value, receipt_ref: recorded.ref };
    }
    if (contract.extensions?.preparation) {
      tracer.emit({
        stepId: 'collector', stepType: 'collector', state: 'completed',
        outputRefs: preparation.input_refs,
      });
    }

    let runContext = { status: 'not-declared', input_refs: [] };
    if (contract.extensions?.preparation?.source_selections) {
      tracer.emit({ stepId: 'retrieval', stepType: 'retrieval', state: 'running' });
      try {
        runContext = prepareContextSnapshot(root, contract, access.results);
      } catch (error) {
        const reasonCode = error instanceof Error ? error.message : 'context-snapshot-failed';
        tracer.emit({
          stepId: 'retrieval', stepType: 'retrieval', state: 'failed', reasonCode,
        });
        const recorded = recordTerminal(root, contract, binding, {
          ...base,
          attempts: 0,
          status: 'failed',
          reasonCode,
          completedAt: clockValue(clock),
          accessReceiptRefs: access.receipt_refs,
          preparationInputRefs: preparation.input_refs,
        });
        traceTerminal('failed', reasonCode);
        return { status: 'failed', receipt: recorded.value, receipt_ref: recorded.ref };
      }
      tracer.emit({
        stepId: 'retrieval', stepType: 'retrieval', state: 'completed',
        outputRefs: runContext.input_refs,
        extensions: {
          selected_source_count: runContext.context_snapshot?.accesses.length || 0,
          gap_count: runContext.context_snapshot?.gaps.length || 0,
        },
      });
      for (const item of runContext.context_snapshot?.accesses || []) {
        tracer.emit({
          stepId: traceStepId('source', item.source_ref.id),
          stepType: 'retrieval',
          state: 'completed',
          parentStepId: 'retrieval',
          sourceRef: item.source_ref.id,
          inputRefs: item.selected_refs,
          extensions: { role: item.source_ref.role, assurance: item.assurance },
        });
      }
      for (const gap of runContext.context_snapshot?.gaps || []) {
        const source = runContext.system.sources.find((item) => item.role === gap.source_role);
        tracer.emit({
          stepId: traceStepId('source-gap', gap.source_role),
          stepType: 'retrieval',
          state: 'gap',
          parentStepId: 'retrieval',
          sourceRef: source?.source_id || null,
          reasonCode: gap.reason_code,
          extensions: { role: gap.source_role },
        });
      }
    }
    const governedInputRefs = [...preparation.input_refs, ...runContext.input_refs];

    // A gated routine with a granted calendar read gets the owner's agenda for
    // the reviewed window and the period ahead. Without it the run goes on.
    let calendarBlock = '';
    if (review && calendarAccessGranted(access.results)) {
      tracer.emit({ stepId: 'calendar', stepType: 'retrieval', state: 'running', sourceRef: CALENDAR_SOURCE_REF });
      let loaded = null;
      try {
        loaded = await calendarEvents(root, { from: new Date(review.window.start), to: new Date(review.expires_at) });
      } catch { /* Reported as a gap below. */ }
      if (loaded?.configured && loaded.events.length) {
        calendarBlock = reviewCalendarBlock(loaded.events, { window: review.window, until: review.expires_at });
        tracer.emit({
          stepId: 'calendar', stepType: 'retrieval', state: 'completed', sourceRef: CALENDAR_SOURCE_REF,
          extensions: { event_count: loaded.events.length, calendar_error_count: loaded.errors.length },
        });
      } else {
        tracer.emit({
          stepId: 'calendar', stepType: 'retrieval', state: 'gap', sourceRef: CALENDAR_SOURCE_REF,
          reasonCode: !loaded ? 'calendar-unreachable' : !loaded.configured ? 'calendar-not-configured' : loaded.errors.length ? 'calendar-unreachable' : 'calendar-empty',
        });
      }
    }

    let prompt;
    try {
      const promptRef = safeRelativePath(root, contract.context.prompt_ref, { mustExist: true });
      const canonicalPrompt = readFileSync(resolve(root, promptRef), 'utf8');
      if (!canonicalPrompt.trim()) return deny('prompt-empty', access.receipt_refs);
      prompt = `${ROUTINE_EXECUTION_ENVELOPE}${canonicalPrompt}${supplementalPrompt}${calendarBlock}`
        + (review ? reviewPreparationInstruction(review.system) : '');
    } catch {
      return deny('prompt-read-failed', access.receipt_refs);
    }

    const executorBinding = { ...binding, workspace_path: workspacePath };
    mkdirSync(routineOutputDirectory(root), { recursive: true });
    const outputTempPath = resolve(routineOutputDirectory(root), `.provider-${runId}.tmp`);
    const capabilityRef = runContext.system?.capability
      ? `capability:${runContext.system.capability.capability_id}:${runContext.system.capability.version}`
      : `system:${contract.system_ref}`;
    tracer.emit({
      stepId: 'capability', stepType: 'capability', state: 'running', capabilityRef,
      inputRefs: governedInputRefs,
      extensions: { requested_model: contract.executor.requested_model },
    });
    let execution = { ok: false, reason_code: 'executor-failed' };
    let attempts = 0;
    let lastFailure = null;
    tracer.emit({
      stepId: 'model',
      stepType: 'model',
      state: 'running',
      parentStepId: 'capability',
      modelRef: contract.executor.requested_model,
      assurance: 'requested-not-verified',
      inputRefs: governedInputRefs,
      extensions: { adapter: binding.adapter },
    });
    for (let attempt = 1; attempt <= contract.operations.retry.max_attempts; attempt += 1) {
      attempts = attempt;
      execution = runModelExecutor(executorBinding, review ? { ...contract, permission_mode: 'read-only' } : contract, prompt, {
        spawn, env, outputTempPath,
      });
      if (execution.ok) break;
      tracer.emit({
        stepId: 'capability', stepType: 'capability', state: 'failed',
        capabilityRef, reasonCode: execution.reason_code,
        extensions: { attempt },
      });
      lastFailure = recordTerminal(root, contract, binding, {
        ...base,
        receiptId: `routine-receipt-${randomUUID()}`,
        attempts: attempt,
        status: 'failed',
        reasonCode: execution.reason_code,
        completedAt: clockValue(clock),
        accessReceiptRefs: access.receipt_refs,
        preparationInputRefs: governedInputRefs,
      });
      if (attempt < contract.operations.retry.max_attempts) {
        await wait(contract.operations.retry.backoff_seconds * 1000);
      }
    }

    if (!execution.ok) {
      tracer.emit({
        stepId: 'model',
        stepType: 'model',
        state: 'failed',
        parentStepId: 'capability',
        modelRef: contract.executor.requested_model,
        assurance: 'requested-not-verified',
        reasonCode: execution.reason_code,
        extensions: { adapter: binding.adapter, attempts },
      });
      traceTerminal('failed', execution.reason_code);
      return { status: 'failed', receipt: lastFailure.value, receipt_ref: lastFailure.ref };
    }

    tracer.emit({
      stepId: 'model',
      stepType: 'model',
      state: 'completed',
      parentStepId: 'capability',
      modelRef: contract.executor.requested_model,
      assurance: 'requested-not-verified',
      inputRefs: governedInputRefs,
      extensions: { adapter: binding.adapter, attempts },
    });

    const skillLoadRefs = [];
    for (const loaded of execution.skill_loads || []) {
      skillLoadRefs.push(`skill:${loaded.ref}:${loaded.evidence_ref}`);
      tracer.emit({
        stepId: traceStepId('skill', loaded.ref),
        stepType: 'skill',
        state: 'completed',
        skillRef: loaded.ref,
        evidenceRef: loaded.evidence_ref,
      });
    }
    tracer.emit({
      stepId: 'capability', stepType: 'capability', state: 'completed', capabilityRef,
      extensions: { attempts, verified_skill_load_count: skillLoadRefs.length },
    });

    tracer.emit({ stepId: 'output', stepType: 'output', state: 'running' });
    let outputRef;
    let evaluation = null;
    let completedReasonCode;
    if (review) {
      const preparation = {
        system: review.system,
        draftId: `review-draft-${randomUUID()}`,
        origin: {
          routine_id: contract.routine_id,
          routine_version: contract.version,
          run_id: runId,
          system_id: review.system.system_id,
          system_version: review.system.version,
          window: review.window,
          prepared_at: clockValue(clock).toISOString(),
          expires_at: review.expires_at,
        },
      };
      // One revision pass when the answer is invalid or would leave the owner
      // with empty boxes. The revised answer wins unless it breaks a valid one.
      let reviewOutput = execution.output;
      const first = assessReviewOutput(root, reviewOutput, preparation);
      if (!first.valid || first.revise) {
        // The revision is a second full model call: renew the lock so a run
        // started meanwhile does not take it for stale.
        try { utimesSync(lock.path, new Date(), new Date()); } catch { /* A missing lock is handled on release. */ }
        tracer.emit({
          stepId: 'model-revision', stepType: 'model', state: 'running', parentStepId: 'output',
          modelRef: contract.executor.requested_model, assurance: 'requested-not-verified',
          extensions: { adapter: binding.adapter, problem_count: first.problems.length },
        });
        const revised = runModelExecutor(executorBinding, { ...contract, permission_mode: 'read-only' },
          prompt + reviewRevisionInstruction(reviewOutput, first.problems), { spawn, env, outputTempPath });
        const second = revised.ok ? assessReviewOutput(root, revised.output, preparation) : null;
        const better = second && (first.valid ? second.valid && second.problems.length < first.problems.length : true);
        if (better) reviewOutput = revised.output;
        tracer.emit({
          stepId: 'model-revision', stepType: 'model', state: revised.ok ? 'completed' : 'failed', parentStepId: 'output',
          modelRef: contract.executor.requested_model, assurance: 'requested-not-verified',
          ...(revised.ok ? {} : { reasonCode: revised.reason_code }),
          extensions: { adapter: binding.adapter, adopted: reviewOutput !== execution.output, remaining_problems: second?.problems.length ?? null },
        });
      }
      const prepared = prepareReviewDraft(root, reviewOutput, preparation);
      if (!prepared.ok) {
        tracer.emit({
          stepId: 'output', stepType: 'output', state: 'failed', reasonCode: prepared.reason_code,
        });
        const recorded = recordTerminal(root, contract, binding, {
          ...base, attempts, status: 'failed', reasonCode: prepared.reason_code,
          completedAt: clockValue(clock), accessReceiptRefs: access.receipt_refs,
          preparationInputRefs: governedInputRefs,
        });
        traceTerminal('failed', prepared.reason_code);
        return {
          status: 'failed', receipt: recorded.value, receipt_ref: recorded.ref, review_errors: prepared.errors,
        };
      }
      outputRef = referencePath(root, prepared.path);
      completedReasonCode = 'review-draft-prepared';
      tracer.emit({ stepId: 'output', stepType: 'output', state: 'completed', outputRefs: [outputRef] });
    } else {
      try {
        writePrivateOutput(destination.absolute, execution.output);
      } catch {
        tracer.emit({
          stepId: 'output', stepType: 'output', state: 'failed', reasonCode: 'destination-write-failed',
        });
        const recorded = recordTerminal(root, contract, binding, {
          ...base, attempts, status: 'failed', reasonCode: 'destination-write-failed',
          completedAt: clockValue(clock), accessReceiptRefs: access.receipt_refs,
          preparationInputRefs: governedInputRefs,
        });
        traceTerminal('failed', 'destination-write-failed');
        return { status: 'failed', receipt: recorded.value, receipt_ref: recorded.ref };
      }
      outputRef = destination.ref;
      tracer.emit({
        stepId: 'output', stepType: 'output', state: 'completed', outputRefs: [outputRef],
      });

      tracer.emit({
        stepId: 'eval', stepType: 'eval',
        state: contract.extensions?.evaluation ? 'running' : 'pending',
        reasonCode: contract.extensions?.evaluation ? null : 'evaluation-not-declared',
      });
      try {
        evaluation = evaluateRoutineOutput(root, contract, runContext, outputRef);
      } catch (error) {
        const reasonCode = error instanceof Error ? error.message : 'evaluation-failed';
        tracer.emit({ stepId: 'eval', stepType: 'eval', state: 'failed', reasonCode });
        const recorded = recordTerminal(root, contract, binding, {
          ...base, attempts, status: 'failed', reasonCode,
          completedAt: clockValue(clock), outputRef,
          accessReceiptRefs: access.receipt_refs,
          preparationInputRefs: governedInputRefs,
        });
        traceTerminal('failed', reasonCode, [outputRef]);
        return { status: 'failed', receipt: recorded.value, receipt_ref: recorded.ref };
      }
      if (evaluation.status === 'completed') {
        tracer.emit({
          stepId: 'eval', stepType: 'eval', state: evaluation.passed ? 'completed' : 'failed',
          reasonCode: evaluation.passed ? null : 'evaluation-gate-failed',
          inputRefs: evaluation.input_refs,
          evidenceRef: evaluation.evidence_ref,
          extensions: {
            evaluator_ref: evaluation.evaluator_ref,
            gate_results: evaluation.gate_results,
          },
        });
      }
      completedReasonCode = evaluation.status === 'completed'
        ? evaluation.passed ? 'evaluation-passed' : 'evaluation-gate-failed'
        : 'executor-completed';
    }

    const completedAt = clockValue(clock);
    try {
      appendCompletedRunRecord(root, contract, runContext, {
        runId,
        receiptId,
        startedAt,
        completedAt,
        outputRef,
        accessReceiptRefs: access.receipt_refs,
        correctionRef: supplementalInputRefs.find((ref) => ref.startsWith('judgment-receipt:')) || null,
        evaluation,
        executionTraceRef: tracer.traceRef,
        skillLoadRefs,
        chainId,
        mode,
        experimentRef,
        handoffRefs,
      });
    } catch {
      const recorded = recordTerminal(root, contract, binding, {
        ...base, attempts, status: 'failed', reasonCode: 'context-record-failed',
        completedAt, outputRef,
        accessReceiptRefs: access.receipt_refs,
        preparationInputRefs: governedInputRefs,
      });
      traceTerminal('failed', 'context-record-failed', [outputRef]);
      return { status: 'failed', receipt: recorded.value, receipt_ref: recorded.ref };
    }

    tracer.emit({
      stepId: 'judgment', stepType: 'judgment', state: 'pending',
      inputRefs: [outputRef], reasonCode: review ? 'review-session-pending' : 'human-decision-pending',
    });

    const recorded = recordTerminal(root, contract, binding, {
      ...base, attempts, status: 'completed', reasonCode: completedReasonCode,
      completedAt, outputRef,
      accessReceiptRefs: access.receipt_refs,
      preparationInputRefs: governedInputRefs,
    });
    traceTerminal('completed', recorded.value.reason_code, [outputRef]);
    return { status: 'completed', receipt: recorded.value, receipt_ref: recorded.ref };
  } finally {
    releaseRoutineLock(lock);
  }
}

export function activateRoutine(root, routineId, evidenceReceiptRef, approvedBy, {
  clock = () => new Date(),
} = {}) {
  const { contract } = loadRoutineContract(root, routineId);
  if (routineExternalSchedule(contract, loadRoutineMigration(root, routineId, { optional: true }).migration)) {
    throw new Error('routine-external-schedule');
  }
  if (contract.lifecycle !== 'approved') throw new Error('routine-not-approved');
  if (contract.trigger.type !== 'schedule') throw new Error('routine-manual-does-not-activate');
  if (Date.parse(contract.approval.approved_at) > clockValue(clock).getTime()) throw new Error('routine-approval-not-active');
  const evidence = readRoutineRunReceipt(root, evidenceReceiptRef);
  if (evidence.routine_id !== routineId || evidence.routine_version !== contract.version
    || evidence.trigger !== 'manual' || evidence.status !== 'completed') {
    throw new Error('activation-evidence-invalid');
  }
  const migrationBlocker = routineMigrationBlocker(root, routineId);
  if (migrationBlocker) throw new Error(migrationBlocker);
  const preflight = inspectRoutinePreflight(root, routineId, { now: clockValue(clock) });
  if (!preflight.can_run) throw new Error(preflight.reason_code);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(approvedBy || '')) throw new Error('approved_by inválido');
  const now = clockValue(clock).toISOString();
  const state = {
    ...loadRoutineState(root, routineId).state,
    status: 'active',
    activated_at: now,
    activated_by: approvedBy,
    activation_evidence_ref: evidenceReceiptRef,
    paused_at: null,
    paused_by: null,
    last_checked_at: now,
  };
  saveRoutineState(root, state);
  completeRoutineMigration(root, routineId, evidenceReceiptRef, { clock });
  return state;
}

export function pauseRoutine(root, routineId, approvedBy, { clock = () => new Date() } = {}) {
  loadRoutineContract(root, routineId);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(approvedBy || '')) throw new Error('approved_by inválido');
  const current = loadRoutineState(root, routineId).state;
  if (current.status === 'disabled') throw new Error('routine-not-active');
  if (current.status === 'paused') return current;
  const state = {
    ...current,
    status: 'paused',
    paused_at: clockValue(clock).toISOString(),
    paused_by: approvedBy,
  };
  saveRoutineState(root, state);
  return state;
}

export function resumeRoutine(root, routineId, approvedBy, { clock = () => new Date() } = {}) {
  loadRoutineContract(root, routineId);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(approvedBy || '')) throw new Error('approved_by inválido');
  const current = loadRoutineState(root, routineId).state;
  if (current.status !== 'paused') throw new Error('routine-not-paused');
  const migrationBlocker = routineMigrationBlocker(root, routineId);
  if (migrationBlocker) throw new Error(migrationBlocker);
  const now = clockValue(clock).toISOString();
  const state = {
    ...current,
    status: 'active',
    paused_at: null,
    paused_by: null,
    last_checked_at: now,
  };
  saveRoutineState(root, state);
  return state;
}

export function dueSlots(contract, state, now = new Date()) {
  if (contract.trigger.type !== 'schedule' || state.status !== 'active') return [];
  const until = clockValue(now);
  const after = new Date(state.last_checked_at || state.activated_at || until);
  const slots = scheduledSlotsBetween(contract.trigger.schedule, after, until);
  if (slots.length === 0) return [];
  if (contract.trigger.schedule.missed_run_policy === 'run-on-wake') return [slots.at(-1)];
  return until.getTime() - Date.parse(slots.at(-1)) < 60_000 ? [slots.at(-1)] : [];
}

export async function tickRoutines(root, options = {}) {
  const now = clockValue(options.clock || (() => new Date()));
  const results = [];
  for (const contract of listRoutineContracts(root)) {
    const loaded = loadRoutineState(root, contract.routine_id);
    const slots = dueSlots(contract, loaded.state, now);
    const routineResults = [];
    for (const scheduledFor of slots) {
      const result = await runRoutine(root, contract.routine_id, {
        ...options, trigger: 'schedule', scheduledFor,
      });
      routineResults.push(result);
      results.push(result);
    }
    if (loaded.state.status === 'active') {
      const latestReceipt = routineResults.at(-1)?.receipt;
      saveRoutineState(root, {
        ...loadRoutineState(root, contract.routine_id).state,
        last_checked_at: now.toISOString(),
        last_scheduled_for: slots.at(-1) || loaded.state.last_scheduled_for,
        last_receipt_ref: latestReceipt?.routine_id === contract.routine_id
          ? `routine-receipt:${latestReceipt.receipt_id}`
          : loaded.state.last_receipt_ref,
      });
    }
  }
  return results;
}

export function executorBindingExists(root, bindingId) {
  return existsSync(executorBindingPath(root, bindingId));
}
