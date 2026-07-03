import { initBotId } from 'botid/client/core';

// Biglietto da visita per chi apre i DevTools (il posto giusto per un easter
// egg su un sito da AI engineer). `console.info` sopravvive a removeConsole.
console.info(
  '%c◉ Vito Piccolini %c— AI Engineer\n' +
    '%cCurioso del codice? → https://github.com/Hellvisback365\n' +
    'Suggerimento: premi ⌘K e digita "sudo hire-me".',
  'color:#64a8ff;font-size:14px;font-weight:600',
  'color:#f2f6ff;font-size:14px',
  'color:#8aa3cc;font-size:11px;font-family:monospace',
);

/**
 * Vercel BotID (Basic, gratuito): challenge invisibile lato client sulle
 * route che consumano quota LLM. Il client attacca gli header di
 * classificazione solo alle richieste verso i path elencati qui; il server
 * li verifica con `checkBotId()`. Chiude il buco che il rate limiting
 * per-IP non copre (botnet su residential proxy → ogni richiesta ha un IP
 * nuovo e il bucket non scatta mai).
 */
initBotId({
  protect: [
    { path: '/api/chat', method: 'POST' },
    { path: '/api/chat/feedback', method: 'POST' },
    { path: '/api/suggestions', method: 'GET' },
  ],
});
