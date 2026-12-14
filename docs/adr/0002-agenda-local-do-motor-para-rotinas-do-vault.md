# ADR 0002: Agenda local do motor para rotinas que tocam o vault

- Status: proposta
- Data: 2026-11-22
- Área: runtime de rotinas, agendamento

## Contexto

Uma rotina pode ser disparada por agenda externa (uma rotina na nuvem do provedor do agente,
cron, launchd escrito à mão) ou pela agenda local do motor. A agenda externa aparece no Console
como `external_schedule`, e por regra o Console não oferece rodar, verificar nem ativar essa
rotina, para não duplicar execução.

Na prática, a rotina externa:

- clona o vault num ambiente remoto, escreve e faz push sem passar pelo motor;
- não gera Routine Run Receipt nem Execution Trace locais;
- não pode parar para perguntar nada ao dono (ADR 0001).

O motor já tem o caminho local completo: `routine-runtime` com executores `claude-code` e
`codex-cli`, o tick agendado (`scheduler-install` cria launchd, Agendador de Tarefas, systemd ou
crontab) e a Routine Migration, que só ativa a agenda local depois de confirmar que a externa
foi pausada.

## Decisão

Rotina que lê ou escreve no vault usa a agenda local do motor como padrão. A agenda externa fica
para o que precisa rodar com a máquina desligada e não depende de decisão do dono.

A troca de uma rotina existente segue a Routine Migration: execução manual nativa concluída,
pausa da agenda externa confirmada com leitura de volta, e só então ativação local.

## Consequências

- Cada execução passa a ter recibo, trace e preflight locais, e a rotina aparece no Console com
  "Rodar agora", "Verificar" e "Ativar agenda".
- A rotina depende da máquina do dono ligada. Execução perdida segue `missed_run_policy`
  (`run-on-wake` roda ao acordar).
- O executor local usa o login do agente na máquina do dono. O preflight já verifica esse login
  antes de rodar.
- Rotinas externas atuais continuam válidas até o dono migrar. Nada é desligado sozinho.

## Alternativas consideradas

- **Manter a agenda na nuvem e só puxar o resultado.** Mantém a rotina rodando com a máquina
  desligada, mas continua sem recibo local e sem como parar para perguntar.
- **Disparar a rotina da nuvem a partir do Console.** Resolve o "rodar agora", mas não resolve o
  gate humano nem o recibo, e acopla o Console a uma API de terceiro.
