import { createMcpHandler } from 'mcp-handler';
import { z } from 'zod';
import { projects } from '@/data/projects';
import { personalInfo, formationItems } from '@/data/about';
import { languages } from '@/data/skills';
import { getRetriever } from '@/lib/rag/retriever';
import { mcpRatelimit } from '@/lib/ratelimit';
import { getClientIp } from '@/lib/client-ip';

/**
 * Server MCP pubblico del portfolio (Streamable HTTP su /api/mcp).
 *
 * Il CV come superficie agent-readable: un recruiter può aggiungere questo
 * endpoint a Claude/ChatGPT/Cursor e interrogare profilo e progetti con tool
 * tipizzati, senza scraping. Tool read-only sui dati statici del sito + BM25
 * (nessuna chiamata LLM ⇒ nessun costo per richiesta); rate-limited.
 *
 * Niente Redis ⇒ solo transport Streamable HTTP (l'endpoint /api/sse legacy
 * non è attivo): è il transport raccomandato dalla spec 2025+.
 */

export const maxDuration = 30;

const json = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
});

/** I consumer sono agenti internazionali: si emette l'inglese. */
const en = (v: { it: string; en: string } | string) =>
  typeof v === 'string' ? v : v.en;

const handler = createMcpHandler(
  (server) => {
    server.tool(
      'get_profile',
      'Profile of Vito Piccolini: who he is, role, education, availability and focus areas.',
      {},
      async () =>
        json({
          name: personalInfo.name,
          role: personalInfo.role,
          location: personalInfo.location,
          bio: personalInfo.longBio.en,
          availability: personalInfo.jobStatus.en,
          focus: personalInfo.focusPills.en,
          education: formationItems.map((f) => ({
            title: f.label.en,
            detail: f.detail.en,
          })),
          spokenLanguages: languages.map((l) => `${l.name.en} (${l.level.en})`),
        }),
    );

    server.tool(
      'list_projects',
      'List all portfolio projects with role, stack and headline metrics.',
      {},
      async () =>
        json(
          projects.map((p) => ({
            name: p.title,
            tagline: p.subtitle.en,
            summary: p.description.en,
            role: en(p.role),
            timeline: en(p.timeline),
            stack: p.stack.map(en),
            metrics: p.metrics.map((m) => `${en(m.label)}: ${en(m.value)}`),
            links: p.links?.map((l) => l.href) ?? [],
          })),
        ),
    );

    server.tool(
      'get_project',
      'Full case study of a single project (challenge → approach → impact). Match by (partial) name, e.g. "TerraNode", "LACAM", "Zenith".',
      { name: z.string().describe('Project name or a distinctive part of it') },
      async ({ name }) => {
        const q = name.trim().toLowerCase();
        const p = projects.find(
          (x) =>
            x.title.toLowerCase().includes(q) ||
            x.subtitle.en.toLowerCase().includes(q) ||
            x.subtitle.it.toLowerCase().includes(q),
        );
        if (!p) {
          return json({
            error: `No project matches "${name}"`,
            available: projects.map((x) => `${x.title} — ${x.subtitle.en}`),
          });
        }
        return json({
          name: p.title,
          tagline: p.subtitle.en,
          role: en(p.role),
          timeline: en(p.timeline),
          description: p.longDescription.en,
          caseStudy: p.caseStudy
            ? {
                challenge: p.caseStudy.challenge.en,
                approach: p.caseStudy.approach.en,
                impact: p.caseStudy.impact.en,
              }
            : undefined,
          stack: p.stack.map(en),
          focus: p.pillars.map(en),
          metrics: p.metrics.map((m) => ({
            label: en(m.label),
            value: en(m.value),
            note: en(m.caption),
          })),
          links: p.links ?? [],
        });
      },
    );

    server.tool(
      'search_portfolio',
      'Full-text search (BM25) over the same knowledge base used by the on-site RAG copilot: bio, experience, education, projects, skills. Italian or English queries.',
      { query: z.string().describe('What to look for, e.g. "hybrid retrieval", "tesi", "n8n"') },
      async ({ query }) => {
        const retriever = await getRetriever();
        const hits = retriever.semanticAndFuse(retriever.lexicalSearch(query), null, 6);
        return json(
          hits.map((h) => ({
            title: h.title,
            category: h.category,
            text: h.text,
          })),
        );
      },
    );

    server.tool(
      'get_contact',
      'Contact channels and current availability of Vito Piccolini.',
      {},
      async () =>
        json({
          email: 'vitopiccolini@live.it',
          linkedin: 'https://www.linkedin.com/in/vitopiccolini/',
          github: 'https://github.com/Hellvisback365',
          availability: personalInfo.jobStatus.en,
        }),
    );
  },
  {
    serverInfo: { name: 'vito-piccolini-portfolio', version: '1.0.0' },
    capabilities: {},
    instructions:
      'Read-only MCP server for Vito Piccolini\'s portfolio (AI engineer). ' +
      'Use get_profile / list_projects / get_project for structured facts, ' +
      'search_portfolio for free-text questions. All data comes from the same ' +
      'corpus that powers the on-site RAG copilot.',
  },
  {
    basePath: '/api',
    verboseLogs: false,
    maxDuration: 30,
  },
);

// Rate limit condiviso su tutte le richieste MCP (i tool sono read-only e
// senza LLM, ma l'endpoint è pubblico).
async function guarded(req: Request) {
  const { success } = await mcpRatelimit.limit(getClientIp(req));
  if (!success) {
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Rate limit exceeded, retry later.' },
        id: null,
      }),
      { status: 429, headers: { 'Content-Type': 'application/json' } },
    );
  }
  return handler(req);
}

export { guarded as GET, guarded as POST, guarded as DELETE };
