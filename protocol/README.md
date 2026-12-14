# Protocolo do Cérebro

O protocolo permite que Sistemas diferentes convivam sem perder observabilidade, proveniência ou
autoridade humana. Ele padroniza as bordas; não substitui o julgamento da empresa e não carrega
conteúdo bruto.

## Os envelopes do protocolo

- `capability-contract.schema.json`: o know-how portátil que pode circular pela comunidade Vibe Makers.
- `source-contract.schema.json`: a casa da verdade, escopo, autoridade, modos e garantia de uma
  Fonte, sempre reference-only.
- `system-contract.schema.json` / `system-contract-v2.schema.json`: a Capability ligada ao
  resultado, fontes, entidades, permissões, pipeline, eval e política de aprendizado da empresa;
  V2 acrescenta o Retrieval Contract.
- `system-surface.schema.json`: classifica `extensions` como capacidade `brain-native` na
  superfície `brain` ou `business-system` na superfície `systems`, sem alterar o envelope V1.
- `run-record.schema.json` / `run-record-v2.schema.json`: o recibo estruturado da execução; V2
  acrescenta o Context Snapshot exato do que foi selecionado por referência.
- `access-grant.schema.json`: a concessão local que autoriza sujeito, Fontes, Sistemas, ações,
  prazo e garantia. Não é o grant de download de pacote da comunidade Vibe Makers.
- `access-receipt.schema.json`: o recibo reference-only de allow, deny, falha, revogação ou
  degradação; registra se a credencial estava presente, ausente ou sequer foi consultada.
- `routine-contract.schema.json`: quando, onde e com qual executor um Sistema roda, quais grants
  consulta, onde entrega e quais políticas de timeout, retry e idempotência aplica.
- `executor-binding.schema.json`: binding privado entre a Rotina e um cliente oficial local
  (`codex` ou `claude`) já autenticado pelo dono; nunca contém OAuth ou API key.
- `collector-binding.schema.json`: binding privado para uma preparação determinística confiável
  (`python3` ou `node` por argv fechado) produzir um snapshot antes da interpretação do modelo.
- `system-runtime-binding.schema.json`: binding privado entre um Sistema instalado e sua superfície
  web local. O System Contract declara o papel da interface; este binding resolve host, workspace,
  URL e healthcheck da instalação sem publicar credencial, conteúdo ou topologia privada.
- `system-source-binding.schema.json`: binding privado entre um papel de Fonte exigido pelo Sistema
  e um Source Contract já existente na instalação. Ele materializa `papel → Fonte` sem duplicar
  conector, credencial, conteúdo ou casa da verdade; o Access Grant continua autorizando o acesso.
- `experience-manifest.schema.json`: personalidade publicada que o Cockpit pode projetar sem
  incorporar o front-end do Sistema. Declara publisher, assinatura, marca mínima e superfícies;
  nunca host, URL, workspace, dado da empresa, resultado, permissão ou julgamento.
- `routine-run-receipt.schema.json`: recibo privado de cada tentativa, com status, reason code e
  referências de entrada/saída, mas sem prompt, output ou erro cru. Se o binding nem existe, o
  adapter fica honestamente `unresolved` e a execução é negada antes de ler o prompt.
- `routine-migration.schema.json`: readback privado da agenda legada, do risco de relógio duplo e
  da evidência humana de pausa antes do cutover; nunca carrega o payload da agenda antiga.
- `judgment-receipt.schema.json`: evento privado e imutável que liga o julgamento humano ao run,
  sem copiar output ou executar a intenção de ação.
- `review-draft.schema.json`: o Rascunho de revisão, proposta privada de runtime que uma Rotina
  com gate humano prepara. Carrega as notas lidas com hash, as mudanças propostas com motivo e
  evidência, as perguntas ao dono e as respostas dele. Nunca é nota do vault e nada dele chega ao
  vault antes da confirmação.
- `review-application-receipt.schema.json`: recibo privado da decisão final sobre um Rascunho de
  revisão, aplicado ou descartado. Guarda quem decidiu, o que foi aceito e recusado, as respostas
  por id (texto livre só como hash) e o hash final de cada arquivo gravado.
- `decision-case-receipt.schema.json`: evento privado e imutável do martelo humano que escreveu
  — ou reverteu — uma decisão na fonte canônica. Carrega autoria humana, evidência com
  proveniência (`observed` · `declared` · `inferred`), o digest do plano que a pessoa confirmou
  no diff e a impressão do arquivo escrito. Nunca carrega o texto da decisão: ele vive só na nota
  canônica.
- `correction-run-receipt.schema.json`: liga baseline, julgamento e novo Run por referência; a
  correção atravessa o provider somente em memória e não entra no envelope.
- `learning-candidate.schema.json`: registra que um Run corrigido e aprovado virou candidato
  `1/3`, sem copiar conteúdo nem alterar automaticamente o motor.
- `execution-trace-event.schema.json`: evento privado, ordenado e append-only do caminho real do
  Run. Registra estados e referências, nunca prompt, output, payload ou erro cru. Skill concluída
  exige evidência de leitura bem-sucedida e hash. `chain_id` costura execuções; eventos de Modelo
  e Conector só existem quando observados e carregam o nível de assurance disponível.
- `experiment-contract.schema.json`: pré-registro congelado de uma mudança controlada, ligado ao
  Sistema palco, Sistemas de leitura, braços, métrica, guardrails, janela e regra de decisão.
- `experiment-state.schema.json`: estado privado pós-congelamento, com emendas, Runs ligados,
  chains de handoff atravessadas, medição, martelo e referência da mudança que voltou para o
  Sistema.
- `handoff-contract.schema.json`: declara que um Sistema produtor entrega um artefato versionado
  a um Sistema consumidor, com schema, versões aceitas, trigger e gate de aceitação. A aresta
  entre Sistemas só existe quando este contrato existe; Fonte compartilhada não é conexão.
- `handoff-receipt.schema.json`: prova de um handoff real — `chain_id` genérico de runtime, Run
  produtor, artefato com hash e schema validado, resultado do gate, Run consumidor e modo
`replay` ou `live` (replay nunca se apresenta como execução original). Reference-only.
- `retrieval-provider-contract.schema.json`: separa a interface estável de recuperação do driver
  substituível. Declara operações, transporte, corpus allowlist, privacidade, assurance e licença;
  Systems e Rotinas dependem do `provider_id`, nunca da implementação open source atual.

