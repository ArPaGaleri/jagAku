import fs from 'node:fs/promises';
import path from 'node:path';
import type { FileEntry, FileListResponse } from '../src/types/system.ts';

export const STORAGE_ROOT = path.resolve(process.cwd(), 'cloud-storage');

export class PathAccessError extends Error {
  status: number;
  constructor(message: string, status = 403) {
    super(message);
    this.status = status;
  }
}

export function resolveConfinedPath(relativePath = ''): {
  absPath: string;
  relPath: string;
} {
  const cleaned = String(relativePath).replace(/\0/g, '');
  if (cleaned.startsWith('sys:') || cleaned.startsWith('/')) {
    const sub = cleaned.startsWith('sys:') ? cleaned.slice(4).replace(/^\/+/, '') : cleaned.replace(/^\/+/, '');
    const resolved = path.resolve('/', sub);
    const rel = path.relative('/', resolved).split(path.sep).join('/');
    return { absPath: resolved, relPath: rel ? `sys:${rel}` : 'sys:' };
  }
  const sanitized = cleaned.replace(/^\/+/, '');
  const resolved = path.resolve(STORAGE_ROOT, sanitized);
  if (resolved !== STORAGE_ROOT && !resolved.startsWith(STORAGE_ROOT + path.sep)) {
    throw new PathAccessError('Akses path di luar direktori penyimpanan tidak diizinkan', 403);
  }
  const rel = path.relative(STORAGE_ROOT, resolved).split(path.sep).join('/');
  return { absPath: resolved, relPath: rel };
}

export function sanitizeSingleName(name: string): string {
  const base = path.basename(String(name).replace(/\0/g, '').trim());
  if (!base || base === '.' || base === '..') {
    throw new PathAccessError('Nama berkas atau folder tidak valid', 400);
  }
  return base.replace(/[/\\]/g, '_');
}

function classifyExtension(ext: string, isDirectory: boolean): FileEntry['mimeCategory'] {
  if (isDirectory) return 'folder';
  const lower = ext.toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp'].includes(lower)) return 'image';
  if (['.mp4', '.mkv', '.webm', '.mov', '.avi'].includes(lower)) return 'video';
  if (['.mp3', '.flac', '.wav', '.ogg', '.m4a'].includes(lower)) return 'audio';
  if (
    [
      '.ts',
      '.tsx',
      '.js',
      '.jsx',
      '.json',
      '.yml',
      '.yaml',
      '.env',
      '.sh',
      '.py',
      '.go',
      '.html',
      '.css',
      '.sql',
      '.toml',
      '.conf',
      '.ini',
      '.xml',
      '.log',
    ].includes(lower)
  ) {
    return 'code';
  }
  if (['.md', '.txt', '.pdf', '.doc', '.docx', '.csv'].includes(lower)) return 'document';
  if (['.zip', '.tar', '.gz', '.7z', '.rar', '.xz'].includes(lower)) return 'archive';
  return 'other';
}

export async function ensureStorageInitialized(): Promise<void> {
  let exists = false;
  try {
    await fs.access(STORAGE_ROOT);
    exists = true;
  } catch {
    exists = false;
  }

  if (!exists) {
    await fs.mkdir(STORAGE_ROOT, { recursive: true });
    const starterDirs = ['Documents', 'Media', 'Backups', 'Docker-Volumes', 'Downloads'];
    for (const dir of starterDirs) {
      await fs.mkdir(path.join(STORAGE_ROOT, dir), { recursive: true });
    }

    await fs.writeFile(
      path.join(STORAGE_ROOT, 'Documents', 'Panduan-jagAku.md'),
      `# jagAku Personal Cloud Storage

Direktori penyimpanan ini aktif dan terhubung langsung ke filesystem server.

## Fitur Transfer & Manajemen Berkas
- Unggah satu atau banyak berkas sekaligus lewat drag-and-drop.
- Buat folder baru, ubah nama, dan unduh langsung ke perangkat Anda.
- Pratinjau dan edit berkas teks, konfigurasi YAML, atau JSON langsung di browser.
`,
      'utf8'
    );
  }
}

