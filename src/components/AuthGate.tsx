import React, { useState } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck, Sun, Moon, AlertTriangle } from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { PWAInstallButton } from './PWAControls';

interface AuthGateProps {
  initialized: boolean;
  envConfigured: boolean;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onAuthenticated: (token: string, username: string, rememberMe: boolean) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  initialized,
  envConfigured,
  darkMode,
  onToggleDarkMode,
  onAuthenticated,
}) => {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [heroErr, setHeroErr] = useState(false);

  const isSetup = !initialized;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (isSetup) {
      if (password.length < 8) {
        setErrorMsg('Kata sandi minimal 8 karakter.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Konfirmasi kata sandi tidak cocok.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint = isSetup ? '/api/auth/setup' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const body = (await res.json()) as { token?: string; username?: string; error?: string };
      if (!res.ok || !body.token) {
        throw new Error(body.error ?? 'Autentikasi gagal');
      }
      onAuthenticated(body.token, body.username ?? username.trim(), rememberMe);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen jagaku-canvas flex flex-col justify-between p-4 sm:p-8 text-zinc-900 dark:text-zinc-100">
      <div className="max-w-4xl w-full mx-auto flex items-center justify-between gap-2">
        <BrandLogo size="md" />
        <div className="flex items-center gap-2">
          <PWAInstallButton compact />
          <button
            type="button"
            onClick={onToggleDarkMode}
            className="neo-btn-secondary inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{darkMode ? 'Mode Terang' : 'Mode Gelap'}</span>
          </button>
        </div>
      </div>

      <div className="max-w-4xl w-full mx-auto my-auto py-8">
        <div className="neo-card rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
          {/* Left Visual Panel */}
          <div className="lg:col-span-5 relative min-h-[220px] bg-zinc-900 text-white flex flex-col justify-end p-6 border-b-2 lg:border-b-0 lg:border-r-2 border-zinc-900 dark:border-zinc-700">
            {!heroErr && (
              <img
                src="/src/assets/images/server_hero_backdrop_1797241570857.jpg"
                alt="Node jagAku"
                referrerPolicy="no-referrer"
                onError={() => setHeroErr(true)}
                className="absolute inset-0 w-full h-full object-cover"
              />
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/95 via-zinc-950/50 to-zinc-950/20" />
            <div className="relative z-10 space-y-2.5">
              <div className="w-10 h-10 rounded-xl bg-[#F5C518] border-2 border-zinc-950 flex items-center justify-center mb-2 shadow-[2px_2px_0px_#000]">
                <ShieldCheck className="w-5 h-5 text-zinc-950" />
              </div>
              <h2 className="font-display text-xl font-extrabold leading-snug">
                Personal Cloud OS Terlindungi
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Akses kontrol Docker, transfer berkas, dan telemetri sistem hanya tersedia bagi
                administrator yang terautentikasi.
              </p>
            </div>
          </div>

          {/* Right Form Panel */}
          <div className="lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-center">
            <div>
              <p className="text-xs font-bold text-[#B88200] dark:text-[#F5C518]">
                {isSetup ? 'Konfigurasi Awal Node' : 'Autentikasi Administrator'}
              </p>
              <h1 className="mt-2 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-zinc-950 dark:text-zinc-50 leading-tight">
                {isSetup ? (
                  <>
                    Buat Akun{' '}
                    <span className="inline-block -rotate-1 bg-[#F5C518] text-zinc-950 px-2.5 py-0.5 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]">
                      Admin Pertama
                    </span>
                  </>
                ) : (
                  <>
                    Masuk ke{' '}
                    <span className="inline-block -rotate-1 bg-[#F5C518] text-zinc-950 px-2.5 py-0.5 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]">
                      jagAku
                    </span>
                  </>
                )}
              </h1>
              <p className="mt-2.5 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                {isSetup
                  ? 'Tetapkan username dan kata sandi administrator untuk mengunci akses dasbor Anda.'
                  : envConfigured
                  ? 'Gunakan username admin dan passcode server yang dikonfigurasi.'
                  : 'Masukkan username dan kata sandi administrator Anda untuk melanjutkan.'}
              </p>
            </div>

            {errorMsg && (
              <div className="mt-5 flex items-center gap-2.5 px-3.5 py-2.5 text-xs font-bold text-red-800 dark:text-red-200 bg-red-50 dark:bg-red-950/50 border-2 border-red-700 dark:border-red-500 rounded-xl">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-6 space-y-4 text-xs">
              <div>
                <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1.5">
                  Username
                </label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  disabled={envConfigured}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl text-zinc-950 dark:text-zinc-100 font-mono shadow-[2px_2px_0px_#18181b] dark:shadow-[2px_2px_0px_#000] focus:outline-none focus:ring-2 focus:ring-[#F5C518] disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1.5">
                  Kata Sandi
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete={isSetup ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={isSetup ? 'Minimal 8 karakter' : 'Masukkan kata sandi'}
                    className="w-full pl-3.5 pr-10 py-2.5 bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl text-zinc-950 dark:text-zinc-100 shadow-[2px_2px_0px_#18181b] dark:shadow-[2px_2px_0px_#000] focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                    aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {isSetup && (
                <div>
                  <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1.5">
                    Konfirmasi Kata Sandi
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Ulangi kata sandi"
                    className="w-full px-3.5 py-2.5 bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl text-zinc-950 dark:text-zinc-100 shadow-[2px_2px_0px_#18181b] dark:shadow-[2px_2px_0px_#000] focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  />
                </div>
              )}

               {!isSetup && (
                <label className="flex items-center gap-2.5 cursor-pointer pt-1 pb-1">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518] rounded"
                  />
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    Ingat Saya
                  </span>
                </label>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="neo-btn-primary w-full mt-2 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-extrabold rounded-xl disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>
                  {submitting
                    ? 'Memproses...'
                    : isSetup
                    ? 'Simpan & Masuk ke Dasbor'
                    : 'Masuk'}
                </span>
              </button>
            </form>
          </div>
        </div>
      </div>

      <p className="text-center text-[11px] text-zinc-500 dark:text-zinc-400">
        Sesi dikelola secara aman menggunakan token terenkripsi di memori browser.
      </p>
    </div>
  );
};
