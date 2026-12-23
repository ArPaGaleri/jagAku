import React, { useEffect, useRef, useState } from 'react';
import {
  Folder,
  FileText,
  FileCode,
  Image as ImageIcon,
  Film,
  Music,
  Archive,
  File as FileIcon,
  Upload,
  FolderPlus,
  Download,
  Trash2,
  Pencil,
  Eye,
  Search,
  ChevronRight,
  RefreshCw,
  X,
  Check,
  AlertTriangle,
  LayoutGrid,
  List,
  ArrowUpRight,
  HardDrive,
} from 'lucide-react';
import type { FileEntry, FileListResponse } from '../types/system';
import { formatBytes, formatDateTime } from '../utils/format';
import { useI18n } from '../i18n';

interface FileManagerViewProps {
  initialPath?: string;
  authToken: string;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const QUICK_CLOUD_FOLDERS = [
  {
    name: 'Documents',
    path: 'Documents',
    subtitleId: 'Dokumen & konfigurasi',
    subtitleEn: 'Documents & configs',
  },
  {
    name: 'Media',
    path: 'Media',
    subtitleId: 'Foto, video & pustaka',
    subtitleEn: 'Photos, videos & library',
  },
  {
    name: 'Docker-Volumes',
    path: 'Docker-Volumes',
    subtitleId: 'Data persisten container',
    subtitleEn: 'Persistent container data',
  },
  {
    name: 'Backups',
    path: 'Backups',
    subtitleId: 'Snapshot & arsip sistem',
    subtitleEn: 'System snapshots & archives',
  },
];

const AuthenticatedImage: React.FC<{
  filePath: string;
  alt: string;
  className: string;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}> = ({ filePath, alt, className, authFetch }) => {
  const [srcUrl, setSrcUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    void (async () => {
      try {
        const res = await authFetch(`/api/files/raw?path=${encodeURIComponent(filePath)}`);
        if (!res.ok) return;
        const blob = await res.blob();
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrcUrl(objectUrl);
      } catch {
        // fallback icon stays visible
      }
    })();
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [filePath, authFetch]);

  if (!srcUrl) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-zinc-200/70 dark:bg-zinc-800">
        <ImageIcon className="w-6 h-6 text-violet-600 dark:text-violet-400" />
      </div>
    );
  }

  return <img src={srcUrl} alt={alt} referrerPolicy="no-referrer" className={className} />;
};

