import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ArrowLeft, ArrowRight, Check, CircleAlert, CircleCheck, FileText, Mic, RotateCcw } from 'lucide-react';
import { Button } from './components/button.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './components/dialog.jsx';
import { Input } from './components/input.jsx';
import { Label } from './components/label.jsx';
import { Textarea } from './components/textarea.jsx';
import { answerOf, changeStatusOf, createReviewSessionController } from './review-session-state.js';

const ERRORS = {
  'review-draft-invalid': 'Este rascunho não confere com o contrato atual do Sistema. Prepare a revisão de novo.',
  'review-draft-contract-missing': 'A rotina ou o Sistema deste rascunho não foi encontrado.',
  'review-draft-contract-invalid': 'O contrato do Sistema deste rascunho está inválido.',
  'review-draft-id-invalid': 'O endereço desta revisão está incompleto.',
  'not-found': 'Este rascunho não existe mais. Ele pode ter sido preparado de novo para outra janela.',
  'review-draft-expired': 'Este rascunho venceu enquanto você respondia. A última resposta não foi salva.',
  'review-draft-final': 'Este rascunho já foi encerrado e não aceita respostas.',
  'review-draft-answer-invalid': 'Esta resposta não foi salva: o texto passa de 4000 caracteres ou parece conter uma senha ou chave. Ajuste o texto e avance de novo.',
  'review-application-base-changed': 'Notas que a revisão leu mudaram depois do preparo. Nada foi gravado no vault.',
  'review-application-preview-stale': 'O rascunho ou o vault mudou desde esta tela. Nada foi gravado; confira a revisão final de novo.',
  'review-application-busy': 'Outra gravação deste rascunho está em andamento. Tente de novo em instantes.',
  'review-application-persistence-failed': 'A gravação falhou no meio e tudo foi restaurado. Nada mudou no vault; tente de novo.',
  'review-application-recovery-required': 'Uma gravação desta revisão foi interrompida e o motor ainda não conseguiu desfazê-la nem concluí-la. Algumas notas podem já ter mudado. O motor tenta de novo cada vez que você abre esta revisão; se o aviso continuar, confira as notas da revisão no Git do vault.',
  'review-application-recovery-conflict': 'Uma gravação desta revisão foi interrompida e você editou depois uma nota que ela já tinha gravado. A sua edição ficou como está e o resto foi desfeito, então essa nota pode guardar parte da revisão. Confira a nota; depois prepare a revisão de novo ou descarte este rascunho.',
  'review-application-target-outside-grant': 'Uma alteração aceita fica fora da pasta que esta rotina pode escrever. Recuse essa alteração para gravar o resto.',
  'review-application-target-not-allowed': 'Uma alteração aceita grava num arquivo que uma rotina não pode tocar: contrato do motor como AGENTS.md, nota que vira contrato (Sistema, Rotina ou Fonte) ou fica em sistema/, arquivo que não é nota Markdown ou nome que parece credencial. Recuse essa alteração para gravar o resto.',
  'review-application-grant-denied': 'Esta rotina não está aprovada para escrever no vault.',
  'review-application-routine-changed': 'A rotina mudou de versão depois do preparo. Prepare a revisão de novo.',
  'review-application-content-private': 'Uma das notas é privada ou ficaria privada. Uma rotina não grava nota privada.',
  'review-application-content-secret': 'Uma das notas parece conter senha ou chave. Nada foi gravado no vault.',
  'review-application-file-too-large': 'Uma das notas passaria do tamanho máximo. Nada foi gravado no vault.',
  'review-application-edit-mismatch': 'O trecho que uma edição substitui não aparece uma única vez na nota. Recuse essa edição ou prepare a revisão de novo.',
  'review-application-mark-mismatch': 'Uma propriedade do frontmatter não está como o preparo leu. Recuse essa alteração ou prepare a revisão de novo.',
  'review-application-mark-unsupported': 'Uma propriedade do frontmatter não é um valor simples de uma linha. Recuse essa alteração ou edite a nota à mão.',
  'review-application-actor-invalid': 'Informe quem confirma com uma referência sem dado pessoal, como role-founder.',
  'review-application-already-applied': 'Este rascunho já foi gravado no vault.',
  'review-application-discarded': 'Este rascunho já foi descartado.',
  'review-application-expired': 'Este rascunho venceu. Prepare a revisão de novo.',
};
const errorText = code => ERRORS[code] || 'Não foi possível salvar agora. Sua resposta continua na tela; tente de novo.';
const RECOVERY = new Set(['review-application-recovery-required', 'review-application-recovery-conflict']);
const EVIDENCE_KIND = { note: 'Nota', task: 'Tarefa', event: 'Evento' };
const CHANGE_KIND = { create: 'Nota nova', edit: 'Edição', move: 'Mover', mark: 'Propriedade' };
const sentence = text => text ? text[0].toLocaleUpperCase('pt-BR') + text.slice(1) : text;
const date = value => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
const day = value => new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(new Date(value));
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

