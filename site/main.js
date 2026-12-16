// Resolve download links from the latest GitHub release and pick a primary
// button for the visitor's OS. Without JS (or if the API call fails) every
// link falls back to the releases/latest page.
const REPO = 'piyush97/cadence-meeting-intelligence';

const MATCHERS = {
  'mac-arm': (n) => /_aarch64\.dmg$/.test(n),
  'mac-intel': (n) => /_x64\.dmg$/.test(n),
  'win-exe': (n) => /-setup\.exe$/.test(n),
  'win-msi': (n) => /\.msi$/.test(n),
  'linux-appimage': (n) => /\.AppImage$/.test(n),
  'linux-deb': (n) => /\.deb$/.test(n),
  'linux-rpm': (n) => /\.rpm$/.test(n),
  'linux-arch': (n) => /\.pkg\.tar\.zst$/.test(n),
};

const LABELS = {
  'mac-arm': 'Download for macOS',
  'mac-intel': 'Download for macOS (Intel)',
  'win-exe': 'Download for Windows',
  'linux-appimage': 'Download for Linux',
};

async function detectPlatform() {
  const uaData = navigator.userAgentData;
  if (uaData?.getHighEntropyValues) {
    try {
      const { platform, architecture } = await uaData.getHighEntropyValues(['architecture']);
      if (platform === 'macOS') return architecture === 'x86' ? 'mac-intel' : 'mac-arm';
      if (platform === 'Windows') return 'win-exe';
      if (platform === 'Linux' || platform === 'Chrome OS') return 'linux-appimage';
    } catch {
      // fall through to the user-agent string
    }
  }
  const ua = navigator.userAgent;
  if (/iPhone|iPad|Android/.test(ua)) return null;
  // Safari doesn't expose the CPU; new Macs are Apple Silicon, Intel is listed below.
  if (/Mac/.test(ua)) return 'mac-arm';
  if (/Win/.test(ua)) return 'win-exe';
  if (/Linux|X11/.test(ua)) return 'linux-appimage';
  return null;
}

async function latestAssets() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}`);
  const release = await res.json();
  const urls = {};
  for (const [key, match] of Object.entries(MATCHERS)) {
    const asset = release.assets.find((a) => match(a.name));
    if (asset) urls[key] = asset.browser_download_url;
  }
  return { tag: release.tag_name, urls };
}

async function init() {
  const [platform, release] = await Promise.all([
    detectPlatform(),
    latestAssets().catch(() => null),
  ]);

  if (release) {
    for (const link of document.querySelectorAll('[data-asset]')) {
      const url = release.urls[link.dataset.asset];
      if (url) link.href = url;
    }
    for (const el of document.querySelectorAll('[data-version]')) {
      el.textContent = release.tag;
    }
  }

  if (platform) {
    const primary = document.getElementById('primary-download');
    document.getElementById('primary-label').textContent = LABELS[platform];
    const url = release?.urls[platform];
    if (url) primary.href = url;
    if (platform.startsWith('mac')) {
      document.getElementById('primary-note').textContent =
        platform === 'mac-arm'
          ? 'For Apple Silicon Macs. Intel build and other platforms are below.'
          : 'For Intel Macs. The Apple Silicon build and other platforms are below.';
    }
  }
}

init();