Run Record V2 pode declarar `chain_id`, `mode`, `experiment_ref` e `handoff_refs`. A chain é
genérica: existe para qualquer pipeline entre Sistemas; Experimento apenas aponta para ela quando
há uma mudança controlada. Handoff Contract acende no Canvas somente quando o runtime encontra um
Handoff Receipt aceito e compatível com os dois Runs, os dois Traces, o schema, a versão e o hash
do artefato.

Os artefatos que atravessam handoffs têm schema próprio em `protocol/artifacts/` (por exemplo
`creative-brief.schema.json` e `funnel-reading.schema.json`); o System Contract V2 declara em
`artifacts.produces/consumes` a interface de máquina, enquanto `result.output_type` segue como
descrição humana.

O conteúdo privado continua na casa de verdade do dono. Os envelopes usam IDs, referências locais
e marcadores de versão/frescor. Um Run Record pode apontar para um output, fragmento ou correção,
mas nunca copia seu conteúdo para o ledger.

## Invariante

```text
capability compartilhável
+ contexto e bindings locais
+ recuperação declarada
+ execução observável
+ julgamento humano
= Sistema proprietário sem fragmentação
```

Todo Sistema pode ter implementação própria. Para entrar no control plane, precisa declarar
`system_id`, versão, resultado, entidades, fontes, Capability, permissões, eval e aprendizado. Um
Sistema V2 também declara prioridade, seleção, frescor, conflito, fallback, parada, orçamento e
proveniência da recuperação. Toda execução V2 deixa o Context Snapshot correspondente.

`extensions.product_kind` separa `business-system` de `brain-native`; `extensions.surface` separa
`systems` de `brain`. Ausência dos campos mantém compatibilidade e assume um Sistema de negócio.
`Cérebro Base` é a única identidade legada inferida como nativa. Uma capacidade nativa conserva
contrato e recibos, mas não entra em catálogo, contagem ou filtro de Sistemas de negócio.

## Release Manifest V1

`release-manifest.schema.json` descreve a unidade distribuível sem repetir o Sistema. Ele declara
versão, canal, compatibilidade mínima do Cérebro, referências para System Contract, Capability
Contract e Experience Manifest opcional, além do estado de publicação, acesso, prova acumulada e
fronteira de telemetria.

O Release Manifest não pode conter resultado, Fonte, pipeline, permissão operacional, host, URL,
workspace, credencial, marca ou design system. Essas verdades permanecem, respectivamente, no
System Contract, Runtime Binding privado e Experience Manifest. `validated` exige publicação,
acesso público e os gates quantitativos cumpridos; um release piloto nunca entra silenciosamente
na prateleira validada.

## System Source Binding V1

`system-source-binding.schema.json` descreve a aresta local entre um papel do System Contract e um
Source Contract. O pacote publica o papel abstrato; a instalação escolhe qual Fonte local cumpre
esse papel. O binding trava versão do Sistema, acesso solicitado, estado de compatibilidade, grant
e aprovação humana, sempre reference-only.

O mesmo Source Contract pode atender qualquer quantidade de Sistemas. Cada relação recebe binding
e grant próprios; reutilizar a Fonte nunca reescreve seu contrato nem o Connector Binding. Mais de
um binding para `system_ref + role` é ambíguo e degrada a instalação. `ready` exige Fonte ativa,
modo compatível, allowlist estrutural quando presente, Access Grant vigente e mesmo aprovador.

O plano é deliberadamente conservador: valida modo, estado e `source_id` explícito, mas chama o
resultado de candidato até o humano confirmar que a semântica da Fonte realmente cumpre o papel.
Nome de fornecedor, conector disponível ou credencial presente nunca provam compatibilidade.

## Installation Compatibility V1

O diagnóstico pré-instalação recompila `System Contract → papéis → Source Contracts → System
Source Bindings → Access Grants` sem abrir o conteúdo das Fontes. Ele funciona sobre um pacote
publicado ainda não instalado e devolve estados distintos: `missing-source`, `needs-mapping`,
`awaiting-approval`, `degraded`, `incompatible` ou `ready`.

```bash
node scripts/installation-compatibility.mjs plan briefing-comercial-inteligente
```

`needs-mapping` só diz que existem candidatas que passaram por status e modo; a semântica continua
pendente. `ready` exige bindings aprovados e grants ativos no instante do diagnóstico. O inventário
permanece local e a saída omite conteúdo, `home_ref`, `credential_ref` e detalhes do conector.
Instalar o pacote e ativar o Sistema são etapas diferentes: o primeiro run só abre depois de
compatibilidade e julgamento humano.

## Brain Manifest V1 + diagnóstico de compatibilidade

`.cerebro/manifest.json` identifica uma instalação compatível sem virar inventário paralelo. Ele
declara versão do Manifest, perfil, referências para versão/identidade/layout, entrypoints,
fronteira de runtime e privacidade e versões de envelopes aceitas. Fontes, Sistemas, Runs,
bindings e estados continuam nas suas casas canônicas.

Compatibilidade exige integridade referencial: versão, layout e entrypoints precisam existir como
arquivos locais reais, sem symlink. Perfis `full` e `legacy-compatible` também precisam possuir a
identidade privada apontada por `identity_ref`; o starter pode permanecer `unassigned` até a
ativação criar `.cerebro/id` fora do Git.

O diagnóstico é local e somente leitura:

```bash
node scripts/compatibility-diagnostic.mjs --root=/caminho/do/cerebro
```

Ele classifica `new`, `organized-context`, `partial-brain` ou `cerebro-compatible` e separa isso
do estágio `foundation`, `contracted` ou `operational`. Uma instalação starter pode ser compatível
e ainda não possuir uma Fonte ou um Run; um vault legado pode operar Sistemas reais e ainda dever
formalizar seu Manifest. O scanner lê apenas marcadores técnicos, contratos e recibos: não abre
conteúdo humano, não conecta Fonte e não migra o alvo.

O plano sempre preserva o que já é canônico e mantém migração em
`preview → diff → confirmação`.

## Compatibilidade sem mentira

