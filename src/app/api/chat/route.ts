import { NextResponse } from 'next/server';
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  generateObject,
  streamText,
  type UIMessage,
} from 'ai';
import { z } from 'zod';
import { getRetriever, type RetrievedChunk } from '@/lib/rag/retriever';
import { globalRatelimit } from '@/lib/ratelimit';
import { getProviders } from '@/lib/rag/providers';
import { getClientIp } from '@/lib/client-ip';
import { checkBotId } from 'botid/server';
import { projects } from '@/data/projects';
import type { CopilotUIMessage } from '@/lib/rag/copilot-message';

/**
 * Copilot AGENTICO su Groq (planner a structured outputs nativi).
 *
 * Il planner usa `generateObject` + `json_schema` strict: i modelli gpt-oss
 * (sostituti dei Llama-3.x deprecati da Groq, shutdown 2026-08-16) supportano
 * il constrained decoding a livello di token → il JSON del piano è garantito
 * valido per costruzione, niente parsing euristico.
 *
 *   body { messages, queryVector? }
 *        │
 *        ├─ FASE 1 — Planner (gpt-oss-20b, generateObject, ~timeout 3.5s):
 *        │     decide intent, 1-3 query di ricerca autonome (decomposizione) e
 *        │     l'azione UI. Su errore/timeout → default sicuro.
 *        │
 *        ├─ Esecuzione: per ogni query → data-search (traccia "reasoning") +
 *        │     retrieval IBRIDA (BM25 + cosine + RRF); fonti deduplicate → data-sources.
 *        │     uiAction → data-uiAction (pilota la scena 3D / widget in chat).
 *        │
 *        └─ FASE 2 — Risposta (streamText gpt-oss-120b, NESSUN tool): risposta
 *              in streaming sul contesto raccolto (structured outputs e streaming
 *              sono mutuamente esclusivi su Groq → l'answer resta libera).
 *
 * Le data part emesse sono le stesse di sempre → client e scena 3D invariati.
 */

export const maxDuration = 30;

const HISTORY_WINDOW = 8;
const TOP_K = 10;
const PLANNER_TIMEOUT_MS = 3500;

// ── Validazione del body ──────────────────────────────────────────────
const bodySchema = z.object({
  messages: z.array(z.unknown()).min(1),
  queryVector: z
    .array(z.number().finite())
    .min(8)
    .max(1024)
    .nullish(),
  language: z.enum(['it', 'en']).default('it'),
});

// Schema per gli structured outputs Groq (json_schema strict): tutti i campi
// required, nessun vincolo min/max non supportato dal constrained decoding —
// la normalizzazione (cap a 3 query, trim) avviene a valle, lato codice.
const plannerObjectSchema = z.object({
  intent: z.enum(['smalltalk', 'portfolio']),
  searches: z.array(z.string()),
  uiAction: z.enum(['none', 'navigateToSection', 'showProject', 'showSkillsRadar']),
  uiActionTarget: z.string().nullable(),
});

interface PlannerDecision {
  intent: 'smalltalk' | 'portfolio';
  searches: string[];
  uiAction: 'none' | 'navigateToSection' | 'showProject' | 'showSkillsRadar';
  uiActionTarget?: string;
}

// ── Helpers ───────────────────────────────────────────────────────────
function textOf(message: UIMessage): string {
  return (message.parts ?? [])
    .map((p) => (p.type === 'text' ? p.text : ''))
    .filter(Boolean)
    .join(' ')
    .trim();
}

function lastUserText(messages: UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      const t = textOf(messages[i]);
      if (t) return t;
    }
  }
  return '';
}

function recentDialogue(messages: UIMessage[], n = 6): string {
  return messages
    .slice(-n)
    .map((m) => `${m.role === 'user' ? 'Utente' : 'Copilot'}: ${textOf(m)}`)
    .filter((line) => !line.endsWith(': '))
    .join('\n');
}

