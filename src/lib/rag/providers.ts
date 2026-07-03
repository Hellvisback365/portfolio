import { createGroq } from '@ai-sdk/groq';
import type { LanguageModel } from 'ai';

/**
 * Astrazione per l'utilizzo di LLM.
 * Configurato in modo esclusivo per utilizzare Groq (LPU) per massimizzare la
 * velocità e rispettare i requisiti di deployment in EU.
 *
 * Modelli (luglio 2026): gli storici llama-3.3-70b / llama-3.1-8b sono stati
 * deprecati da Groq il 2026-06-17 (shutdown 2026-08-16). I sostituti gpt-oss
 * supportano gli structured outputs nativi (json_schema strict, constrained
 * decoding) → planner e suggestions usano `generateObject`.
 */

export interface Providers {
  /** Modello principale per la generazione delle risposte. */
  chat: LanguageModel;
  /** Modello piccolo e velocissimo per il routing/rewrite. */
  router: LanguageModel;
  name: 'groq';
}

export function getProviders(): Providers | null {
  const groqKey = process.env.GROQ_API_KEY;
  if (!groqKey) {
    return null;
  }

  const groq = createGroq({ apiKey: groqKey });
  return {
    chat: groq(process.env.RAG_CHAT_MODEL ?? 'openai/gpt-oss-120b'),
    router: groq(process.env.RAG_ROUTER_MODEL ?? 'openai/gpt-oss-20b'),
    name: 'groq',
  };
}
