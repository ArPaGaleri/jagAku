import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  X,
} from 'lucide-react';
import type { TotpStatusDTO } from '../types/system';
import { useI18n } from '../i18n';

interface TotpSettingsModalProps {
  open: boolean;
  onClose: () => void;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

type ModalMode = 'overview' | 'setup_verify' | 'recovery_show' | 'disable' | 'regen';

export const TotpSettingsModal: React.FC<TotpSettingsModalProps> = ({
  open,
  onClose,
  authFetch,
}) => {
  const { pick } = useI18n();
  const [status, setStatus] = useState<TotpStatusDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ModalMode>('overview');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setupSecret, setSetupSecret] = useState('');
  const [setupQr, setSetupQr] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/auth/totp/status');
      if (res.ok) {
        const data = (await res.json()) as TotpStatusDTO;
        setStatus(data);
      }
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setOkMsg(null);
    setMode('overview');
    setPassword('');
    setCode('');
    setSetupSecret('');
    setSetupQr('');
    setRecoveryCodes([]);
    void fetchStatus();
  }, [open, fetchStatus]);

  if (!open) return null;

  const copyText = (text: string, id: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const downloadRecoveryCodes = () => {
    const content = [
      'jagAku - Kode Pemulihan 2FA (Sekali Pakai)',
      'Simpan file ini di tempat yang aman.',
      '',
      ...recoveryCodes,
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'jagaku-2fa-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleStartSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setOkMsg(null);
    try {
      const res = await authFetch('/api/auth/totp/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = (await res.json()) as {
        secret?: string;
        qrDataUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.secret || !data.qrDataUrl) {
        throw new Error(data.error ?? 'Gagal memulai setup 2FA.');
      }
      setSetupSecret(data.secret);
      setSetupQr(data.qrDataUrl);
      setPassword('');
      setCode('');
      setMode('setup_verify');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleEnableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/auth/totp/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code.trim() }),
      });
      const data = (await res.json()) as { recoveryCodes?: string[]; error?: string };
      if (!res.ok || !data.recoveryCodes) {
        throw new Error(data.error ?? 'Kode 2FA tidak valid.');
      }
      setRecoveryCodes(data.recoveryCodes);
      setCode('');
      setMode('recovery_show');
      setOkMsg(
        pick(
          '2FA berhasil diaktifkan! Simpan kode pemulihan berikut.',
          '2FA enabled! Save these one-time recovery codes.'
        )
      );
      await fetchStatus();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDisableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/auth/totp/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, code: code.trim() }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menonaktifkan 2FA.');
      }
      setPassword('');
      setCode('');
      setMode('overview');
      setOkMsg(pick('2FA berhasil dinonaktifkan.', '2FA has been disabled.'));
      await fetchStatus();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRegenRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/auth/totp/regenerate-recovery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, code: code.trim() }),
      });
      const data = (await res.json()) as { recoveryCodes?: string[]; error?: string };
      if (!res.ok || !data.recoveryCodes) {
        throw new Error(data.error ?? 'Gagal membuat ulang kode pemulihan.');
      }
      setRecoveryCodes(data.recoveryCodes);
      setPassword('');
      setCode('');
      setMode('recovery_show');
      setOkMsg(
        pick(
          'Kode pemulihan baru dibuat. Kode lama tidak lagi berlaku.',
          'New recovery codes generated. Old codes are invalidated.'
        )
      );
      await fetchStatus();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
      <div className="neo-card rounded-2xl w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto text-xs">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-[#F5C518]/25 text-amber-800 dark:text-amber-300 border border-amber-500/40">
              <ShieldCheck className="w-5 h-5" />
            </span>
            <div>
              <h2 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                {pick('Keamanan Akun (2FA / TOTP)', 'Account Security (2FA / TOTP)')}
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {pick(
                  'Proteksi login dengan Google Authenticator, Authy, atau 2FAS',
                  'Protect login with Google Authenticator, Authy, or 2FAS'
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
            aria-label={pick('Tutup', 'Close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border-2 border-red-500 text-red-700 dark:text-red-300 font-bold">
            {errorMsg}
          </div>
        )}
        {okMsg && (
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border-2 border-emerald-500 text-emerald-800 dark:text-emerald-300 font-bold">
            {okMsg}
          </div>
        )}

        {loading ? (
          <div className="py-8 text-center text-zinc-500">
            {pick('Memuat status 2FA...', 'Loading 2FA status...')}
          </div>
        ) : mode === 'overview' ? (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3">
              <div>
                <p className="font-extrabold text-zinc-950 dark:text-zinc-100">
                  {status?.enabled
                    ? pick('Autentikasi 2 Faktor Aktif', 'Two-Factor Auth Enabled')
                    : pick('Autentikasi 2 Faktor Nonaktif', 'Two-Factor Auth Disabled')}
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                  {status?.enabled
                    ? pick(
                        `Sisa kode pemulihan: ${status.remainingRecoveryCodes} dari 8`,
                        `Remaining recovery codes: ${status.remainingRecoveryCodes} of 8`
                      )
                    : pick(
                        'Tambahkan lapisan kode 6 digit saat login panel admin.',
                        'Add a 6-digit authenticator prompt when signing in.'
                      )}
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase border shrink-0 ${
                  status?.enabled
                    ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-400/60'
                    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700'
                }`}
              >
                {status?.enabled ? 'Aktif' : 'Nonaktif'}
              </span>
            </div>

            {!status?.enabled ? (
              <form onSubmit={handleStartSetup} className="space-y-3">
                <div>
                  <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                    {pick('Konfirmasi Kata Sandi Admin', 'Confirm Admin Password')}
                  </label>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={pick('Masukkan kata sandi saat ini', 'Enter current password')}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="neo-btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl font-extrabold disabled:opacity-50"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>
                    {busy
                      ? pick('Menyiapkan QR...', 'Preparing QR...')
                      : pick('Mulai Setup 2FA', 'Start 2FA Setup')}
                  </span>
                </button>
              </form>
            ) : (
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setOkMsg(null);
                    setPassword('');
                    setCode('');
                    setMode('regen');
                  }}
                  className="neo-btn-secondary w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl font-bold"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{pick('Buat Ulang Kode Pemulihan', 'Regenerate Recovery Codes')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setOkMsg(null);
                    setPassword('');
                    setCode('');
                    setMode('disable');
                  }}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl font-bold border-2 border-red-600 text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-950/60"
                >
                  <ShieldOff className="w-3.5 h-3.5" />
                  <span>{pick('Nonaktifkan 2FA', 'Disable 2FA')}</span>
                </button>
              </div>
            )}
          </div>
        ) : mode === 'setup_verify' ? (
          <form onSubmit={handleEnableTotp} className="space-y-4">
            <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
              {pick(
                'Pindai kode QR di bawah memakai aplikasi Authenticator Anda (QR dibuat 100% lokal di server).',
                'Scan this QR code in your Authenticator app (generated 100% locally on your server).'
              )}
            </p>
            <div className="flex flex-col items-center gap-3 p-4 rounded-xl bg-white border-2 border-zinc-900">
              {setupQr && (
                <img
                  src={setupQr}
                  alt="QR Code 2FA TOTP"
                  className="w-44 h-44 object-contain"
                />
              )}
              <div className="w-full flex items-center gap-2 bg-zinc-100 text-zinc-900 rounded-lg px-2.5 py-1.5 font-mono text-[11px]">
                <span className="truncate flex-1 select-all">{setupSecret}</span>
                <button
                  type="button"
                  onClick={() => copyText(setupSecret, 'secret')}
                  className="p-1 rounded hover:bg-zinc-200 shrink-0"
                  title={pick('Salin kunci manual', 'Copy manual key')}
                >
                  {copiedKey === 'secret' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-700" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
            <div>
              <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                {pick('Masukkan Kode 6 Digit dari Aplikasi', 'Enter 6-Digit Code from App')}
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                className="w-full px-3 py-2.5 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono text-center text-base tracking-[0.35em] font-extrabold"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMode('overview')}
                className="neo-btn-secondary flex-1 px-3 py-2 rounded-xl font-bold"
              >
                {pick('Batal', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={busy || code.length !== 6}
                className="neo-btn-primary flex-1 px-3 py-2 rounded-xl font-extrabold disabled:opacity-50"
              >
                {busy
                  ? pick('Memverifikasi...', 'Verifying...')
                  : pick('Aktifkan 2FA', 'Enable 2FA')}
              </button>
            </div>
          </form>
        ) : mode === 'recovery_show' ? (
          <div className="space-y-4">
            <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
              {pick(
                'Simpan kode pemulihan sekali pakai ini sekarang. Kode hanya ditampilkan satu kali dan dapat dipakai jika ponsel Anda hilang.',
                'Save these one-time recovery codes now. They are shown only once and let you sign in if you lose your device.'
              )}
            </p>
            <div className="grid grid-cols-2 gap-2 p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono text-xs font-bold text-center">
              {recoveryCodes.map((rc) => (
                <div
                  key={rc}
                  className="py-1.5 px-2 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 select-all"
                >
                  {rc}
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => copyText(recoveryCodes.join('\n'), 'recovery')}
                className="neo-btn-secondary flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl font-bold"
              >
                {copiedKey === 'recovery' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'recovery' ? pick('Tersalin', 'Copied') : pick('Salin', 'Copy')}</span>
              </button>
              <button
                type="button"
                onClick={downloadRecoveryCodes}
                className="neo-btn-secondary flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl font-bold"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{pick('Unduh .txt', 'Download .txt')}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setRecoveryCodes([]);
                setMode('overview');
              }}
              className="neo-btn-primary w-full px-4 py-2.5 rounded-xl font-extrabold"
            >
              {pick('Sudah Saya Simpan', 'I Have Saved Them')}
            </button>
          </div>
        ) : (
          <form
            onSubmit={mode === 'disable' ? handleDisableTotp : handleRegenRecovery}
            className="space-y-3"
          >
            <p className="text-zinc-600 dark:text-zinc-300">
              {mode === 'disable'
                ? pick(
                    'Masukkan kata sandi admin dan kode 6 digit Authenticator (atau kode pemulihan) untuk menonaktifkan 2FA.',
                    'Enter your admin password and a 6-digit Authenticator code (or recovery code) to disable 2FA.'
                  )
                : pick(
                    'Masukkan kata sandi admin dan kode 6 digit Authenticator untuk membuat 8 kode pemulihan baru.',
                    'Enter your admin password and a 6-digit Authenticator code to regenerate recovery codes.'
                  )}
            </p>
            <div>
              <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                {pick('Kata Sandi Admin', 'Admin Password')}
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700"
              />
            </div>
            <div>
              <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                {pick('Kode 2FA / Kode Pemulihan', '2FA Code / Recovery Code')}
              </label>
              <input
                type="text"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123456 atau XXXX-XXXX"
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
              />
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setMode('overview')}
                className="neo-btn-secondary flex-1 px-3 py-2 rounded-xl font-bold"
              >
                {pick('Batal', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={busy}
                className={`flex-1 px-3 py-2 rounded-xl font-extrabold disabled:opacity-50 ${
                  mode === 'disable'
                    ? 'bg-red-600 text-white border-2 border-zinc-950 hover:bg-red-700'
                    : 'neo-btn-primary'
                }`}
              >
                {busy
                  ? pick('Memproses...', 'Processing...')
                  : mode === 'disable'
                  ? pick('Nonaktifkan', 'Disable')
                  : pick('Buat Ulang', 'Regenerate')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
