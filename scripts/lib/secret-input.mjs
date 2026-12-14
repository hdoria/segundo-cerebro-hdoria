// Lê um segredo do terminal sem ecoar. Segredo nunca entra por argumento.
import { SecretProviderError } from './secret-provider.mjs';

export async function readSecretHidden(prompt = 'Segredo (não será exibido): ') {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    throw new SecretProviderError('interactive-terminal-required', 'set exige terminal interativo; segredo nunca entra por argumento');
  }
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  let value = '';
  try {
    for await (const chunk of process.stdin) {
      for (const char of chunk) {
        if (char === '\u0003') throw new SecretProviderError('cancelled', 'operação cancelada');
        if (char === '\r' || char === '\n') {
          process.stdout.write('\n');
          return value;
        }
        if (char === '\u007f') value = value.slice(0, -1);
        else value += char;
      }
    }
  } finally {
    process.stdin.setRawMode(false);
    process.stdin.pause();
  }
  return value;
}
