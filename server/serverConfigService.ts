import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  DockerComposeFile,
  LogViewerResponse,
  NginxConfigFile,
  NginxConfigScope,
  NginxDiscoveredDir,
  NginxTestResult,
  Pm2ProcessItem,
  RemoteContainerMetric,
  ServerToolsSnapshot,
} from '../src/types/system.ts';
import { getContainerLogs, listContainers, toRemoteContainerMetric } from './dockerService.ts';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const TOOLS_DIR = path.join(DATA_DIR, 'server-configs');
const LOCAL_NGINX_DIR = path.join(TOOLS_DIR, 'nginx');
const LOCAL_NGINX_VHOST_DIR = path.join(LOCAL_NGINX_DIR, 'vhost');
const LOCAL_NGINX_SETTINGS_FILE = path.join(TOOLS_DIR, 'nginx-settings.json');
const LOCAL_COMPOSE_DIR = path.join(TOOLS_DIR, 'compose');
const LOCAL_COMPOSE_SETTINGS_FILE = path.join(TOOLS_DIR, 'compose-settings.json');
const LOCAL_LOGS_DIR = path.join(TOOLS_DIR, 'logs');
const LOCAL_PM2_FILE = path.join(TOOLS_DIR, 'pm2.json');
const LOCAL_ECOSYSTEM_FILE = path.join(TOOLS_DIR, 'ecosystem.config.json');
const LOCAL_PM2_LOGS_DIR = path.join(TOOLS_DIR, 'pm2-logs');

const SAFE_CONFIG_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;
const SAFE_PM2_TARGET_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,64}$/;

const SYSTEM_NGINX_ROOTS: { scope: NginxConfigScope; dir: string }[] = [
  { scope: 'vhost', dir: '/etc/nginx/vhost' },
  { scope: 'vhost', dir: '/etc/nginx/vhosts' },
  { scope: 'sites-enabled', dir: '/etc/nginx/sites-enabled' },
  { scope: 'sites-available', dir: '/etc/nginx/sites-available' },
  { scope: 'conf.d', dir: '/etc/nginx/conf.d' },
];

const ALLOWED_NGINX_DIR_PREFIXES = [
  '/etc/nginx',
  '/etc/openresty',
  '/etc/angie',
  '/usr/local/nginx',
  '/usr/local/openresty',
  '/www/server',
  '/opt/nginx',
  '/srv',
  '/var/www',
  '/home',
];

const BLOCKED_SYSTEM_PATHS = [
  '/etc/shadow',
  '/etc/passwd',
  '/etc/ssh',
  '/etc/ssl/private',
  '/etc/sudoers',
  '/root',
  '/proc',
  '/sys',
  '/dev',
  '/boot',
  '/bin',
  '/sbin',
  '/lib',
  '/lib64',
  '/usr/bin',
  '/usr/sbin',
  '/var/log',
  '/var/run',
  '/run',
];

const IGNORED_INCLUDE_NAMES = new Set([
  'mime.types',
  'fastcgi_params',
  'uwsgi_params',
  'scgi_params',
  'proxy_params',
  'koi-utf',
  'koi-win',
  'win-utf',
  'naxsi_core.rules',
]);

export function isValidSafeConfigName(name: string): boolean {
  if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) return false;
  return SAFE_CONFIG_NAME_REGEX.test(name);
}

export function isValidPm2Target(name: string): boolean {
  if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) return false;
  return SAFE_PM2_TARGET_REGEX.test(name);
}

export function normalizeNginxDirPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 180) {
    throw new Error('Path direktori Nginx harus 1–180 karakter.');
  }
  if (
    !trimmed.startsWith('/') ||
    trimmed.includes('..') ||
    trimmed.includes('*') ||
    trimmed.includes('?') ||
    trimmed.includes('\0') ||
    trimmed.includes('\\') ||
    /[\s"'`;|&$]/.test(trimmed)
  ) {
    throw new Error('Path direktori Nginx tidak valid atau mengandung karakter terlarang.');
  }
  const normalized = path.posix.normalize(trimmed).replace(/\/+$/, '');
  if (!normalized || normalized === '/') {
    throw new Error('Path root "/" tidak diizinkan.');
  }
  return normalized;
}

export function isAllowedNginxDir(dirPath: string): boolean {
  let normalized: string;
  try {
    normalized = normalizeNginxDirPath(dirPath);
  } catch {
    return false;
  }
  for (const blocked of BLOCKED_SYSTEM_PATHS) {
    if (normalized === blocked || normalized.startsWith(blocked + '/')) {
      return false;
    }
  }
  if (normalized === LOCAL_NGINX_DIR || normalized.startsWith(LOCAL_NGINX_DIR + path.sep)) {
    return true;
  }
  return ALLOWED_NGINX_DIR_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(prefix + '/')
  );
}

function inferScopeForDir(dir: string, source: 'default' | 'include' | 'custom'): NginxConfigScope {
  const low = dir.toLowerCase();
  if (low.endsWith('/vhost') || low.endsWith('/vhosts') || low.includes('/vhost/')) return 'vhost';
  if (low.endsWith('/sites-enabled')) return 'sites-enabled';
  if (low.endsWith('/sites-available')) return 'sites-available';
  if (low.endsWith('/conf.d')) return 'conf.d';
  if (source === 'custom') return 'custom';
  if (source === 'include') return 'include';
  return 'local';
}

function encodeDirId(dir: string): string {
  return Buffer.from(dir, 'utf8').toString('base64url');
}

