import { execFile } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';
import type {
  Fail2banJailInfo,
  FirewallRuleInfo,
  FirewallStatusSnapshot,
} from '../src/types/system.ts';
import { recordServerActivity } from './auditService.ts';

const execFileAsync = promisify(execFile);

const JAIL_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;

export function validateBlockableIp(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Alamat IP wajib diisi.');
  }
  const ip = raw.trim().replace(/^::ffff:/, '');
  const version = net.isIP(ip);
  if (version === 0) {
    throw new Error('Format alamat IP tidak valid (gunakan IPv4 atau IPv6 valid).');
  }
  if (version === 4) {
    if (ip.startsWith('127.') || ip === '0.0.0.0') {
      throw new Error('Alamat loopback atau 0.0.0.0 tidak boleh diblokir.');
    }
  } else if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') {
      throw new Error('Alamat IPv6 loopback atau :: tidak boleh diblokir.');
    }
  }
  return ip;
}

function validateJailName(raw: unknown): string {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean || !JAIL_NAME_REGEX.test(clean)) {
    throw new Error('Nama jail Fail2ban tidak valid.');
  }
  return clean;
}

async function runBin(
  cmd: string,
  args: string[],
  timeout = 4000
): Promise<{ ok: boolean; stdout: string; stderr: string; notFound?: boolean; permissionDenied?: boolean }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout,
      env: { ...process.env, LC_ALL: 'C' },
    });
    return { ok: true, stdout: stdout || '', stderr: stderr || '' };
  } catch (err) {
    const e = err as { code?: string | number; stdout?: string; stderr?: string; message?: string };
    const stderr = String(e.stderr || '');
    const msg = `${stderr} ${e.message || ''}`.toLowerCase();
    const notFound = e.code === 'ENOENT';
    const permissionDenied =
      msg.includes('permission denied') ||
      msg.includes('need to be root') ||
      msg.includes('must be root') ||
      msg.includes('operation not permitted') ||
      msg.includes('socket') && msg.includes('denied');
    return {
      ok: false,
      stdout: String(e.stdout || ''),
      stderr: stderr || String(e.message || ''),
      notFound,
      permissionDenied,
    };
  }
}

