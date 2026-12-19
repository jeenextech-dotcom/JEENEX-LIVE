import {useEffect, useMemo, useState} from 'react';
import {
  Calendar,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  Film,
  HardDrive,
  Info,
  MoreVertical,
  Play,
  Radio,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import {formatFileSize, formatDurationLabel} from '../services/mediaValidationService';
import {
  deleteRecording,
  getRecordingBlob,
  getRecordingsStorageEstimate,
  listUserRecordings,
  type RecordingsStorageEstimate,
  renameRecording,
} from '../services/recordingsLibraryStorage';
import type {
  AppScreen,
  HistorySessionItem,
  LocalRecordingItem,
} from '../types/app';

export type RecordingsFilterTab = 'all' | 'live_9_16' | 'full_16_9';

interface RecordingsScreenProps {
  userId: string;
  dualFormatEnabled: boolean;
  liveHistory: HistorySessionItem[];
  onNavigate: (screen: AppScreen) => void;
  onNotify: (msg: string) => void;
}

function formatRecordingDate(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return isoString;
  const datePart = parsed.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timePart = parsed.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${datePart}, ${timePart}`;
}

export function triggerRawBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 5000);
}

export function RecordingsScreen({
  userId,
  dualFormatEnabled,
  liveHistory,
  onNavigate,
  onNotify,
}: RecordingsScreenProps) {
  const [activeTab, setActiveTab] = useState<RecordingsFilterTab>('full_16_9');
  const [recordings, setRecordings] = useState<LocalRecordingItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [storageEstimate, setStorageEstimate] =
    useState<RecordingsStorageEstimate | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedBlob, setSelectedBlob] = useState<Blob | null>(null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [isLoadingBlob, setIsLoadingBlob] = useState(false);

  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const refreshLibrary = async () => {
    setIsLoading(true);
    try {
      const [items, est] = await Promise.all([
        listUserRecordings(userId),
        getRecordingsStorageEstimate(userId),
      ]);
      setRecordings(items);
      setStorageEstimate(est);
      setSelectedId((curr) => {
        if (curr && items.some((r) => r.id === curr)) return curr;
        return items[0]?.id ?? null;
      });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void refreshLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const selectedRecording = useMemo(
    () => recordings.find((r) => r.id === selectedId) ?? null,
    [recordings, selectedId]
  );

  useEffect(() => {
    let active = true;
    let currentUrl: string | null = null;

    if (!selectedRecording || selectedRecording.status !== 'saved') {
      setSelectedBlob(null);
      setPreviewObjectUrl(null);
      return;
    }

    setIsLoadingBlob(true);
    void getRecordingBlob(selectedRecording.id, userId)
      .then((blob) => {
        if (!active) return;
        if (blob && blob.size > 0) {
          currentUrl = URL.createObjectURL(blob);
          setSelectedBlob(blob);
          setPreviewObjectUrl(currentUrl);
        } else {
          setSelectedBlob(null);
          setPreviewObjectUrl(null);
        }
      })
      .finally(() => {
        if (active) setIsLoadingBlob(false);
      });

    return () => {
      active = false;
      if (currentUrl) {
        URL.revokeObjectURL(currentUrl);
      }
    };
  }, [selectedRecording, userId]);

  const fullVideos169 = useMemo(
    () => recordings.filter((r) => r.format === '16:9'),
    [recordings]
  );

  const liveSessions916 = useMemo(
    () =>
      liveHistory.filter(
        (h) =>
          h.isSample === false &&
          (h.aspectRatio === '9:16' || activeTab === 'live_9_16')
      ),
    [liveHistory, activeTab]
  );

  const visibleRecordings = useMemo(() => {
    if (activeTab === 'full_16_9') return fullVideos169;
    if (activeTab === 'live_9_16') {
      return recordings.filter((r) => r.format === '9:16');
    }
    return recordings;
  }, [activeTab, fullVideos169, recordings]);

  const handleDownloadRecording = async (item: LocalRecordingItem) => {
    if (item.status !== 'saved') {
      onNotify('Wait until the recording is finalized and saved before downloading.');
      return;
    }
    const blob =
      selectedRecording?.id === item.id && selectedBlob
        ? selectedBlob
        : await getRecordingBlob(item.id, userId);

    if (!blob || blob.size === 0) {
      onNotify('Recording file was not found in local app storage.');
      return;
    }
    triggerRawBlobDownload(blob, item.fileName);
    onNotify(`Downloading original 16:9 video (${item.fileName})`);
  };

  const handleShareRecording = async (item: LocalRecordingItem) => {
    if (item.status !== 'saved') {
      onNotify('Recording must finish saving before sharing.');
      return;
    }
    const blob =
      selectedRecording?.id === item.id && selectedBlob
        ? selectedBlob
        : await getRecordingBlob(item.id, userId);
    if (!blob) {
      onNotify('Recording file was not found in local app storage.');
      return;
    }

    const file = new File([blob], item.fileName, {type: item.mimeType});
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      (!navigator.canShare || navigator.canShare({files: [file]}))
    ) {
      try {
        await navigator.share({
          title: item.title,
          text: `${item.title} (${item.format} · ${item.resolutionLabel})`,
          files: [file],
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }

    onNotify(
      'Direct file sharing is unavailable in this browser — use Download (16:9) to save and share.'
    );
  };

  const handleStartRename = (item: LocalRecordingItem) => {
    setOpenMenuId(null);
    setRenamingId(item.id);
    setRenameDraft(item.title);
  };

  const handleSaveRename = async (item: LocalRecordingItem) => {
    const clean = renameDraft.trim();
    if (!clean) {
      onNotify('Enter a recording title.');
      return;
    }
    const updated = await renameRecording(item.id, userId, clean);
    if (updated) {
      setRecordings((prev) =>
        prev.map((r) => (r.id === item.id ? updated : r))
      );
      setRenamingId(null);
      onNotify('Recording renamed');
    } else {
      onNotify('Unable to rename recording.');
    }
  };

  const handleConfirmDelete = async (item: LocalRecordingItem) => {
    const ok = await deleteRecording(item.id, userId);
    setConfirmDeleteId(null);
    setOpenMenuId(null);
    if (ok) {
      const remaining = recordings.filter((r) => r.id !== item.id);
      setRecordings(remaining);
      if (selectedId === item.id) {
        setSelectedId(remaining[0]?.id ?? null);
      }
      const est = await getRecordingsStorageEstimate(userId);
      setStorageEstimate(est);
      onNotify('Recording deleted from JEENEX LIVE storage');
    } else {
      onNotify('Unable to delete recording.');
    }
  };

  const usedBytes = storageEstimate?.usedByUserBytes ?? 0;
  const quotaBytes = storageEstimate?.browserQuotaBytes ?? null;
  const storagePercent =
    quotaBytes && quotaBytes > 0
      ? Math.min(100, Math.max(2, Math.round((usedBytes / quotaBytes) * 100)))
      : usedBytes > 0
        ? 12
        : 0;

  const canDownloadSelected = Boolean(
    selectedRecording &&
      selectedRecording.status === 'saved' &&
      selectedBlob &&
      selectedBlob.size > 0
  );

  return (
    <div className="space-y-5">
      {/* Glowing Recordings Hero Banner */}
      <section className="studio-hero-banner rounded-[22px] p-5">
        <img
          src="/src/assets/images/cinema_grading_suite_1796795141617.jpg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-28 mix-blend-screen"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-10 right-8 h-28 w-44 rounded-full bg-[#FF6A00]/42 blur-2xl"
        />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-white shadow-[0_0_22px_rgba(255,106,0,0.48)] ring-1 ring-white/25">
              <Film className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-xl font-extrabold text-white">
                Recordings
              </h2>
              <p className="text-xs text-slate-200/85">
                Private JEENEX LIVE Recordings Library · Never auto-published
              </p>
            </div>
          </div>

          <div className="min-w-[220px] rounded-xl border border-white/20 bg-white px-3.5 py-2.5 shadow-lg">
            <div className="flex items-center justify-between gap-3 text-xs font-semibold text-[#475569] tabular-nums">
              <span className="inline-flex items-center gap-1.5 text-[#475569]">
                <HardDrive className="h-3.5 w-3.5 text-[#FF6A00]" aria-hidden="true" />
                Storage Used:
            </span>
            <span className="text-[#0A162E]">
              {formatFileSize(usedBytes)}
              {quotaBytes ? ` / ${formatFileSize(quotaBytes)}` : ''}
            </span>
          </div>
          <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-[#FF6A00] transition-all"
              style={{width: `${storagePercent}%`}}
            />
          </div>
        </div>
        </div>
      </section>

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            {id: 'all', label: `All Recordings (${recordings.length})`},
            {id: 'live_9_16', label: `Live Recordings (9:16)`},
            {id: 'full_16_9', label: `Full Videos (16:9) (${fullVideos169.length})`},
          ] as Array<{id: RecordingsFilterTab; label: string}>
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`h-10 rounded-full px-4 text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-gradient-to-r from-[#FF7B00] to-[#FF4D00] text-white shadow-[0_6px_16px_rgba(255,106,0,0.4)]'
                  : 'border border-white/20 bg-[#0D1C3D]/85 text-slate-100 hover:border-[#FF8533]/60 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Main Split: Recording List (Left) + Preview & Download Inspector (Right) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left List */}
        <div className="space-y-3 lg:col-span-7">
          {activeTab === 'full_16_9' && (
            <div className="flex items-center justify-between px-1">
              <h3 className="font-display text-sm font-bold text-[#0A162E]">
                Full Videos (16:9)
              </h3>
              <span className="text-xs text-[#64748B] tabular-nums">
                {fullVideos169.length} saved
              </span>
            </div>
          )}

          {isLoading ? (
            <div className="studio-glass rounded-2xl p-8 text-center text-xs text-[#64748B]">
              Loading JEENEX LIVE recordings...
            </div>
          ) : visibleRecordings.length === 0 &&
            !(activeTab === 'live_9_16' && liveSessions916.length > 0) ? (
            <div className="studio-glass rounded-2xl p-8 text-center space-y-3">
              <Film className="mx-auto h-10 w-10 text-[#FF6A00]" aria-hidden="true" />
              <div>
                <p className="font-display text-base font-bold text-[#0A162E]">
                  {activeTab === 'live_9_16'
                    ? 'No 9:16 Live Recordings Found'
                    : 'No Full 16:9 Videos Saved Yet'}
                </p>
                <p className="mt-1 text-xs text-[#64748B] max-w-md mx-auto">
                  {activeTab === 'live_9_16'
                    ? 'Go live in 9:16 Portrait to view your broadcast logs, or enable Dual Format Recording (16:9) in Live Setup.'
                    : 'Enable Dual Format Recording (16:9) in Live Setup before starting a live stream to automatically save full uncropped 16:9 videos here.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('studio')}
                className="btn-studio-orange inline-flex h-10 items-center gap-2 rounded-xl px-4 text-xs font-bold cursor-pointer"
              >
                <Radio className="h-4 w-4" aria-hidden="true" />
                Open Live Setup
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleRecordings.map((rec) => {
                const isSelected = selectedRecording?.id === rec.id;
                return (
                  <div
                    key={rec.id}
                    className={`relative rounded-2xl border p-3 transition-all shadow-sm ${
                      isSelected
                        ? 'border-[#FF6A00] bg-orange-50/40 ring-1 ring-[#FF6A00]/25'
                        : 'border-[#E2E8F0] bg-white hover:border-[#0A162E]/35'
                    }`}
                  >
                    <div className="flex items-start gap-3.5">
                      <button
                        type="button"
                        onClick={() => setSelectedId(rec.id)}
                        className="relative aspect-video w-32 shrink-0 overflow-hidden rounded-xl bg-[#0A162E] cursor-pointer sm:w-40"
                        aria-label={`Preview ${rec.title}`}
                      >
                        {rec.thumbnailDataUrl ? (
                          <img
                            src={rec.thumbnailDataUrl}
                            alt={rec.title}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-[#0A162E] text-slate-300">
                            <Film className="h-7 w-7 text-[#FF6A00]" aria-hidden="true" />
                          </div>
                        )}
                        <span className="absolute inset-0 flex items-center justify-center bg-black/25">
                          <span className="flex h-8 w-8 items-center justify-center rounded-full border border-white/80 bg-black/65 text-white">
                            <Play className="h-3.5 w-3.5 fill-white ml-0.5" aria-hidden="true" />
                          </span>
                        </span>
                        <span className="absolute bottom-1.5 right-1.5 rounded bg-black/85 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white tabular-nums">
                          {formatDurationLabel(rec.durationSeconds)}
                        </span>
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedId(rec.id)}
                            className="min-w-0 text-left cursor-pointer"
                          >
                            <h4 className="truncate font-display text-sm font-bold text-[#0A162E] sm:text-base">
                              {rec.title}
                            </h4>
                          </button>

                          <div className="relative shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setOpenMenuId((curr) =>
                                  curr === rec.id ? null : rec.id
                                )
                              }
                              aria-label={`Actions for ${rec.title}`}
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-[#64748B] hover:bg-slate-100 hover:text-[#0A162E] cursor-pointer"
                            >
                              <MoreVertical className="h-4 w-4" aria-hidden="true" />
                            </button>

                            {openMenuId === rec.id && (
                              <div className="absolute right-0 top-9 z-20 w-44 rounded-xl border border-[#CBD5E1] bg-white p-1.5 shadow-xl text-xs">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedId(rec.id);
                                    setOpenMenuId(null);
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-semibold text-[#0A162E] hover:bg-slate-100 cursor-pointer"
                                >
                                  <Play className="h-3.5 w-3.5 text-[#FF6A00]" />
                                  Preview
                                </button>
                                {rec.status === 'saved' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      void handleDownloadRecording(rec);
                                    }}
                                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-semibold text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                    Download (16:9)
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleStartRename(rec)}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-semibold text-[#0A162E] hover:bg-slate-100 cursor-pointer"
                                >
                                  <Edit3 className="h-3.5 w-3.5 text-amber-600" />
                                  Rename
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    void handleShareRecording(rec);
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-semibold text-[#0A162E] hover:bg-slate-100 cursor-pointer"
                                >
                                  <Share2 className="h-3.5 w-3.5 text-[#0A162E]" />
                                  Share
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    setConfirmDeleteId(rec.id);
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  Delete
                                </button>
                              </div>
                            )}
                          </div>
                        </div>

                        <p className="mt-1 flex items-center gap-1.5 text-xs text-[#64748B] tabular-nums">
                          <Calendar className="h-3.5 w-3.5 text-[#64748B] shrink-0" aria-hidden="true" />
                          <span>{formatRecordingDate(rec.createdAt)}</span>
                        </p>

                        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs tabular-nums">
                          <span className="rounded bg-[#0A162E] px-2 py-0.5 text-[11px] font-bold text-white">
                            {rec.format} Full Video
                          </span>
                          <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                            {rec.resolutionLabel} | {rec.fps} FPS
                          </span>
                          <span className="font-semibold text-[#475569]">
                            {formatFileSize(rec.fileSizeBytes)}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Real 9:16 Live Sessions when browsing Live Recordings (9:16) */}
              {activeTab === 'live_9_16' &&
                liveSessions916.map((session) => (
                  <div
                    key={session.id}
                    className="rounded-2xl border border-[#E2E8F0] bg-white p-3.5 shadow-sm flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-display text-sm font-bold text-[#0A162E]">
                        {session.title}
                      </p>
                      <p className="mt-1 text-xs text-[#64748B] tabular-nums">
                        {session.date} · {session.startTime} · Duration{' '}
                        {session.duration} · {session.aspectRatio ?? '9:16'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate('history')}
                      className="h-9 shrink-0 rounded-xl border border-[#CBD5E1] bg-white px-3 text-xs font-bold text-[#0A162E] hover:bg-slate-50 cursor-pointer"
                    >
                      View Log
                    </button>
                  </div>
                ))}
            </div>
          )}

          {/* Bottom Dual Format Recording Summary Strip */}
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5">
              <Info className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
              <span className="font-bold text-[#0A162E]">Dual Format Recording</span>
              <span
                className={`rounded-md px-2 py-0.5 text-[11px] font-extrabold ${
                  dualFormatEnabled
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-200 text-[#475569]'
                }`}
              >
                {dualFormatEnabled ? 'ON' : 'OFF'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#334155]">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                Live Streamed: 9:16 (Portrait)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                Full Video Saved: 16:9 (Landscape)
              </span>
            </div>
          </div>
        </div>

        {/* Right Column: In-App Video Preview, Metadata & Download (16:9) */}
        <div className="lg:col-span-5">
          <div className="studio-glass rounded-2xl p-4 space-y-4 sticky top-20">
            {selectedRecording ? (
              <>
                <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-[#0A162E] border border-[#E2E8F0]">
                  {isLoadingBlob ? (
                    <div className="flex h-full w-full items-center justify-center text-xs text-slate-300">
                      Loading 16:9 preview...
                    </div>
                  ) : previewObjectUrl ? (
                    <video
                      key={previewObjectUrl}
                      src={previewObjectUrl}
                      controls
                      playsInline
                      poster={selectedRecording.thumbnailDataUrl ?? undefined}
                      className="h-full w-full bg-black object-contain"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center p-4 text-center text-xs text-slate-300">
                      <Film className="mb-2 h-8 w-8 text-[#FF6A00]" aria-hidden="true" />
                      <p>
                        {selectedRecording.status === 'saved'
                          ? 'Preview unavailable for this saved file.'
                          : 'Recording is finalizing...'}
                      </p>
                    </div>
                  )}
                </div>

                {renamingId === selectedRecording.id ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      aria-label="New recording title"
                      maxLength={80}
                      className="studio-input h-10 flex-1 rounded-xl px-3 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveRename(selectedRecording)}
                      className="btn-studio-orange inline-flex h-10 items-center justify-center rounded-xl px-3 text-xs font-bold cursor-pointer"
                    >
                      <Check className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingId(null)}
                      className="inline-flex h-10 items-center justify-center rounded-xl border border-[#CBD5E1] bg-white px-3 text-xs font-bold text-[#475569] hover:bg-slate-50 cursor-pointer"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <div>
                    <h3 className="font-display text-lg font-bold text-[#0A162E]">
                      {selectedRecording.title}
                    </h3>
                    <div className="mt-2 space-y-1.5 text-xs text-[#475569] tabular-nums">
                      <p className="flex items-center gap-2">
                        <Calendar className="h-3.5 w-3.5 text-[#FF6A00]" aria-hidden="true" />
                        <span>{formatRecordingDate(selectedRecording.createdAt)}</span>
                      </p>
                      <p className="flex items-center gap-2">
                        <Film className="h-3.5 w-3.5 text-[#0A162E]" aria-hidden="true" />
                        <span>
                          Full Video ({selectedRecording.format}) · Duration{' '}
                          {formatDurationLabel(selectedRecording.durationSeconds)}
                        </span>
                      </p>
                      <p className="flex items-center gap-2">
                        <HardDrive className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
                        <span>
                          {selectedRecording.resolutionLabel} | {selectedRecording.fps} FPS ·{' '}
                          {formatFileSize(selectedRecording.fileSizeBytes)}
                        </span>
                      </p>
                    </div>
                  </div>
                )}

                {confirmDeleteId === selectedRecording.id ? (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 space-y-2.5 text-xs">
                    <p className="font-semibold text-rose-800">
                      Delete "{selectedRecording.title}" permanently from JEENEX LIVE storage?
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="h-9 flex-1 rounded-lg border border-[#CBD5E1] bg-white font-semibold text-[#0A162E] hover:bg-slate-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleConfirmDelete(selectedRecording)}
                        className="h-9 flex-1 rounded-lg bg-[#E53935] font-bold text-white cursor-pointer"
                      >
                        Confirm Delete
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5 pt-1">
                    {canDownloadSelected && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <button
                          type="button"
                          onClick={() => void handleDownloadRecording(selectedRecording)}
                          className="btn-studio-orange flex h-12 w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-extrabold uppercase tracking-wide cursor-pointer"
                        >
                          <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>Download (16:9)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(selectedRecording.id)}
                          aria-label={`Remove Video ${selectedRecording.title}`}
                          className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 text-sm font-extrabold uppercase tracking-wide text-rose-700 hover:bg-rose-100 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>Remove Video</span>
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => void handleShareRecording(selectedRecording)}
                        className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[#CBD5E1] bg-white text-xs font-bold text-[#0A162E] hover:bg-slate-50 cursor-pointer"
                      >
                        <Share2 className="h-3.5 w-3.5 text-[#0A162E]" aria-hidden="true" />
                        Share
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStartRename(selectedRecording)}
                        className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[#CBD5E1] bg-white text-xs font-bold text-[#0A162E] hover:bg-slate-50 cursor-pointer"
                      >
                        <Edit3 className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(selectedRecording.id)}
                        className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Delete
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="flex min-h-[260px] flex-col items-center justify-center text-center p-4">
                <Film className="mb-3 h-9 w-9 text-[#94A3B8]" aria-hidden="true" />
                <p className="font-display text-sm font-bold text-[#0A162E]">
                  Select a Recording to Preview
                </p>
                <p className="mt-1 text-xs text-[#64748B]">
                  Your saved 16:9 videos can be previewed, renamed, shared, and downloaded in original quality here.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