| Envelope | V1 | V2 |
|---|---|---|
| System Contract | válido e imutável; leitura mostra `retrieval-not-declared` | válido; Retrieval Contract obrigatório |
| Run Record | válido e imutável; leitura mostra `context-not-recorded` | válido; Context Snapshot obrigatório |
| Source Contract | V1 | — |
| Access Grant | V1 | — |
| Routine Contract | V1 | — |
| Executor Binding | V1 privado | — |
| Collector Binding | V1 privado | — |
| System Source Binding | V1 privado | — |
| Experience Manifest | V1 publicado | — |
| Routine Run Receipt | V1 privado | — |
| Routine Migration Readback | V1 privado | — |
| Judgment Receipt | V1 privado | — |
| Review Draft | V1 privado | ainda não existe |
| Review Application Receipt | V1 privado | ainda não existe |
| Decision Case Receipt | V1 privado | — |
| Correction Run Receipt | V1 privado | — |
| Learning Candidate | V1 privado | — |
| Execution Trace Event | V1 privado | — |

Os readers são dual-read. Os writers antigos continuam V1 e não injetam campos nos schemas
fechados. O runner file-only recusa executar um System Contract V2 porque ainda não consegue
produzir o Context Snapshot: aceitar e omitir seria um recibo falso. Migração é sempre preview →
diff → confirmação; o registro legado permanece disponível como rollback.

Os hashes dos schemas V1 são travados pelo harness para impedir alteração acidental:

- `system-contract-v1`: `21121ad06dbc219030972b990fdbd83307e7d42d052abc50bd7861a553de423a`
- `run-record-v1`: `14562c240d6049b7066a2979cacfde06e91c90beddc2fef30f80c6049fe8ff80`

## Rascunho de revisão V1

O Rascunho de revisão é o objeto único entre as duas fases de uma Rotina com gate humano
(ADR 0001 e ADR 0003). A fase de preparar escreve o Rascunho, a sessão do Console lê e grava as
respostas nele, e a aplicação o consome. A proposta semanal do `/reindex` usa o mesmo formato.

Ele vive em `.cerebro/runtime/review-drafts/<routine_id>/<janela>.json` (chave `reviewDrafts` do
layout), sempre dentro do runtime privado que o manifesto de privacidade mantém fora do Git. Há
um arquivo por Rotina e janela: preparar de novo substitui o Rascunho anterior ainda não aplicado.
O validador e as regras moram em `scripts/lib/review-draft.mjs`.

| Campo | Conteúdo |
|---|---|
| `origin` | `routine_id`, `routine_version`, `run_id`, `system_id`, `system_version`, `window` (`start`, `end`), `prepared_at`, `expires_at` |
| `base` | `{ path, sha256 }` de cada nota lida; `sha256: null` registra que o arquivo não existia |
| `summary` | `{ id, label, value, evidence }` do passo de resumo, só leitura |
| `delivery` | `change_id` da mudança `create` ou `edit` que grava a nota entregue |
| `changes` | `{ id, kind, target, reason, evidence }` mais os campos do tipo |
| `questions` | `{ id, source, kind, text, evidence }` mais os campos do tipo |
| `answers` | por `question_id`: `option_id`, `items` (item para opção), `text` e `answered_at` |
| `rejected_changes` | mudanças que o dono recusou na revisão final |
| `state` | `prepared`, `in_review`, `applied`, `discarded` ou `expired` |

Tipos de mudança:

- `create`: `after` é a nota inteira. O alvo está na `base` com `sha256: null`.
- `edit`: `before` é um trecho exato que aparece uma única vez no alvo e `after` o substitui. Edits
  no mesmo alvo aplicam na ordem da lista.
- `move`: `destination` está na `base` com `sha256: null`.
- `mark`: define a propriedade escalar `property` do frontmatter de `before` (ou `null`, ausente)
  para `after`.

Todo alvo e destino precisa estar na `base`. Caminho absoluto, com `..`, barra invertida, segmento
oculto (`.cerebro`, `.git`) ou privado (`private`, `privado`) é recusado; contra a raiz, symlink e
hardlink em qualquer componente também. Nota com acento é aceita em NFC. Um alvo com `create` ou
`move` recebe uma mudança só.

Evidência é `{ kind, ref, excerpt? }`: `note` e `task` apontam para um caminho do vault com
`#âncora` opcional; `event` aponta para o uid do evento. Evidência sem `ref` é recusada. Toda
mudança e todo item do resumo têm ao menos uma evidência.

Tipos de pergunta:

- `choice`: `options` (2 a 6) com `effect: { accept, reject }` e `allow_free_text`.
- `items`: uma linha por alvo em `items`, cada uma com as próprias `options`.
- `text`: o dono escreve; `fills: { change_id, slot_id }` aponta para o marcador
  `<!-- cerebro:slot:<slot_id> -->`, que aparece uma única vez no `after` daquela mudança e é
  trocado pela resposta. `default` traz o rascunho do agente para editar.

Regras das perguntas:

- Toda pergunta de `eval.human_questions` do System Contract aparece com `source: contract` e o
  texto idêntico. Pergunta ausente ou inventada como do contrato é erro.
- Perguntas do agente vêm depois das do contrato, trazem ao menos uma evidência e respeitam o
  limite configurável (padrão 3). Elas só aceitam ou recusam mudanças já propostas, nunca criam
  mudança nova.
- Todas as opções de uma pergunta (ou de um item) governam o mesmo conjunto de mudanças, e uma
  mudança é governada por no máximo uma pergunta. Assim qualquer resposta decide todas elas.
- Texto livre numa `choice` ou `items` fica registrado, sem efeito nas mudanças. A pergunta só conta
  como respondida quando uma opção é escolhida; texto livre sozinho deixa a pergunta pendente.

Mudança sem pergunta começa aceita. Mudança governada fica pendente até a resposta e depois segue
o efeito da opção escolhida. A recusa na revisão final vence as duas.

A ordem da sessão vem do Rascunho: resumo (quando houver), as perguntas na ordem da lista e a
revisão final. Não existe lista de passos separada.

Transições de estado:

| De | Para |
|---|---|
| `prepared` | `in_review`, `discarded`, `expired` |
| `in_review` | `applied`, `discarded`, `expired` |
| `expired` | `discarded` |
| `applied` | nenhuma, estado final |
| `discarded` | nenhuma, estado final |

Depois de `expires_at`, um Rascunho `prepared` ou `in_review` conta como vencido: continua legível,
não aceita resposta nova e não aplica. `applied` exige todas as perguntas respondidas. Um Rascunho
`prepared` ainda não tem resposta nem recusa. O conteúdo preparado (tudo menos `state`, `answers` e
`rejected_changes`) é imutável. Gravar exige o hash lido por último, para uma aba velha não apagar
um preparo novo, e regravar o mesmo conteúdo não escreve de novo. Uma janela já aplicada não
aceita outro Rascunho.

