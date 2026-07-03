import { NextRequest, NextResponse } from 'next/server';
import { generateObject } from 'ai';
import { z } from 'zod';
import { getProviders } from '@/lib/rag/providers';
import { suggestionsRatelimit } from '@/lib/ratelimit';
import { getClientIp } from '@/lib/client-ip';
import { checkBotId } from 'botid/server';
import ragIndex from '@/data/rag-index.json';

export const maxDuration = 30;

// Schema per gli structured outputs Groq (json_schema strict): niente vincoli
// min/max non supportati dal constrained decoding — si normalizza a valle.
const suggestionsObjectSchema = z.object({
  questions: z.array(z.string()),
});

// Cache in-memory per lingua: l'output è generico, quindi non serve chiamare
// Groq a OGNI apertura del copilot. Riduce drasticamente costo e superficie di
// abuso (denial-of-wallet). TTL per-istanza serverless.
const CACHE_TTL_MS = 30 * 60 * 1000;
const cache = new Map<'it' | 'en', { at: number; questions: string[] }>();

const FALLBACK: Record<'it' | 'en', string[]> = {
  en: [
    "What are Vito's most recent projects?",
    'What technologies does Vito mainly use?',
    'Tell me about Vito\'s experience in Zenith.',
    'What is his thesis about?',
  ],
  it: [
    'Quali sono i progetti più recenti di Vito?',
    'Che tecnologie usa principalmente Vito?',
    'Parlami dell\'esperienza di Vito in Zenith.',
    'Di cosa parla la sua tesi di laurea?',
  ],
};

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const lang: 'it' | 'en' = searchParams.get('lang') === 'en' ? 'en' : 'it';
  const isEn = lang === 'en';

  // Cache hit → nessuna chiamata LLM.
  const cached = cache.get(lang);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return NextResponse.json({ questions: cached.questions });
  }

  // BotID: i bot non verificati non innescano chiamate Groq — ricevono il
  // fallback statico (nessun 403 che romperebbe la UI se la classificazione
  // sbagliasse: qui il downgrade è gratuito e innocuo).
  const verification = await checkBotId();
  if (verification.isBot && !verification.isVerifiedBot) {
    return NextResponse.json({ questions: FALLBACK[lang] });
  }

  // Rate limit: l'endpoint chiama un LLM ad ogni miss → va protetto.
  // Sotto pressione si serve il fallback statico (niente 429 che rompe la UI).
  const { success } = await suggestionsRatelimit.limit(getClientIp(req));
  if (!success) {
    return NextResponse.json({ questions: FALLBACK[lang] });
  }

  try {
    const providers = getProviders();
    if (!providers) {
      return NextResponse.json({ questions: FALLBACK[lang] });
    }

    // Estrai 3 chunk casuali dal RAG index per dare varietà al contesto.
    const chunks = ragIndex.chunks;
    const sampleSize = Math.min(3, chunks.length);
    const shuffled = [...chunks].sort(() => 0.5 - Math.random());
    const randomChunks = shuffled.slice(0, sampleSize).map((c) => c.text).join('\n\n');

    // Structured outputs nativi (json_schema strict su gpt-oss): l'oggetto è
    // garantito valido per costruzione dal constrained decoding.
    const { object } = await generateObject({
      model: providers.router,
      schema: suggestionsObjectSchema,
      temperature: 0.8,
      providerOptions: { groq: { reasoningEffort: 'low' } },
      system: isEn
        ? `You are the virtual assistant of Vito Piccolini's portfolio.
Generate 8 very short, natural, interesting questions a user might ask about Vito's background, skills, or projects, based on the PROVIDED CONTEXT.
The questions MUST be in the THIRD PERSON because the user is talking to you (the assistant) ABOUT Vito (e.g. "What languages does Vito know?", "Tell me about TerraNode"). Never use the second person. Do not exceed 8 words per question. Be varied.`
        : `Sei l'assistente virtuale del portfolio di Vito Piccolini.
Genera 8 domande molto brevi, naturali e interessanti che un utente potrebbe farti sul background, le competenze o i progetti di Vito, basandoti SUL CONTESTO FORNITO.
Le domande devono essere IN TERZA PERSONA perché l'utente parla con te (l'assistente) DI Vito (es. "Che linguaggi sa usare Vito?", "Parlami di TerraNode"). Non usare MAI la seconda persona. Non superare le 8 parole per domanda. Sii vario.`,
      prompt: isEn
        ? `REAL CONTEXT ABOUT VITO:\n${randomChunks}\n\nGenerate 8 questions based on this context.`
        : `CONTESTO REALE DI VITO:\n${randomChunks}\n\nGenera 8 domande basate su questo contesto.`,
    });

    const questions = object.questions.map((q) => q.trim()).filter(Boolean).slice(0, 8);
    if (questions.length === 0) {
      return NextResponse.json({ questions: FALLBACK[lang] });
    }
    cache.set(lang, { at: Date.now(), questions });
    return NextResponse.json({ questions });
  } catch (error) {
    console.error('[Suggestions API Error]', error instanceof Error ? error.message : error);
    // Fallback nativo: mai un 500 che rompe la UI del copilot.
    return NextResponse.json({ questions: FALLBACK[lang] });
  }
}