function parseUfwStatus(stdout: string): {
  active: boolean;
  defaultPolicy?: string;
  rules: FirewallRuleInfo[];
} {
  const lines = stdout.split('\n');
  const active = /status:\s*active/i.test(stdout);
  const rules: FirewallRuleInfo[] = [];

  for (const line of lines) {
    const m = line.match(/^\[\s*(\d+)\]\s+(.+?)\s+(ALLOW IN|ALLOW OUT|ALLOW FWD|ALLOW|DENY IN|DENY OUT|DENY FWD|DENY|REJECT IN|REJECT OUT|REJECT|LIMIT IN|LIMIT)\s+(.+)$/i);
    if (!m) continue;
    const num = Number.parseInt(m[1], 10);
    const to = m[2].trim();
    const action = m[3].trim().toUpperCase();
    const fromRaw = m[4].trim().replace(/\s+#.*$/, '');
    const isIpv6 = /\(v6\)/i.test(to) || /\(v6\)/i.test(fromRaw);
    const from = fromRaw.replace(/\(v6\)/gi, '').trim();
    const cleanTo = to.replace(/\(v6\)/gi, '').trim();
    rules.push({
      num,
      to: cleanTo,
      action,
      from,
      ipv6: isIpv6,
    });
  }

  return { active, rules };
}

async function readUfwStatus(): Promise<FirewallStatusSnapshot['ufw']> {
  const res = await runBin('ufw', ['status', 'numbered']);
  if (!res.ok) {
    return {
      available: false,
      active: false,
      rules: [],
      error: res.notFound
        ? 'UFW tidak terpasang di server ini.'
        : res.permissionDenied
        ? 'Akses UFW membutuhkan hak root/sudo.'
        : res.stderr.trim().slice(0, 180) || 'Gagal membaca status UFW.',
    };
  }

  const parsed = parseUfwStatus(res.stdout);
  return {
    available: true,
    active: parsed.active,
    rules: parsed.rules,
  };
}

async function readFail2banStatus(): Promise<FirewallStatusSnapshot['fail2ban']> {
  const res = await runBin('fail2ban-client', ['status']);
  if (!res.ok) {
    return {
      available: false,
      jails: [],
      error: res.notFound
        ? 'Fail2ban tidak terpasang di server ini.'
        : res.permissionDenied
        ? 'Akses fail2ban-client membutuhkan hak root/sudo.'
        : /failed to access socket/i.test(res.stderr)
        ? 'Layanan Fail2ban sedang tidak aktif atau socket tidak dapat diakses.'
        : res.stderr.trim().slice(0, 180) || 'Gagal membaca status Fail2ban.',
    };
  }

  const jailLineMatch = res.stdout.match(/Jail list:\s*(.+)/i);
  const jailNames = jailLineMatch
    ? jailLineMatch[1]
        .split(',')
        .map((s) => s.trim())
        .filter((s) => JAIL_NAME_REGEX.test(s))
        .slice(0, 12)
    : [];

  const jails: Fail2banJailInfo[] = [];
  for (const name of jailNames) {
    const jRes = await runBin('fail2ban-client', ['status', name]);
    if (!jRes.ok) continue;
    const out = jRes.stdout;
    const curFailed = Number(out.match(/Currently failed:\s*(\d+)/i)?.[1] ?? 0);
    const totalFailed = Number(out.match(/Total failed:\s*(\d+)/i)?.[1] ?? 0);
    const curBanned = Number(out.match(/Currently banned:\s*(\d+)/i)?.[1] ?? 0);
    const totalBanned = Number(out.match(/Total banned:\s*(\d+)/i)?.[1] ?? 0);
    const bannedLine = out.match(/Banned IP list:\s*(.+)/i)?.[1] ?? '';
    const bannedIps = bannedLine
      .trim()
      .split(/\s+/)
      .filter((ip) => net.isIP(ip) !== 0)
      .slice(0, 100);

    jails.push({
      name,
      currentlyFailed: curFailed,
      totalFailed,
      currentlyBanned: curBanned,
      totalBanned,
      bannedIps,
    });
  }

  return {
    available: true,
    jails,
  };
}

export async function getLocalFirewallStatus(): Promise<FirewallStatusSnapshot> {
  const [ufw, fail2ban] = await Promise.all([readUfwStatus(), readFail2banStatus()]);
  const blockedSet = new Set<string>();

  for (const r of ufw.rules) {
    if ((r.action.includes('DENY') || r.action.includes('REJECT')) && net.isIP(r.from) !== 0) {
      blockedSet.add(r.from);
    }
  }
  for (const jail of fail2ban.jails) {
    for (const ip of jail.bannedIps) {
      blockedSet.add(ip);
    }
  }

  return {
    ufw,
    fail2ban,
    blockedIps: Array.from(blockedSet),
    checkedAt: new Date().toISOString(),
  };
}

export async function blockIpAddress(
  rawIp: unknown,
  opts: {
    method?: 'auto' | 'ufw' | 'fail2ban';
    jail?: string;
    actor?: { user?: string; sourceIp?: string };
  }
): Promise<{ ok: boolean; method: 'ufw' | 'fail2ban'; ip: string; jail?: string; message: string }> {
  const ip = validateBlockableIp(rawIp);
  const callerIp = opts.actor?.sourceIp?.replace(/^::ffff:/, '').trim();
  if (callerIp && callerIp === ip) {
    throw new Error('Tidak dapat memblokir alamat IP koneksi Anda sendiri.');
  }

  const status = await getLocalFirewallStatus();
  const preferred = opts.method ?? 'auto';

  let chosen: 'ufw' | 'fail2ban' | null = null;
  if (preferred === 'ufw') {
    if (!status.ufw.available) {
      throw new Error(status.ufw.error || 'UFW tidak tersedia di server ini.');
    }
    chosen = 'ufw';
  } else if (preferred === 'fail2ban') {
    if (!status.fail2ban.available || status.fail2ban.jails.length === 0) {
      throw new Error(status.fail2ban.error || 'Fail2ban tidak memiliki jail aktif.');
    }
    chosen = 'fail2ban';
  } else {
    if (status.ufw.available && status.ufw.active) {
      chosen = 'ufw';
    } else if (status.fail2ban.available && status.fail2ban.jails.length > 0) {
      chosen = 'fail2ban';
    } else if (status.ufw.available) {
      chosen = 'ufw';
    }
  }

  if (!chosen) {
    throw new Error(
      'Tidak ada firewall UFW maupun Fail2ban yang aktif/dapat diakses di server ini.'
    );
  }

  if (chosen === 'ufw') {
    const res = await runBin('ufw', ['insert', '1', 'deny', 'from', ip, 'to', 'any']);
    if (!res.ok) {
      throw new Error(res.stderr.trim() || `Gagal memblokir ${ip} melalui UFW.`);
    }
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Server Lokal',
      category: 'system',
      action: 'firewall_block_ip',
      description: `Memblokir IP ${ip} menggunakan firewall UFW`,
      user: opts.actor?.user || 'Admin',
      sourceIp: callerIp || 'Panel Web',
    });
    return {
      ok: true,
      method: 'ufw',
      ip,
      message: `IP ${ip} berhasil diblokir melalui UFW.`,
    };
  }

  const targetJail = opts.jail
    ? validateJailName(opts.jail)
    : status.fail2ban.jails.find((j) => j.name === 'sshd')?.name ?? status.fail2ban.jails[0].name;
  const res = await runBin('fail2ban-client', ['set', targetJail, 'banip', ip]);
  if (!res.ok) {
    throw new Error(res.stderr.trim() || `Gagal memblokir ${ip} di jail Fail2ban "${targetJail}".`);
  }
  void recordServerActivity({
    nodeId: 'local-node',
    nodeName: 'Server Lokal',
    category: 'system',
    action: 'fail2ban_ban_ip',
    description: `Memblokir IP ${ip} melalui Fail2ban (jail: ${targetJail})`,
    user: opts.actor?.user || 'Admin',
    sourceIp: callerIp || 'Panel Web',
  });
  return {
    ok: true,
    method: 'fail2ban',
    ip,
    jail: targetJail,
    message: `IP ${ip} berhasil di-ban melalui Fail2ban (jail: ${targetJail}).`,
  };
}