Hash divergente em qualquer nota da `base` bloqueia a aplicação. `reviewDraftBaseDrift` compara a
`base` com o vault e aponta cada nota que mudou desde o preparo.

### Preparo pela Rotina

Uma Rotina com `permission_mode: workspace-write` cujo Sistema declara `result.human_gate` ou
`eval.human_questions` roda a fase de preparar (`scripts/lib/review-preparation.mjs`) em vez de
escrever no vault. Todo System Contract válido declara os dois campos, então o gate sozinho não
separa as Rotinas: o que o preparo substitui é a escrita no vault sem ninguém olhando. Rotina
`read-only` continua com uma fase só, porque a entrega dela já vai para um arquivo privado e para
a fila de julgamento. Rotina sem System Contract também. System Contract que existe mas não valida
nega a execução `workspace-write` com `review-system-contract-invalid` antes de chamar o modelo.

No preparo, `run` manual e `tick` agendado fazem o mesmo caminho:

1. O executor roda somente leitura, mesmo que a Rotina declare `workspace-write`: Claude Code em
   plan mode com `Read`, `Glob` e `Grep`, Codex com `-s read-only`.
2. O motor acrescenta ao fim do prompt canônico uma instrução fixa, a mesma para todo Sistema, com
   as perguntas do contrato. O prompt do Sistema não precisa conhecer o formato.
3. O modelo responde só com um objeto JSON com as chaves `read`, `summary`, `changes`, `delivery` e
   `questions`. Uma cerca de código em volta é aceita, texto solto não.
4. Sob a mesma trava por chave que a aplicação usa, e depois da recuperação dela, o motor monta o
   Rascunho (`buildReviewDraft`). Assim a `base` mede o vault que a recuperação deixou, e um preparo
   novo nunca cai entre o ponto de commit de uma aplicação e o recibo dela. Origem, `draft_id`, `state: prepared`, respostas
   vazias e `base` são dele: a `base` tem o hash que o motor calcula de cada caminho em `read`, de
   cada alvo e de cada destino de `move`.
5. Pergunta do contrato que o modelo não enviou vira pergunta `text` com `source: contract`. O
   motor acrescenta ao `after` da mudança de entrega uma seção `## Respostas do dono` com o texto
   da pergunta e o marcador do slot, e a resposta do dono preenche esse slot.
6. O Rascunho é gravado com `writeReviewDraft`, e o Routine Run Receipt aponta para ele em
   `output_ref` (`.cerebro/runtime/review-drafts/...`), sem copiar conteúdo.

A janela vem da agenda. A execução agendada cobre do slot anterior ao slot que a disparou e vence
no próximo slot. A manual pertence ao último slot, então substitui o Rascunho dessa janela. Rotina
sem agenda cobre o dia UTC.

Resposta que não forma um Rascunho válido não é consertada: a execução falha e nada é gravado.

| `reason_code` | Quando |
|---|---|
| `review-draft-prepared` | Rascunho gravado (`completed`) |
| `review-draft-payload-not-json` | a resposta não é um objeto JSON |
| `review-draft-payload-invalid` | faltam ou sobram chaves, ou os tipos estão errados |
| `review-draft-path-invalid`, `review-draft-symlink-blocked`, ... | um caminho da `base` não pode ser lido com segurança |
| `review-draft-invalid` | o Rascunho montado não passa no validador |
| `review-draft-stale`, `review-draft-already-applied` | a gravação perde para um preparo mais novo ou para uma janela aplicada |
| `review-window-already-applied` | a janela já foi aplicada; nega antes de chamar o modelo |
| `review-draft-recovery-conflict` | o Rascunho da janela tem um conflito de recuperação que a vista dele ainda não mostrou; ele não é substituído |
| `review-draft-write-failed` | a gravação falhou por outro motivo, como a trava ocupada por uma aplicação em andamento |
| `review-system-contract-invalid` | System Contract existe e não valida |
| `review-window-invalid` | a agenda não fecha uma janela |

O comando `run` mostra os erros do validador em `review_errors`. Eles não entram no recibo nem no
trace.

### Aplicação pela confirmação

A confirmação do dono é a única escrita no vault de uma Rotina com gate humano
(`scripts/lib/review-application.mjs`). São três chamadas, todas com a chave do Rascunho
(`{ routine_id, window }`). Aplicar e descartar levam também o ator em `approved_by`:

1. `previewReviewApplication` devolve o plano por arquivo (`path`, `operation`, `changes` com motivo,
   hash antes e depois, texto antes e depois) e um `plan_digest`. Não escreve nada. O digest liga a
   prévia ao hash do Rascunho lido e ao hash antes e depois de cada arquivo, então o mesmo Rascunho
   sobre o mesmo vault dá o mesmo digest. Se uma aplicação anterior caiu no meio, a prévia primeiro
   reconcilia o diário dela.
2. `applyReviewApplication` refaz todas as conferências, compara o `plan_digest` e aplica.
3. `discardReviewDraft` leva o Rascunho a `discarded` e grava recibo. Nada vai ao vault.

O plano só existe para um Rascunho `in_review`, sem pergunta pendente e com toda nota da `base`
igual ao preparo. Ele aplica só as mudanças aceitas, com os slots preenchidos: `edit` exige o
`before` exatamente uma vez no texto atual, e edits no mesmo alvo aplicam na ordem da lista; `mark`
exige que a propriedade do frontmatter tenha hoje o valor `before` e só edita uma linha escalar de
primeiro nível, sem comentário no fim (linha com comentário é `mark-unsupported`). Valor que o YAML
leria como número, data, booleano ou nulo, ou com espaço nas pontas, é gravado entre aspas, salvo
quando o valor de antes já era um número, booleano (`true`, `false`) ou data (`AAAA-MM-DD`) sem aspas
e `after` é do mesmo tipo, na forma que toda versão do YAML lê igual: aí ele continua sem aspas e
mantém o tipo. A releitura confere que a linha volta exatamente como `after`, com o tipo esperado; `move` grava o destino com os mesmos bytes e apaga a origem por último. Nota antes
ou depois com marca de privacidade (`publicMarkdownParts`) ou com cara de segredo é recusada.

