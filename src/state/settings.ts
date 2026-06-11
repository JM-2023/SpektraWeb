// settings.ts — the app's own preferences (the macOS `UserDefaults` `ui2.*`).
//
// Per-viewer conveniences live in the webview's localStorage, which Tauri
// keeps in the app's data directory. The store takes its `Storage` as an
// argument (AGENTS.md trap 24): tests inject a throwaway one and never read
// the shared store.

import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { languages, type LanguageSetting } from '../i18n';
import {canvasGamuts} from '../canvas/gamut';
import type {ExportSpace} from '../export/recipes';
import type { SideUnit } from '@shared/params';

export type InterfaceScale = 100 | 115 | 130;
export const INTERFACE_SCALES: InterfaceScale[] = [100, 115, 130];
export const PREVIEW_EDGES = [3840, 2560, 1920, 1080] as const;

export const settingsPages=['general','appearance','library','develop','export','watermarks','storage','diagnostics'] as const;
export interface Settings {
  previewBudgetGB:number;
  fullBudgetGB:number;
  workingBudgetGB:number;
  theme: 'dark'|'light'|'system';
  darkBackground:string;
  lightBackground:string;
  edrByDefault:boolean;
  canvasGamut:ExportSpace;
  defaultRawMode:'compatible16'|'headroom';
  language: LanguageSetting;
  lastFilm: string;
  lastPaper: string;
  newFrameFilm: string;
  newFramePaper: string;
  cameraSeed: number;
  hdrByDefault: boolean;
  interfaceScale: InterfaceScale;
  previewLongEdge: number;
  sideUnit: SideUnit;
  decoupleEffects: boolean;
  recalculateEffectsAfterCrop: boolean;
  diBlueCompensation: boolean;
  parametersTab: 'preDev' | 'postDev';
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  filmstripCollapsed: boolean;
  leftWidth: number;
  rightWidth: number;
  collapsedSections: Record<string, boolean>;
  lastFolder: string | null;
  settingsPage: typeof settingsPages[number] | 'supporters';
}

export const SETTINGS_DEFAULT: Settings = {
  language: 'system', previewBudgetGB:10, fullBudgetGB:4, workingBudgetGB:2, theme:'dark', darkBackground:'', lightBackground:'', edrByDefault:false, canvasGamut:'prophoto', defaultRawMode:'compatible16',
  lastFilm: 'kodak_portra_400', lastPaper: 'kodak_portra_endura',
  newFrameFilm: '', newFramePaper: '', cameraSeed: 0, hdrByDefault:false,
  interfaceScale: 115,
  previewLongEdge: 2560,
  sideUnit: 'mm',
  decoupleEffects: false,
  recalculateEffectsAfterCrop: false,
  diBlueCompensation: false,
  parametersTab: 'preDev',
  leftCollapsed: false,
  rightCollapsed: false,
  filmstripCollapsed: false,
  leftWidth: 254,
  rightWidth: 288,
  collapsedSections: { navigator: true, clipboard: true, filmEdge: true, dateBack: true, lightLeak:true, crop: true, enlarger: true, latitude: true, decodeCurve: true, scenePlacement: true },
  lastFolder: null,
  settingsPage: 'general',
};

const KEY = 'ui2.settings';

export function loadSettings(storage: Pick<Storage, 'getItem'> | null): Settings {
  try {
    const raw = storage?.getItem(KEY);
    const oldTheme=storage?.getItem('spektra.theme');
    const defaults={...SETTINGS_DEFAULT,theme:['light','system','dark'].includes(oldTheme || '') ? oldTheme as Settings['theme'] : SETTINGS_DEFAULT.theme};
    if (!raw) return defaults;
    const o = JSON.parse(raw) as Partial<Settings>;
    const out = { ...defaults } as Record<string, unknown>;
    for (const k of Object.keys(SETTINGS_DEFAULT) as (keyof Settings)[]) {
      const v = o[k];
      const d = SETTINGS_DEFAULT[k];
      if (v !== undefined && (typeof v === typeof d || d === null)) out[k] = v;
    }
    const s = out as unknown as Settings;
    if(!['light','system','dark'].includes(s.theme))s.theme=defaults.theme;
    for(const [key,options] of [['previewBudgetGB',[5,10,20,50]],['fullBudgetGB',[2,4,8,16,32,64]],['workingBudgetGB',[2,5,10,20,50]]] as const){
      if(!(options as readonly number[]).includes(s[key]))s[key]=SETTINGS_DEFAULT[key];
    }
    if(!Object.hasOwn(canvasGamuts,s.canvasGamut))s.canvasGamut=defaults.canvasGamut;
    if(s.defaultRawMode!=='headroom')s.defaultRawMode='compatible16';
    if(![...settingsPages,'supporters'].includes(s.settingsPage))s.settingsPage=String(s.settingsPage)==='rendering' ? 'develop':'general';
    if(!/^#[0-9a-f]{6}$/i.test(s.darkBackground))s.darkBackground='';
    if(!/^#[0-9a-f]{6}$/i.test(s.lightBackground))s.lightBackground='';
    if (s.language !== 'system' && !Object.hasOwn(languages, s.language)) s.language = SETTINGS_DEFAULT.language;
    if (!INTERFACE_SCALES.includes(s.interfaceScale)) s.interfaceScale = SETTINGS_DEFAULT.interfaceScale;
    if (!(PREVIEW_EDGES as readonly number[]).includes(s.previewLongEdge)) s.previewLongEdge = SETTINGS_DEFAULT.previewLongEdge;
    return s;
  } catch {
    return SETTINGS_DEFAULT;
  }
}

export interface SettingsStore extends Settings {
  set<K extends keyof Settings>(key: K, value: Settings[K]): void;
  toggleSection(key: string): void;
}

export function createSettingsStore(storage: Pick<Storage, 'getItem' | 'setItem'> | null): StoreApi<SettingsStore> {
  return createStore<SettingsStore>((set, get) => ({
    ...loadSettings(storage),
    set(key, value) {
      set({[key]:value,...(key==='hdrByDefault' && value===true ? {edrByDefault:false} : key==='edrByDefault' && value===true ? {hdrByDefault:false} : {})} as Partial<SettingsStore>);
      persist(get());
    },
    toggleSection(key) {
      const c = { ...get().collapsedSections };
      c[key] = !c[key];
      set({ collapsedSections: c });
      persist(get());
    },
  }));
  function persist(s: SettingsStore) {
    queueMicrotask(() => {
      try {
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(SETTINGS_DEFAULT)) out[k] = (s as unknown as Record<string, unknown>)[k];
        storage?.setItem(KEY, JSON.stringify(out));
      } catch {
        /* private window, blocked storage: the setting lasts the session */
      }
    });
  }
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export const settingsStore = createSettingsStore(defaultStorage());
export function useSettings<T>(sel: (s: SettingsStore) => T): T {
  return useStore(settingsStore, sel);
}
