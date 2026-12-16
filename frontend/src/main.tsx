import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { QuickLauncherWindow } from './components/QuickLauncherWindow';
import { RecordingPillWindow } from './components/RecordingPillWindow';
import { applyColorScheme, getStoredColorScheme } from './lib/theme';
import './index.css';

applyColorScheme(getStoredColorScheme());

const windowMode =
  typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('window')
    : null;

function RootComponent() {
  if (windowMode === 'pill') {
    return <RecordingPillWindow />;
  }
  if (windowMode === 'launcher') {
    return <QuickLauncherWindow />;
  }
  return <App />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RootComponent />
  </StrictMode>,
);
