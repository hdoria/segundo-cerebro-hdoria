# ADR 0003: Rascunho de revisão como formato único de proposta

- Status: proposta
- Data: 2026-11-22
- Área: protocolo, Console

## Contexto

Duas frentes precisam do mesmo objeto: a proposta semanal do `/reindex` (cada mudança com motivo,
evidência e aceitar ou desfazer por item) e a sessão de revisão de rotinas com gate humano
(ADR 0001). Se cada uma inventar seu formato, o Console ganha duas telas de aprovação e duas
regras de aplicação.

O `DESIGN.md` também proíbe uma segunda casa da verdade: o que o Console mostra é derivado do
vault, de contratos e de recibos.

## Decisão

Existe um formato só, o **Rascunho de revisão**, versionado no protocolo com schema e exemplo.
Ele é um arquivo privado de runtime, nunca uma nota do vault, e contém (nomes finais das chaves,
detalhados em `protocol/README.md`):

- `origin` (origem): rotina, execução, Sistema, versões, janela, preparo e vencimento;
- `base`: lista de notas lidas com o `sha256` de cada uma (`null` quando o arquivo não existia);
- `summary`: números e destaques do passo de resumo, cada um com evidência;
- `delivery` (entrega): o `change_id` da mudança que grava a nota entregue, para haver um caminho
  só de aplicação;
- `changes` (mudanças): lista de itens com `kind` (`create`, `edit`, `move`, `mark`), `target`,
  `before` e `after` quando houver, `reason` e `evidence` citáveis;
- `questions` (perguntas): lista com `id`, `text`, `kind` (`choice`, `items`, `text`), `options`
  (cada uma com rótulo e `effect` nas mudanças), `allow_free_text` e `source` (`contract` ou
  `agent`);
- `answers` (respostas) e `rejected_changes`: o que o dono respondeu e o que recusou na revisão
  final;
- `state` (estado): `prepared`, `in_review`, `applied`, `discarded` ou `expired`.

Pergunta do agente só aceita ou recusa mudanças já propostas, nunca cria mudança nova.

A aplicação lê o Rascunho, confere cada hash da `base`, aplica só os itens aceitos com as
respostas dadas e grava um recibo. Rascunho aplicado ou descartado não reaplica.

## Consequências

- O `/reindex` e qualquer rotina com gate humano usam a mesma tela e a mesma regra de aplicação.
- O Rascunho é derivado e descartável: apagar um Rascunho não perde dado do dono, só a proposta.
- Hash divergente na `base` bloqueia a aplicação. O dono prepara de novo em vez de aplicar sobre
  uma base que mudou.
- O formato entra no protocolo, então mudanças nele seguem a mesma revisão de versão dos outros
  envelopes.

## Alternativas consideradas

- **Patch de texto (diff unificado) como proposta.** Simples de aplicar, mas não carrega motivo,
  evidência nem pergunta, e o dono não consegue aceitar por item com segurança.
- **Proposta só no chat do agente.** É o estado atual do `/reindex`. Não deixa recibo e não é
  revisável fora da conversa.