function stepTitle(step, questions) {
  if (step.kind === 'summary') return 'Resumo';
  if (step.kind === 'final-review') return 'Revisão final';
  return sentence(questions.find(question => question.id === step.question_id).text);
}

function Evidence({ items, label = 'Evidências' }) {
  if (!items?.length) return null;
  return <div className="review-evidence"><p className="review-evidence-label">{label}</p><ul>
    {items.map((item, index) => <li key={`${item.ref}-${index}`}>
      <span className="badge">{EVIDENCE_KIND[item.kind]}</span>
      {item.kind === 'event' ? <code>{item.ref}</code>
        : <button type="button" className="review-evidence-ref" data-open-local-file={item.ref.split('#')[0]} aria-label={`Abrir ${EVIDENCE_KIND[item.kind].toLocaleLowerCase('pt-BR')} ${item.ref}`}><code>{item.ref}</code></button>}
      {item.excerpt ? <q>{item.excerpt}</q> : null}
    </li>)}
  </ul></div>;
}

function useDictation(onText) {
  const Recognition = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
  const [listening, setListening] = React.useState(false);
  const recognition = React.useRef(null);
  React.useEffect(() => () => recognition.current?.abort(), []);
  if (!Recognition) return null;
  const toggle = () => {
    if (listening) { recognition.current?.stop(); return; }
    const instance = new Recognition();
    instance.lang = 'pt-BR';
    instance.interimResults = false;
    instance.onresult = event => onText([...event.results].map(result => result[0].transcript).join(' '));
    instance.onend = () => setListening(false);
    instance.onerror = () => setListening(false);
    recognition.current = instance;
    setListening(true);
    instance.start();
  };
  return { listening, toggle };
}

function FreeText({ id, label, hint, value, onChange, rows = 3, disabled }) {
  const latest = React.useRef(value);
  latest.current = value;
  const dictation = useDictation(text => onChange(latest.current ? `${latest.current} ${text}` : text));
  return <div className="review-free-text">
    <div className="review-free-text-head">
      <Label htmlFor={id}>{label}</Label>
      {dictation && !disabled ? <Button type="button" variant="ghost" size="sm" aria-pressed={dictation.listening} onClick={dictation.toggle}><Mic aria-hidden="true"/>{dictation.listening ? 'Parar ditado' : 'Ditar'}</Button> : null}
    </div>
    {hint ? <p id={`${id}-hint`} className="review-hint">{hint}</p> : null}
    <Textarea id={id} rows={rows} maxLength={4000} value={value} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} onChange={event => onChange(event.target.value)}/>
  </div>;
}

