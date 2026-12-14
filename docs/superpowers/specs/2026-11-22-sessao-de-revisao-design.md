# Sessão de revisão: design

Data: 2026-11-22. Decisões de base: [ADR 0001](../../adr/0001-rotina-com-gate-humano-em-duas-fases.md),
[ADR 0002](../../adr/0002-agenda-local-do-motor-para-rotinas-do-vault.md) e
[ADR 0003](../../adr/0003-rascunho-de-revisao-formato-unico.md).

## Problema

Uma revisão periódica (semanal, por exemplo) precisa de decisões que só o dono toma. Hoje a
rotina roda sozinha, escreve a nota inteira e deixa as perguntas dentro dela. O dono não tem
onde responder dentro do produto, e o que foi decidido não deixa recibo.

## Resultado esperado

O dono abre o Console no horário da revisão e encontra um Rascunho pronto. Em alguns minutos ele
passa por um passo a passo, responde às perguntas, aceita ou recusa cada mudança, vê o diff final
e confirma. A nota da revisão e as mudanças aceitas vão para o vault com recibo. Nada é gravado
antes da confirmação.

## Fluxo

```mermaid
flowchart LR
  A[Agenda local ou Rodar agora] --> B[Preparar: lê fontes]
  B --> C[Rascunho de revisão em runtime]
  C --> D[Aviso na tela Hoje]
  D --> E[Sessão: passo a passo]
  E --> F{Confirmar?}
  F -->|sim| G[Confere hashes e aplica]
  G --> H[Recibo]
  F -->|não| I[Rascunho fica em revisão]
```

## Passos da sessão

A ordem vem do Rascunho, não de código fixo por rotina. O Console renderiza estes tipos de passo:

1. **Resumo.** Números e destaques que o Rascunho declara, com a evidência de cada um. Só leitura.
2. **Pergunta com opções.** Uma pergunta por tela, com opções clicáveis, campo "outra coisa" e
   ditado de voz quando o navegador oferecer. As perguntas do contrato (`perguntas_humanas`) vêm
   primeiro. As perguntas que o agente gerou vêm depois e mostram a evidência que as motivou.
3. **Lista de itens.** Para perguntas repetidas sobre vários alvos (cada projeto parado, cada nota
   desatualizada), uma linha por alvo com as opções inline.
4. **Texto do dono.** Campo livre para o que o Rascunho pede ao dono escrever, como prioridades ou
   restrições da próxima semana. Pode trazer o rascunho do agente já preenchido para editar.
5. **Revisão final.** O diff de cada arquivo que será criado ou editado, com motivo por mudança e
   a opção de recusar item a item. O botão diz o que vai acontecer: "Gravar 3 alterações no vault".

Progresso no topo, voltar sem perder resposta, sair e retomar depois. As respostas ficam no
próprio Rascunho até a confirmação.

## Regras

- O Console nunca escreve em nota antes da confirmação.
- Hash divergente em qualquer nota da `base` bloqueia a aplicação, com o motivo e o botão de
  preparar de novo.
- Rascunho vencido (a janela da rotina passou) continua legível, mas pede preparação nova.
- Um Rascunho por rotina e janela. Preparar de novo substitui o anterior ainda não aplicado.
- O agente não decide o que o contrato reserva ao dono. Ele propõe e a sessão registra a decisão.
- Pergunta fechada por padrão: lista para um conjunto de notas, escolha com opções concretas para
  decisão, texto só com o rascunho do agente já preenchido. Se o preparo deixar caixa vazia ou vier
  inválido, o motor pede ao modelo uma única revisão e fica com a melhor das duas respostas.
- As escolhas do dono, com o texto livre de cada uma, fecham a nota entregue na seção "Respostas do
  dono". Não ficam só no recibo.
- O preparo recebe a agenda do dono (janela revisada e período seguinte, com horários livres) só
  quando a rotina tem leitura concedida da fonte `google-calendar`. Agenda indisponível não impede
  o preparo.
- Texto da interface em português, sem travessão, conforme `DESIGN.md`.

## Fora de escopo

- Escrever na agenda (blocos de tempo). A sessão só lê a agenda para dar contexto às perguntas.
- Chat livre como fluxo principal. Uma conversa pode existir dentro do passo de texto do dono.
- Migrar automaticamente rotinas de agenda externa. A troca segue a Routine Migration (ADR 0002).

## Verificação

- Fixture sintética de Sistema com `perguntas_humanas`, cobrindo preparo, sessão, recusa de item,
  hash divergente, retomada e confirmação.
- Teste de idempotência: confirmar duas vezes aplica uma vez.
- Verificação no navegador com print de cada tipo de passo nos temas claro e escuro.
- `npm test`, `npm run check:sensitive-data` e a bateria `scripts/test-*.mjs` passando.