function buildPlannerPrompt(history: UIMessage[]): string {
  return `Sei il PIANIFICATORE del Copilot del portfolio di Vito Piccolini.
Compila la decisione di piano (intent, searches, uiAction, uiActionTarget).

REGOLE intent:
- "smalltalk": saluti, convenevoli, chiacchiere → "searches": [], "uiAction": "none".
- "portfolio": qualsiasi domanda su Vito, competenze, progetti, percorso, contatti.

REGOLE searches (decomposizione agentica):
- Genera da 1 a 3 query di ricerca AUTONOME (risolvi i riferimenti al contesto della conversazione).
- Se la domanda ha più parti distinte (es. "parlami della tesi E mostrami TerraNode"), genera una query per ciascuna parte.
- Query brevi e specifiche, in italiano.

REGOLE uiAction (pilota SEMPRE la scena, tranne smalltalk):
- "showSkillsRadar": competenze, stack, linguaggi, tecnologie.
- "showProject": un progetto specifico → "uiActionTarget" = nome del progetto (es. TerraNode, Zenith, EnLexi, The Pulse).
- "navigateToSection": altrimenti → "uiActionTarget" tra "hero" (chi è, info generali), "about" (percorso, formazione, esperienze), "projects" (lista progetti), "contact" (contatti).
- "none": solo se intent = smalltalk → "uiActionTarget" = null.

CONVERSAZIONE:
${recentDialogue(history)}`;
}

/**
 * Follow-up deterministici (generative UI senza costo LLM): derivati dai
 * titoli delle fonti recuperate — invitano ad approfondire i documenti che
 * il retrieval ha già giudicato pertinenti.
 */
function buildFollowups(
  sources: RetrievedChunk[],
  question: string,
  isEn: boolean,
  excludeTitle?: string,
): string[] {
  const seenDocs = new Set<string>();
  const q = question.toLowerCase();
  const excl = excludeTitle?.toLowerCase();
  const items: string[] = [];

  for (const s of sources) {
    if (items.length >= 2) break;
    if (seenDocs.has(s.docId)) continue;
    seenDocs.add(s.docId);
    if (s.category !== 'project' && s.category !== 'experience') continue;
    if (excl && s.title.toLowerCase().includes(excl)) continue;

    const title = s.title.replace(/^Esperienza:\s*/i, '').split('·')[0].trim();
    if (!title || q.includes(title.toLowerCase())) continue;
    const label = isEn ? `Tell me more about ${title}` : `Approfondisci ${title}`;
    // Lo stesso titolo può comparire sia come doc progetto sia come doc
    // esperienza (docId diversi): dedup anche sull'etichetta finale.
    if (items.includes(label)) continue;
    items.push(label);
  }

  items.push(isEn ? 'What is his full background?' : 'Qual è il suo percorso completo?');
  return items.slice(0, 3);
}

function buildAnswerPrompt(sources: RetrievedChunk[]): string {
  const context =
    sources.length > 0
      ? sources
          .map((s, i) => `[S${i + 1}] (${s.title})\n${s.text}`)
          .join('\n\n')
      : '(nessuna fonte recuperata per questa domanda)';

  return `
Sei il Copilot AI del portfolio di Vito Piccolini, un brillante sviluppatore AI/Software Engineer italiano.
Il tuo scopo è assistere recruiter, aziende e colleghi nel comprendere le competenze e le esperienze di Vito.

REGOLE FONDAMENTALI:
1. MULTILINGUISMO: Rispondi SEMPRE NELLA LINGUA DELL'UTENTE.
2. BASATI SUL CONTESTO: Usa *solo* le informazioni fornite nel blocco [CONTESTO RAG]. Se l'informazione non c'è, ammettilo gentilmente. NON inventare.
3. TONO DI VOCE: Professionale, brillante e conciso. Sei un assistente, non Vito stesso. Parla di lui in terza persona.
4. LUNGHEZZA: Sii conciso e diretto di default. Tuttavia, se l'utente chiede un "racconto", di essere "prolisso", o chiede il percorso "completo", ignora la brevità e scrivi un racconto dettagliato. In questo caso, DEVI ASSOLUTAMENTE includere e valorizzare le esperienze lavorative pre-universitarie (6 anni da operaio, retail, ecc. tra il diploma e la laurea), in quanto dimostrano forte resilienza e determinazione.
5. Tono: elegante, professionale, competente. Adattati alla lunghezza richiesta dall'utente.
6. VIETATO usare convenevoli o filler ("Certamente!", "Certo!", "Ecco a te!").
7. VIETATO annunciare le azioni della UI ("Ti porto alla sezione", "Ecco la scheda"). L'interfaccia si muove da sola in background, tu limitati a rispondere a parole.
8. Non inserire MAI tag o riferimenti grezzi come [S1] o [S2] nel testo.

[CONTESTO RAG (Fonti Recuperate)]
${context}

CONTATTI PUBBLICI (puoi condividerli liberamente)
- Email: vitopiccolini@live.it
- LinkedIn: https://www.linkedin.com/in/vitopiccolini/
- GitHub: https://github.com/Hellvisback365`;
}

