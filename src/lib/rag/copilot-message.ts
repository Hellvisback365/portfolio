import type { UIMessage } from 'ai';

/**
 * Contratto TIPATO end-to-end dei data-part del copilot.
 *
 * Sia il producer (`createUIMessageStream<CopilotUIMessage>` in
 * `api/chat/route.ts`) sia i consumer (`useChat<CopilotUIMessage>` in
 * `useCopilotChat`, e `CopilotMessage`) usano questo stesso tipo: rinominare un
 * campo qui rompe a compile-time entrambi i lati, invece di fallire in silenzio
 * a runtime (era il buco dei vecchi cast `as never` / `AnyPart`).
 */

export interface SourceChip {
  tag: string;
  id: string;
  title: string;
  category: string;
  score: number;
}

export type CopilotUIAction =
  | 'navigateToSection'
  | 'showProject'
  | 'showSkillsRadar';

/** Mappa "suffisso data-part" → tipo del campo `data`. */
export type CopilotDataParts = {
  search: { query: string };
  sources: SourceChip[];
  uiAction: { action: CopilotUIAction; target?: string };
  /** Follow-up deterministici derivati dalle fonti (zero costo LLM). */
  followups: { items: string[] };
};

export type CopilotUIMessage = UIMessage<unknown, CopilotDataParts>;