function Options({ name, legend, options, selected, onSelect, disabled, inline = false }) {
  return <fieldset className={`review-options${inline ? ' is-inline' : ''}`} disabled={disabled}>
    <legend className={inline ? 'review-item-legend' : 'sr-only'}>{legend}</legend>
    <div className="review-option-list">
      {options.map(option => <label key={option.id} className="review-option" data-selected={selected === option.id || undefined}>
        <input type="radio" name={name} value={option.id} checked={selected === option.id} onChange={() => onSelect(option.id)}/>
        <span>{option.label}</span>
        {selected === option.id ? <Check aria-hidden="true"/> : null}
      </label>)}
    </div>
  </fieldset>;
}

function ReadOnlyAnswer({ question, answer }) {
  const optionLabel = id => question.options?.find(option => option.id === id)?.label;
  if (!answer) return <p className="review-hint">Sem resposta registrada.</p>;
  return <dl className="review-readonly">
    {question.kind === 'choice' && answer.option_id ? <><dt>Resposta</dt><dd>{optionLabel(answer.option_id)}</dd></> : null}
    {question.kind === 'items' ? question.items.map(item => <React.Fragment key={item.id}><dt>{item.label}</dt><dd>{item.options.find(option => option.id === answer.items?.[item.id])?.label || 'Sem resposta'}</dd></React.Fragment>) : null}
    {answer.text ? <><dt>{question.kind === 'text' ? 'Texto' : 'Outra coisa'}</dt><dd className="review-readonly-text">{answer.text}</dd></> : null}
  </dl>;
}

function SummaryStep({ view }) {
  return <dl className="review-summary">
    {view.draft.summary.map(item => <div key={item.id} className="review-summary-item">
      <dt>{item.label}</dt>
      <dd><strong>{item.value}</strong><Evidence items={item.evidence}/></dd>
    </div>)}
  </dl>;
}

function QuestionFrame({ question, children }) {
  return <>
    <p className="review-source"><span className="badge">{question.source === 'contract' ? 'Pergunta do contrato' : 'Pergunta do agente'}</span></p>
    {children}
    <Evidence items={question.evidence} label={question.source === 'agent' ? 'Por que o agente pergunta' : 'Evidências'}/>
  </>;
}

function ChoiceStep({ view, question, state, controller }) {
  const answer = answerOf(state, question.id);
  if (!view.editable) return <QuestionFrame question={question}><ReadOnlyAnswer question={question} answer={answer}/></QuestionFrame>;
  return <QuestionFrame question={question}>
    <Options name={`review-${question.id}`} legend={sentence(question.text)} options={question.options} selected={answer?.option_id} onSelect={option_id => controller.choose(question.id, { option_id })}/>
    {question.allow_free_text ? <FreeText id={`review-${question.id}-text`} label="Outra coisa" hint="Opcional. Fica registrado na revisão, sem mudar nenhuma alteração." value={answer?.text || ''} onChange={text => controller.type(question.id, text)}/> : null}
  </QuestionFrame>;
}

function ItemsStep({ view, question, state, controller }) {
  const answer = answerOf(state, question.id);
  if (!view.editable) return <QuestionFrame question={question}><ReadOnlyAnswer question={question} answer={answer}/></QuestionFrame>;
  return <QuestionFrame question={question}>
    <div className="review-items">
      {question.items.map(item => <div key={item.id} className="review-item">
        <Options inline name={`review-${question.id}-${item.id}`} legend={<><span>{item.label}</span>{item.target ? <code>{item.target}</code> : null}</>} options={item.options} selected={answer?.items?.[item.id]} onSelect={option => controller.choose(question.id, { items: { [item.id]: option } })}/>
      </div>)}
    </div>
    {question.allow_free_text ? <FreeText id={`review-${question.id}-text`} label="Outra coisa" value={answer?.text || ''} onChange={text => controller.type(question.id, text)}/> : null}
  </QuestionFrame>;
}

