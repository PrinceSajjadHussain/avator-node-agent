import { useCallback, useEffect, useState } from "react";

export interface KnowledgeDocument {
  id: string;
  source: string;
  chunkCount: number;
  addedAt: number;
}

interface UseKnowledgeResult {
  documents: KnowledgeDocument[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  addDocument: (source: string, text: string) => Promise<boolean>;
  addFile: (file: File) => Promise<boolean>;
  removeDocument: (docId: string) => Promise<void>;
  clearAll: () => Promise<void>;
}

/** Manages the per-device RAG knowledge base (see server/knowledge.js).
 *  Documents uploaded here are used to ground the avatar's answers with
 *  citations when they're relevant to what the user asks. */
export function useKnowledge(deviceId: string): UseKnowledgeResult {
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!deviceId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/knowledge/${encodeURIComponent(deviceId)}`);
      const data = await res.json();
      setDocuments(Array.isArray(data.documents) ? data.documents : []);
      setError(null);
    } catch {
      setError("Couldn't load your knowledge base.");
    } finally {
      setLoading(false);
    }
  }, [deviceId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const addDocument = useCallback(
    async (source: string, text: string) => {
      if (!deviceId || !text.trim()) return false;
      setLoading(true);
      try {
        const res = await fetch(`/api/knowledge/${encodeURIComponent(deviceId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source, text }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error || "Failed to add document.");
          return false;
        }
        setError(null);
        await refresh();
        return true;
      } catch {
        setError("Failed to add document.");
        return false;
      } finally {
        setLoading(false);
      }
    },
    [deviceId, refresh]
  );

  const addFile = useCallback(
    async (file: File) => {
      const isPlainText = /\.(txt|md|csv|json)$/i.test(file.name) || file.type.startsWith("text/");
      if (!isPlainText) {
        setError("Only plain text files (.txt, .md, .csv, .json) are supported right now.");
        return false;
      }
      const text = await file.text();
      return addDocument(file.name, text);
    },
    [addDocument]
  );

  const removeDocument = useCallback(
    async (docId: string) => {
      if (!deviceId) return;
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      try {
        await fetch(`/api/knowledge/${encodeURIComponent(deviceId)}/${encodeURIComponent(docId)}`, {
          method: "DELETE",
        });
      } catch {
        /* best effort — refresh will resync state if this failed */
        void refresh();
      }
    },
    [deviceId, refresh]
  );

  const clearAll = useCallback(async () => {
    if (!deviceId) return;
    setDocuments([]);
    try {
      await fetch(`/api/knowledge/${encodeURIComponent(deviceId)}`, { method: "DELETE" });
    } catch {
      void refresh();
    }
  }, [deviceId, refresh]);

  return { documents, loading, error, refresh, addDocument, addFile, removeDocument, clearAll };
}
