import React, { useState } from 'react';
import { Download, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  fullWidth = false,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        title="Pasang jagAku sebagai aplikasi"
        className={`neo-btn-secondary inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] ${
          fullWidth ? 'w-full justify-between' : ''
        }`}
      >
        <span className="inline-flex items-center gap-1.5">
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span className={compact ? 'hidden sm:inline' : ''}>Pasang App</span>
        </span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title="Panduan pasang jagAku di iPhone/iPad"
          className={`neo-btn-secondary inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] ${
            fullWidth ? 'w-full justify-between' : ''
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            <Smartphone className="w-3.5 h-3.5 shrink-0" />
            <span className={compact ? 'hidden sm:inline' : ''}>Pasang iOS</span>
          </span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
            <div className="neo-card rounded-2xl w-full max-w-sm p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-[#D99B00] dark:text-[#F5C518]" />
                  <h3 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Pasang di iPhone / iPad
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Tutup panduan pasang iOS"
                  className="p-1 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="space-y-2 text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed list-decimal list-inside">
                <li>
                  Ketuk ikon{' '}
                  <span className="inline-flex items-center gap-1 font-bold text-zinc-950 dark:text-zinc-100">
                    <Share className="w-3.5 h-3.5 inline" /> Bagikan (Share)
                  </span>{' '}
                  di bilah Safari.
                </li>
                <li>
                  Gulir ke bawah lalu pilih{' '}
                  <span className="font-bold text-zinc-950 dark:text-zinc-100">
                    Tambahkan ke Layar Utama (Add to Home Screen)
                  </span>
                  .
                </li>
                <li>
                  Ketuk <span className="font-bold text-zinc-950 dark:text-zinc-100">Tambah</span>{' '}
                  untuk membuka jagAku dalam mode aplikasi mandiri.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="neo-btn-primary w-full py-2 text-xs font-bold rounded-xl"
              >
                Mengerti
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-4 z-[60] flex items-center gap-2 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-bold text-zinc-950 border-2 border-zinc-950 shadow-[3px_3px_0px_#18181b]"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Mode Offline — Menampilkan data tersimpan</span>
    </div>
  );
};