function decodeDirId(encoded: string): string | null {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
    return Buffer.from(encoded, 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

interface ParsedIncludeRoot {
  dir: string;
  scope: NginxConfigScope;
  source: 'include';
  exactFile?: string;
}

function parseNginxIncludeDirs(nginxConfContent: string): ParsedIncludeRoot[] {
  const results: ParsedIncludeRoot[] = [];
  const seen = new Set<string>();
  const stripped = nginxConfContent
    .split('\n')
    .map((line) => line.replace(/#.*$/, ''))
    .join('\n');

  const regex = /\binclude\s+([^;\n]+);/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(stripped)) !== null) {
    const rawTarget = match[1].trim().replace(/^['"]|['"]$/g, '');
    if (!rawTarget) continue;

    const resolved = rawTarget.startsWith('/')
      ? path.posix.normalize(rawTarget)
      : path.posix.resolve('/etc/nginx', rawTarget);

    const baseName = path.posix.basename(resolved);
    if (IGNORED_INCLUDE_NAMES.has(baseName)) continue;
    if (resolved.includes('/modules-enabled/') || resolved.includes('/snippets/')) continue;

    const hasGlob = resolved.includes('*') || resolved.includes('?');
    const dir = hasGlob
      ? path.posix.dirname(resolved.split(/[*?]/)[0].replace(/\/+$/, '') + '/placeholder')
      : path.posix.dirname(resolved);
    const cleanDir = dir.replace(/\/+$/, '');

    if (!isAllowedNginxDir(cleanDir) || cleanDir === '/etc/nginx') continue;
    if (seen.has(cleanDir)) continue;
    seen.add(cleanDir);

    results.push({
      dir: cleanDir,
      scope: inferScopeForDir(cleanDir, 'include'),
      source: 'include',
      exactFile: !hasGlob && isValidSafeConfigName(baseName) ? baseName : undefined,
    });
  }
  return results;
}

async function readNginxCustomDirs(): Promise<string[]> {
  try {
    const raw = await fs.readFile(LOCAL_NGINX_SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as { customDirs?: unknown };
    if (!Array.isArray(parsed.customDirs)) return [];
    const valid: string[] = [];
    for (const item of parsed.customDirs) {
      if (typeof item !== 'string') continue;
      if (!isAllowedNginxDir(item)) continue;
      const norm = normalizeNginxDirPath(item);
      if (!valid.includes(norm)) valid.push(norm);
    }
    return valid.slice(0, 20);
  } catch {
    return [];
  }
}

async function writeNginxCustomDirs(dirs: string[]): Promise<void> {
  await fs.mkdir(TOOLS_DIR, { recursive: true });
  await fs.writeFile(
    LOCAL_NGINX_SETTINGS_FILE,
    JSON.stringify({ customDirs: dirs }, null, 2),
    'utf8'
  );
}

async function detectSystemNginx(): Promise<boolean> {
  try {
    await fs.access('/etc/nginx/nginx.conf');
    await execFileAsync('nginx', ['-v'], { timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

async function detectSystemPm2(): Promise<boolean> {
  try {
    await execFileAsync('pm2', ['-v'], { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

async function ensureLocalToolsSeeded(): Promise<void> {
  await fs.mkdir(LOCAL_NGINX_DIR, { recursive: true });
  await fs.mkdir(LOCAL_NGINX_VHOST_DIR, { recursive: true });
  await fs.mkdir(LOCAL_LOGS_DIR, { recursive: true });
  await fs.mkdir(LOCAL_PM2_LOGS_DIR, { recursive: true });

  const mainConfPath = path.join(LOCAL_NGINX_DIR, 'nginx.conf');
  try {
    await fs.access(mainConfPath);
    const existingMain = await fs.readFile(mainConfPath, 'utf8');
    if (
      existingMain.includes('include /etc/nginx/sites-enabled/*;') &&
      !existingMain.includes('/etc/nginx/vhost')
    ) {
      await fs.writeFile(
        mainConfPath,
        existingMain.replace(
          'include /etc/nginx/sites-enabled/*;',
          'include /etc/nginx/sites-enabled/*;\n    include /etc/nginx/vhost/*.conf;'
        ),
        'utf8'
      );
    }
  } catch {
    await fs.writeFile(
      mainConfPath,
      `user www-data;
worker_processes auto;
pid /run/nginx.pid;

events {
    worker_connections 1024;
}

http {
    sendfile on;
    tcp_nopush on;
    keepalive_timeout 65;
    include /etc/nginx/mime.types;
    default_type application/octet-stream;

    access_log /var/log/nginx/access.log;
    error_log /var/log/nginx/error.log warn;

    gzip on;
    gzip_types text/plain application/json text/css application/javascript;

    include /etc/nginx/conf.d/*.conf;
    include /etc/nginx/sites-enabled/*;
    include /etc/nginx/vhost/*.conf;
}
`,
      'utf8'
    );

    await fs.writeFile(
      path.join(LOCAL_NGINX_DIR, 'jagaku-hub.conf'),
      `server {
    listen 80;
    server_name hub.jagaku.local;

    access_log /var/log/nginx/access.log;
    error_log /var/log/nginx/error.log warn;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
`,
      'utf8'
    );

    await fs.writeFile(
      path.join(LOCAL_NGINX_DIR, 'api-gateway.conf'),
      `upstream api_backend {
    server 127.0.0.1:4100;
    keepalive 16;
}

server {
    listen 443 ssl http2;
    server_name api.jagaku.local;

    location /api/ {
        proxy_pass http://api_backend;
        proxy_connect_timeout 5s;
        proxy_read_timeout 30s;
    }
}
`,
      'utf8'
    );
  }

  const sampleVhostPath = path.join(LOCAL_NGINX_VHOST_DIR, 'domain-utama.conf');
  try {
    await fs.access(sampleVhostPath);
  } catch {
    await fs.writeFile(
      sampleVhostPath,
      `server {
    listen 80;
    server_name app.domainanda.com www.domainanda.com;

    access_log /var/log/nginx/access.log;
    error_log /var/log/nginx/error.log warn;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
`,
      'utf8'
    );
  }

  const accessLogPath = path.join(LOCAL_LOGS_DIR, 'access.log');
  try {
    await fs.access(accessLogPath);
  } catch {
    const now = new Date().toUTCString().replace('GMT', '+0000');
    await fs.writeFile(
      accessLogPath,
      [
        `103.147.22.14 - - [${now}] "GET / HTTP/2.0" 200 4128 "-" "Mozilla/5.0"`,
        `103.147.22.14 - - [${now}] "GET /api/cluster/nodes?range=5m HTTP/2.0" 200 2840 "https://hub.jagaku.local/" "Mozilla/5.0"`,
        `182.253.112.9 - - [${now}] "POST /api/cluster/ingest HTTP/1.1" 200 112 "-" "curl/8.5.0"`,
        `45.83.220.41 - - [${now}] "GET /wp-login.php HTTP/1.1" 404 162 "-" "python-requests/2.31.0"`,
        `103.147.22.14 - - [${now}] "GET /api/docker/containers HTTP/2.0" 200 3412 "https://hub.jagaku.local/" "Mozilla/5.0"`,
        `114.124.210.8 - - [${now}] "GET /api/proxy/stream HTTP/2.0" 502 559 "-" "Mozilla/5.0"`,
        `103.147.22.14 - - [${now}] "POST /api/services/nginx.service/action HTTP/2.0" 200 94 "https://hub.jagaku.local/" "Mozilla/5.0"`,
      ].join('\n') + '\n',
      'utf8'
    );
  }

  const errorLogPath = path.join(LOCAL_LOGS_DIR, 'error.log');
  try {
    await fs.access(errorLogPath);
  } catch {
    const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, '/');
    await fs.writeFile(
      errorLogPath,
      [
        `${stamp} [notice] 1421#1421: using inherited sockets from "6;"`,
        `${stamp} [warn] 1422#1422: *184 an upstream response is buffered to a temporary file /var/cache/nginx/proxy_temp/1/00, client: 103.147.22.14, server: hub.jagaku.local, request: "GET /api/files/download HTTP/2.0"`,
        `${stamp} [error] 1422#1422: *219 connect() failed (111: Connection refused) while connecting to upstream, client: 114.124.210.8, server: api.jagaku.local, request: "GET /api/proxy/stream HTTP/2.0", upstream: "http://127.0.0.1:4100/api/proxy/stream"`,
        `${stamp} [notice] 1421#1421: signal process started`,
      ].join('\n') + '\n',
      'utf8'
    );
  }

  try {
    await fs.access(LOCAL_PM2_FILE);
  } catch {
    const seedApps: Pm2ProcessItem[] = [];
    await fs.writeFile(LOCAL_PM2_FILE, JSON.stringify(seedApps, null, 2), 'utf8');
  }

  try {
    await fs.access(LOCAL_ECOSYSTEM_FILE);
  } catch {
    await fs.writeFile(
      LOCAL_ECOSYSTEM_FILE,
      JSON.stringify(
        {
          apps: [
            {
              name: 'jagaku-hub',
              script: 'server.ts',
              interpreter: 'tsx',
              instances: 1,
              autorestart: true,
              max_memory_restart: '512M',
              env: { NODE_ENV: 'production', PORT: 3000 },
            },
            {
              name: 'api-gateway',
              script: 'dist/gateway.js',
              instances: 2,
              exec_mode: 'cluster',
              autorestart: true,
              max_memory_restart: '350M',
            },
            {
              name: 'telegram-relay',
              script: 'workers/telegram-bot.js',
              instances: 1,
              autorestart: true,
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
  }

  const pm2OutPath = path.join(LOCAL_PM2_LOGS_DIR, 'out.log');
  try {
    await fs.access(pm2OutPath);
  } catch {
    await fs.writeFile(
      pm2OutPath,
      [
        '0|jagaku-hub   | jagAku server listening on http://0.0.0.0:3000',
        '0|jagaku-hub   | Telemetry sampler initialized (2s interval, 1800 samples ring buffer)',
        '1|api-gateway  | Cluster worker #1 ready on 127.0.0.1:4100',
        '2|telegram-rel | Connected to Telegram Bot API polling gateway',
      ].join('\n') + '\n',
      'utf8'
    );
  }

  const pm2ErrPath = path.join(LOCAL_PM2_LOGS_DIR, 'error.log');
  try {
    await fs.access(pm2ErrPath);
  } catch {
    await fs.writeFile(
      pm2ErrPath,
      [
        '1|api-gateway  | [WARN] Slow upstream query (>420ms) on /v1/analytics/rollup',
        '3|backup-sched | [ERROR] Target archive directory /mnt/cold-backup is not mounted (exit code 1)',
      ].join('\n') + '\n',
      'utf8'
    );
  }
}

function validateNginxSyntaxLocal(configs: { name: string; content: string }[]): NginxTestResult {
  const checkedAt = new Date().toISOString();
  const errors: string[] = [];

  for (const cfg of configs) {
    const lines = cfg.content.split('\n');
    let braceBalance = 0;

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const noComment = rawLine.replace(/#.*$/, '').trim();
      if (!noComment) continue;

      for (const ch of noComment) {
        if (ch === '{') braceBalance++;
        if (ch === '}') braceBalance--;
        if (braceBalance < 0) {
          errors.push(`nginx: [emerg] unexpected "}" in /etc/nginx/${cfg.name}:${i + 1}`);
          break;
        }
      }

      if (errors.length > 0) break;

      if (
        !noComment.endsWith('{') &&
        !noComment.endsWith('}') &&
        !noComment.endsWith(';') &&
        !noComment.startsWith('}')
      ) {
        errors.push(
          `nginx: [emerg] directive "${noComment.slice(0, 40)}" is not terminated by ";" in /etc/nginx/${cfg.name}:${i + 1}`
        );
        break;
      }
    }

    if (errors.length === 0 && braceBalance !== 0) {
      errors.push(`nginx: [emerg] unexpected end of file, expecting "}" in /etc/nginx/${cfg.name}`);
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      output: `${errors[0]}\nnginx: configuration file /etc/nginx/nginx.conf test failed`,
      checkedAt,
      mode: 'local',
    };
  }

  return {
    ok: true,
    output:
      'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful',
    checkedAt,
    mode: 'local',
  };
}

export async function runNginxConfigTest(): Promise<NginxTestResult> {
  const hasSystem = await detectSystemNginx();
  if (hasSystem) {
    try {
      const { stdout, stderr } = await execFileAsync('nginx', ['-t'], { timeout: 4000 });
      return {
        ok: true,
        output: [stdout, stderr].filter(Boolean).join('\n').trim() || 'nginx: configuration syntax ok',
        checkedAt: new Date().toISOString(),
        mode: 'system',
      };
    } catch (err) {
      const execErr = err as { stdout?: string; stderr?: string; message?: string };
      const output =
        [execErr.stderr, execErr.stdout].filter(Boolean).join('\n').trim() ||
        execErr.message ||
        'nginx -t failed';
      return {
        ok: false,
        output,
        checkedAt: new Date().toISOString(),
        mode: 'system',
      };
    }
  }

  await ensureLocalToolsSeeded();
  const loaded: { name: string; content: string }[] = [];
  const topEntries = await fs.readdir(LOCAL_NGINX_DIR, { withFileTypes: true });
  for (const entry of topEntries) {
    if (entry.isFile() && entry.name.endsWith('.conf')) {
      const content = await fs.readFile(path.join(LOCAL_NGINX_DIR, entry.name), 'utf8');
      loaded.push({ name: entry.name, content });
    } else if (entry.isDirectory() && isValidSafeConfigName(entry.name)) {
      const subDir = path.join(LOCAL_NGINX_DIR, entry.name);
      const subFiles = await fs.readdir(subDir, { withFileTypes: true });
      for (const sf of subFiles) {
        if (sf.isFile() && sf.name.endsWith('.conf')) {
          const content = await fs.readFile(path.join(subDir, sf.name), 'utf8');
          loaded.push({ name: `${entry.name}/${sf.name}`, content });
        }
      }
    }
  }
  return validateNginxSyntaxLocal(loaded);
}

interface EffectiveNginxRoot {
  virtualDir: string;
  fsDir: string;
  scope: NginxConfigScope;
  source: 'default' | 'include' | 'custom';
  exactFile?: string;
}

function mapVirtualDirToLocalFs(virtualDir: string): string {
  if (virtualDir === '/etc/nginx/conf.d' || virtualDir === '/etc/nginx/sites-enabled') {
    return LOCAL_NGINX_DIR;
  }
  if (virtualDir === '/etc/nginx/vhost' || virtualDir === '/etc/nginx/vhosts') {
    return LOCAL_NGINX_VHOST_DIR;
  }
  const base = path.posix
    .basename(virtualDir)
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .slice(0, 40);
  const hash = encodeDirId(virtualDir).slice(0, 8);
  return path.join(LOCAL_NGINX_DIR, `${base || 'dir'}-${hash}`);
}

async function resolveEffectiveNginxRoots(
  systemMode: boolean,
  mainConfContent: string
): Promise<{ roots: EffectiveNginxRoot[]; customDirs: string[] }> {
  const customDirs = await readNginxCustomDirs();
  const parsedIncludes = parseNginxIncludeDirs(mainConfContent);

  const byVirtualDir = new Map<string, EffectiveNginxRoot>();

  const registerRoot = async (
    virtualDir: string,
    scope: NginxConfigScope,
    source: 'default' | 'include' | 'custom',
    exactFile?: string
  ) => {
    if (!isAllowedNginxDir(virtualDir)) return;
    let fsDir = virtualDir;
    if (!systemMode) {
      let hostHasDir = false;
      try {
        const st = await fs.stat(virtualDir);
        if (st.isDirectory()) hostHasDir = true;
      } catch {
        hostHasDir = false;
      }
      fsDir = hostHasDir ? virtualDir : mapVirtualDirToLocalFs(virtualDir);
    }

    const existing = byVirtualDir.get(virtualDir);
    if (!existing) {
      byVirtualDir.set(virtualDir, { virtualDir, fsDir, scope, source, exactFile });
    } else if (source === 'custom' || (source === 'include' && existing.source === 'default')) {
      byVirtualDir.set(virtualDir, {
        virtualDir,
        fsDir,
        scope: existing.scope === 'vhost' ? 'vhost' : scope,
        source,
        exactFile: exactFile ?? existing.exactFile,
      });
    }
  };

  for (const def of SYSTEM_NGINX_ROOTS) {
    await registerRoot(def.dir, def.scope, 'default');
  }
  for (const inc of parsedIncludes) {
    await registerRoot(inc.dir, inc.scope, 'include', inc.exactFile);
  }
  for (const cdir of customDirs) {
    await registerRoot(cdir, inferScopeForDir(cdir, 'custom'), 'custom');
  }

  return {
    roots: Array.from(byVirtualDir.values()),
    customDirs,
  };
}

export async function listNginxConfigs(): Promise<{
  mode: 'system' | 'local';
  files: NginxConfigFile[];
  discoveredDirs: NginxDiscoveredDir[];
  customDirs: string[];
}> {
  const hasSystem = await detectSystemNginx();
  let mainConfContent = '';
  const files: NginxConfigFile[] = [];

  if (hasSystem) {
    try {
      const mainStat = await fs.stat('/etc/nginx/nginx.conf');
      mainConfContent = await fs.readFile('/etc/nginx/nginx.conf', 'utf8');
      files.push({
        id: 'main:nginx.conf',
        name: 'nginx.conf',
        scope: 'main',
        filePath: '/etc/nginx/nginx.conf',
        sourceLabel: 'Konfigurasi Utama',
        enabled: true,
        sizeBytes: mainStat.size,
        modifiedAt: mainStat.mtime.toISOString(),
        content: mainConfContent,
      });
    } catch {
      mainConfContent = '';
    }
  } else {
    await ensureLocalToolsSeeded();
    try {
      const mainPath = path.join(LOCAL_NGINX_DIR, 'nginx.conf');
      const mainStat = await fs.stat(mainPath);
      mainConfContent = await fs.readFile(mainPath, 'utf8');
      files.push({
        id: 'main:nginx.conf',
        name: 'nginx.conf',
        scope: 'main',
        filePath: '/etc/nginx/nginx.conf',
        sourceLabel: 'Konfigurasi Utama',
        enabled: true,
        sizeBytes: mainStat.size,
        modifiedAt: mainStat.mtime.toISOString(),
        content: mainConfContent,
      });
    } catch {
      mainConfContent = '';
    }
  }

  const { roots, customDirs } = await resolveEffectiveNginxRoots(hasSystem, mainConfContent);
  const discoveredDirs: NginxDiscoveredDir[] = [];
  const seenFileKeys = new Set<string>();

  for (const root of roots) {
    let dirExists = false;
    let fileCount = 0;
    try {
      const dirStat = await fs.stat(root.fsDir);
      if (!dirStat.isDirectory()) {
        discoveredDirs.push({ path: root.virtualDir, source: root.source, exists: false, fileCount: 0 });
        continue;
      }
      dirExists = true;
      const names = await fs.readdir(root.fsDir);
      for (const name of names) {
        if (!isValidSafeConfigName(name)) continue;
        if (name === 'nginx.conf' && root.fsDir === LOCAL_NGINX_DIR) continue;
        if (root.exactFile && name !== root.exactFile) continue;

        const abs = path.resolve(root.fsDir, name);
        if (!abs.startsWith(root.fsDir + path.sep)) continue;

        try {
          const real = await fs.realpath(abs);
          const realDir = path.dirname(real);
          if (!isAllowedNginxDir(realDir)) continue;
        } catch {
          continue;
        }

        const st = await fs.stat(abs);
        if (!st.isFile() || st.size > 512 * 1024) continue;
        const dedupeKey = `${root.fsDir}:${name}`;
        fileCount++;
        if (seenFileKeys.has(dedupeKey)) continue;
        seenFileKeys.add(dedupeKey);

        const content = await fs.readFile(abs, 'utf8');
        files.push({
          id: `dir:${encodeDirId(root.virtualDir)}:${name}`,
          name,
          scope: root.scope,
          filePath: `${root.virtualDir}/${name}`,
          sourceLabel:
            root.source === 'include'
              ? 'Include dari nginx.conf'
              : root.source === 'custom'
              ? 'Folder Kustom'
              : root.scope === 'vhost'
              ? 'Folder Vhost'
              : root.scope,
          enabled: root.scope !== 'sites-available',
          sizeBytes: st.size,
          modifiedAt: st.mtime.toISOString(),
          content,
        });
      }
    } catch {
      dirExists = false;
    }

    discoveredDirs.push({
      path: root.virtualDir,
      source: root.source,
      exists: dirExists,
      fileCount,
    });
  }

  return {
    mode: hasSystem ? 'system' : 'local',
    files: files.slice(0, 80),
    discoveredDirs,
    customDirs,
  };
}

async function resolveNginxWriteTarget(fileId: string, systemMode: boolean): Promise<string> {
  if (fileId === 'main:nginx.conf') {
    return systemMode ? '/etc/nginx/nginx.conf' : path.join(LOCAL_NGINX_DIR, 'nginx.conf');
  }

  let mainConfContent = '';
  try {
    mainConfContent = await fs.readFile(
      systemMode ? '/etc/nginx/nginx.conf' : path.join(LOCAL_NGINX_DIR, 'nginx.conf'),
      'utf8'
    );
  } catch {
    mainConfContent = '';
  }
  const { roots } = await resolveEffectiveNginxRoots(systemMode, mainConfContent);

  if (fileId.startsWith('dir:')) {
    const rest = fileId.slice(4);
    const sepIdx = rest.indexOf(':');
    if (sepIdx <= 0) {
      throw new Error('ID berkas konfigurasi Nginx tidak valid.');
    }
    const encodedDir = rest.slice(0, sepIdx);
    const fileName = rest.slice(sepIdx + 1);
    const decodedDir = decodeDirId(encodedDir);
    if (!decodedDir || !isValidSafeConfigName(fileName)) {
      throw new Error('Nama atau path berkas konfigurasi Nginx tidak valid.');
    }
    const matchedRoot = roots.find((r) => r.virtualDir === decodedDir);
    if (!matchedRoot || !isAllowedNginxDir(matchedRoot.virtualDir)) {
      throw new Error('Direktori konfigurasi Nginx tidak terdaftar atau ditolak.');
    }
    const abs = path.resolve(matchedRoot.fsDir, fileName);
    if (!abs.startsWith(matchedRoot.fsDir + path.sep)) {
      throw new Error('Akses path di luar direktori konfigurasi Nginx ditolak.');
    }
    return abs;
  }

  // Legacy scope:filename fallback
  const [scope, ...rest] = fileId.split(':');
  const fileName = rest.join(':');
  if (!isValidSafeConfigName(fileName)) {
    throw new Error('Nama berkas konfigurasi Nginx tidak valid.');
  }

  if (!systemMode || scope === 'local') {
    const base = scope === 'vhost' ? LOCAL_NGINX_VHOST_DIR : LOCAL_NGINX_DIR;
    const abs = path.resolve(base, fileName);
    if (!abs.startsWith(base + path.sep)) {
      throw new Error('Akses path di luar direktori konfigurasi Nginx ditolak.');
    }
    return abs;
  }

  const root = SYSTEM_NGINX_ROOTS.find((r) => r.scope === scope);
  if (!root) {
    throw new Error('Scope direktori Nginx tidak valid.');
  }
  const abs = path.resolve(root.dir, fileName);
  if (!abs.startsWith(root.dir + path.sep)) {
    throw new Error('Akses path di luar direktori konfigurasi Nginx ditolak.');
  }
  return abs;
}

export async function addCustomNginxDir(dirPath: string): Promise<{ customDirs: string[] }> {
  const normalized = normalizeNginxDirPath(dirPath);
  if (!isAllowedNginxDir(normalized)) {
    throw new Error(
      'Path tidak diizinkan. Gunakan direktori konfigurasi web server seperti /etc/nginx/vhost, /www/server/panel/vhost/nginx, /usr/local/nginx/conf/vhost, dll.'
    );
  }
  const current = await readNginxCustomDirs();
  if (!current.includes(normalized)) {
    current.push(normalized);
    await writeNginxCustomDirs(current.slice(0, 20));
  }
  return { customDirs: current };
}

export async function removeCustomNginxDir(dirPath: string): Promise<{ customDirs: string[] }> {
  const normalized = normalizeNginxDirPath(dirPath);
  const current = await readNginxCustomDirs();
  const next = current.filter((d) => d !== normalized);
  await writeNginxCustomDirs(next);
  return { customDirs: next };
}

export async function createNginxConfigFile(
  dirPath: string,
  fileNameRaw: string,
  content?: string
): Promise<{ fileId: string; testResult: NginxTestResult }> {
  const normalizedDir = normalizeNginxDirPath(dirPath);
  if (!isAllowedNginxDir(normalizedDir)) {
    throw new Error('Direktori target Nginx tidak diizinkan.');
  }
  let fileName = fileNameRaw.trim();
  if (!fileName.endsWith('.conf') && !fileName.includes('.')) {
    fileName = `${fileName}.conf`;
  }
  if (!isValidSafeConfigName(fileName) || fileName === 'nginx.conf') {
    throw new Error('Nama file config tidak valid (gunakan huruf, angka, titik, -, _).');
  }

  const hasSystem = await detectSystemNginx();
  let mainConfContent = '';
  try {
    mainConfContent = await fs.readFile(
      hasSystem ? '/etc/nginx/nginx.conf' : path.join(LOCAL_NGINX_DIR, 'nginx.conf'),
      'utf8'
    );
  } catch {
    mainConfContent = '';
  }
  const { roots } = await resolveEffectiveNginxRoots(hasSystem, mainConfContent);
  const matched = roots.find((r) => r.virtualDir === normalizedDir);
  if (!matched) {
    throw new Error('Tambahkan folder ke daftar sumber Nginx terlebih dahulu sebelum membuat file baru.');
  }

  await fs.mkdir(matched.fsDir, { recursive: true });
  const abs = path.resolve(matched.fsDir, fileName);
  if (!abs.startsWith(matched.fsDir + path.sep)) {
    throw new Error('Akses path di luar direktori konfigurasi Nginx ditolak.');
  }
  try {
    await fs.access(abs);
    throw new Error(`File "${fileName}" sudah ada di ${normalizedDir}.`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }

  const domainHint = fileName.replace(/\.conf$/, '');
  const initialContent =
    typeof content === 'string' && content.trim()
      ? content
      : `server {\n    listen 80;\n    server_name ${domainHint};\n\n    access_log /var/log/nginx/access.log;\n    error_log /var/log/nginx/error.log warn;\n\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n    }\n}\n`;

  await fs.writeFile(abs, initialContent, 'utf8');
  const testResult = await runNginxConfigTest();
  return {
    fileId: `dir:${encodeDirId(matched.virtualDir)}:${fileName}`,
    testResult,
  };
}

export async function saveNginxConfigFile(
  fileId: string,
  content: string
): Promise<{ testResult: NginxTestResult }> {
  if (typeof content !== 'string' || content.length > 256 * 1024) {
    throw new Error('Isi konfigurasi terlalu besar atau tidak valid.');
  }
  const hasSystem = await detectSystemNginx();
  const targetPath = await resolveNginxWriteTarget(fileId, hasSystem);
  await fs.writeFile(targetPath, content, 'utf8');
  const testResult = await runNginxConfigTest();
  return { testResult };
}

export async function reloadNginxService(): Promise<NginxTestResult> {
  const test = await runNginxConfigTest();
  if (!test.ok) {
    throw new Error(`Reload dibatalkan karena cek config gagal:\n${test.output}`);
  }
  const hasSystem = await detectSystemNginx();
  if (hasSystem) {
    await execFileAsync('nginx', ['-s', 'reload'], { timeout: 4000 });
  }
  return test;
}

function summarizeAccessStats(lines: string[]): Record<string, number> {
  const counts: Record<string, number> = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  for (const line of lines) {
    const match = line.match(/"\s+(\d{3})\s+/);
    if (match) {
      const code = Number(match[1]);
      if (code >= 200 && code < 300) counts['2xx']++;
      else if (code >= 300 && code < 400) counts['3xx']++;
      else if (code >= 400 && code < 500) counts['4xx']++;
      else if (code >= 500 && code < 600) counts['5xx']++;
    }
  }
  return counts;
}

function summarizeErrorStats(lines: string[]): Record<string, number> {
  const counts: Record<string, number> = { error: 0, warn: 0, notice: 0 };
  for (const line of lines) {
    const low = line.toLowerCase();
    if (low.includes('[error]') || low.includes('[emerg]') || low.includes('[crit]') || low.includes('error')) {
      counts.error++;
    } else if (low.includes('[warn]') || low.includes('warn')) {
      counts.warn++;
    } else {
      counts.notice++;
    }
  }
  return counts;
}

export async function readServerLogs(params: {
  source: 'nginx-access' | 'nginx-error' | 'pm2-out' | 'pm2-err' | 'docker';
  linesLimit?: number;
  query?: string;
  appName?: string;
}): Promise<LogViewerResponse> {
  if (params.source === 'docker') {
    return readDockerContainerLogs({
      container: params.appName,
      linesLimit: params.linesLimit,
      query: params.query,
    });
  }

  await ensureLocalToolsSeeded();
  const limit = Math.max(20, Math.min(500, Number(params.linesLimit) || 120));
  const filterQ = (params.query ?? '').trim().toLowerCase();

  let absPath = '';
  let pathLabel = '';

  if (params.source === 'nginx-access' || params.source === 'nginx-error') {
    const fileName = params.source === 'nginx-access' ? 'access.log' : 'error.log';
    const sysPath = `/var/log/nginx/${fileName}`;
    try {
      await fs.access(sysPath);
      absPath = sysPath;
      pathLabel = sysPath;
    } catch {
      absPath = path.join(LOCAL_LOGS_DIR, fileName);
      pathLabel = `/var/log/nginx/${fileName} (Lokal)`;
    }
  } else {
    const safeApp =
      params.appName && isValidPm2Target(params.appName) ? params.appName : '';
    const pm2LogsDir = path.join(os.homedir(), '.pm2', 'logs');
    const suffix = params.source === 'pm2-out' ? 'out.log' : 'error.log';
    let foundSystemPm2Log = '';

    if (safeApp) {
      const candidate = path.resolve(pm2LogsDir, `${safeApp}-${suffix}`);
      if (candidate.startsWith(pm2LogsDir + path.sep)) {
        try {
          await fs.access(candidate);
          foundSystemPm2Log = candidate;
        } catch {
          // ignore
        }
      }
    }

    if (foundSystemPm2Log) {
      absPath = foundSystemPm2Log;
      pathLabel = foundSystemPm2Log;
    } else {
      absPath = path.join(LOCAL_PM2_LOGS_DIR, suffix);
      pathLabel = `~/.pm2/logs/${safeApp ? `${safeApp}-` : ''}${suffix}`;
    }
  }

  let raw = '';
  if (params.source.startsWith('pm2-') && !absPath.startsWith(LOCAL_PM2_LOGS_DIR)) {
    try {
      raw = await fs.readFile(absPath, 'utf8');
    } catch {
      raw = '';
    }
  } else if (params.source.startsWith('pm2-')) {
    const pm2LogsDir = path.join(os.homedir(), '.pm2', 'logs');
    const suffix = params.source === 'pm2-out' ? '-out.log' : '-error.log';
    try {
      const entries = await fs.readdir(pm2LogsDir);
      const matching = entries.filter((f) => f.endsWith(suffix)).slice(0, 12);
      if (matching.length > 0) {
        const chunks: string[] = [];
        for (const f of matching) {
          try {
            const txt = await fs.readFile(path.join(pm2LogsDir, f), 'utf8');
            const label = f.slice(0, -suffix.length);
            for (const ln of txt.split('\n').filter((x) => x.trim()).slice(-40)) {
              chunks.push(`[${label}] ${ln}`);
            }
          } catch {
            // ignore unreadable log
          }
        }
        raw = chunks.join('\n');
        pathLabel = `~/.pm2/logs/*${suffix}`;
      }
    } catch {
      // ignore if ~/.pm2/logs absent
    }
    if (!raw) {
      try {
        raw = await fs.readFile(absPath, 'utf8');
      } catch {
        raw = '';
      }
    }
  } else {
    try {
      raw = await fs.readFile(absPath, 'utf8');
    } catch {
      raw = '';
    }
  }

  const allLines = raw.split('\n').filter((l) => l.trim().length > 0);
  const filtered = filterQ
    ? allLines.filter((l) => l.toLowerCase().includes(filterQ))
    : allLines;
  const sliced = filtered.slice(-limit).reverse();

  const stats =
    params.source === 'nginx-access'
      ? summarizeAccessStats(allLines.slice(-400))
      : summarizeErrorStats(allLines.slice(-400));

  return {
    source: params.source,
    pathLabel,
    lines: sliced,
    totalLines: filtered.length,
    stats,
  };
}

export async function listPm2Processes(): Promise<{
  mode: 'system' | 'local';
  apps: Pm2ProcessItem[];
  ecosystemName: string;
  ecosystemContent: string;
}> {
  await ensureLocalToolsSeeded();
  const hasPm2 = await detectSystemPm2();

  let ecosystemName = 'ecosystem.config.json';
  let ecosystemContent = '';
  for (const candidate of ['ecosystem.config.js', 'ecosystem.config.cjs', 'ecosystem.config.json']) {
    const abs = path.resolve(process.cwd(), candidate);
    try {
      ecosystemContent = await fs.readFile(abs, 'utf8');
      ecosystemName = candidate;
      break;
    } catch {
      // keep looking
    }
  }
  if (!ecosystemContent) {
    ecosystemContent = await fs.readFile(LOCAL_ECOSYSTEM_FILE, 'utf8');
  }

  if (hasPm2) {
    try {
      const { stdout } = await execFileAsync('pm2', ['jlist'], {
        timeout: 4000,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, NO_COLOR: '1' },
      });
      const jsonStart = stdout.indexOf('[');
      const jsonEnd = stdout.lastIndexOf(']');
      const cleanJson = jsonStart !== -1 && jsonEnd > jsonStart ? stdout.slice(jsonStart, jsonEnd + 1) : '[]';
      const parsed = JSON.parse(cleanJson) as Array<{
        pm_id?: number;
        name?: string;
        pm2_env?: {
          status?: string;
          restart_time?: number;
          pm_uptime?: number;
          exec_mode?: string;
          instances?: number;
          pm_exec_path?: string;
        };
        monit?: { cpu?: number; memory?: number };
      }>;
      if (Array.isArray(parsed)) {
        const now = Date.now();
        const apps: Pm2ProcessItem[] = parsed.map((p, idx) => {
          const uptimeMs = p.pm2_env?.pm_uptime ? Math.max(0, now - p.pm2_env.pm_uptime) : 0;
          return {
            pmId: p.pm_id ?? idx,
            name: p.name || `app-${idx}`,
            status: p.pm2_env?.status || 'stopped',
            cpuPercent: Number((p.monit?.cpu ?? 0).toFixed(1)),
            memoryMb: Math.round((p.monit?.memory ?? 0) / (1024 * 1024)),
            restarts: p.pm2_env?.restart_time ?? 0,
            uptimeSeconds: p.pm2_env?.status === 'online' ? Math.floor(uptimeMs / 1000) : 0,
            execMode: p.pm2_env?.exec_mode || 'fork_mode',
            instances: p.pm2_env?.instances ?? 1,
            script: p.pm2_env?.pm_exec_path ? path.basename(p.pm2_env.pm_exec_path) : '-',
          };
        });
        return { mode: 'system', apps, ecosystemName, ecosystemContent };
      }
    } catch {
      // fallback to local store
    }
  }

  const raw = await fs.readFile(LOCAL_PM2_FILE, 'utf8');
  const apps = JSON.parse(raw) as Pm2ProcessItem[];
  return { mode: 'local', apps, ecosystemName, ecosystemContent };
}

export async function performPm2Action(
  targetName: string,
  action: 'start' | 'stop' | 'restart' | 'reload'
): Promise<Pm2ProcessItem> {
  const clean = targetName.trim();
  if (!isValidPm2Target(clean)) {
    throw new Error('Nama proses PM2 tidak valid.');
  }
  if (!['start', 'stop', 'restart', 'reload'].includes(action)) {
    throw new Error('Aksi PM2 harus start, stop, restart, atau reload.');
  }

  const hasPm2 = await detectSystemPm2();
  if (hasPm2) {
    await execFileAsync('pm2', [action, clean], { timeout: 8000 });
    const list = await listPm2Processes();
    const found = list.apps.find((a) => a.name === clean || String(a.pmId) === clean);
    if (found) return found;
  }

  await ensureLocalToolsSeeded();
  const raw = await fs.readFile(LOCAL_PM2_FILE, 'utf8');
  const apps = JSON.parse(raw) as Pm2ProcessItem[];
  const idx = apps.findIndex((a) => a.name === clean || String(a.pmId) === clean);
  if (idx === -1) {
    throw new Error(`Proses PM2 "${clean}" tidak ditemukan.`);
  }

  const cur = apps[idx];
  const ts = new Date().toTimeString().slice(0, 8);
  const next: Pm2ProcessItem = {
    ...cur,
    status: action === 'stop' ? 'stopped' : 'online',
    cpuPercent: action === 'stop' ? 0 : Math.max(0.4, cur.cpuPercent || 0.7),
    memoryMb: action === 'stop' ? 0 : Math.max(48, cur.memoryMb || 64),
    restarts: action === 'restart' || action === 'reload' ? cur.restarts + 1 : cur.restarts,
    uptimeSeconds: action === 'stop' ? 0 : 1,
  };
  apps[idx] = next;
  await fs.writeFile(LOCAL_PM2_FILE, JSON.stringify(apps, null, 2), 'utf8');

  await fs.appendFile(
    path.join(LOCAL_PM2_LOGS_DIR, 'out.log'),
    `${cur.pmId}|${cur.name} | [${ts}] PM2 action "${action}" executed cleanly\n`,
    'utf8'
  );
  return next;
}

export async function savePm2EcosystemConfig(content: string): Promise<{ ok: boolean; message: string }> {
  if (typeof content !== 'string' || content.length > 128 * 1024) {
    throw new Error('Konten konfigurasi PM2 tidak valid atau terlalu besar.');
  }
  await ensureLocalToolsSeeded();
  const trimmed = content.trim();
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as { apps?: unknown[] };
    if (!Array.isArray(parsed.apps)) {
      throw new Error('Format ecosystem JSON wajib memiliki array "apps".');
    }
    await fs.writeFile(LOCAL_ECOSYSTEM_FILE, JSON.stringify(parsed, null, 2), 'utf8');
    return { ok: true, message: `Config ${parsed.apps.length} app PM2 valid & tersimpan.` };
  }
  throw new Error('Gunakan format JSON valid (dengan properti "apps": [...]) untuk verifikasi PM2 config.');
}

const COMPOSE_FILE_NAMES = [
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
];

const COMPOSE_BLOCKED_PREFIXES = [
  '/etc/shadow',
  '/etc/passwd',
  '/etc/ssh',
  '/etc/ssl/private',
  '/etc/sudoers',
  '/proc',
  '/sys',
  '/dev',
  '/boot',
  '/bin',
  '/sbin',
  '/lib',
  '/lib64',
  '/usr/bin',
  '/usr/sbin',
  '/var/log',
  '/var/run',
  '/run',
];

const SAFE_DOCKER_TARGET_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function isValidDockerTarget(target: string): boolean {
  if (!target || target.includes('..') || target.includes('/') || target.includes('\\')) {
    return false;
  }
  return SAFE_DOCKER_TARGET_REGEX.test(target);
}

function isComposeYamlFileName(fileName: string): boolean {
  const low = fileName.toLowerCase();
  return low.endsWith('.yml') || low.endsWith('.yaml');
}

export function normalizeComposePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 220) {
    throw new Error('Lokasi Docker Compose harus 1–220 karakter.');
  }
  if (
    !trimmed.startsWith('/') ||
    trimmed.includes('..') ||
    trimmed.includes('*') ||
    trimmed.includes('?') ||
    trimmed.includes('\0') ||
    trimmed.includes('\\') ||
    /[\s"'`;|&$()<>]/.test(trimmed)
  ) {
    throw new Error('Path lokasi Docker Compose tidak valid atau mengandung karakter terlarang.');
  }
  const normalized = path.posix.normalize(trimmed).replace(/\/+$/, '');
  if (!normalized || normalized === '/') {
    throw new Error('Path root "/" tidak diizinkan untuk Docker Compose.');
  }
  return normalized;
}

export function isAllowedComposePath(rawPath: string): boolean {
  let normalized: string;
  try {
    normalized = normalizeComposePath(rawPath);
  } catch {
    return false;
  }
  for (const blocked of COMPOSE_BLOCKED_PREFIXES) {
    if (normalized === blocked || normalized.startsWith(blocked + '/')) {
      return false;
    }
  }
  if (normalized.includes('/.ssh') || normalized.includes('/.gnupg')) {
    return false;
  }
  return true;
}

export async function readLocalComposePaths(): Promise<string[]> {
  try {
    const raw = await fs.readFile(LOCAL_COMPOSE_SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as { composePaths?: unknown };
    if (!Array.isArray(parsed.composePaths)) return [];
    const valid: string[] = [];
    for (const item of parsed.composePaths) {
      if (typeof item !== 'string') continue;
      if (!isAllowedComposePath(item)) continue;
      const norm = normalizeComposePath(item);
      if (!valid.includes(norm)) valid.push(norm);
    }
    return valid.slice(0, 30);
  } catch {
    return [];
  }
}

async function writeLocalComposePaths(pathsList: string[]): Promise<void> {
  await fs.mkdir(TOOLS_DIR, { recursive: true });
  await fs.writeFile(
    LOCAL_COMPOSE_SETTINGS_FILE,
    JSON.stringify({ composePaths: pathsList }, null, 2),
    'utf8'
  );
}

export async function addLocalComposePath(rawPath: string): Promise<{ composePaths: string[] }> {
  const normalized = normalizeComposePath(rawPath);
  if (!isAllowedComposePath(normalized)) {
    throw new Error('Path lokasi Docker Compose ditolak demi keamanan sistem.');
  }
  const current = await readLocalComposePaths();
  if (!current.includes(normalized)) {
    current.push(normalized);
    await writeLocalComposePaths(current.slice(0, 30));
  }
  return { composePaths: current };
}

export async function removeLocalComposePath(rawPath: string): Promise<{ composePaths: string[] }> {
  const normalized = normalizeComposePath(rawPath);
  const current = await readLocalComposePaths();
  const next = current.filter((p) => p !== normalized);
  await writeLocalComposePaths(next);
  return { composePaths: next };
}

async function detectDockerComposeCli(): Promise<{
  available: boolean;
  cmd: 'docker' | 'docker-compose' | null;
  baseArgs: string[];
}> {
  try {
    await execFileAsync('docker', ['compose', 'version'], { timeout: 2500 });
    return { available: true, cmd: 'docker', baseArgs: ['compose'] };
  } catch {
    try {
      await execFileAsync('docker-compose', ['--version'], { timeout: 2500 });
      return { available: true, cmd: 'docker-compose', baseArgs: [] };
    } catch {
      return { available: false, cmd: null, baseArgs: [] };
    }
  }
}

function extractComposeServices(yamlContent: string): string[] {
  const services: string[] = [];
  const lines = yamlContent.split('\n');
  let inServices = false;
  let serviceIndent: number | null = null;

  for (const rawLine of lines) {
    const noComment = rawLine.replace(/\s+#.*$/, '');
    if (!noComment.trim()) continue;
    const indent = noComment.length - noComment.trimStart().length;
    const trimmed = noComment.trim();

    if (indent === 0) {
      inServices = trimmed === 'services:';
      serviceIndent = null;
      continue;
    }

    if (!inServices) continue;
    if (trimmed.startsWith('-')) continue;
    if (serviceIndent === null) {
      serviceIndent = indent;
    }
    if (indent === serviceIndent) {
      const m = trimmed.match(/^([a-zA-Z0-9._-]+)\s*:/);
      if (m && !services.includes(m[1])) {
        services.push(m[1]);
        if (services.length >= 40) break;
      }
    }
  }
  return services;
}

const COMPOSE_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.cache',
  'volumes',
  'pgdata',
  'mysql',
  'data',
]);

async function scanComposeDir(
  dirPath: string,
  source: 'auto' | 'manual',
  maxDepth: number,
  depth = 0
): Promise<{ path: string; source: 'auto' | 'manual' }[]> {
  const found: { path: string; source: 'auto' | 'manual' }[] = [];
  try {
    const st = await fs.stat(dirPath);
    if (!st.isDirectory()) return found;
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const subdirs: string[] = [];

    for (const ent of entries.slice(0, 60)) {
      const fullPath = path.posix.join(dirPath, ent.name);
      let isFile = ent.isFile();
      let isDir = ent.isDirectory();
      if (ent.isSymbolicLink()) {
        try {
          const lst = await fs.stat(fullPath);
          isFile = lst.isFile();
          isDir = lst.isDirectory();
        } catch {
          continue;
        }
      }
      if (isFile) {
        const lower = ent.name.toLowerCase();
        if (
          COMPOSE_FILE_NAMES.includes(lower) ||
          (source === 'manual' && depth === 0 && isComposeYamlFileName(lower)) ||
          (lower.includes('compose') && isComposeYamlFileName(lower))
        ) {
          found.push({ path: fullPath, source });
        }
      } else if (
        isDir &&
        depth < maxDepth &&
        !ent.name.startsWith('.') &&
        !COMPOSE_SKIP_DIRS.has(ent.name.toLowerCase())
      ) {
        subdirs.push(fullPath);
      }
    }

    for (const subPath of subdirs) {
      if (found.length >= 50) break;
      const nested = await scanComposeDir(subPath, source, maxDepth, depth + 1);
      found.push(...nested);
    }
  } catch {
    // unreadable directory
  }
  return found;
}

export async function listDockerComposeFiles(
  manualPathsInput?: string[]
): Promise<{
  manualPaths: string[];
  composeCliAvailable: boolean;
  files: DockerComposeFile[];
}> {
  const localStored = await readLocalComposePaths();
  const mergedManual = Array.from(
    new Set([...(manualPathsInput ?? []), ...localStored])
  ).filter((p) => isAllowedComposePath(p));

  const cli = await detectDockerComposeCli();
  const candidateMap = new Map<string, 'auto' | 'manual'>();

  const registerCandidate = (filePath: string, source: 'auto' | 'manual') => {
    if (!isAllowedComposePath(filePath)) return;
    if (!isComposeYamlFileName(path.posix.basename(filePath))) return;
    const prev = candidateMap.get(filePath);
    if (!prev || source === 'manual') {
      candidateMap.set(filePath, source);
    }
  };

  // 1. Register manual paths (exact file or directory with up to 3 levels of project folders)
  for (const mp of mergedManual) {
    const clean = normalizeComposePath(mp);
    if (isComposeYamlFileName(path.posix.basename(clean))) {
      registerCandidate(clean, 'manual');
    } else {
      const inDir = await scanComposeDir(clean, 'manual', 3, 0);
      for (const item of inDir) {
        registerCandidate(item.path, 'manual');
      }
    }
  }

  // 2. Auto-discover common Compose roots
  const autoSingleDirs = [process.cwd(), LOCAL_COMPOSE_DIR];
  for (const d of autoSingleDirs) {
    const items = await scanComposeDir(d, 'auto', 0, 0);
    for (const item of items) registerCandidate(item.path, 'auto');
  }
  for (const d of ['/opt', '/srv', '/docker', '/stacks', '/apps']) {
    const items = await scanComposeDir(d, 'auto', 1, 0);
    for (const item of items) registerCandidate(item.path, 'auto');
  }

  const files: DockerComposeFile[] = [];
  for (const [filePath, source] of candidateMap.entries()) {
    if (files.length >= 50) break;
    try {
      const st = await fs.stat(filePath);
      if (!st.isFile() || st.size > 256 * 1024) continue;
      const content = await fs.readFile(filePath, 'utf8');
      files.push({
        id: filePath,
        name: `${path.posix.basename(path.posix.dirname(filePath))}/${path.posix.basename(filePath)}`,
        filePath,
        projectDir: path.posix.dirname(filePath),
        source,
        exists: true,
        services: extractComposeServices(content),
        sizeBytes: st.size,
        modifiedAt: st.mtime.toISOString(),
        content,
      });
    } catch {
      if (source === 'manual') {
        files.push({
          id: filePath,
          name: `${path.posix.basename(path.posix.dirname(filePath))}/${path.posix.basename(filePath)}`,
          filePath,
          projectDir: path.posix.dirname(filePath),
          source: 'manual',
          exists: false,
          services: [],
          sizeBytes: 0,
          modifiedAt: new Date(0).toISOString(),
          content: '',
        });
      }
    }
  }

  return {
    manualPaths: mergedManual,
    composeCliAvailable: cli.available,
    files,
  };
}

function isRegisteredOrAllowedComposeTarget(
  filePath: string,
  manualPaths: string[],
  discoveredFiles: DockerComposeFile[]
): boolean {
  if (!isAllowedComposePath(filePath)) return false;
  if (!isComposeYamlFileName(path.posix.basename(filePath))) return false;
  if (filePath.startsWith(LOCAL_COMPOSE_DIR + '/')) return true;
  if (discoveredFiles.some((f) => f.filePath === filePath)) return true;
  for (const mp of manualPaths) {
    if (mp === filePath || filePath.startsWith(mp + '/')) {
      return true;
    }
  }
  return false;
}

export async function saveDockerComposeFile(
  rawFilePath: string,
  content: string,
  manualPathsInput?: string[]
): Promise<{ ok: boolean; message: string }> {
  if (typeof content !== 'string' || content.length > 256 * 1024) {
    throw new Error('Konten Docker Compose terlalu besar atau tidak valid.');
  }
  const normalized = normalizeComposePath(rawFilePath);
  const { manualPaths, files } = await listDockerComposeFiles(manualPathsInput);
  if (!isRegisteredOrAllowedComposeTarget(normalized, manualPaths, files)) {
    throw new Error('Lokasi file Docker Compose belum terdaftar atau tidak diizinkan.');
  }

  await fs.mkdir(path.dirname(normalized), { recursive: true });
  await fs.writeFile(normalized, content, 'utf8');

  const cli = await detectDockerComposeCli();
  if (cli.available && cli.cmd) {
    try {
      await execFileAsync(cli.cmd, [...cli.baseArgs, '-f', normalized, 'config', '-q'], {
        cwd: path.dirname(normalized),
        timeout: 8000,
      });
      return {
        ok: true,
        message: `Compose "${normalized}" tersimpan & validasi docker compose config berhasil.`,
      };
    } catch (err) {
      const execErr = err as { stderr?: string; stdout?: string; message?: string };
      const detail = (execErr.stderr || execErr.stdout || execErr.message || '').trim().slice(0, 500);
      return {
        ok: false,
        message: `Compose tersimpan, namun validasi config mendeteksi error:\n${detail}`,
      };
    }
  }

  const services = extractComposeServices(content);
  return {
    ok: true,
    message: `Compose "${normalized}" tersimpan (${services.length} service terdeteksi).`,
  };
}

export async function createDockerComposeFile(
  rawTargetPath: string,
  content?: string
): Promise<{ filePath: string; ok: boolean; message: string }> {
  let normalized = normalizeComposePath(rawTargetPath);
  if (!isComposeYamlFileName(path.posix.basename(normalized))) {
    normalized = path.posix.join(normalized, 'docker-compose.yml');
  }
  if (!isAllowedComposePath(normalized)) {
    throw new Error('Path file Docker Compose tidak diizinkan.');
  }

  await fs.mkdir(path.dirname(normalized), { recursive: true });
  try {
    await fs.access(normalized);
    throw new Error(`File "${normalized}" sudah ada.`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }

  const folderHint = path.posix.basename(path.posix.dirname(normalized)).replace(/[^a-zA-Z0-9_-]/g, '-') || 'app';
  const initialContent =
    typeof content === 'string' && content.trim()
      ? content
      : `services:\n  ${folderHint}:\n    image: nginx:alpine\n    container_name: ${folderHint}\n    restart: unless-stopped\n    ports:\n      - "8080:80"\n`;

  await fs.writeFile(normalized, initialContent, 'utf8');
  return {
    filePath: normalized,
    ok: true,
    message: `File compose baru "${normalized}" berhasil dibuat.`,
  };
}

export async function performDockerComposeAction(
  rawFilePath: string,
  action: 'up' | 'down' | 'restart' | 'pull' | 'stop',
  manualPathsInput?: string[]
): Promise<{ ok: boolean; message: string }> {
  if (!['up', 'down', 'restart', 'pull', 'stop'].includes(action)) {
    throw new Error('Aksi Docker Compose tidak valid.');
  }
  const normalized = normalizeComposePath(rawFilePath);
  const { manualPaths, files } = await listDockerComposeFiles(manualPathsInput);
  if (!isRegisteredOrAllowedComposeTarget(normalized, manualPaths, files)) {
    throw new Error('File Docker Compose belum terdaftar atau ditolak.');
  }

  try {
    const st = await fs.stat(normalized);
    if (!st.isFile()) {
      throw new Error(`File "${normalized}" bukan file reguler.`);
    }
  } catch {
    throw new Error(`File "${normalized}" tidak ditemukan di server.`);
  }

  const cli = await detectDockerComposeCli();
  if (!cli.available || !cli.cmd) {
    throw new Error('Docker Compose CLI (docker compose / docker-compose) tidak terpasang di host ini.');
  }

  const subArgs = action === 'up' ? ['up', '-d'] : [action];
  const args = [...cli.baseArgs, '-f', normalized, ...subArgs];
  const { stdout, stderr } = await execFileAsync(cli.cmd, args, {
    cwd: path.dirname(normalized),
    timeout: action === 'pull' || action === 'up' ? 90_000 : 35_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
  return {
    ok: true,
    message: combined
      ? `Compose ${action.toUpperCase()} (${path.posix.basename(normalized)}) selesai:\n${combined.slice(-600)}`
      : `Docker Compose "${normalized}" berhasil di-${action}.`,
  };
}

export async function readDockerContainerLogs(params: {
  container?: string;
  linesLimit?: number;
  query?: string;
}): Promise<LogViewerResponse> {
  const limit = Math.max(20, Math.min(500, Number(params.linesLimit) || 120));
  const filterQ = (params.query ?? '').trim().toLowerCase();
  const requested = (params.container ?? '').trim();

  if (requested && !isValidDockerTarget(requested)) {
    throw new Error('Nama atau ID container Docker tidak valid.');
  }

  const { containers } = await listContainers();
  let targetContainer = requested;
  if (!targetContainer && containers.length > 0) {
    const running = containers.find((c) => c.status === 'running');
    targetContainer = (running ?? containers[0]).name;
  }

  let rawLines: string[] = [];
  if (targetContainer) {
    rawLines = await getContainerLogs(targetContainer, Math.max(limit, 150));
  }

  const filtered = filterQ
    ? rawLines.filter((l) => l.toLowerCase().includes(filterQ))
    : rawLines;
  const sliced = filtered.slice(-limit).reverse();

  return {
    source: 'docker',
    pathLabel: targetContainer ? `docker logs ${targetContainer}` : 'Docker Container Logs',
    lines: sliced,
    totalLines: filtered.length,
    stats: summarizeErrorStats(rawLines.slice(-400)),
  };
}

export async function getLocalServerToolsSnapshot(
  manualComposePaths?: string[]
): Promise<ServerToolsSnapshot> {
  const [nginx, nginxTest, pm2, accessLog, errorLog, pm2Out, pm2Err, dockerRes, composeInfo] =
    await Promise.all([
      listNginxConfigs(),
      runNginxConfigTest(),
      listPm2Processes(),
      readServerLogs({ source: 'nginx-access', linesLimit: 80 }),
      readServerLogs({ source: 'nginx-error', linesLimit: 80 }),
      readServerLogs({ source: 'pm2-out', linesLimit: 80 }),
      readServerLogs({ source: 'pm2-err', linesLimit: 80 }),
      listContainers(),
      listDockerComposeFiles(manualComposePaths),
    ]);

  const dockerContainers: RemoteContainerMetric[] = dockerRes.containers.map(
    toRemoteContainerMetric
  );

  const dockerContainerLogs: Record<string, string[]> = {};
  for (const c of dockerRes.containers.slice(0, 12)) {
    try {
      dockerContainerLogs[c.name] = (await getContainerLogs(c.name, 60)).slice(-60);
    } catch {
      dockerContainerLogs[c.name] = [];
    }
  }

  return {
    nginxMode: nginx.mode,
    pm2Mode: pm2.mode,
    dockerMode: dockerRes.mode === 'socket' ? 'socket' : composeInfo.composeCliAvailable ? 'cli' : 'local',
    composeCliAvailable: composeInfo.composeCliAvailable,
    nginxFiles: nginx.files,
    nginxDiscoveredDirs: nginx.discoveredDirs,
    nginxCustomDirs: nginx.customDirs,
    nginxTest,
    pm2Apps: pm2.apps,
    pm2EcosystemName: pm2.ecosystemName,
    pm2EcosystemContent: pm2.ecosystemContent,
    dockerContainers,
    dockerComposePaths: composeInfo.manualPaths,
    dockerComposeFiles: composeInfo.files,
    dockerContainerLogs,
    nginxAccessTail: accessLog.lines,
    nginxErrorTail: errorLog.lines,
    pm2OutTail: pm2Out.lines,
    pm2ErrorTail: pm2Err.lines,
    updatedAt: new Date().toISOString(),
  };
}

export interface SystemUpdateStatus {
  osRelease: string;
  kernel: string;
  packageManager: string;
  upgradableCount: number;
  packages: string[];
  lastChecked: string;
}

export async function checkSystemUpdates(): Promise<SystemUpdateStatus> {
  let osRelease = 'Linux OS';
  try {
    const rawRelease = await fs.readFile('/etc/os-release', 'utf8');
    const nameMatch = rawRelease.match(/^PRETTY_NAME="([^"]+)"/m) || rawRelease.match(/^NAME="([^"]+)"/m);
    if (nameMatch) osRelease = nameMatch[1];
  } catch {
    osRelease = `${os.type()} ${os.release()}`;
  }

  const kernel = `${os.type()} ${os.release()} (${os.arch()})`;
  let packageManager = 'none';
  let upgradableCount = 0;
  let packages: string[] = [];

  try {
    await execFileAsync('apt-get', ['--version'], { timeout: 2000 });
    packageManager = 'apt';
    try {
      await execFileAsync('apt-get', ['update', '-qq'], { timeout: 10000 });
      const { stdout } = await execFileAsync('apt', ['list', '--upgradable'], { timeout: 8000 });
      const lines = stdout.split('\n').filter(Boolean).slice(1);
      upgradableCount = lines.length;
      packages = lines.slice(0, 30).map((l) => l.split('/')[0].trim());
    } catch {
      // apt check failed
    }
  } catch {
    try {
      await execFileAsync('apk', ['--version'], { timeout: 2000 });
      packageManager = 'apk';
      try {
        const { stdout } = await execFileAsync('apk', ['version', '-v'], { timeout: 8000 });
        const lines = stdout.split('\n').filter((l) => l.includes('[upgradable]'));
        upgradableCount = lines.length;
        packages = lines.slice(0, 30).map((l) => l.split(' ')[0].trim());
      } catch {
        // ignore
      }
    } catch {
      packageManager = 'generic';
    }
  }

  return {
    osRelease,
    kernel,
    packageManager,
    upgradableCount,
    packages,
    lastChecked: new Date().toISOString(),
  };
}

export async function performSystemUpgrade(): Promise<{ ok: boolean; output: string }> {
  try {
    let cmd = '';
    let args: string[] = [];
    try {
      await execFileAsync('apt-get', ['--version'], { timeout: 2000 });
      cmd = 'apt-get';
      args = ['upgrade', '-y'];
    } catch {
      try {
        await execFileAsync('apk', ['--version'], { timeout: 2000 });
        cmd = 'apk';
        args = ['upgrade'];
      } catch {
        throw new Error('Package manager yang didukung (apt/apk) tidak ditemukan di sistem host.');
      }
    }

    const { stdout, stderr } = await execFileAsync(cmd, args, { timeout: 60000 });
    const output = [stdout, stderr].filter(Boolean).join('\n').trim() || 'Upgrade sistem berhasil.';
    return { ok: true, output };
  } catch (err) {
    const execErr = err as { stdout?: string; stderr?: string; message?: string };
    const output = [execErr.stderr, execErr.stdout].filter(Boolean).join('\n').trim() || execErr.message || 'Gagal melakukan upgrade sistem.';
    return { ok: false, output };
  }
}
