// stocks.ts — the film and paper catalogue (`Model/StockCatalog.swift`),
// read from the Mac app's `StockCatalog.json` (copied to public/assets).

import type { FilmParams, WireField } from './params';

export interface Stock {
  kind?: string;
  shortName?: string;
  swatch?: string;
  iso?: number;
  grain?: number;
  monochrome?: boolean;
  neutralPack?: number[];
  id: string;
  name: string;
  stage: 'filming' | 'printing' | string;
  use: 'still' | 'cine' | string;
  type?: string | null;
  targetPrint?: string | null;
  hasPreviewLUT: boolean;
  pairedFilm?: string | null;
  cover?: string | null;
  formats?: string[] | null;
}

export class StockCatalog {
  readonly stocks: Stock[];
  constructor(stocks: Stock[]) {
    this.stocks = stocks;
  }
  get films() {
    return this.stocks.filter((s) => s.stage === 'filming');
  }
  get papers() {
    return this.stocks.filter((s) => s.stage === 'printing');
  }
  stock(id: string) {
    return this.stocks.find((s) => s.id === id);
  }
  isPositive(id: string) {
    return this.stock(id)?.type === 'positive';
  }
  canPrint(film: string, paper: string) {
    const f = this.stock(film), p = this.stock(paper);
    return !f || !p || !!f.monochrome === !!p.monochrome;
  }
  ownPaper(film: string) {
    const recommendation: Record<string, string> = {
      kodak_gold_200: 'kodak_supra_endura', kodak_ektar_100: 'kodak_supra_endura', kodak_ultramax_400: 'kodak_ultra_endura',
    };
    const id = recommendation[film] ?? this.stock(film)?.targetPrint;
    return id && this.stock(id) && this.canPrint(film, id) ? id : this.papers.find(p => this.canPrint(film, p.id))?.id;
  }
  loadFilm(p: FilmParams, filmStock: string): FilmParams {
    const scanFilm = this.isPositive(filmStock);
    const printStock = scanFilm && this.canPrint(filmStock, p.printStock) ? p.printStock : this.ownPaper(filmStock) ?? p.printStock;
    return { ...p, filmStock, printStock, scanFilm, digitalIntermediate: false };
  }
  /** Still first, then cine, as the Mac picker orders them; then by polarity. */
  filmGroups(): { title: 'Positive' | 'Negative'; films: Stock[] }[] {
    const ordered = [...this.films.filter((s) => s.use !== 'cine'), ...this.films.filter((s) => s.use === 'cine')];
    return [
      { title: 'Positive', films: ordered.filter((s) => s.type === 'positive') },
      { title: 'Negative', films: ordered.filter((s) => s.type !== 'positive') },
    ];
  }
  paperGroups(): { title: 'Still' | 'Cine'; papers: Stock[] }[] {
    return [
      { title: 'Still', papers: this.papers.filter((s) => s.use !== 'cine') },
      { title: 'Cine', papers: this.papers.filter((s) => s.use === 'cine') },
    ];
  }
  coverURL(id: string): string | null {
    const c = this.stock(id)?.cover;
    return c ? `assets/FilmCovers/${c}` : null;
  }
}

export const EMPTY_CATALOG = new StockCatalog([]);

let currentCatalog = EMPTY_CATALOG;
export const isSlideStock = (id: string) => currentCatalog.isPositive(id);

/** The current Mac application's StockCatalog.wire(for:) / silver(_:into:). */
export function heldToFilm(p: FilmParams): FilmParams {
  const scanFilm = currentCatalog.isPositive(p.filmStock) || p.scanFilm;
  const printStock = currentCatalog.canPrint(p.filmStock, p.printStock) ? p.printStock : currentCatalog.ownPaper(p.filmStock) ?? p.printStock;
  return scanFilm === p.scanFilm && printStock === p.printStock ? p : { ...p, scanFilm, printStock };
}
export function applyStockCalibration(fields: WireField[], p: FilmParams) {
  const film = currentCatalog.stock(p.filmStock), paper = currentCatalog.stock(p.printStock);
  for (const field of fields) {
    if (field.name === 'grain_sublayers_active' && film?.monochrome) field.value = false;
    if (field.name === 'grain_amount' && film?.grain != null) field.value = Math.min(2, Math.max(0, film.grain * p.effects.grain));
    if (field.name === 'extended_dynamic_range' && paper?.monochrome) field.value = false;
  }
  if (film?.monochrome && paper?.monochrome && paper.neutralPack?.length === 3) {
    for (const [index, channel] of ['c', 'm', 'y'].entries()) fields.push({ name: channel + '_filter_neutral', value: paper.neutralPack[index]!, layer: 'print' });
  }
  return fields;
}

export async function loadCatalog(): Promise<StockCatalog> {
  try {
    const r = await fetch('assets/StockCatalog.json');
    const j = (await r.json()) as { stocks: Stock[] };
    currentCatalog = new StockCatalog(j.stocks ?? []);
    return currentCatalog;
  } catch {
    return EMPTY_CATALOG;
  }
}
