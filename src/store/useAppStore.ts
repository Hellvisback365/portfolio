import { create } from 'zustand';
import { flushSync } from 'react-dom';

/**
 * Due canali, una sola dipendenza:
 *
 * 1) Stato UI reattivo (Zustand classico): copilot aperto, navigazione.
 * 2) Canali "transienti" ad alta frequenza (scroll, puntatore): oggetti
 *    mutabili letti via ref dentro useFrame. Scroll e mouse a 60–120 Hz
 *    NON devono mai attraversare React: niente setState per frame, niente
 *    re-render, niente letture di layout nel loop WebGL.
 */

export const SECTIONS = ['hero', 'about', 'skills', 'projects', 'contact'] as const;
export type SectionId = (typeof SECTIONS)[number];

/** Canale ad alta frequenza: scritto da Lenis, letto da useFrame. */
export const scrollProgress = {
  /** 0 → 1 sull'intera pagina */
  value: 0,
  /** 0 → SECTIONS.length - 1, continuo (input del morphing) */
  stage: 0,
};

/**
 * Canale puntatore (coordinate NDC, y verso l'alto, 0,0 = centro).
 * Scritto da un listener globale su window e letto in useFrame: funziona
 * anche se l'overlay HTML copre il canvas (il canvas non riceve gli eventi).
 */
export const pointerState = {
  x: 0,
  y: 0,
};

interface AppState {
  copilotOpen: boolean;
  setCopilotOpen: (open: boolean) => void;
  language: 'it' | 'en';
  setLanguage: (lang: 'it' | 'en') => void;
  /** Naviga la pagina (e quindi la scena) verso una sezione. */
  flyToSection: (section: SectionId | string) => void;
}

export const useAppStore = create<AppState>((set) => ({
  copilotOpen: false,
  setCopilotOpen: (open) => set({ copilotOpen: open }),
  language: 'it',
  // Il cambio lingua ridisegna tutta la copy della pagina: una View Transition
  // same-document (Baseline 2025) la trasforma da "scatto" a cross-fade.
  // Progressive enhancement: senza supporto o con reduced-motion → swap secco.
  setLanguage: (lang) => {
    const apply = () => set({ language: lang });
    if (
      typeof document !== 'undefined' &&
      'startViewTransition' in document &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      document.startViewTransition(() => {
        // Il browser fotografa il "prima" e il "dopo": il DOM nuovo deve
        // esistere già dentro la callback → flush sincrono del render React.
        flushSync(apply);
      });
    } else {
      apply();
    }
  },
  flyToSection: (section) => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('navigate-section', { detail: { section } }),
    );
  },
}));
