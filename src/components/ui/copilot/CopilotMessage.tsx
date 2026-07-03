import { type ReactNode } from 'react';
import { FiThumbsUp, FiThumbsDown, FiSearch } from 'react-icons/fi';
import ProjectCard from '@/components/ui/rag/ProjectCard';
import SkillsRadar from '@/components/ui/rag/SkillsRadar';
import type { CopilotUIMessage } from '@/lib/rag/copilot-message';

type CopilotPart = CopilotUIMessage['parts'][number];

interface CopilotMessageProps {
  message: CopilotUIMessage;
  messages: CopilotUIMessage[];
  flyToSection: (section: string) => void;
  setCopilotOpen: (open: boolean) => void;
  feedbackGiven: Record<string, boolean>;
  onFeedback: (messageId: string, score: number, aiResponseText: string, userQuestionText: string) => void;
  isEn: boolean;
  /** Invia una domanda di follow-up (stessa pipeline dell'input). */
  onAsk: (question: string) => void;
  /** Chips di follow-up solo sull'ultimo messaggio a stream concluso. */
  isLast: boolean;
  busy: boolean;
}

function renderMarkdownBold(text: string) {
  const parts = text.split(/\*\*(.*?)\*\*/g);
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <strong key={i} className="font-semibold text-white">
        {part}
      </strong>
    ) : (
      part
    )
  );
}

export default function CopilotMessage({
  message,
  messages,
  flyToSection,
  setCopilotOpen,
  feedbackGiven,
  onFeedback,
  isEn,
  onAsk,
  isLast,
  busy
}: CopilotMessageProps) {
  const renderPart = (part: CopilotPart, index: number): ReactNode => {
    const key = `${message.id}-${index}`;
    switch (part.type) {
      // Traccia "reasoning" dell'agente: la ricerca nel portfolio.
      // Gli altri tool (navigazione/widget) sono resi da data-uiAction.
      case 'data-search': {
        const q = part.data?.query;
        return (
          <div
            key={key + '-search'}
            className="flex items-center gap-2 font-mono text-[10px] text-white/40"
          >
            <FiSearch className="h-3 w-3 shrink-0 text-accent-soft" />
            <span className="truncate">
              {q
                ? (isEn ? `search: «${q}»` : `ricerca: «${q}»`)
                : (isEn ? 'searching the portfolio…' : 'ricerca nel portfolio…')}
            </span>
          </div>
        );
      }
      case 'text': {
        const clean = part.text.trim();
        return clean ? (
          <p key={key + '-text'} className="whitespace-pre-wrap break-words leading-relaxed">
            {renderMarkdownBold(clean)}
          </p>
        ) : null;
      }
      case 'data-uiAction': {
        const embeddedAction = part.data;
        if (!embeddedAction) return null;

        if (embeddedAction.action === 'showProject' && embeddedAction.target) {
          return (
            <ProjectCard
              key={key + '-widget'}
              projectName={embeddedAction.target}
              onExplore={() => {
                flyToSection('projects');
                setCopilotOpen(false);
              }}
            />
          );
        } else if (embeddedAction.action === 'showSkillsRadar') {
          return <SkillsRadar key={key + '-widget'} />;
        } else if (embeddedAction.action === 'navigateToSection' && embeddedAction.target) {
          return (
            <p key={key + '-widget'} className="font-mono text-[11px] text-accent-soft mt-2">
              {isEn
                ? `→ taking you to the ${embeddedAction.target} section`
                : `→ ti porto alla sezione ${embeddedAction.target}`}
            </p>
          );
        }
        return null;
      }
      case 'data-sources': {
        const sources = part.data;
        if (!sources || sources.length === 0) return null;
        return (
          <div key={key + '-sources'} className="mt-2 flex flex-wrap gap-1.5">
            <span className="text-[10px] text-white/40 mr-1 self-center">{isEn ? 'Sources:' : 'Fonti:'}</span>
            {sources.map((s, idx) => (
              <span key={idx} className="px-2 py-0.5 rounded text-[10px] border border-white/10 bg-white/5 text-white/60">
                {s.title || s.tag}
              </span>
            ))}
          </div>
        );
      }
      // Le chips di follow-up sono renderizzate in coda al messaggio
      // (fuori dall'ordine dei part), vedi sotto.
      case 'data-followups':
        return null;
      default:
        return null;
    }
  };

  const followups =
    message.role === 'assistant' && isLast && !busy
      ? message.parts.find((p) => p.type === 'data-followups')?.data.items ?? []
      : [];

  return (
    <div
      className={
        message.role === 'user'
          ? 'ml-8 rounded-2xl rounded-br-sm bg-accent/15 px-3.5 py-2.5'
          : 'mr-4 space-y-2'
      }
    >
      {message.parts.map((part, i) => renderPart(part, i))}
      {followups.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-2">
          {followups.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => onAsk(q)}
              className="hairline rounded-full border bg-white/5 px-3 py-1.5 text-left text-[11px] text-white/70 transition-colors hover:bg-accent/15 hover:text-white"
            >
              {q}
            </button>
          ))}
        </div>
      )}
      {message.role === 'assistant' && (() => {
        const idx = messages.findIndex(m => m.id === message.id);
        const prevMsg = messages[idx - 1];
        const partsText = (m: CopilotUIMessage | undefined) =>
          (m?.parts ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('');
        const userQ = prevMsg?.role === 'user' ? (partsText(prevMsg) || 'Unknown') : 'Unknown';
        const aiA = partsText(message);
        return (
          <div className="flex gap-2 pt-1 opacity-40 hover:opacity-100 transition-opacity">
            <button onClick={() => onFeedback(message.id, 1, aiA, userQ)} disabled={feedbackGiven[message.id]} className="hover:text-emerald-400 disabled:opacity-30"><FiThumbsUp className="w-3 h-3" /></button>
            <button onClick={() => onFeedback(message.id, 0, aiA, userQ)} disabled={feedbackGiven[message.id]} className="hover:text-red-400 disabled:opacity-30"><FiThumbsDown className="w-3 h-3" /></button>
          </div>
        );
      })()}
    </div>
  );
}