Uma Rotina só grava nota Markdown comum do dono. Alvo ou destino aceito que não termina em `.md`, que
é `AGENTS.md`, `CLAUDE.md` ou `GEMINI.md` (projetados pelo motor) em qualquer pasta, que fica em
`sistema/` na raiz do vault ou na raiz de conhecimento do `layout.json` (notas canônicas que
compilam os contratos), que antes ou depois da mudança tem um `type` que o compilador de contratos
seleciona (`System`, `Routine` ou `DataSource`, comparado como o compilador compara) em qualquer
pasta, inclusive origem de `move` e `mark` da própria propriedade `type`, numa pasta que o navegador de notas esconde
(`node_modules`, `dist`, `build`, `vendor` e afins) ou com nome de credencial é recusado com
`review-application-target-not-allowed`, seja qual for o grant. `.cerebro/` e pastas ocultas ou
privadas nem chegam a ser caminho válido.

O grant de escrita no vault é o da Rotina: ela precisa estar `approved`, ser `workspace-write`, ter
a versão e o Sistema do Rascunho, e todo alvo e destino aceito precisa ficar dentro do
`workspace_path` do executor. As `access_requests` governam Fontes externas, que um Rascunho nunca
toca. Mudança recusada fora do grant não bloqueia.

A aplicação é atômica por Rascunho. Antes do primeiro arquivo, o motor publica em
`.cerebro/runtime/review-applications/<routine_id>/<janela>/` um diário com o plano e uma cópia
exata de cada arquivo que já existia. Cada arquivo é gravado por arquivo temporário e rename, com o
hash conferido na hora, e o diário marca cada arquivo terminado. Pasta e nota novas no vault saem
com o modo que a umask dá a qualquer pasta ou nota do dono (0755 e 0644 na umask padrão), nota
alterada mantém o modo que tinha e o destino de `move` herda o da origem; só o que fica em
`.cerebro/runtime/` é privado (0700 e 0600). Falha no meio restaura os arquivos
que estão no hash de depois e remove as pastas que a aplicação criou. O ponto de commit é o Rascunho
passar a `applied` (gravado com o hash lido). Depois dele, o motor grava o recibo e apaga o diário.
Se o processo cair, a próxima chamada desfaz o que não chegou ao commit e só completa o recibo do que
chegou. Isso vale para toda chamada com a chave, em qualquer estado do Rascunho: além das três acima e
do preparo, a vista da sessão passa por `reconcileReviewApplication` antes de ler estado ou recibo, e
a lista do Hoje faz o mesmo para todo Rascunho que o dono não pode mais mudar (`applied`,
`discarded`, vencido ou ilegível). Um Rascunho `applied` sem recibo ou um que venceu com o vault pela
metade se resolve quando o dono abre o Console. Um Rascunho aberto é reconciliado quando a própria
vista abre. Arquivo que não está nem no hash de antes nem no de depois foi editado pelo dono e fica
como ele deixou: se a aplicação nunca o gravou, isso não é conflito; se gravou e o dono editou
depois, a recuperação desfaz o resto, apaga o diário e grava ao lado dele `<janela>.conflict.json`,
privado, com o `draft_id`, o `reason_code` e os `paths`, nunca conteúdo de nota. Seja qual for a
chamada que rodou a recuperação (a vista, a lista do Hoje ou um preparo novo), a vista desse
Rascunho mostra `blocked` com `review-application-recovery-conflict` e `paths` em todo estado que
não seja `applied` ou `discarded`, inclusive vencido, e a prévia e a confirmação recusam com o mesmo
código. O registro sai quando o dono descarta o Rascunho ou quando um preparo novo o substitui. O
preparo só substitui depois que a vista do Rascunho mostrou o conflito; antes disso falha com
`review-draft-recovery-conflict` e o Rascunho fica onde está.

Fica uma janela residual por arquivo: entre a última conferência de hash e identidade e o rename que
o substitui (ou o unlink que o apaga) há o intervalo de uma chamada de sistema, e uma gravação do
editor que caia exatamente aí é substituída. O editor de notas do Console fecha essa janela movendo a
nota para o lado e comparando antes de publicar. Aqui isso não foi adotado: cada arquivo ganharia um
estado intermediário, com a nota fora do lugar, que o diário teria de registrar antes e a
recuperação teria de reconciliar depois de uma queda, para atualização, apagamento e destino de
`move`. O ganho seria esse intervalo, já cercado pela conferência da `base`, pelo `plan_digest` e
pela conferência logo antes do rename.

Duas lacunas menores ficam documentadas e não tratadas. Uma queda entre o rename de um arquivo e a
marca de terminado no diário faz a recuperação tratá-lo como não gravado: se o dono o editar antes
da recuperação, a edição fica como está, mas não entra no conflito. E o conflito apaga o diário com
a cópia exata de antes de cada arquivo, então o texto anterior à aplicação de uma nota em conflito
volta pelo Git do vault, não pelo motor.

Confirmar de novo um Rascunho `applied` não aplica nada e devolve o recibo existente
(`status: already-applied`), seja qual for o digest. Rascunho `discarded` nunca aplica. Descartar de
novo devolve o mesmo recibo.

O recibo (`review-application-receipt.schema.json`) vive em
`.cerebro/runtime/receipts/review-applications/<draft_id>.json` e é gravado uma vez só. Ele guarda
`outcome` (`applied` ou `discarded`), quem decidiu e quando, o `draft_sha256` do Rascunho no estado
final, a `origin`, o `plan_digest`, as mudanças aceitas e recusadas, as respostas por id de pergunta
(`option_id`, `items` e `text_sha256`, o hash do texto livre, nunca o texto) e, por arquivo, a
operação e o hash antes e depois.

No Console, a vista da sessão traz `application`: `incomplete` (falta resposta), `ready` com o
`plan_digest` e os arquivos, `blocked` com o `reason_code` e a lista `changed` (deriva), `paths` ou
`change_id`, ou `applied` e `discarded` com o recibo. A decisão vai pelo mesmo POST das respostas,
com sessão, CSRF, origem, `confirm` e `expected_sha256`: `{ type: 'apply', approved_by, plan_digest }`
ou `{ type: 'discard', approved_by }`. Com deriva, o Console oferece preparar de novo pela execução
manual da Rotina.

A aplicação não faz commit no Git do vault. O dono revisa o diff no Git dele e faz o commit quando
quiser, como faz com qualquer edição manual. O recibo e o hash final de cada arquivo bastam para
ligar o commit à decisão.

