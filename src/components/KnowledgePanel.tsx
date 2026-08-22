import { useRef, useState } from "react";
import { useKnowledge } from "../hooks/useKnowledge";

interface KnowledgePanelProps {
  isOpen: boolean;
  onClose: () => void;
  deviceId: string;
}

/** Lets the user upload or paste reference material that the avatar will
 *  ground its answers in (RAG). Backed by /api/knowledge/:deviceId and
 *  server/knowledge.js — see useKnowledge for the client-side logic. */
export function KnowledgePanel({ isOpen, onClose, deviceId }: KnowledgePanelProps) {
  const { documents, loading, error, addDocument, addFile, removeDocument, clearAll } = useKnowledge(deviceId);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteText, setPasteText] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const handleFiles = async (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      await addFile(file);
    }
  };

  const handlePasteSubmit = async () => {
    if (!pasteText.trim()) return;
    const ok = await addDocument(pasteTitle.trim() || "Pasted note", pasteText);
    if (ok) {
      setPasteText("");
      setPasteTitle("");
      setPasteOpen(false);
    }
  };

  return (
    <>
      <div aria-hidden="true" onClick={onClose} className="fixed inset-0 z-[97]" />
      <div
        role="dialog"
        aria-label="Knowledge base"
        className="fixed right-0 top-0 z-[98] h-full w-[360px] animate-slide-in-left overflow-y-auto border-l border-ink/[0.08] bg-void-2/90 backdrop-blur-3xl"
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-2">
          <span className="font-[family-name:var(--font-space-grotesk)] text-base font-medium text-ink">
            Knowledge base
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close knowledge base"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <path d="M1 1l12 12M13 1L1 13" />
            </svg>
          </button>
        </div>

        <div className="space-y-3 px-5 pb-8">
          <p className="text-xs leading-relaxed text-ink-faint">
            Upload documents or paste notes. When a question can be answered from them, the avatar will ground
            its reply in this material and mention the source.
          </p>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex-1 rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink transition-colors hover:bg-ink/[0.08]"
            >
              Upload file
            </button>
            <button
              type="button"
              onClick={() => setPasteOpen((v) => !v)}
              className="flex-1 rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink transition-colors hover:bg-ink/[0.08]"
            >
              Paste text
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.md,.csv,.json,text/plain"
            multiple
            className="hidden"
            onChange={(e) => {
              void handleFiles(e.target.files);
              e.target.value = "";
            }}
          />

          {pasteOpen && (
            <div className="space-y-2 rounded-xl border border-ink/[0.08] bg-ink/[0.04] p-3">
              <input
                type="text"
                value={pasteTitle}
                onChange={(e) => setPasteTitle(e.target.value)}
                placeholder="Source name (optional)"
                className="w-full rounded-lg border border-ink/[0.08] bg-transparent px-2 py-1.5 text-sm text-ink outline-none placeholder:text-ink-faint"
              />
              <textarea
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="Paste text to ground answers in..."
                rows={6}
                className="w-full resize-none rounded-lg border border-ink/[0.08] bg-transparent px-2 py-1.5 text-sm text-ink outline-none placeholder:text-ink-faint"
              />
              <button
                type="button"
                onClick={() => void handlePasteSubmit()}
                disabled={loading || !pasteText.trim()}
                className="w-full rounded-lg bg-ink/[0.12] px-3 py-1.5 text-sm text-ink transition-colors hover:bg-ink/[0.18] disabled:opacity-40"
              >
                Add to knowledge base
              </button>
            </div>
          )}

          {error && <p className="text-xs text-red-400">{error}</p>}

          <div className="space-y-2">
            {documents.length === 0 && !loading && (
              <p className="text-xs text-ink-faint">No documents yet — nothing is grounded.</p>
            )}
            {documents.map((doc) => (
              <div
                key={doc.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-ink/[0.08] bg-ink/[0.03] px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm text-ink">{doc.source}</p>
                  <p className="text-[11px] text-ink-faint">{doc.chunkCount} chunk{doc.chunkCount === 1 ? "" : "s"}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void removeDocument(doc.id)}
                  aria-label={`Remove ${doc.source}`}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.08] hover:text-ink"
                >
                  <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                    <path d="M1 1l12 12M13 1L1 13" />
                  </svg>
                </button>
              </div>
            ))}
          </div>

          {documents.length > 0 && (
            <button
              type="button"
              onClick={() => void clearAll()}
              className="w-full rounded-xl border border-ink/[0.08] px-3 py-2 text-xs text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink"
            >
              Clear all documents
            </button>
          )}
        </div>
      </div>
    </>
  );
}