function TextStep({ view, question, state, controller }) {
  const answer = answerOf(state, question.id);
  const target = view.draft.changes.find(change => change.id === question.fills.change_id)?.target;
  if (!view.editable) return <QuestionFrame question={question}><ReadOnlyAnswer question={question} answer={answer}/></QuestionFrame>;
  const value = answer?.text ?? question.default ?? '';
  const hint = [question.default && answer === undefined ? 'O agente deixou um rascunho. Edite como quiser.' : '', target ? `Este texto entra em ${target}.` : ''].filter(Boolean).join(' ');
  return <QuestionFrame question={question}>
    <FreeText id={`review-${question.id}-text`} label="Sua resposta" hint={hint} rows={8} value={value} onChange={text => controller.type(question.id, text)}/>
  </QuestionFrame>;
}

function diffLines(change, after) {
  const slot = /^\s*<!-- cerebro:slot:[a-z0-9-]+ -->\s*$/;
  const lines = (text, kind) => String(text).replace(/\n$/, '').split('\n')
    .map(line => slot.test(line) ? { kind: 'meta', line: '(espaço para uma resposta ainda pendente)' } : { kind, line });
  if (change.kind === 'create') return [{ kind: 'meta', line: 'Nota nova' }, ...lines(after, 'add')];
  if (change.kind === 'edit') return [{ kind: 'meta', line: 'Trecho substituído' }, ...lines(change.before, 'del'), ...lines(after, 'add')];
  if (change.kind === 'mark') return [{ kind: 'meta', line: 'Propriedade no frontmatter' }, ...(change.before === null ? [] : [{ kind: 'del', line: `${change.property}: ${change.before}` }]), { kind: 'add', line: `${change.property}: ${change.after}` }];
  return [{ kind: 'meta', line: 'Mover a nota' }, { kind: 'del', line: change.target }, { kind: 'add', line: change.destination }];
}
const SIGN = { add: ['+', 'Adicionado: '], del: ['-', 'Removido: '], meta: ['', ''] };

// The owner's choices close the delivered note, so its diff ends with them.
function Diff({ change, after, decisions = '' }) {
  const closing = decisions ? [{ kind: 'meta', line: 'Fim da nota: suas respostas' }, ...String(decisions).replace(/\n$/, '').split('\n').map(line => ({ kind: 'add', line }))] : [];
  return <pre className="case-diff review-diff" tabIndex={0} aria-label={`Alteração em ${change.target}`}>
    {[...diffLines(change, after), ...closing].map((entry, index) => <span key={index} className={entry.kind}><span className="sr-only">{SIGN[entry.kind][1]}</span><span aria-hidden="true">{SIGN[entry.kind][0]} </span>{entry.line || ' '}</span>)}
  </pre>;
}

function governingStep(view, changeId) {
  const governs = options => options.some(option => option.effect.accept.includes(changeId) || option.effect.reject.includes(changeId));
  const question = view.draft.questions.find(item => item.kind === 'choice' ? governs(item.options) : item.kind === 'items' && item.items.some(entry => governs(entry.options)));
  return question ? view.steps.findIndex(step => step.question_id === question.id) : -1;
}

function ChangeRow({ view, change, state, controller }) {
  const { status, byAnswers, refused } = changeStatusOf(state, change.id);
  const isDelivery = view.draft.delivery.change_id === change.id;
  let line, action = null;
  if (byAnswers === 'pending') {
    line = 'Depende de uma resposta.';
    const step = governingStep(view, change.id);
    if (step >= 0) action = <Button type="button" variant="outline" size="sm" onClick={() => controller.goTo(step)}>Responder</Button>;
  } else if (byAnswers === 'rejected') {
    line = 'Fica de fora pela sua resposta.';
  } else if (refused) {
    line = 'Recusada por você.';
    if (view.editable) action = <Button type="button" variant="outline" size="sm" onClick={() => controller.reject(change.id, false)}><RotateCcw aria-hidden="true"/>Desfazer recusa</Button>;
  } else {
    line = 'Entra na gravação.';
    if (view.editable) action = <Button type="button" variant="outline" size="sm" onClick={() => controller.reject(change.id, true)}>Recusar</Button>;
  }
  return <article className="review-change" data-status={status} aria-label={`${CHANGE_KIND[change.kind]} em ${change.target}`}>
    <div className="review-change-head">
      <span className="badge">{CHANGE_KIND[change.kind]}</span>
      {isDelivery ? <span className="badge">Nota da revisão</span> : null}
      <p className="review-change-reason">{change.reason}</p>
    </div>
    <Diff change={change} after={view.changes.after[change.id] ?? change.after} decisions={isDelivery ? view.changes.decisions : ''}/>
    <details className="review-change-evidence"><summary>{plural(change.evidence.length, 'evidência', 'evidências')}</summary><Evidence items={change.evidence} label="Evidências da alteração"/></details>
    <div className="review-change-foot">
      <span className={`badge ${status === 'accepted' ? 'good' : status === 'pending' ? 'warn' : ''}`}><i/>{line}</span>
      {action}
    </div>
  </article>;
}

