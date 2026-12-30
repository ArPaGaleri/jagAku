import React, { useState } from 'react';
import { Ban, RefreshCw, Shield, ShieldAlert, Trash2, Unlock, X } from 'lucide-react';
import type { FirewallStatusSnapshot } from '../types/system';

interface SecurityControlsPanelProps {
  isLocalNode: boolean;
  status: FirewallStatusSnapshot | null;
  loading: boolean;
  busyKey: string | null;
  feedback: { type: 'ok' | 'err'; text: string } | null;
  onClearFeedback: () => void;
  onRefresh: () => void;
  onBlockIp: (ip: string, method: 'auto' | 'ufw' | 'fail2ban', jail?: string) => Promise<void>;
  onUnblockIp: (opts: {
    ip: string;
    method: 'ufw' | 'fail2ban';
    jail?: string;
    ruleNum?: number;
  }) => Promise<void>;
}

export const SecurityControlsPanel: React.FC<SecurityControlsPanelProps> = ({
  isLocalNode,
  status,
  loading,
  busyKey,
  feedback,
  onClearFeedback,
  onRefresh,
  onBlockIp,
  onUnblockIp,
}) => {
  const [manualIp, setManualIp] = useState('');
  const [manualMethod, setManualMethod] = useState<'auto' | 'ufw' | 'fail2ban'>('auto');

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualIp.trim();
    if (!cleaned) return;
    await onBlockIp(cleaned, manualMethod);
    setManualIp('');
  };

  if (!isLocalNode) {
    return (
      <div className="neo-card rounded-2xl p-5 flex items-start gap-3 text-xs">
        <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <div>
          <h3 className="font-extrabold text-zinc-950 dark:text-zinc-50">
            Firewall (UFW) &amp; Fail2ban
          </h3>
          <p className="text-zinc-500 dark:text-zinc-400 mt-0.5">
            Kontrol blokir IP langsung saat ini tersedia untuk <b>Server Lokal</b>. Pilih node lokal
            untuk mengelola aturan UFW atau banlist Fail2ban.
          </p>
        </div>
      </div>
    );
  }

  const ufw = status?.ufw;
  const f2b = status?.fail2ban;
  const canBlockAny = Boolean(ufw?.available || (f2b?.available && f2b.jails.length > 0));
  const denyRules = (ufw?.rules ?? []).filter(
    (r) => r.action.includes('DENY') || r.action.includes('REJECT')
  );
  const totalBanned = (f2b?.jails ?? []).reduce((sum, j) => sum + j.currentlyBanned, 0);

  return (
    <div className="neo-card rounded-2xl overflow-hidden text-xs">
      <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Shield className="w-4 h-4 text-[#F5C518]" />
          <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
            Firewall (UFW) &amp; Fail2ban
          </h2>
          {status && (
            <div className="flex items-center gap-1.5 text-[11px] font-bold">
              <span
                className={`px-2 py-0.5 rounded border ${
                  ufw?.available && ufw.active
                    ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-400/60'
                    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700'
                }`}
              >
                UFW: {ufw?.available ? (ufw.active ? 'Aktif' : 'Nonaktif') : 'N/A'}
              </span>
              <span
                className={`px-2 py-0.5 rounded border ${
                  f2b?.available && f2b.jails.length > 0
                    ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-400/60'
                    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700'
                }`}
              >
                Fail2ban:{' '}
                {f2b?.available ? `${f2b.jails.length} Jail (${totalBanned} Banned)` : 'N/A'}
              </span>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Segarkan</span>
        </button>
      </div>

      <div className="p-5 space-y-4">
        {feedback && (
          <div
            className={`p-3 rounded-xl font-bold flex items-center justify-between gap-2 border-2 ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-800 dark:text-emerald-300'
                : 'bg-red-50 dark:bg-red-950/50 border-red-500 text-red-700 dark:text-red-300'
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={onClearFeedback}
              className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10"
              aria-label="Tutup pesan"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Manual IP Block Form */}
        <form onSubmit={handleManualSubmit} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={manualIp}
            onChange={(e) => setManualIp(e.target.value)}
            placeholder="Blokir IP manual (contoh: 203.0.113.45)"
            disabled={!canBlockAny || busyKey !== null}
            className="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono text-zinc-900 dark:text-zinc-100 disabled:opacity-50"
          />
          <select
            value={manualMethod}
            onChange={(e) => setManualMethod(e.target.value as 'auto' | 'ufw' | 'fail2ban')}
            disabled={!canBlockAny || busyKey !== null}
            className="px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-bold text-zinc-900 dark:text-zinc-100 disabled:opacity-50"
          >
            <option value="auto">Otomatis</option>
            <option value="ufw" disabled={!ufw?.available}>
              UFW Deny
            </option>
            <option value="fail2ban" disabled={!f2b?.available || f2b.jails.length === 0}>
              Fail2ban Ban
            </option>
          </select>
          <button
            type="submit"
            disabled={!canBlockAny || !manualIp.trim() || busyKey !== null}
            className="neo-btn-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl font-extrabold disabled:opacity-50 whitespace-nowrap"
          >
            <Ban className="w-3.5 h-3.5" />
            <span>{busyKey === `block:${manualIp.trim()}` ? 'Memblokir...' : 'Blokir IP'}</span>
          </button>
        </form>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* UFW Section */}
          <div className="p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-extrabold text-zinc-900 dark:text-zinc-100">
                Aturan Blokir UFW ({denyRules.length} / {ufw?.rules.length ?? 0} total)
              </span>
            </div>
            {!ufw?.available ? (
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {ufw?.error || 'UFW belum terpasang atau membutuhkan izin root/sudo.'}
              </p>
            ) : (ufw.rules ?? []).length === 0 ? (
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {ufw.active
                  ? 'UFW aktif, belum ada aturan bernomor.'
                  : 'UFW terpasang tetapi sedang nonaktif.'}
              </p>
            ) : (
              <div className="overflow-x-auto max-h-[200px] overflow-y-auto">
                <table className="w-full text-left border-collapse font-mono text-[11px]">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                      <th className="py-1.5 pr-2">#</th>
                      <th className="py-1.5 pr-2">Aksi</th>
                      <th className="py-1.5 pr-2">Dari</th>
                      <th className="py-1.5 pr-2">Ke</th>
                      <th className="py-1.5 text-right">Hapus</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/70 dark:divide-zinc-800">
                    {ufw.rules.map((r) => {
                      const isDeny = r.action.includes('DENY') || r.action.includes('REJECT');
                      const rKey = `unblock:ufw:${r.num}`;
                      return (
                        <tr key={`${r.num}-${r.to}-${r.from}`}>
                          <td className="py-1.5 pr-2 text-zinc-500">{r.num}</td>
                          <td
                            className={`py-1.5 pr-2 font-bold ${
                              isDeny
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {r.action}
                          </td>
                          <td className="py-1.5 pr-2 font-bold text-zinc-900 dark:text-zinc-100">
                            {r.from}
                          </td>
                          <td className="py-1.5 pr-2 text-zinc-600 dark:text-zinc-400">
                            {r.to}
                          </td>
                          <td className="py-1.5 text-right">
                            {isDeny && (
                              <button
                                type="button"
                                disabled={busyKey !== null}
                                onClick={() =>
                                  void onUnblockIp({
                                    ip: r.from,
                                    method: 'ufw',
                                    ruleNum: r.num,
                                  })
                                }
                                title="Hapus aturan blokir ini"
                                className="p-1 rounded hover:bg-red-100 dark:hover:bg-red-950/60 text-red-600 dark:text-red-400 disabled:opacity-50"
                              >
                                <Trash2
                                  className={`w-3.5 h-3.5 ${busyKey === rKey ? 'animate-pulse' : ''}`}
                                />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Fail2ban Section */}
          <div className="p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-2.5">
            <span className="font-extrabold text-zinc-900 dark:text-zinc-100 block">
              Jail &amp; Banlist Fail2ban
            </span>
            {!f2b?.available ? (
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {f2b?.error || 'Fail2ban belum terpasang atau membutuhkan izin root/sudo.'}
              </p>
            ) : f2b.jails.length === 0 ? (
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Fail2ban berjalan tetapi belum ada jail aktif.
              </p>
            ) : (
              <div className="space-y-2.5 max-h-[200px] overflow-y-auto">
                {f2b.jails.map((jail) => (
                  <div
                    key={jail.name}
                    className="p-2.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-zinc-950 dark:text-zinc-100">
                        {jail.name}
                      </span>
                      <span className="text-[11px] font-mono text-zinc-500">
                        Banned: <b className="text-red-600 dark:text-red-400">{jail.currentlyBanned}</b> · Gagal: {jail.currentlyFailed}
                      </span>
                    </div>
                    {jail.bannedIps.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {jail.bannedIps.map((ip) => (
                          <button
                            key={`${jail.name}-${ip}`}
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() =>
                              void onUnblockIp({ ip, method: 'fail2ban', jail: jail.name })
                            }
                            title={`Klik untuk unban ${ip} dari jail ${jail.name}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-400/50 font-mono text-[10px] font-bold hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-400 transition-colors disabled:opacity-50"
                          >
                            <span>{ip}</span>
                            <Unlock className="w-2.5 h-2.5" />
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-zinc-500">Tidak ada IP yang sedang di-ban.</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
