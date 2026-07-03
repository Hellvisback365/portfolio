import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';

// Utilizza un mock fittizio se le chiavi Redis non sono configurate (es. in locale/sviluppo)
const redis =
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
    ? new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL.replace(/^['"]|['"]$/g, ''),
        token: process.env.UPSTASH_REDIS_REST_TOKEN.replace(/^['"]|['"]$/g, ''),
      })
    : null;

// Riferimento condiviso del rate limiter: 5 richieste ogni 10 secondi per gli endpoint principali
export const globalRatelimit = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(5, '10 s'),
      analytics: true,
      prefix: '@upstash/ratelimit/portfolio',
    })
  : {
      limit: async () => ({ success: true, limit: 10, remaining: 9, reset: 0 }),
    };

// Rate limiter più permissivo per feedback / piccoli endpoint non LLM
export const feedbackRatelimit = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(10, '60 s'),
      analytics: false,
      prefix: '@upstash/ratelimit/feedback',
    })
  : {
      limit: async () => ({ success: true, limit: 10, remaining: 9, reset: 0 }),
    };

// Limiter per il server MCP pubblico (/api/mcp): tool read-only senza costi
// LLM, ma un agente in loop può martellarlo — finestra generosa ma chiusa.
export const mcpRatelimit = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(30, '60 s'),
      analytics: false,
      prefix: '@upstash/ratelimit/mcp',
    })
  : {
      limit: async () => ({ success: true, limit: 30, remaining: 29, reset: 0 }),
    };

// Limiter dedicato per /api/suggestions: chiama un LLM ad ogni GET, quindi va
// protetto dal denial-of-wallet anche se è meno "caldo" della chat.
export const suggestionsRatelimit = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(8, '60 s'),
      analytics: false,
      prefix: '@upstash/ratelimit/suggestions',
    })
  : {
      limit: async () => ({ success: true, limit: 10, remaining: 9, reset: 0 }),
    };
