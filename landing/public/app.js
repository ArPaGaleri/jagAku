const SNIPPETS = {
  docker: `# 1. Unduh repository resmi jagAku
git clone https://github.com/ArPaGaleri/jagAku.git
cd jagAku

# 2. Konfigurasi environment & session secret
cp .env.example .env
# Isi JAGAKU_SESSION_SECRET dengan: openssl rand -hex 32

# 3. Jalankan container Hub
docker compose up -d --build`,

  node: `# 1. Unduh & pasang dependensi (Node.js 20.19+ / 22.6+)
git clone https://github.com/ArPaGaleri/jagAku.git
cd jagAku
npm ci && npm run build

# 2. Jalankan permanen menggunakan PM2
NODE_ENV=production pm2 start server.ts \\
  --interpreter node \\
  --interpreter-args "--import tsx" \\
  --name "jagaku-hub"
pm2 save`,

  agent: `# Pasang Push Agent murni Bash (v2.7) di server remote
# Tidak perlu Node.js, Docker, atau dependensi runtime tambahan di target
curl -sSL https://HUB_ANDA/api/agent/install | \\
  sudo bash -s -- --hub https://HUB_ANDA --node-id server-01 --token TOKEN_NODE`,
};

document.addEventListener('DOMContentLoaded', () => {
  const codeBlock = document.getElementById('install-code');
  const tabButtons = document.querySelectorAll('.tab-btn[data-tab]');
  const copyBtn = document.getElementById('copy-snippet-btn');
  const themeToggle = document.getElementById('theme-toggle');

  let activeTab = 'docker';

  function renderSnippet(tabKey) {
    activeTab = tabKey;
    if (codeBlock && SNIPPETS[tabKey]) {
      codeBlock.textContent = SNIPPETS[tabKey];
    }
    tabButtons.forEach((btn) => {
      const selected = btn.getAttribute('data-tab') === tabKey;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
    });
  }

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-tab');
      if (key) renderSnippet(key);
    });
  });

  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      const content = SNIPPETS[activeTab] || '';
      try {
        await navigator.clipboard.writeText(content);
        const orig = copyBtn.textContent;
        copyBtn.textContent = 'Perintah Disalin';
        setTimeout(() => {
          copyBtn.textContent = orig;
        }, 1800);
      } catch {
        copyBtn.textContent = 'Salin Manual';
      }
    });
  }

  const savedTheme = localStorage.getItem('jagaku_landing_theme');
  if (savedTheme === 'light') {
    document.documentElement.classList.add('light');
  }

  function syncThemeLabel() {
    if (!themeToggle) return;
    const isLight = document.documentElement.classList.contains('light');
    themeToggle.textContent = isLight ? 'Mode Gelap' : 'Mode Terang';
  }
  syncThemeLabel();

  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      const nextLight = !document.documentElement.classList.contains('light');
      document.documentElement.classList.toggle('light', nextLight);
      localStorage.setItem('jagaku_landing_theme', nextLight ? 'light' : 'dark');
      syncThemeLabel();
    });
  }

  renderSnippet('docker');
});