export async function unblockIpAddress(
  rawIp: unknown,
  opts: {
    method: 'ufw' | 'fail2ban';
    jail?: string;
    ruleNum?: number;
    actor?: { user?: string; sourceIp?: string };
  }
): Promise<{ ok: boolean; message: string }> {
  const callerIp = opts.actor?.sourceIp?.replace(/^::ffff:/, '').trim();

  if (opts.method === 'fail2ban') {
    const ip = validateBlockableIp(rawIp);
    const jail = validateJailName(opts.jail || 'sshd');
    const res = await runBin('fail2ban-client', ['set', jail, 'unbanip', ip]);
    if (!res.ok) {
      throw new Error(res.stderr.trim() || `Gagal membuka blokir ${ip} di jail "${jail}".`);
    }
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Server Lokal',
      category: 'system',
      action: 'fail2ban_unban_ip',
      description: `Membuka blokir IP ${ip} dari Fail2ban (jail: ${jail})`,
      user: opts.actor?.user || 'Admin',
      sourceIp: callerIp || 'Panel Web',
    });
    return {
      ok: true,
      message: `IP ${ip} berhasil di-unban dari Fail2ban (${jail}).`,
    };
  }

  // UFW unblock either by validated ruleNum or by IP deny rule
  if (typeof opts.ruleNum === 'number' && Number.isInteger(opts.ruleNum) && opts.ruleNum > 0) {
    const res = await runBin('ufw', ['--force', 'delete', String(opts.ruleNum)]);
    if (!res.ok) {
      throw new Error(res.stderr.trim() || `Gagal menghapus aturan UFW #${opts.ruleNum}.`);
    }
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: 'Server Lokal',
      category: 'system',
      action: 'firewall_unblock_rule',
      description: `Menghapus aturan firewall UFW #${opts.ruleNum}`,
      user: opts.actor?.user || 'Admin',
      sourceIp: callerIp || 'Panel Web',
    });
    return {
      ok: true,
      message: `Aturan UFW #${opts.ruleNum} berhasil dihapus.`,
    };
  }

  const ip = validateBlockableIp(rawIp);
  const res = await runBin('ufw', ['--force', 'delete', 'deny', 'from', ip, 'to', 'any']);
  if (!res.ok) {
    throw new Error(res.stderr.trim() || `Gagal membuka blokir IP ${ip} dari UFW.`);
  }
  void recordServerActivity({
    nodeId: 'local-node',
    nodeName: 'Server Lokal',
    category: 'system',
    action: 'firewall_unblock_ip',
    description: `Membuka blokir IP ${ip} dari firewall UFW`,
    user: opts.actor?.user || 'Admin',
    sourceIp: callerIp || 'Panel Web',
  });
  return {
    ok: true,
    message: `Blokir IP ${ip} berhasil dihapus dari UFW.`,
  };
}