| `reason_code` | Quando |
|---|---|
| `review-application-not-in-review`, `-expired`, `-discarded`, `-already-applied` | estado do Rascunho não permite o plano |
| `review-application-answers-pending` | falta resposta; `questions` lista as perguntas |
| `review-application-base-changed` | nota da `base` mudou; `changed` lista os caminhos e o Console oferece preparar de novo |
| `review-application-target-not-allowed` | alvo ou destino aceito não é nota Markdown comum do dono; `paths` lista os caminhos |
| `review-application-target-outside-grant` | alvo aceito fora do workspace da Rotina; `paths` lista os caminhos |
| `review-application-grant-denied`, `-routine-changed` | Rotina não aprovada, sem escrita, com executor divergente ou em outra versão |
| `review-application-edit-mismatch`, `-mark-mismatch`, `-mark-unsupported` | o texto atual não comporta a mudança; `change_id` diz qual |
| `review-application-content-private`, `-content-secret`, `-file-too-large` | conteúdo antes ou depois não pode ser gravado |
| `review-application-preview-stale` | o digest não corresponde mais ao Rascunho e ao vault |
| `review-application-persistence-failed` | a escrita falhou e tudo foi restaurado |
| `review-application-recovery-conflict` | a recuperação desfez o que pôde e manteve notas que o dono editou depois da gravação; `paths` lista quais, até o Rascunho ser descartado ou substituído |
| `review-application-recovery-required` | o diário não pôde ser desfeito nem concluído por erro de disco; a próxima chamada tenta de novo |
| `review-application-busy` | outra aplicação do mesmo Rascunho está em andamento |
| `review-application-draft-missing`, `-draft-invalid`, `-draft-changed`, `-key-invalid`, `-actor-invalid` | entrada ou Rascunho inválido |

## Níveis de garantia

- `runtime-enforced`: o runtime possui custódia exclusiva da credencial/ação e pode negar ou
  revogar acesso futuro.
- `receipt-audited`: o agente consegue acessar diretamente; o contrato limita e o Run registra,
  mas não existe ACL preventiva.
- `exported`: uma cópia saiu da custódia. O contrato declara que ela é irreversível e não promete
  revogação retroativa.

Fonte local nunca pode declarar `runtime-enforced`. Segredo, token, transcrição, corpo ou conteúdo
bruto em qualquer contrato/snapshot reprova no validador; use somente `credential_ref`,
`selected_refs`, `detail_ref` e recibos locais.

## CLI opcional

O protocolo continua funcionando somente por arquivos. Quando Node estiver disponível, os helpers
validam os mesmos contratos:

```bash
node scripts/protocol-validate.mjs source protocol/examples/source-contract.v1.json
node scripts/protocol-validate.mjs system protocol/examples/system-contract.v2.json
node scripts/protocol-validate.mjs run protocol/examples/run-record.v2.json
node scripts/protocol-validate.mjs grant protocol/examples/access-grant.v1.json
node scripts/protocol-validate.mjs receipt protocol/examples/access-receipt.v1.json
node scripts/protocol-validate.mjs routine protocol/examples/routine-contract.v1.json
node scripts/protocol-validate.mjs executor protocol/examples/executor-binding.v1.json
node scripts/protocol-validate.mjs collector protocol/examples/collector-binding.v1.json
node scripts/protocol-validate.mjs system-runtime protocol/examples/system-runtime-binding.v1.json
node scripts/protocol-validate.mjs system-source protocol/examples/system-source-binding.v1.json
node scripts/protocol-validate.mjs experience protocol/examples/experience-manifest.v1.json
node scripts/protocol-validate.mjs routine-receipt protocol/examples/routine-run-receipt.v1.json
node scripts/protocol-validate.mjs routine-migration protocol/examples/routine-migration.v1.json
node scripts/protocol-validate.mjs judgment protocol/examples/judgment-receipt.v1.json
node scripts/protocol-validate.mjs correction protocol/examples/correction-run-receipt.v1.json
node scripts/protocol-validate.mjs learning protocol/examples/learning-candidate.v1.json
node scripts/protocol-validate.mjs trace protocol/examples/execution-trace-event.v1.json
node scripts/protocol-validate.mjs retrieval-provider protocol/examples/retrieval-provider-contract.v1.json
node scripts/system-contract.mjs register caminho/contract.json --confirm
```

O comissionamento de Fontes é sempre preview → aprovação → escrita privada:

```bash
node scripts/system-source-binding.mjs plan analisar-funil
node scripts/system-source-binding.mjs bind caminho/binding.json
node scripts/system-source-binding.mjs bind caminho/binding.json --confirm
```

`plan` lê somente metadata contratual e não abre a Fonte nem consulta credencial. `bind` sem
`--confirm` apenas valida e mostra o readback; com confirmação, grava o binding em
`.cerebro/runtime/system-source-bindings/`, já protegido pela fronteira privada do Cérebro.

O registro simples atual migra de forma aditiva. Sem `--confirm`, o comando mostra o contrato
anterior, o posterior, o caminho de saída e a estratégia de rollback; ele não abre a Fonte:

```bash
node scripts/source-contract.mjs migrate-registry
node scripts/source-contract.mjs migrate-registry --confirm
```

A migração cria `.cerebro/contracts/sources/<source-id>.json`, nunca reescreve
`conexoes/configuradas/fontes.json` e bloqueia conflito com contrato já existente.

## Runtime local mínimo

O runtime opcional é um engine local com CLI e biblioteca de conectores confiáveis. Arquivos e
agente continuam funcionando sem ele. Quando o Sistema exige `runtime-enforced`, o engine aplica o
Access Grant antes de entregar a credencial ao conector e deixa um Access Receipt privado em
`.cerebro/runtime/receipts/access/`.

```bash
node scripts/runtime-secret.mjs status
node scripts/runtime-secret.mjs set os-keychain:minha-fonte
node scripts/runtime-secret.mjs has os-keychain:minha-fonte
node scripts/runtime-access.mjs install caminho/access-grant.json --confirm
node scripts/runtime-access.mjs check grant-id --subject=sistema-id --system=sistema-id \
  --source=fonte-id --action=read-data --mode=read
node scripts/runtime-access.mjs revoke grant-id --approved-by=role-owner --confirm
node scripts/runtime-secret.mjs delete os-keychain:minha-fonte --confirm
```

- macOS usa Keychain; Linux usa Secret Service (`secret-tool`); Windows usa DPAPI do usuário;
- o segredo nunca é aceito em argumento de linha de comando e não entra em grant, recibo ou log;
- `credential_ref` de acesso gerenciado precisa ser namespaced, como `os-keychain:fonte`;
- não existe comando genérico de execução: só um conector confiável chama `executeWithGrant`, e
  resultado que tente devolver a própria credencial é bloqueado;
