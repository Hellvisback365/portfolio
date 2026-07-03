import { projects } from '@/data/projects';
import { personalInfo, formationItems } from '@/data/about';
import { capabilityTracks } from '@/data/skills';
import { getBaseUrl } from '@/constants/site';

/**
 * /llms.txt (spec llmstxt.org): mappa agent-readable del portfolio.
 * Generato dagli stessi dati che alimentano sito e RAG ⇒ non va mai fuori
 * sincrono. Statico: valutato al build, servito dalla CDN.
 */
export const dynamic = 'force-static';

const en = (v: { it: string; en: string } | string) =>
  typeof v === 'string' ? v : v.en;

export function GET() {
  const base = getBaseUrl();

  const lines: string[] = [
    `# ${personalInfo.name} — AI Engineer`,
    '',
    `> ${personalInfo.shortBio.en} ${personalInfo.jobStatus.en}`,
    '',
    `Personal portfolio: a 3D single-page site (Next.js 16 + React Three Fiber) with an agentic RAG copilot (hybrid BM25 + e5 retrieval, client-side embeddings, Groq gpt-oss). Based in ${personalInfo.location}.`,
    '',
    '## Education',
    ...formationItems.map((f) => `- ${f.label.en} — ${f.detail.en}`),
    '',
    '## Projects',
    ...projects.map((p) => {
      const metrics = p.metrics.map((m) => `${en(m.label)}: ${en(m.value)}`).join(', ');
      const link = p.links?.[0]?.href;
      return `- ${p.title} — ${p.subtitle.en}: ${p.description.en} (${en(p.role)}; ${metrics})${link ? ` — ${link}` : ''}`;
    }),
    '',
    '## Skills',
    ...capabilityTracks.map((t) => `- ${t.title}: ${t.stack.join(', ')}`),
    '',
    '## For AI agents',
    `- MCP server (Streamable HTTP, read-only tools): ${base}/api/mcp — tools: get_profile, list_projects, get_project, search_portfolio, get_contact`,
    `- On-site copilot (RAG over this same corpus): ${base} — open "Copilot"`,
    '',
    '## Contact',
    '- Email: vitopiccolini@live.it',
    '- LinkedIn: https://www.linkedin.com/in/vitopiccolini/',
    '- GitHub: https://github.com/Hellvisback365',
    '',
  ];

  return new Response(lines.join('\n'), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
