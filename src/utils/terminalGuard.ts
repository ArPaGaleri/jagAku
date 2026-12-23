const DANGEROUS_COMMAND_RULES: { pattern: RegExp; reason: string }[] = [
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?rm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+|--recursive\s+|--force\s+)*(?:--no-preserve-root(?:\s|$)|\/(?:\*|\s|$)|\/(?:etc|usr|bin|sbin|boot|lib|lib64|dev|proc|sys|root)(?:\/\*?|\*)?(?=\s|$))/i,
    reason: 'Penghapusan direktori sistem kritis atau root filesystem (rm)',
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?(?:mkfs(?:\.[a-z0-9]+)?|wipefs|fdisk|parted)\b/i,
    reason: 'Format atau modifikasi tabel partisi disk secara langsung',
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?dd\b[^;\n]*\bof=\/dev\/(?:sd|vd|hd|xvd|nvme|mmcblk|loop)[a-z0-9-]*/i,
    reason: 'Penulisan mentah langsung ke device blok/disk (dd)',
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:sudo\s+)?shred\b[^;\n]*\/dev\//i,
    reason: 'Penghancuran data langsung pada device penyimpanan (shred)',
  },
  {
    pattern: /:\(\)\s*\{[^}]*:\s*\|\s*:[^}]*\}/,
    reason: 'Pola fork bomb yang berisiko membuat server hang',
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?(?:(?:systemctl|service)\s+)?(?:shutdown|poweroff|halt|reboot)\b|(?:^|[;&|]\s*)(?:sudo\s+)?init\s+[06]\b/i,
    reason: 'Perintah mematikan atau me-restart server dari jarak jauh',
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?(?:chmod|chown)\s+(?:-[a-zA-Z]*R[a-zA-Z]*\s+)?[^\s]+\s+\/(?:\*|\s|$)/i,
    reason: 'Perubahan kepemilikan/izin rekursif pada root filesystem (/)',
  },
];

export function detectDangerousCommand(rawCommand: string): { reason: string } | null {
  const normalized = rawCommand.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.startsWith('#')) return null;

  for (const rule of DANGEROUS_COMMAND_RULES) {
    if (rule.pattern.test(normalized)) {
      return { reason: rule.reason };
    }
  }
  return null;
}