- revogar impede usos futuros daquele grant, mas não apaga uma credencial que outros grants podem
  compartilhar;
- sem provider, `runtime-enforced` é negado; `receipt-audited` e `exported` degradam honestamente
  para file-only, sem prometer ACL ou revogação retroativa.

## Rotinas e assinatura do dono

Rotina não é um segundo Sistema. O Sistema define o resultado; a Rotina define gatilho,
placement, executor, contexto, destino e política operacional. O contrato pode circular sem
conteúdo. Binding, estado, outputs e recibos ficam em `.cerebro/runtime/`, fora do Git.

O worker V1 chama somente os clientes oficiais `codex exec` e `claude -p`. Ele usa a sessão que o
dono já autenticou no próprio cliente: não copia OAuth, não transforma assinatura em API key e não
promete modelo fora do plano. O prompt entra por `stdin`, nunca em `argv`; `cwd`, permissão e
timeout vêm do contrato. O conteúdo necessário atravessa o provider escolhido, mas nunca a
comunidade.

Quando a Rotina declara `extensions.preparation`, o runtime primeiro executa um Collector Binding
local confiável, sem shell e sem guardar stdout. O coletor determinístico acessa as Fontes já
concedidas e grava um snapshot por referência; só então o modelo recebe a instrução para interpretar
esse snapshot. Falha, timeout ou output ausente impedem a chamada ao modelo.

Para um System Contract V2, `extensions.preparation.source_selections` liga cada `source_ref` aos
JSON Pointers do artefato agregado que pertencem àquele papel e, opcionalmente, ao ponteiro de
frescor. O runtime valida todos os recortes obrigatórios antes do provider, guarda uma cópia privada
content-addressed em `.cerebro/runtime/context-artifacts/` e conclui com Run Record V2. O ledger
recebe somente hash/referência, ponteiros, filtros, janela, frescor, lacunas e garantia — nunca os
valores recuperados. Uma seleção `receipt-audited` prova o rastro do contrato, não uma ACL que o
agente local não possui.

```bash
node scripts/routine-runtime.mjs install caminho/routine-contract.json --confirm
node scripts/routine-runtime.mjs binding executor-codex-local --adapter=codex-cli \
  --host=host-owner-local --workspace-ref=company-brain-local --workspace=. \
  --model=gpt-5.6-sol --permission=read-only --confirm
node scripts/routine-runtime.mjs run funil-diario-cerebro --confirm
node scripts/routine-runtime.mjs collector-install caminho/collector-binding.json --confirm
node scripts/routine-runtime.mjs migration-install caminho/routine-migration.json --confirm
node scripts/routine-runtime.mjs migration-pause-confirm funil-diario-cerebro \
  --evidence=readback:agenda-antiga-pausada --approved-by=role-owner --confirm
node scripts/routine-runtime.mjs activate funil-diario-cerebro \
  --evidence=routine-receipt:RECIBO --approved-by=role-owner --confirm
node scripts/routine-runtime.mjs due
node scripts/routine-runtime.mjs tick
node scripts/routine-runtime.mjs pause funil-diario-cerebro --approved-by=role-owner --confirm
```

Ativar exige um run manual concluído da mesma versão. Pausa impede ocorrências futuras; não desfaz
uma execução consumada. O slot agendado é idempotente e a concorrência é `forbid`. Nesta versão,
um Access Grant `runtime-enforced` sem conector dedicado continua negado; a sessão do modelo não
recebe a credencial.

Rotina importada de Claude, Codex, launchd, cron ou GitHub Actions nasce desativada. Quando existe
risco de relógio duplo, ativar ou retomar falha com `legacy-schedule-not-paused` até o dono registrar
um readback reference-only da pausa legada. O runtime não declara que pausou uma agenda que não
controla.

## Console local de Rotinas

O Console V0 é uma vista derivada dos mesmos arquivos. Vincula somente em `127.0.0.1`, cria uma
sessão efêmera HttpOnly e exige CSRF em toda mutação. `/api/console` continua reference-only; o
output privado só é servido por rota autenticada quando o dono abre explicitamente um run. Abrir,
navegar e atualizar recompila o estado sem chamar modelo. Não há telemetria de conteúdo nem banco
concorrente.

O Canvas Operacional usa três escalas sobre a mesma gramática: `/api/graphs/brain` compila Áreas,
Sistemas, Fontes e Rotinas; `/api/graphs/systems/:system-id` mostra o contrato operacional;
`/api/graphs/runs/:receipt-id` sobrepõe o Execution Trace. Cada resposta contém `nodes`, `edges` e
`states` sem abrir conteúdo privado. Runs anteriores ao protocolo aparecem como `reconstructed`;
Runs instrumentados aparecem como `recorded`. `PUT /api/graphs/layouts/:layout-key` persiste apenas
coordenadas locais com sessão, CSRF e confirmação; não altera topologia.

O runtime registra acesso, coleta, recuperação, capability, output, eval e julgamento. Uma skill
declarada no Routine Contract só ganha evento `skill/completed` quando o cliente oficial reporta
uma leitura local bem-sucedida daquele caminho. Gates registrados executam antes do Run Record
final e guardam somente IDs, booleanos, contagem de problemas e hash de evidência.

A tela de Execuções abre o Context Snapshot reference-only sem abrir o artefato privado nem chamar
modelo. A tela de Governança revoga Access Grants com confirmação explícita e CSRF; o efeito é
somente futuro, preserva o rastro passado e bloqueia o provider antes do próximo Run.

### Decision Case — o martelo humano na fonte canônica

O Console nunca decide sozinho: ele **prepara o caso**. `GET /api/decision-cases` lista os itens
que esperam julgamento e o estado de cada caso; `GET /api/decision-cases/:case-id` reúne o item,
os candidatos a evidência com proveniência carimbada e a casa canônica onde a decisão moraria. O
rascunho que o Console entrega é estrutura, nunca prosa — o veredito é texto humano, verbatim.

O caminho de escrita é `preview → diff → confirmação → recibo`, o mesmo da migração:

1. `POST /api/decision-cases/:case-id/preview` resolve a evidência (referência que não abre
   derruba o caso), monta a nota inteira e devolve o diff unificado e o `plan_digest`. Nada é
   escrito.
2. `POST /api/decision-cases/:case-id/apply` exige sessão, CSRF, confirmação, autoria humana e o
   mesmo `plan_digest` — o que se escreve é byte a byte o diff que a pessoa leu. Preview de outra
   janela responde `preview-stale`; preview velho responde `preview-expired`.
