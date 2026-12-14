# ADR 0001: Rotina com gate humano roda em duas fases

- Status: proposta
- Data: 2026-11-22
- Área: runtime de rotinas, Console

## Contexto

Alguns Sistemas declaram decisões que só o dono toma. O contrato registra isso em
`gate_humano` e `perguntas_humanas` (por exemplo: um projeto parado continua ativo, pausa ou
termina?). Quando a rotina desse Sistema roda sozinha, o agente escreve a entrega inteira e as
perguntas viram texto solto dentro da nota. O dono só descobre o que precisava decidir depois
que a nota já foi gravada, e decide fora do produto.

O motor já tem as peças de um caminho com aprovação:

- destino `runtime-output`: a execução gera um rascunho privado, separado das notas do vault;
- julgamento revisável: a decisão fica presa ao hash da versão que o dono leu;
- grant `write-with-approval`: a escrita no vault exige aprovação explícita.

Falta ligar essas peças num fluxo em que o dono responde às perguntas e só então a entrega é
aplicada.

## Decisão

Uma rotina cujo Sistema declara `gate_humano` ou `perguntas_humanas` roda em duas fases.

1. **Preparar.** A execução (agendada ou manual) lê as fontes e produz um Rascunho de revisão
   com destino `runtime-output`. Ela não escreve em nota do vault. O Rascunho carrega a entrega
   proposta, as mudanças propostas com motivo e evidência, e as perguntas humanas com opções
   (formato no ADR 0003).
2. **Sessão de revisão.** O Console abre o Rascunho como um passo a passo. O dono responde a cada
   pergunta, aceita ou recusa cada mudança e vê o diff final. Só o botão de confirmar aplica no
   vault, e a aplicação gera recibo.

Rotina sem gate humano continua com uma fase só.

## Consequências

- A entrega deixa de ser gravada com decisões em aberto. O que vai para o vault já carrega a
  resposta do dono, e o recibo diz quem aprovou o quê.
- Se o dono não abrir a sessão, nada é aplicado. O Rascunho envelhece e o Console avisa. Esse é
  o custo de não decidir no lugar do dono.
- O Rascunho guarda o hash das notas que leu. Se o vault mudar antes da confirmação, a sessão
  pede para preparar de novo em vez de aplicar sobre uma base diferente.
- O agendamento passa a disparar só a fase de preparar, que é somente leitura no vault. Isso
  reduz o risco de rodar sem ninguém olhando.

## Alternativas consideradas

- **Manter a escrita direta e listar as perguntas na nota.** É o comportamento atual. Descartada
  porque a decisão humana fica fora do produto e não deixa recibo.
- **Conversa livre com o agente no lugar do passo a passo.** Flexível, mas não garante que todas
  as perguntas do contrato sejam respondidas nem gera um diff revisável. A conversa entra como
  complemento dentro de um passo, não como o fluxo inteiro.