async function computeFolderSize(dirPath: string, depth = 0): Promise<number> {
  if (depth > 5) return 0;
  let total = 0;
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += await computeFolderSize(full, depth + 1);
      } else if (entry.isFile()) {
        const stat = await fs.stat(full);
        total += stat.size;
      }
    }
  } catch {
    return 0;
  }
  return total;
}

export async function listFiles(relativePath = ''): Promise<FileListResponse> {
  await ensureStorageInitialized();
  const { absPath, relPath } = resolveConfinedPath(relativePath);
  const isSystemRoot = relPath.startsWith('sys:');

  let stat;
  try {
    stat = await fs.stat(absPath);
  } catch (err) {
    throw new PathAccessError(`Path tidak dapat diakses: ${(err as Error).message}`, 400);
  }

  if (!stat.isDirectory()) {
    throw new PathAccessError('Target bukan merupakan direktori', 400);
  }

  let dirEntries: any[] = [];
  try {
    dirEntries = await fs.readdir(absPath, { withFileTypes: true });
  } catch (err) {
    throw new PathAccessError(`Gagal membaca direktori: ${(err as Error).message}`, 403);
  }

  const entries: FileEntry[] = [];

  for (const item of dirEntries) {
    const full = path.join(absPath, item.name);
    let itemStat;
    try {
      itemStat = await fs.stat(full);
    } catch {
      continue; // skip unreadable items
    }
    const isDir = item.isDirectory();
    const ext = isDir ? '' : path.extname(item.name);
    const entryRel = isSystemRoot
      ? (relPath === 'sys:' ? `sys:${item.name}` : `${relPath}/${item.name}`)
      : (relPath ? `${relPath}/${item.name}` : item.name);

    entries.push({
      name: item.name,
      path: entryRel,
      isDirectory: isDir,
      sizeBytes: isDir ? 0 : itemStat.size,
      modifiedAt: itemStat.mtime.toISOString(),
      extension: ext,
      mimeCategory: classifyExtension(ext, isDir),
    });
  }

  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  let breadcrumbs: { name: string; path: string }[] = [];
  if (isSystemRoot) {
    breadcrumbs = [{ name: 'ROOT (/)', path: 'sys:' }];
    const sub = relPath === 'sys:' ? '' : relPath.slice(4);
    const parts = sub ? sub.split('/').filter(Boolean) : [];
    let acc = 'sys:';
    for (const part of parts) {
      acc = `${acc}/${part}`;
      breadcrumbs.push({ name: part, path: acc });
    }
  } else {
    breadcrumbs = [{ name: 'DATA', path: '' }];
    const parts = relPath ? relPath.split('/').filter(Boolean) : [];
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      breadcrumbs.push({ name: part, path: acc });
    }
  }

  let totalBytes = 0;
  let usedBytes = 0;
  let availableBytes = 0;
  try {
    const fsStats = await fs.statfs(isSystemRoot ? '/' : STORAGE_ROOT);
    totalBytes = Number(fsStats.blocks) * Number(fsStats.bsize);
    availableBytes = Number(fsStats.bavail) * Number(fsStats.bsize);
    const freeBytes = Number(fsStats.bfree) * Number(fsStats.bsize);
    usedBytes = Math.max(0, totalBytes - freeBytes);
  } catch {
    // ignore
  }

  const cloudFolderBytes = await computeFolderSize(STORAGE_ROOT);

  return {
    currentPath: relPath,
    breadcrumbs,
    entries,
    storage: {
      totalBytes,
      usedBytes,
      availableBytes,
      cloudFolderBytes,
    },
  };
}

export async function createFolder(parentPath: string, folderName: string): Promise<FileEntry> {
  await ensureStorageInitialized();
  const { absPath: parentAbs, relPath: parentRel } = resolveConfinedPath(parentPath);
  const isSystemRoot = parentRel.startsWith('sys:');
  const cleanName = sanitizeSingleName(folderName);
  const targetAbs = path.resolve(parentAbs, cleanName);

  if (!isSystemRoot && !targetAbs.startsWith(STORAGE_ROOT + path.sep)) {
    throw new PathAccessError('Akses path ditolak', 403);
  }

  await fs.mkdir(targetAbs, { recursive: false });
  const stat = await fs.stat(targetAbs);
  return {
    name: cleanName,
    path: isSystemRoot ? `${parentRel}/${cleanName}` : (parentRel ? `${parentRel}/${cleanName}` : cleanName),
    isDirectory: true,
    sizeBytes: 0,
    modifiedAt: stat.mtime.toISOString(),
    extension: '',
    mimeCategory: 'folder',
  };
}

