import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import {I18nProvider} from './i18n.tsx';
import './index.css';

registerSW({
  immediate: true,
  onNeedReload() {
    // Hindari auto-reload paksa saat pengguna sedang membuka aplikasi/PWA.
    // Update service worker akan aktif saat halaman ditutup & dibuka kembali.
  },
  onNeedRefresh() {
    // Biarkan SW baru menunggu tanpa memaksa refresh otomatis.
  },
});

createRoot(document.getElementById('root')!).render(
  <I18nProvider>
    <App />
  </I18nProvider>
);