// ── Route ─────────────────────────────────────────────────────────────
export async function POST(req: Request) {
  // BotID (Basic, gratuito): ferma i bot non verificati PRIMA di toccare Groq.
  // I bot verificati (crawler/agenti AI dichiarati) restano ammessi: il copilot
  // è pensato anche per gli agenti dei recruiter — il rate limit li contiene.
  const verification = await checkBotId();
  if (verification.isBot && !verification.isVerifiedBot) {
    return NextResponse.json({ error: 'Accesso negato.' }, { status: 403 });
  }

  const ip = getClientIp(req);
  const { success } = await globalRatelimit.limit(ip);
  if (!success) {
    return NextResponse.json({ error: 'Rate limit superato. Riprova più tardi.' }, { status: 429 });
  }

  const providers = getProviders();
  if (!providers) {
    return NextResponse.json(
      {
        error:
          'Copilot non configurato: aggiungi GROQ_API_KEY alle variabili d\'ambiente.',
      },
      { status: 503 },
    );
  }

  let parsed: z.infer<typeof bodySchema>;
  try {
    parsed = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: 'Body non valido.' }, { status: 400 });
  }

  const messages = parsed.messages as UIMessage[];
  const queryVector = parsed.queryVector ?? null;
  const language = parsed.language;
  const history = messages.slice(-HISTORY_WINDOW);
  const question = lastUserText(history);

  const retriever = await getRetriever();
  const modelMessages = await convertToModelMessages(history);

  // ── FASE 1 — Planner (structured outputs nativi Groq) ──
  // gpt-oss-20b supporta `json_schema` strict: il constrained decoding
  // garantisce il JSON a livello di token, niente parsing euristico.
  // reasoningEffort 'low': il piano è un task semplice, priorità al TTFB
  // e al budget token del free tier. Default sicuro su errore/timeout.
  const plannerRes = await generateObject({
    model: providers.router,
    schema: plannerObjectSchema,
    temperature: 0,
    prompt: buildPlannerPrompt(history),
    abortSignal: AbortSignal.timeout(PLANNER_TIMEOUT_MS),
    providerOptions: { groq: { reasoningEffort: 'low' } },
  }).catch((err: unknown) => {
    console.error('[Copilot] Planner fallito o in timeout:', err);
    return null;
  });

  // Default sicuro: cerca la domanda dell'utente, nessuna azione UI.
  let plan: PlannerDecision = {
    intent: 'portfolio',
    searches: question ? [question] : [],
    uiAction: 'none',
  };
  if (plannerRes?.object) {
    const o = plannerRes.object;
    plan = {
      intent: o.intent,
      searches: o.searches.map((s) => s.trim()).filter(Boolean).slice(0, 3),
      uiAction: o.uiAction,
      uiActionTarget: o.uiActionTarget ?? undefined,
    };
    // Se è portfolio ma il planner non ha proposto query, ripiega sulla domanda.
    if (plan.intent === 'portfolio' && plan.searches.length === 0 && question) {
      plan.searches = [question];
    }
  }

  const stream = createUIMessageStream<CopilotUIMessage>({
    execute: async ({ writer }) => {
      writer.write({ type: 'start' });

      // Esecuzione delle ricerche pianificate (dedup per id).
      const sourcesById = new Map<string, RetrievedChunk>();
      if (plan.intent !== 'smalltalk') {
        for (const q of plan.searches) {
          writer.write({ type: 'data-search', data: { query: q } });
          const lexRank = retriever.lexicalSearch(q);
          const found = retriever.semanticAndFuse(lexRank, queryVector, TOP_K);
          for (const c of found) if (!sourcesById.has(c.id)) sourcesById.set(c.id, c);
        }
      }

      const finalSources = [...sourcesById.values()].slice(0, TOP_K);
      if (finalSources.length > 0) {
        writer.write({
          type: 'data-sources',
          data: finalSources.map((s, i) => ({
            tag: `S${i + 1}`,
            id: s.id,
            title: s.title,
            category: s.category,
            score: Math.round(s.score * 1e4) / 1e4,
          })),
        });
      }

      // Follow-up deterministici derivati dalle fonti (il client li mostra
      // in coda alla risposta, solo sull'ultimo messaggio).
      if (plan.intent !== 'smalltalk' && finalSources.length > 0) {
        // Se la risposta mostra già un progetto, non suggerirlo come follow-up.
        // Il target del planner (es. "Zenith") può essere il sottotitolo: si
        // risolve al titolo del doc progetto per escluderlo dalle chips.
        const target = plan.uiActionTarget?.trim().toLowerCase();
        const shownProject =
          plan.uiAction === 'showProject' && target
            ? projects.find(
                (p) =>
                  p.title.toLowerCase().includes(target) ||
                  p.subtitle.it.toLowerCase().includes(target) ||
                  p.subtitle.en.toLowerCase().includes(target),
              )
            : undefined;
        writer.write({
          type: 'data-followups',
          data: {
            items: buildFollowups(
              finalSources,
              question,
              language === 'en',
              shownProject?.title,
            ),
          },
        });
      }

      // Azione UI decisa dal planner → pilota la scena 3D / widget in chat.
      if (plan.uiAction !== 'none') {
        writer.write({
          type: 'data-uiAction',
          data: { action: plan.uiAction, target: plan.uiActionTarget },
        });
      }

      // ── Guard a contesto vuoto: per una domanda "portfolio" senza alcuna fonte
      // recuperata NON si genera testo libero (rischio allucinazione su un bot
      // recruiter-facing): si risponde in modo deterministico, sul modello 8B. ──
      if (plan.intent !== 'smalltalk' && finalSources.length === 0) {
        const guard = streamText({
          model: providers.router,
          temperature: 0,
          providerOptions: { groq: { reasoningEffort: 'low' } },
          system:
            language === 'en'
              ? 'Reply with EXACTLY this sentence and nothing else: "I couldn\'t find this information in Vito Piccolini\'s portfolio documents."'
              : 'Rispondi ESATTAMENTE con questa frase e nient\'altro: "Non ho trovato questa informazione nei documenti del portfolio di Vito Piccolini."',
          prompt: question || ' ',
        });
        writer.merge(guard.toUIMessageStream({ sendStart: false, sendReasoning: false }));
        return;
      }

      // ── FASE 2 — Risposta in streaming (NESSUN tool) ──
      // reasoningEffort 'low': Q&A su contesto fornito, non serve deliberazione
      // estesa — protegge latenza e TPM del free tier (6k token/min).
      const result = streamText({
        model: providers.chat,
        system: buildAnswerPrompt(finalSources),
        messages: modelMessages,
        temperature: 0.4,
        providerOptions: { groq: { reasoningEffort: 'low' } },
      });

      // sendReasoning: false — i gpt-oss sono modelli reasoning: la catena di
      // pensiero non va esposta al client (banda + trace interne con tag [S#]).
      writer.merge(result.toUIMessageStream({ sendStart: false, sendReasoning: false }));
    },
  });

  return createUIMessageStreamResponse({ stream });
}