3. Aplicar duas vezes é idempotente: o segundo pedido devolve `already-applied` e o recibo
   existente, sem tocar em disco.
4. `POST /api/decision-cases/:case-id/rollback` reverte o registro, guarda uma cópia privada da
   nota e deixa recibo. Se o arquivo mudou depois do martelo, a reversão para em
   `rollback-conflict` — reverter nunca destrói edição humana posterior.

A ordem dos eventos de um caso é a `sequence` declarada no recibo (1, 2, 3…) — nunca o
timestamp, que empata com relógio congelado, nem o UUID, que não ordena nada. O nome do arquivo do
recibo é a própria sequência e a gravação usa `link(2)` exclusivo: dois processos em corrida nunca
conseguem dois recibos com a mesma sequência — o perdedor recebe `sequence-conflict` e compensa.
A reversão é **compensada, não atômica**: o recibo é validado antes da remoção e, se a gravação
falhar depois, a nota volta dos bytes em memória. Queda do processo entre a remoção e o recibo não
é coberta pela compensação — para esse caso, o snapshot gravado ANTES da remoção é a recuperação:
os bytes da nota nunca se perdem, e o estado do caso permanece `applied` até um rollback completo.

Sobre autoria: o Console local roda numa sessão de máquina única, sem sistema de identidade — ele
**não consegue provar** que um humano específico digitou o texto. O que o protocolo garante é o
gesto: a declaração de autoria é um checkbox explícito que a pessoa marca (nunca pré-marcado, nunca
enviado automaticamente), a referência de quem aprova entra no mesmo dialog de confirmação, e refs
com cara de máquina (`agent-`, `bot-`, `console-`, `model-`…) são recusadas. É a mesma garantia
dos Judgment Receipts: asserção humana auditável, não autenticação.

O caso escreve exatamente um arquivo, sempre na casa canônica das decisões, criado com abertura
exclusiva. O recibo guarda referência, proveniência e impressão; o texto da decisão existe só na
nota. Reverter o registro não desfaz o que a decisão causou fora do cérebro — o recibo diz isso
com todas as letras.

### Experimentos como objeto transversal

Experimento não é uma Fonte nem um Run. O contrato define a pergunta e a régua antes do dado; o
estado operacional registra o que aconteceu depois. Um Experimento pode atravessar vários Sistemas
e ligar vários Runs por `entity_refs[{ "role": "experiment", "id": "EXP-..." }]`.

O Console mantém hipótese, mudança, regra e veredito fora do read model resumido. A lista recebe
somente referências, contagens e estados; `/api/experiments/:id` faz a leitura privada explícita.
Se o martelo existe mas nenhuma `learning.ref` aponta para uma mudança versionada, a última etapa
permanece como lacuna. O painel não transforma uma frase de veredito em configuração por inferência.

Ledgers legados podem ganhar projeção privada sem trocar de casa da verdade:

```bash
node scripts/import-legacy-experiments.mjs \
  --root=/caminho/do/cerebro \
  --registry=.automacao/experimentos_funil.json

# depois do readback do preview
node scripts/import-legacy-experiments.mjs \
  --root=/caminho/do/cerebro \
  --registry=.automacao/experimentos_funil.json \
  --confirm
```

O importador não edita nem remove o ledger humano e marca congelamentos antigos como
`legacy-attested`; somente um freeze novo pode afirmar hash temporal verificável.

A Caixa de Julgamento grava eventos imutáveis em `.cerebro/runtime/judgments/`. Aprovar, pedir
ajuste ou rejeitar não altera a Fonte nem o output. `propose-action` registra apenas intenção local:
criar task, publicar, enviar mensagem ou reexecutar continua exigindo outro contrato e outro gesto.

Quando o julgamento atual pede ajuste, o dono pode autorizar um único rerun para aquele Judgment
Receipt. A nota privada é anexada ao prompt apenas em memória e enviada por `stdin` ao mesmo
provider; o novo Routine Run Receipt registra somente a referência do julgamento. Um Correction
Run Receipt liga baseline e resultado e libera a comparação local explícita. Se o novo output for
aprovado, outro gesto pode criar um Learning Candidate `1/3`. Isso ainda não muda o Sistema: três
casos comparáveis, replay e novo martelo continuam obrigatórios.

```bash
node scripts/console-server.mjs
# em um cofre legado, primeiro veja o preview e confirme a compatibilidade local:
node scripts/console-bootstrap.mjs --root=/caminho/do/cofre
node scripts/console-bootstrap.mjs --root=/caminho/do/cofre --confirm
node scripts/console-server.mjs --root=/caminho/do/cofre
```

O bootstrap legado não cria outro Cérebro: instala marcador/layout no próprio cofre e exclui
`.cerebro/contracts/` e `.cerebro/runtime/` apenas no clone local (`.git/info/exclude`). Conflito
com configuração existente interrompe o processo; nada é sobrescrito silenciosamente.

## Harness

`node scripts/test-company-brain-protocol-v2.mjs`, `node scripts/test-access-runtime.mjs` e
`node scripts/test-routine-runtime.mjs` provam os dois sentidos:

- exemplos bons dos quatro deltas passam;
- System Contract e Run Record V1 continuam válidos e não ganham contexto inventado;
- campo desconhecido, bruto, segredo, grant sem aprovador, garantia sem custódia, retrieval sem
  fallback/parada e snapshot sem proveniência reprovam;
- preview não escreve; confirmação cria uma vez; repetição não duplica; arquivo da Fonte e registro
  legado permanecem byte a byte intactos.
- grant válido executa uma vez; escopo negado e revogação nunca chamam o conector; falha e tentativa
  de exfiltração deixam recibo sanitizado; nenhum segredo persiste no sandbox.
- o E2E de Rotinas usa processos fake injetados: prova `run now → complete → activate → due →
  pause`, retry, slot idempotente, timeout, cliente ausente, autenticação requerida e os dois
  adapters sem consumir nenhuma assinatura real.
- o E2E do Console prova três papéis de Fonte, Context Snapshot sem bruto, correção com segundo Run
  e revogação futura bloqueando o modelo; o teste dedicado rejeita ponteiro obrigatório ausente,
  Fonte não declarada e diretório de artefatos redirecionado por symlink.
- os testes de trace, evaluator e graph read model provam ordem append-only, ausência de payload,
  skill observada versus apenas declarada, quatro gates de Calls e distinção entre caminho
  `recorded` e `reconstructed`.