const OPERATION = { create: 'Criar', update: 'Atualizar', delete: 'Apagar' };
const shortHash = value => value ? value.slice(0, 12) : 'sem arquivo';

function FileList({ files, withHash = false }) {
  return <ul className="review-file-list">
    {files.map(file => <li key={file.path}>
      <span className="badge">{OPERATION[file.operation]}</span><code>{file.path}</code>
      {withHash ? <small>{shortHash(file.after_sha256)}</small> : null}
    </li>)}
  </ul>;
}

// One confirmation for both final decisions: it shows the effect, asks who
// confirms and only then sends the decision.
function ConfirmDecision({ open, onOpenChange, title, description, children, confirmLabel, pendingLabel, pending, variant = 'default', approvedBy, onConfirm }) {
  const [actor, setActor] = React.useState(approvedBy);
  React.useEffect(() => { if (open) setActor(approvedBy); }, [open, approvedBy]);
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="review-confirm">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {children}
      <div className="review-free-text">
        <Label htmlFor="review-confirm-actor">Quem confirma · referência sem dado pessoal</Label>
        <Input id="review-confirm-actor" value={actor} maxLength={128} autoComplete="off" onChange={event => setActor(event.target.value.trim())}/>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
        <Button type="button" variant={variant} disabled={!actor || pending} onClick={() => onConfirm(actor)}>{pending ? pendingLabel : confirmLabel}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function DriftNotice({ application, controller }) {
  return <div className="review-notice is-alert" role="alert">
    <CircleAlert aria-hidden="true"/>
    <div className="review-notice-body">
      <p>{plural(application.changed.length, 'nota mudou', 'notas mudaram')} depois do preparo. Gravar agora aplicaria esta revisão sobre um vault diferente do que a rotina leu, então nada será gravado.</p>
      <ul className="review-file-list">{application.changed.map(path => <li key={path}><code>{path}</code></li>)}</ul>
      <p>Prepare a revisão de novo para a rotina ler as notas como estão agora. Suas respostas não passam para o novo rascunho.</p>
    </div>
    {controller.canPrepare() ? <Button type="button" variant="outline" size="sm" disabled={!!controller.getState().deciding} onClick={() => void controller.prepareAgain()}><RotateCcw aria-hidden="true"/>{controller.getState().deciding === 'prepare' ? 'Preparando…' : 'Preparar de novo'}</Button> : null}
  </div>;
}

function ApplyPanel({ view, state, controller, accepted, approvedBy }) {
  const [confirming, setConfirming] = React.useState(null);
  const application = view.application || { status: 'incomplete' };
  if (!view.editable || application.status === 'applied' || application.status === 'discarded') return null;
  const pending = view.pending_questions.length;
  const ready = application.status === 'ready' && !state.pending.length && !state.saving;
  const drift = application.status === 'blocked' && application.reason_code === 'review-application-base-changed';
  let hint;
  if (pending) hint = `Faltam ${plural(pending, 'resposta', 'respostas')} antes de gravar. Suas respostas e recusas ficam guardadas neste rascunho.`;
  else if (drift) hint = 'Gravação bloqueada: a base mudou.';
  else if (application.status === 'ready' && !accepted) hint = 'Nada entra na gravação. Descarte o rascunho para encerrar esta revisão.';
  else if (application.status === 'blocked' && RECOVERY.has(application.reason_code)) hint = 'Gravação bloqueada: veja o aviso no topo desta revisão.';
  else if (application.status === 'blocked') hint = `${errorText(application.reason_code)}${application.paths.length ? ` ${application.paths.join(', ')}.` : ''}`;
  else hint = 'Antes de gravar, o motor confere de novo o hash de cada nota e guarda um recibo. O commit no Git do vault fica com você.';
  const files = application.files || [];
  const decide = type => actor => {
    const action = type === 'apply' ? { type, approved_by: actor, plan_digest: application.plan_digest } : { type, approved_by: actor };
    void controller.decide(action).then(() => setConfirming(null));
  };
  return <>
    {drift ? <DriftNotice application={application} controller={controller}/> : null}
    <div className="review-apply">
      <div className="review-apply-actions">
        <Button type="button" disabled={!ready || !accepted} aria-describedby="review-apply-hint" onClick={() => setConfirming('apply')}>{accepted ? `Gravar ${plural(accepted, 'alteração', 'alterações')} no vault` : 'Nada a gravar no vault'}</Button>
        <Button type="button" variant="outline" disabled={!!state.deciding} onClick={() => setConfirming('discard')}>Descartar rascunho</Button>
      </div>
      <p id="review-apply-hint" className="review-hint">{hint}</p>
    </div>
    <ConfirmDecision open={confirming === 'apply'} onOpenChange={open => setConfirming(open ? 'apply' : null)} approvedBy={approvedBy}
      title={`Gravar ${plural(accepted, 'alteração', 'alterações')} no vault?`}
      description={`Muda ${plural(files.length, 'arquivo', 'arquivos')} do vault. Só as alterações aceitas entram; o recibo guarda quem confirmou, as respostas e o hash final de cada arquivo.`}
      confirmLabel="Gravar no vault" pendingLabel="Gravando…" pending={state.deciding === 'apply'} onConfirm={decide('apply')}>
      <FileList files={files}/>
      <p className="review-hint">Rascunho <code>{shortHash(view.sha256)}</code>. O commit no Git do vault fica com você.</p>
    </ConfirmDecision>
    <ConfirmDecision open={confirming === 'discard'} onOpenChange={open => setConfirming(open ? 'discard' : null)} approvedBy={approvedBy}
      title="Descartar este rascunho?" description="Nada é gravado no vault. O rascunho fica encerrado, com um recibo do descarte, e a próxima execução da rotina prepara outro."
      confirmLabel="Descartar rascunho" pendingLabel="Descartando…" variant="destructive" pending={state.deciding === 'discard'} onConfirm={decide('discard')}/>
  </>;
}

function FinalReviewStep({ view, state, controller, approvedBy }) {
  const files = new Map();
  for (const change of view.draft.changes) files.set(change.target, [...(files.get(change.target) || []), change]);
  const statuses = view.draft.changes.map(change => changeStatusOf(state, change.id).status);
  const count = kind => statuses.filter(status => status === kind).length;
  const accepted = count('accepted');
  return <>
    {view.editable ? <p className="review-lead">{plural(accepted, 'alteração entra', 'alterações entram')} na gravação, {plural(count('rejected'), 'fica', 'ficam')} de fora{count('pending') ? ` e ${plural(count('pending'), 'depende', 'dependem')} de resposta` : ''}. Recuse item a item o que não deve ir para o vault.</p> : null}
    {[...files].map(([target, changes]) => <section key={target} className="review-file" aria-labelledby={`review-file-${changes[0].id}`}>
      <h3 id={`review-file-${changes[0].id}`}><FileText aria-hidden="true"/><code>{target}</code></h3>
      {changes.map(change => <ChangeRow key={change.id} view={view} change={change} state={state} controller={controller}/>)}
    </section>)}
    <ApplyPanel view={view} state={state} controller={controller} accepted={accepted} approvedBy={approvedBy}/>
  </>;
}

const STEPS = { summary: SummaryStep, choice: ChoiceStep, items: ItemsStep, text: TextStep, 'final-review': FinalReviewStep };

function Progress({ view, state, controller }) {
  const { steps, draft, pending_questions: pending } = view;
  return <nav className="review-progress" aria-label="Etapas da revisão">
    <p id="review-progress-label">Passo {state.step + 1} de {steps.length}{pending.length ? ` · ${plural(pending.length, 'pergunta pendente', 'perguntas pendentes')}` : ' · todas as perguntas respondidas'}</p>
    <progress max={steps.length} value={state.step + 1} aria-labelledby="review-progress-label"/>
    <ol>
      {steps.map((step, index) => {
        const done = step.question_id && !pending.includes(step.question_id);
        const title = stepTitle(step, draft.questions);
        return <li key={step.question_id || step.kind}>
          <button type="button" aria-current={index === state.step ? 'step' : undefined} aria-label={`${index + 1}. ${title}${done ? ', respondida' : ''}`} onClick={() => controller.goTo(index)}>
            <span className="review-progress-index" aria-hidden="true">{done ? <Check/> : index + 1}</span><span className="review-progress-title">{title}</span>
          </button>
        </li>;
      })}
    </ol>
  </nav>;
}

function DecidedNotice({ view }) {
  const receipt = view.application?.receipt;
  const when = receipt ? ` em ${date(receipt.decided_at)} por ${receipt.approved_by}` : '';
  if (view.state === 'discarded') return <div className="review-notice" role="status"><CircleAlert aria-hidden="true"/><p>Rascunho descartado{when}. Nada foi gravado no vault.</p></div>;
  return <div className="review-notice is-done" role="status">
    <CircleCheck aria-hidden="true"/>
    <div className="review-notice-body">
      <p>Gravado no vault{when}. {receipt ? plural(receipt.files.length, 'arquivo mudou', 'arquivos mudaram') : ''}; o recibo guarda o hash final de cada um.</p>
      {receipt?.files.length ? <FileList files={receipt.files} withHash/> : null}
      <p>O commit no Git do vault fica com você.</p>
    </div>
  </div>;
}

// Shown in every state: an interrupted write matters even on a closed draft.
function RecoveryNotice({ application }) {
  return <div className="review-notice is-alert" role="alert">
    <CircleAlert aria-hidden="true"/>
    <div className="review-notice-body">
      <p>{errorText(application.reason_code)}</p>
      {application.paths.length ? <ul className="review-file-list">{application.paths.map(path => <li key={path}><code>{path}</code></li>)}</ul> : null}
    </div>
  </div>;
}

function Notice(props) {
  const { application } = props.view;
  const recovery = application?.status === 'blocked' && RECOVERY.has(application.reason_code);
  return <>{recovery ? <RecoveryNotice application={application}/> : null}<StateNotice {...props}/></>;
}

function StateNotice({ state, view, controller }) {
  if (view.state === 'applied' || view.state === 'discarded') return <DecidedNotice view={view}/>;
  if (view.state === 'expired') return <div className="review-notice" role={state.error ? 'alert' : 'status'}><CircleAlert aria-hidden="true"/><p>{state.error === 'review-draft-expired' ? 'A última resposta não foi salva. ' : ''}Este rascunho venceu em {date(view.draft.origin.expires_at)}. Você pode ler o que foi preparado e respondido, mas responder de novo pede uma preparação nova da rotina.</p></div>;
  if (!view.editable) return <div className="review-notice" role="status"><CircleAlert aria-hidden="true"/><p>Este rascunho já foi encerrado. O conteúdo fica só para leitura.</p></div>;
  if (state.conflict) return <div className="review-notice is-alert" role="alert"><CircleAlert aria-hidden="true"/><p>Este rascunho mudou em outra aba ou foi preparado de novo. Recarregue para continuar; o que não foi salvo aqui será descartado.</p><Button type="button" variant="outline" size="sm" onClick={() => void controller.reload()}><RotateCcw aria-hidden="true"/>Recarregar rascunho</Button></div>;
  if (state.error) return <div className="review-notice is-alert" role="alert"><CircleAlert aria-hidden="true"/><p>{errorText(state.error)}</p></div>;
  return null;
}

function ReviewSession({ state, controller, onExit, approvedBy }) {
  const heading = React.useRef(null);
  const shownStep = React.useRef(null);
  React.useEffect(() => {
    if (state.status !== 'ready') return;
    if (shownStep.current !== null && shownStep.current !== state.step) heading.current?.focus();
    shownStep.current = state.step;
  }, [state.status, state.step]);
  if (state.status === 'loading') return <p role="status" className="review-loading">Abrindo o rascunho…</p>;
  if (state.status === 'error') return <div className="review-session"><div className="review-notice is-alert" role="alert"><CircleAlert aria-hidden="true"/><p>{errorText(state.error)}</p></div><Button type="button" variant="outline" onClick={onExit}><ArrowLeft aria-hidden="true"/>Voltar para Hoje</Button></div>;
  const { view } = state;
  const step = view.steps[state.step];
  const question = step.question_id ? view.draft.questions.find(item => item.id === step.question_id) : null;
  const Step = STEPS[step.kind];
  const last = state.step === view.steps.length - 1;
  return <div className="review-session">
    <header className="review-session-head">
      <div>
        <h2>{view.routine_name}</h2>
        <p className="review-hint">Janela de {day(view.draft.origin.window.start)} a {day(view.draft.origin.window.end)} · preparado em {date(view.draft.origin.prepared_at)}{view.state === 'expired' ? '' : ` · vence em ${date(view.draft.origin.expires_at)}`}</p>
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={onExit}><ArrowLeft aria-hidden="true"/>Sair e continuar depois</Button>
    </header>
    <Progress view={view} state={state} controller={controller}/>
    <Notice state={state} view={view} controller={controller}/>
    <section className="review-step" aria-labelledby="review-step-title">
      <h3 id="review-step-title" ref={heading} tabIndex={-1}>{stepTitle(step, view.draft.questions)}</h3>
      <Step view={view} question={question} state={state} controller={controller} approvedBy={approvedBy}/>
    </section>
    <footer className="review-nav">
      <Button type="button" variant="outline" disabled={state.step === 0} onClick={controller.back}><ArrowLeft aria-hidden="true"/>Voltar</Button>
      <p role="status" aria-live="polite" className="review-save-status">{state.deciding === 'apply' ? 'Gravando no vault…' : state.saving ? 'Salvando no rascunho…' : state.announcement}</p>
      {last ? null : <Button type="button" onClick={controller.next}>Próximo<ArrowRight aria-hidden="true"/></Button>}
    </footer>
  </div>;
}

export function mountReviewSession(host, { key, load, save, prepare, onPrepared, onSaved, onExit, approvedBy = '' }) {
  if (!host) throw new Error('review-session-invalid');
  const root = createRoot(host);
  let disposed = false;
  let controller;
  const paint = state => { if (!disposed) root.render(<ReviewSession state={state} controller={controller} onExit={onExit} approvedBy={approvedBy}/>); };
  controller = createReviewSessionController({ key, load, save, prepare, onPrepared, onSaved, onChange: paint });
  const beforeUnload = event => { if (controller.hasUnsavedWork()) { event.preventDefault(); event.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);
  flushSync(() => paint(controller.getState()));
  void controller.start();
  return {
    // The screen goes away at once; text still being typed is saved after it.
    dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('beforeunload', beforeUnload);
      flushSync(() => root.unmount());
      void controller.leave().finally(controller.dispose);
    },
  };
}