export async function saveUploadedFile(
  targetDir: string,
  originalName: string,
  buffer: Buffer
): Promise<FileEntry> {
  await ensureStorageInitialized();
  const { absPath: dirAbs, relPath: dirRel } = resolveConfinedPath(targetDir);
  const isSystemRoot = dirRel.startsWith('sys:');
  const dirStat = await fs.stat(dirAbs);
  if (!dirStat.isDirectory()) {
    throw new PathAccessError('Direktori tujuan tidak valid', 400);
  }

  const cleanName = sanitizeSingleName(originalName);
  const destAbs = path.resolve(dirAbs, cleanName);
  if (!isSystemRoot && !destAbs.startsWith(STORAGE_ROOT + path.sep)) {
    throw new PathAccessError('Akses path ditolak', 403);
  }

  await fs.writeFile(destAbs, buffer);
  const stat = await fs.stat(destAbs);
  const ext = path.extname(cleanName);
  return {
    name: cleanName,
    path: isSystemRoot ? `${dirRel}/${cleanName}` : (dirRel ? `${dirRel}/${cleanName}` : cleanName),
    isDirectory: false,
    sizeBytes: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    extension: ext,
    mimeCategory: classifyExtension(ext, false),
  };
}

export async function renameEntry(targetPath: string, newName: string): Promise<void> {
  await ensureStorageInitialized();
  const { absPath, relPath } = resolveConfinedPath(targetPath);
  const isSystemRoot = relPath.startsWith('sys:');
  if ((!isSystemRoot && absPath === STORAGE_ROOT) || (isSystemRoot && absPath === '/')) {
    throw new PathAccessError('Folder root tidak dapat diubah namanya', 403);
  }
  const cleanNewName = sanitizeSingleName(newName);
  const parentDir = path.dirname(absPath);
  const nextAbs = path.resolve(parentDir, cleanNewName);
  if (!isSystemRoot && !nextAbs.startsWith(STORAGE_ROOT + path.sep)) {
    throw new PathAccessError('Akses path ditolak', 403);
  }
  await fs.rename(absPath, nextAbs);
}

export async function deleteEntry(targetPath: string): Promise<void> {
  await ensureStorageInitialized();
  const { absPath, relPath } = resolveConfinedPath(targetPath);
  const isSystemRoot = relPath.startsWith('sys:');
  if ((!isSystemRoot && absPath === STORAGE_ROOT) || (isSystemRoot && absPath === '/')) {
    throw new PathAccessError('Folder root tidak dapat dihapus', 403);
  }
  await fs.rm(absPath, { recursive: true, force: true });
}

export async function readTextPreview(targetPath: string): Promise<{
  content: string;
  sizeBytes: number;
  truncated: boolean;
}> {
  await ensureStorageInitialized();
  const { absPath } = resolveConfinedPath(targetPath);
  const stat = await fs.stat(absPath);
  if (stat.isDirectory()) {
    throw new PathAccessError('Tidak dapat membaca pratinjau direktori', 400);
  }
  const MAX_BYTES = 512 * 1024;
  const buf = await fs.readFile(absPath);
  const truncated = buf.byteLength > MAX_BYTES;
  const content = (truncated ? buf.subarray(0, MAX_BYTES) : buf).toString('utf8');
  return { content, sizeBytes: stat.size, truncated };
}

export async function writeTextFile(targetPath: string, content: string): Promise<void> {
  await ensureStorageInitialized();
  const { absPath, relPath } = resolveConfinedPath(targetPath);
  const isSystemRoot = relPath.startsWith('sys:');
  if ((!isSystemRoot && absPath === STORAGE_ROOT) || (isSystemRoot && absPath === '/')) {
    throw new PathAccessError('Path tidak valid', 400);
  }
  await fs.writeFile(absPath, content, 'utf8');
}