export const FileManagerView: React.FC<FileManagerViewProps> = ({
  initialPath = '',
  authToken,
  authFetch,
}) => {
  const { pick } = useI18n();
  const [currentPath, setCurrentPath] = useState(initialPath);
  const [listing, setListing] = useState<FileListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [isDragging, setIsDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadingLabel, setUploadingLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Modals
  const [showMkdir, setShowMkdir] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renameTarget, setRenameTarget] = useState<FileEntry | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);

  // Preview / Editor
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [previewText, setPreviewText] = useState('');
  const [previewTruncated, setPreviewTruncated] = useState(false);
  const [savingText, setSavingText] = useState(false);
  const [savedTextOk, setSavedTextOk] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fetchListing = async (targetPath: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await authFetch(`/api/files/list?path=${encodeURIComponent(targetPath)}`);
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        throw new Error(body.error ?? pick('Gagal memuat daftar berkas', 'Failed to load file list'));
      }
      const data = (await res.json()) as FileListResponse;
      setListing(data);
      setCurrentPath(data.currentPath);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchListing(initialPath);
  }, [initialPath]);

  const handleUploadFiles = (files: FileList | File[]) => {
    const fileArray = Array.from(files);
    if (fileArray.length === 0) return;

    const formData = new FormData();
    formData.append('path', currentPath);
    for (const f of fileArray) {
      formData.append('files', f);
    }

    setErrorMsg(null);
    setUploadProgress(0);
    setUploadingLabel(
      fileArray.length === 1
        ? fileArray[0].name
        : `${fileArray.length} ${pick('berkas', 'files')}`
    );

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files/upload');
    xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        setUploadProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };
    xhr.onload = () => {
      setUploadProgress(null);
      setUploadingLabel('');
      if (xhr.status >= 200 && xhr.status < 300) {
        void fetchListing(currentPath);
      } else {
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          setErrorMsg(parsed.error ?? pick('Gagal mengunggah berkas', 'Failed to upload file'));
        } catch {
          setErrorMsg(pick('Gagal mengunggah berkas', 'Failed to upload file'));
        }
      }
    };
    xhr.onerror = () => {
      setUploadProgress(null);
      setUploadingLabel('');
      setErrorMsg(
        pick('Koneksi terputus saat mengunggah berkas', 'Connection lost while uploading files')
      );
    };
    xhr.send(formData);
  };

  const handleDownloadFile = async (entry: FileEntry) => {
    setErrorMsg(null);
    try {
      const res = await authFetch(`/api/files/download?path=${encodeURIComponent(entry.path)}`);
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        throw new Error(body.error ?? pick('Gagal mengunduh berkas', 'Failed to download file'));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = entry.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/files/mkdir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: currentPath, name: newFolderName.trim() }),
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        throw new Error(body.error ?? pick('Gagal membuat folder', 'Failed to create folder'));
      }
      setNewFolderName('');
      setShowMkdir(false);
      await fetchListing(currentPath);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/files/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: renameTarget.path, newName: renameValue.trim() }),
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        throw new Error(body.error ?? pick('Gagal mengubah nama', 'Failed to rename item'));
      }
      setRenameTarget(null);
      await fetchListing(currentPath);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setErrorMsg(null);
    try {
      const res = await authFetch(`/api/files/delete?path=${encodeURIComponent(target.path)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        throw new Error(body.error ?? pick('Gagal menghapus item', 'Failed to delete item'));
      }
      await fetchListing(currentPath);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleOpenEntry = async (entry: FileEntry) => {
    if (entry.isDirectory) {
      void fetchListing(entry.path);
      return;
    }

    setPreviewEntry(entry);
    setSavedTextOk(false);
    setPreviewText('');
    setPreviewTruncated(false);

    if (entry.mimeCategory === 'code' || entry.mimeCategory === 'document') {
      try {
        const res = await authFetch(`/api/files/preview?path=${encodeURIComponent(entry.path)}`);
        if (res.ok) {
          const data = (await res.json()) as { content: string; truncated: boolean };
          setPreviewText(data.content);
          setPreviewTruncated(data.truncated);
        }
      } catch {
        setPreviewText(pick('Gagal memuat pratinjau berkas.', 'Failed to load file preview.'));
      }
    }
  };

  const handleSaveText = async () => {
    if (!previewEntry) return;
    setSavingText(true);
    setSavedTextOk(false);
    try {
      const res = await authFetch('/api/files/save-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: previewEntry.path, content: previewText }),
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        throw new Error(body.error ?? pick('Gagal menyimpan berkas', 'Failed to save file'));
      }
      setSavedTextOk(true);
      await fetchListing(currentPath);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSavingText(false);
    }
  };

  const renderFileIcon = (entry: FileEntry, large = false) => {
    const sizeCls = large ? 'w-6 h-6' : 'w-4 h-4';
    switch (entry.mimeCategory) {
      case 'folder':
        return <Folder className={`${sizeCls} text-[#D99B00] dark:text-[#F5C518] shrink-0`} />;
      case 'image':
        return <ImageIcon className={`${sizeCls} text-violet-600 dark:text-violet-400 shrink-0`} />;
      case 'video':
        return <Film className={`${sizeCls} text-rose-600 dark:text-rose-400 shrink-0`} />;
      case 'audio':
        return <Music className={`${sizeCls} text-amber-600 dark:text-amber-400 shrink-0`} />;
      case 'code':
        return <FileCode className={`${sizeCls} text-emerald-600 dark:text-emerald-400 shrink-0`} />;
      case 'document':
        return <FileText className={`${sizeCls} text-zinc-700 dark:text-zinc-300 shrink-0`} />;
      case 'archive':
        return <Archive className={`${sizeCls} text-orange-600 dark:text-orange-400 shrink-0`} />;
      default:
        return <FileIcon className={`${sizeCls} text-zinc-500 shrink-0`} />;
    }
  };

  const filteredEntries = (listing?.entries ?? []).filter((e) =>
    search.trim() ? e.name.toLowerCase().includes(search.toLowerCase()) : true
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-extrabold text-zinc-950 dark:text-zinc-50">
            {pick('File Manager & Transfer Berkas', 'File Manager & Transfers')}
          </h1>
          <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1 font-mono tabular-nums">
            {listing
              ? `${pick('Terpakai di Cloud', 'Used in Cloud')}: ${formatBytes(listing.storage.cloudFolderBytes)} · ${pick('Tersedia di Disk', 'Available on Disk')}: ${formatBytes(
                  listing.storage.availableBytes
                )}`
              : pick('Memuat informasi penyimpanan...', 'Loading storage info...')}
          </p>
          <div className="mt-3 flex items-center gap-2 p-1 bg-white dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl shadow-[2px_2px_0px_#18181b] dark:shadow-[2px_2px_0px_#000] w-fit">
            <button
              type="button"
              onClick={() => void fetchListing('')}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors ${
                !currentPath.startsWith('sys:')
                  ? 'bg-[#F5C518] text-zinc-950 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-200'
              }`}
            >
              Cloud Storage (~/cloud-storage)
            </button>
            <button
              type="button"
              onClick={() => void fetchListing('sys:')}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors ${
                currentPath.startsWith('sys:')
                  ? 'bg-[#F5C518] text-zinc-950 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-200'
              }`}
            >
              System Root (/)
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) {
                handleUploadFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            onClick={() => setShowMkdir(true)}
            className="neo-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl whitespace-nowrap"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>{pick('Folder Baru', 'New Folder')}</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="neo-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{pick('Unggah Berkas', 'Upload Files')}</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 text-xs font-bold text-red-800 dark:text-red-200 bg-red-50 dark:bg-red-950/50 border-2 border-red-700 dark:border-red-500 rounded-xl">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </span>
          <button type="button" onClick={() => setErrorMsg(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {uploadProgress !== null && (
        <div className="neo-card rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs mb-2">
            <span className="font-bold text-zinc-900 dark:text-zinc-100">
              {pick('Mengunggah', 'Uploading')} {uploadingLabel}...
            </span>
            <span className="font-mono tabular-nums text-zinc-950 dark:text-[#F5C518] font-bold">
              {uploadProgress}%
            </span>
          </div>
          <div className="w-full h-2.5 bg-zinc-100 dark:bg-zinc-900 border border-zinc-900 dark:border-zinc-700 rounded-full overflow-hidden">
            <div
              className="h-full bg-[#F5C518] transition-all duration-150"
              style={{ width: `${uploadProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* Direktori Penyimpanan Cloud Cepat */}
      {!currentPath.startsWith('sys:') && (
        <section aria-label={pick('Direktori Penyimpanan Cloud', 'Cloud Storage Directories')} className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-sm font-extrabold text-zinc-950 dark:text-zinc-50 flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[#B88200] dark:text-[#F5C518]" />
                <span>{pick('Direktori Penyimpanan Cloud', 'Cloud Storage Directories')}</span>
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                {pick('Pintasan folder utama penyimpanan host', 'Quick shortcuts to primary host storage folders')}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {QUICK_CLOUD_FOLDERS.map((folder) => {
              const isActive =
                currentPath === folder.path || currentPath.startsWith(`${folder.path}/`);
              return (
                <button
                  key={folder.path}
                  type="button"
                  onClick={() => void fetchListing(folder.path)}
                  className={`neo-card text-left rounded-2xl p-4 flex items-center justify-between transition-transform hover:-translate-y-0.5 group ${
                    isActive
                      ? 'ring-2 ring-[#F5C518] border-zinc-950 dark:border-[#F5C518]'
                      : ''
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-[#F5C518] border-2 border-zinc-950 flex items-center justify-center shadow-[2px_2px_0px_#18181b] shrink-0">
                      <Folder className="w-4 h-4 text-zinc-950" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-display text-sm font-extrabold text-zinc-950 dark:text-zinc-50 truncate">
                        {folder.name}
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                        {pick(folder.subtitleId, folder.subtitleEn)}
                      </div>
                    </div>
                  </div>
                  <ArrowUpRight className="w-4 h-4 text-zinc-400 group-hover:text-zinc-950 dark:group-hover:text-[#F5C518] transition-colors shrink-0" />
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Breadcrumbs, Search & View Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <nav aria-label="Breadcrumb direktori" className="flex items-center flex-wrap gap-1.5 text-xs">
          {(listing?.breadcrumbs ?? [{ name: 'DATA', path: '' }]).map((crumb, idx, arr) => (
            <React.Fragment key={crumb.path}>
              <button
                type="button"
                onClick={() => void fetchListing(crumb.path)}
                className={`px-2.5 py-1 rounded-lg font-bold transition-colors ${
                  idx === arr.length - 1
                    ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
                }`}
              >
                {crumb.name}
              </button>
              {idx < arr.length - 1 && (
                <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              )}
            </React.Fragment>
          ))}
        </nav>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-60">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={pick('Cari berkas di folder ini...', 'Search files in this folder...')}
              className="w-full pl-9 pr-3 py-2 text-xs bg-white dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl text-zinc-950 dark:text-zinc-100 placeholder:text-zinc-400 shadow-[2px_2px_0px_#18181b] dark:shadow-[2px_2px_0px_#000] focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-white dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl shadow-[2px_2px_0px_#18181b] dark:shadow-[2px_2px_0px_#000]">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              title={pick('Tampilan Grid', 'Grid View')}
              className={`p-1.5 rounded-lg transition-colors ${
                viewMode === 'grid'
                  ? 'bg-[#F5C518] text-zinc-950'
                  : 'text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-200'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              title={pick('Tampilan Tabel', 'List View')}
              className={`p-1.5 rounded-lg transition-colors ${
                viewMode === 'list'
                  ? 'bg-[#F5C518] text-zinc-950'
                  : 'text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-200'
              }`}
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => void fetchListing(currentPath)}
            title={pick('Segarkan daftar', 'Refresh list')}
            className="neo-btn-secondary p-2 rounded-xl"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Dropzone + File View */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (e.dataTransfer.files.length > 0) {
            handleUploadFiles(e.dataTransfer.files);
          }
        }}
        className={`neo-card rounded-2xl overflow-hidden transition-colors ${
          isDragging ? 'ring-4 ring-[#F5C518]/60' : ''
        }`}
      >
        {isDragging && (
          <div className="px-4 py-3 bg-[#F5C518] border-b-2 border-zinc-900 text-xs font-extrabold text-zinc-950 text-center">
            {pick('Lepaskan berkas di sini untuk langsung mengunggah ke', 'Drop files here to upload directly to')}{' '}
            /DATA/{currentPath || ''}
          </div>
        )}

        {loading && !listing ? (
          <div className="p-8 space-y-3">
            {[1, 2, 3, 4].map((row) => (
              <div
                key={row}
                className="h-9 bg-zinc-100 dark:bg-zinc-800 rounded-lg animate-pulse"
              />
            ))}
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-sm font-bold text-zinc-800 dark:text-zinc-200">
              {pick('Folder ini masih kosong.', 'This folder is empty.')}
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
              {pick(
                'Seret dan lepas berkas ke area ini atau klik tombol Unggah Berkas di atas.',
                'Drag and drop files here or click Upload Files above.'
              )}
            </p>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="p-5 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3.5">
            {filteredEntries.map((entry) => (
              <div
                key={entry.path}
                className="group relative rounded-xl bg-[#FAF9F6] dark:bg-zinc-950/70 border border-zinc-300 dark:border-zinc-800 hover:border-zinc-900 dark:hover:border-zinc-500 transition-colors p-3.5 flex flex-col justify-between"
              >
                <button
                  type="button"
                  onClick={() => void handleOpenEntry(entry)}
                  className="text-left flex flex-col items-start w-full"
                >
                  {entry.mimeCategory === 'image' ? (
                    <div className="w-full h-24 rounded-lg overflow-hidden border border-zinc-300 dark:border-zinc-800 bg-zinc-200 dark:bg-zinc-800 mb-3">
                      <AuthenticatedImage
                        filePath={entry.path}
                        alt={entry.name}
                        className="w-full h-full object-cover"
                        authFetch={authFetch}
                      />
                    </div>
                  ) : (
                    <div className="w-11 h-11 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-900 dark:border-zinc-700 flex items-center justify-center mb-3 shadow-[2px_2px_0px_#18181b] dark:shadow-[2px_2px_0px_#000]">
                      {renderFileIcon(entry, true)}
                    </div>
                  )}
                  <span className="text-xs font-bold text-zinc-950 dark:text-zinc-100 truncate w-full group-hover:underline decoration-[#F5C518] decoration-2">
                    {entry.name}
                  </span>
                  <span className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400 mt-0.5">
                    {entry.isDirectory ? 'Folder' : formatBytes(entry.sizeBytes)}
                  </span>
                </button>

                <div className="mt-3 pt-2 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-end gap-1">
                  {!entry.isDirectory && (
                    <button
                      type="button"
                      onClick={() => void handleDownloadFile(entry)}
                      title={pick('Unduh', 'Download')}
                      className="p-1.5 rounded-md text-zinc-600 dark:text-zinc-300 hover:bg-white dark:hover:bg-zinc-900"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setRenameTarget(entry);
                      setRenameValue(entry.name);
                    }}
                    title={pick('Ubah Nama', 'Rename')}
                    className="p-1.5 rounded-md text-zinc-600 dark:text-zinc-300 hover:bg-white dark:hover:bg-zinc-900"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(entry)}
                    title={pick('Hapus', 'Delete')}
                    className="p-1.5 rounded-md text-zinc-500 hover:text-red-600 hover:bg-white dark:hover:bg-zinc-900"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b-2 border-zinc-900 dark:border-zinc-800 text-xs font-bold text-zinc-600 dark:text-zinc-400">
                  <th className="py-3 px-4">{pick('Nama Berkas / Folder', 'File / Folder Name')}</th>
                  <th className="py-3 px-4 text-right">{pick('Ukuran', 'Size')}</th>
                  <th className="py-3 px-4 text-right">{pick('Terakhir Diubah', 'Last Modified')}</th>
                  <th className="py-3 px-4 text-right">{pick('Aksi', 'Actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 text-xs">
                {filteredEntries.map((entry) => (
                  <tr
                    key={entry.path}
                    className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40 transition-colors"
                  >
                    <td className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => void handleOpenEntry(entry)}
                        className="flex items-center gap-2.5 text-left group"
                      >
                        {renderFileIcon(entry)}
                        <span className="font-bold text-zinc-950 dark:text-zinc-100 group-hover:underline decoration-[#F5C518] decoration-2">
                          {entry.name}
                        </span>
                      </button>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                      {entry.isDirectory ? '—' : formatBytes(entry.sizeBytes)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                      {formatDateTime(entry.modifiedAt)}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center justify-end gap-1">
                        {!entry.isDirectory && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleOpenEntry(entry)}
                              title={pick('Pratinjau / Edit', 'Preview / Edit')}
                              className="p-1.5 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDownloadFile(entry)}
                              title={pick('Unduh', 'Download')}
                              className="p-1.5 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setRenameTarget(entry);
                            setRenameValue(entry.name);
                          }}
                          title={pick('Ubah Nama', 'Rename')}
                          className="p-1.5 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(entry)}
                          title={pick('Hapus', 'Delete')}
                          className="p-1.5 rounded-lg text-zinc-500 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Folder Modal */}
      {showMkdir && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/50 backdrop-blur-xs"
            onClick={() => setShowMkdir(false)}
          />
          <form
            onSubmit={handleCreateFolder}
            className="neo-card relative z-10 w-full max-w-sm rounded-2xl p-6"
          >
            <h3 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Buat Folder Baru', 'Create New Folder')}
            </h3>
            <input
              type="text"
              autoFocus
              required
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={pick('Nama folder...', 'Folder name...')}
              className="mt-3 w-full px-3 py-2 text-xs bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowMkdir(false)}
                className="neo-btn-secondary px-3.5 py-2 text-xs font-bold rounded-xl"
              >
                {pick('Batal', 'Cancel')}
              </button>
              <button
                type="submit"
                className="neo-btn-primary px-3.5 py-2 text-xs font-bold rounded-xl"
              >
                {pick('Buat Folder', 'Create Folder')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/50 backdrop-blur-xs"
            onClick={() => setRenameTarget(null)}
          />
          <form
            onSubmit={handleRenameSubmit}
            className="neo-card relative z-10 w-full max-w-sm rounded-2xl p-6"
          >
            <h3 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Ubah Nama', 'Rename')}
            </h3>
            <input
              type="text"
              autoFocus
              required
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="mt-3 w-full px-3 py-2 text-xs bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="neo-btn-secondary px-3.5 py-2 text-xs font-bold rounded-xl"
              >
                {pick('Batal', 'Cancel')}
              </button>
              <button
                type="submit"
                className="neo-btn-primary px-3.5 py-2 text-xs font-bold rounded-xl"
              >
                {pick('Simpan Nama', 'Save Name')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/50 backdrop-blur-xs"
            onClick={() => setDeleteTarget(null)}
          />
          <div className="neo-card relative z-10 w-full max-w-sm rounded-2xl p-6">
            <h3 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Hapus', 'Delete')}{' '}
              {deleteTarget.isDirectory ? 'Folder' : pick('Berkas', 'File')}?
            </h3>
            <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">
              {pick('Item', 'Item')} <span className="font-mono font-bold">{deleteTarget.name}</span>{' '}
              {pick(
                'akan dihapus permanen dari penyimpanan server.',
                'will be permanently deleted from server storage.'
              )}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="neo-btn-secondary px-3.5 py-2 text-xs font-bold rounded-xl"
              >
                {pick('Batal', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteConfirm()}
                className="px-3.5 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 border-2 border-zinc-950 rounded-xl shadow-[2px_2px_0px_#18181b]"
              >
                {pick('Hapus Permanen', 'Delete Permanently')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* File Preview / Text Editor Modal */}
      {previewEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/60 backdrop-blur-xs"
            onClick={() => setPreviewEntry(null)}
          />
          <div className="neo-card relative z-10 w-full max-w-3xl rounded-2xl overflow-hidden flex flex-col max-h-[88vh]">
            <div className="px-5 py-4 border-b-2 border-zinc-900 dark:border-zinc-800 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="font-display text-sm font-extrabold text-zinc-950 dark:text-zinc-50 truncate">
                  {previewEntry.name}
                </h3>
                <p className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
                  {formatBytes(previewEntry.sizeBytes)} · /DATA/{previewEntry.path}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleDownloadFile(previewEntry)}
                  className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{pick('Unduh', 'Download')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewEntry(null)}
                  className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-y-auto flex-1">
              {previewEntry.mimeCategory === 'image' ? (
                <div className="flex items-center justify-center bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 rounded-xl p-4 min-h-[260px]">
                  <AuthenticatedImage
                    filePath={previewEntry.path}
                    alt={previewEntry.name}
                    className="max-h-[60vh] rounded object-contain"
                    authFetch={authFetch}
                  />
                </div>
              ) : previewEntry.mimeCategory === 'code' ||
                previewEntry.mimeCategory === 'document' ? (
                <div className="space-y-3">
                  {previewTruncated && (
                    <p className="text-xs text-amber-700 dark:text-amber-400 font-bold">
                      {pick(
                        'Berkas melebihi 512 KB, hanya menampilkan sebagian isi awal.',
                        'File exceeds 512 KB; showing initial content only.'
                      )}
                    </p>
                  )}
                  <textarea
                    rows={16}
                    value={previewText}
                    onChange={(e) => {
                      setPreviewText(e.target.value);
                      setSavedTextOk(false);
                    }}
                    className="w-full p-4 font-mono text-xs bg-zinc-950 text-zinc-100 border-2 border-zinc-900 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#F5C518] leading-relaxed"
                  />
                  {!previewTruncated && (
                    <div className="flex items-center justify-between">
                      {savedTextOk ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                          <Check className="w-4 h-4" />
                          <span>{pick('Berkas berhasil disimpan', 'File saved successfully')}</span>
                        </span>
                      ) : (
                        <span />
                      )}
                      <button
                        type="button"
                        disabled={savingText}
                        onClick={() => void handleSaveText()}
                        className="neo-btn-primary px-4 py-2 text-xs font-bold rounded-xl disabled:opacity-50"
                      >
                        {savingText
                          ? pick('Menyimpan...', 'Saving...')
                          : pick('Simpan Perubahan', 'Save Changes')}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-zinc-500 dark:text-zinc-400">
                  {pick(
                    'Pratinjau langsung tidak tersedia untuk tipe berkas biner ini. Gunakan tombol Unduh di kanan atas untuk membuka di perangkat Anda.',
                    'Live preview is unavailable for this binary file type. Use the Download button above to open it on your device.'
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
