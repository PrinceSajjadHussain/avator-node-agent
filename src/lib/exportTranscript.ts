import type { ChatTurn } from "../types";

/** Formats a single turn's timestamp for a transcript header line. */
function formatStamp(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * Renders the chat history as a Markdown transcript with a heading, one
 * section per turn (speaker + timestamp), and the message body as a
 * blockquote-free paragraph so it stays readable in any Markdown viewer.
 */
export function historyToMarkdown(history: ChatTurn[], title = "Aera Conversation"): string {
  const lines: string[] = [`# ${title}`, "", `_Exported ${formatStamp(Date.now())}_`, ""];
  for (const turn of history) {
    const speaker = turn.role === "user" ? "You" : "Aera";
    lines.push(`### ${speaker} — ${formatStamp(turn.ts)}`, "", turn.text, "");
  }
  return lines.join("\n");
}

/** Plain-text lines used both for the .txt export and as the PDF body. */
export function historyToLines(history: ChatTurn[]): { speaker: string; stamp: string; text: string }[] {
  return history.map((t) => ({
    speaker: t.role === "user" ? "You" : "Aera",
    stamp: formatStamp(t.ts),
    text: t.text,
  }));
}

/**
 * Renders the chat history as a downloadable PDF: one heading, then a
 * speaker + timestamp line followed by the wrapped message text per turn,
 * paginating automatically once content runs past the page bottom.
 */
export async function downloadHistoryAsPdf(history: ChatTurn[], filename: string, title = "Aera Conversation") {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "pt", format: "letter" });

  const marginX = 54;
  const marginTop = 64;
  const marginBottom = 64;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const textWidth = pageWidth - marginX * 2;

  let y = marginTop;

  function ensureSpace(lineHeight: number) {
    if (y + lineHeight > pageHeight - marginBottom) {
      doc.addPage();
      y = marginTop;
    }
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.text(title, marginX, y);
  y += 22;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(120);
  doc.text(`Exported ${formatStamp(Date.now())}`, marginX, y);
  doc.setTextColor(0);
  y += 28;

  for (const turn of historyToLines(history)) {
    ensureSpace(34);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(`${turn.speaker}`, marginX, y);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(130);
    const speakerWidth = doc.getTextWidth(turn.speaker + " ");
    doc.text(turn.stamp, marginX + speakerWidth + 12, y);
    doc.setTextColor(0);
    y += 16;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    const wrapped = doc.splitTextToSize(turn.text, textWidth) as string[];
    for (const line of wrapped) {
      ensureSpace(16);
      doc.text(line, marginX, y);
      y += 16;
    }
    y += 10;
  }

  doc.save(filename);
}

export function downloadTextFile(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
