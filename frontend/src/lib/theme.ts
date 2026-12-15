export type ColorSchemePref = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'color-scheme';

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function getStoredColorScheme(): ColorSchemePref {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (val === 'light' || val === 'dark') return val;
  } catch {
    // Ignore storage errors
  }
  return 'system';
}

export function applyColorScheme(pref: ColorSchemePref): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (pref === 'system') {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    if (meta) meta.content = 'light dark';
  } else {
    try {
      localStorage.setItem(STORAGE_KEY, pref);
    } catch {
      // Ignore storage errors
    }
    if (meta) meta.content = pref;
  }
}

export function getEffectiveTheme(pref: ColorSchemePref): 'light' | 'dark' {
  if (pref === 'light' || pref === 'dark') return pref;
  return getSystemPrefersDark() ? 'dark' : 'light';
}

export function toggleTwoStateColorScheme(): ColorSchemePref {
  const currentPref = getStoredColorScheme();
  const currentlyDark = getEffectiveTheme(currentPref) === 'dark';
  const target: 'light' | 'dark' = currentlyDark ? 'light' : 'dark';
  const sysDark = getSystemPrefersDark();
  const matchesSystem = (target === 'dark') === sysDark;
  const nextPref: ColorSchemePref = matchesSystem ? 'system' : target;
  applyColorScheme(nextPref);
  return nextPref;
}
