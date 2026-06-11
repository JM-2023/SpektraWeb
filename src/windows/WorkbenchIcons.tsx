const paths = {
  library: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  film: 'M3 5h18v14H3z M7 5v14 M17 5v14 M3 9h4 M3 15h4 M17 9h4 M17 15h4',
  edit: 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h2m4 0h12 M8 3v6m6 0v6M5 15v6',
  photos: 'M4 5h16v14H4z M4 15l5-5 4 4 3-3 4 4 M15 8h.1',
  undo: 'M9 5L4 10l5 5 M5 10h8a6 6 0 016 6',
  redo: 'M15 5l5 5-5 5 M19 10h-8a6 6 0 00-6 6',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  plus: 'M12 4v16M4 12h16',
  down: 'M6 9l6 6 6-6',
  layers: 'M2 8l10-5 10 5-10 5z M2 12l10 5 10-5 M2 16l10 5 10-5',
  grid: 'M3 5h18v14H3z M9 5v14 M15 5v14',
  expand: 'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6',
  menu: 'M3 6h18M3 12h18M3 18h18',
  close: 'M5 5l14 14M19 5L5 19',
  folder: 'M3 6h7l2 2h9v12H3z',
  settings: 'M3 6h18M3 12h18M3 18h18 M7 3v6M16 9v6M10 15v6',
  sun: 'M12 2v2M12 20v2M2 12h2M20 12h2M5 5l2 2m10 10 2 2m0-14-2 2M5 19l2-2 M16 12a4 4 0 11-8 0 4 4 0 018 0',
  star: 'M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z',
  search: 'M16 11a5 5 0 11-10 0 5 5 0 0110 0 M15 15l5 5',
  paper: 'M4 4h15v12H4z M7 19h15V7',
};
export type IconName = keyof typeof paths;
export function WorkIcon({ name, size = 16 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
