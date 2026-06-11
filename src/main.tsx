// main.tsx — boot: theme, language, interface scale, keys, menu, session.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/theme.css';
import { setLanguage } from './i18n';
import { settingsStore } from './state/settings';
import { boot } from './state/session';
import { EditorWindow } from './windows/EditorWindow';
import { installKeys } from './windows/keys';
import { useSettings } from './state/settings';

function applySettings() {
  const s = settingsStore.getState();
  setLanguage(s.language);
  const root=document.documentElement;
  if(s.theme==='system')root.removeAttribute('data-theme');else root.dataset.theme=s.theme;
  const dark=s.theme==='dark' || s.theme==='system' && window.matchMedia('(prefers-color-scheme:dark)').matches;
  const ground=dark ? s.darkBackground : s.lightBackground;
  if(ground)root.style.setProperty('--ground',ground);else root.style.removeProperty('--ground');
  document.documentElement.style.setProperty('--ui-scale', String(s.interfaceScale / 100));
}
applySettings();
window.matchMedia('(prefers-color-scheme:dark)').addEventListener('change',applySettings);

settingsStore.subscribe(applySettings);
installKeys(new Set());

function App() {
  // Re-render everything on a language change: strings are looked up at render.
  useSettings((s) => s.language);
  return <EditorWindow />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

void boot();

