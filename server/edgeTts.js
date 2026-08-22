// Edge TTS: free neural text-to-speech via Microsoft Edge's public Read
// Aloud WebSocket endpoint. Returns the synthesized audio AND per-word
// timing boundaries, which the /api/tts layer converts into viseme
// timepoints so the avatar's lips match the audio frame-accurately.
//
// Protocol notes (matches the actively maintained python edge-tts):
//  - Sec-MS-GEC anti-bot token goes in the URL query string and is derived
//    from the current time (5-minute bucket) + the trusted client token.
//  - A 403 means the server's clock differs from ours: we read the server
//    Date header, correct the skew, regenerate the token and retry once.
//  - Word boundaries arrive as text frames with Path:audio.metadata.
//  - Audio arrives as binary frames: 2-byte big-endian header length, then
//    \r\n headers (Path:audio / Content-Type:audio/mpeg), \r\n\r\n, data.
import WebSocket from "ws";
import crypto from "node:crypto";

const BASE_URL = "speech.platform.bing.com/consumer/speech/synthesize/readaloud";
const CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_FULL_VERSION = "143.0.3650.75";
const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split(".", 1)[0];
const SEC_MS_GEC_VERSION = `1-${CHROMIUM_FULL_VERSION}`;
const USER_AGENT =
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
  `(KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`;
const ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const AUDIO_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const TTS_TIMEOUT_MS = 40000;

const WIN_EPOCH_SECONDS = 11644473600;

/**
 * Edge's anti-bot token: SHA256 of (Windows file time rounded down to 5
 * minutes, in 100ns ticks, as a string) + the trusted client token.
 * @param {number} skewSeconds Local-clock correction (0 = none).
 */
function generateSecMsGec(skewSeconds = 0) {
  let ticks = Math.floor(Date.now() / 1000) + skewSeconds + WIN_EPOCH_SECONDS;
  ticks -= ticks % 300;
  ticks *= 1e7;
  return crypto.createHash("sha256").update(`${ticks}${CLIENT_TOKEN}`, "ascii").digest("hex").toUpperCase();
}

function generateMuid() {
  return crypto.randomBytes(16).toString("hex").toUpperCase();
}

function jsDateString() {
  const d = new Date();
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return (
    `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")} ` +
    `${d.getUTCFullYear()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:` +
    `${String(d.getUTCSeconds()).padStart(2, "0")} GMT+0000 (Coordinated Universal Time)`
  );
}

function escapeXml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function splitHeadersAndData(buf, headerLength) {
  const headerEnd = buf.indexOf(Buffer.from("\r\n\r\n"), headerLength);
  const end = headerEnd >= 0 ? headerEnd + 4 : buf.length;
  const headerText = buf.subarray(headerLength, end).toString("utf8");
  const headers = {};
  for (const line of headerText.split("\r\n")) {
    const idx = line.indexOf(":");
    if (idx > 0) headers[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return { headers, data: buf.subarray(end) };
}

function parseServerDate(dateHeader) {
  const t = Date.parse(dateHeader);
  return Number.isFinite(t) ? t / 1000 : null;
}

/** Opens the WebSocket, speaks `text`, resolves with audio + boundaries. */
function openAndSynthesize({ text, voice, rate, pitch, volume, skewSeconds, innerSsml }) {
  return new Promise((resolve, reject) => {
    const connectionId = crypto.randomUUID().replaceAll("-", "");
    const ws = new WebSocket(
      `wss://${BASE_URL}/edge/v1?TrustedClientToken=${CLIENT_TOKEN}&ConnectionId=${connectionId}` +
        `&Sec-MS-GEC=${generateSecMsGec(skewSeconds)}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`,
      {
        headers: {
          "User-Agent": USER_AGENT,
          Origin: ORIGIN,
          Pragma: "no-cache",
          "Cache-Control": "no-cache",
          Cookie: `muid=${generateMuid()};`,
        },
        perMessageDeflate: { threshold: 0 },
        followRedirects: true,
      }
    );

    const audioChunks = [];
    const boundaries = [];
    const timeout = setTimeout(() => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      reject(new Error("edge-tts timed out"));
    }, TTS_TIMEOUT_MS);

    const finish = (err) => {
      clearTimeout(timeout);
      if (err) {
        reject(err);
      } else {
        resolve({ audio: Buffer.concat(audioChunks), boundaries });
      }
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };

    ws.on("error", (err) => finish(err));

    ws.on("unexpected-response", (_req, res) => {
      clearTimeout(timeout);
      const serverDateSeconds = parseServerDate(res.headers && res.headers.date);
      const err = new Error(`edge-tts server responded ${res.statusCode}${serverDateSeconds ? " (clock skew detected)" : ""}`);
      err.code = res.statusCode;
      err.serverDateSeconds = serverDateSeconds;
      finish(err);
      try {
        res.resume();
      } catch {
        /* ignore */
      }
    });

    ws.on("open", () => {
      const speechConfig = JSON.stringify({
        context: {
          synthesis: {
            audio: {
              metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "true" },
              outputFormat: AUDIO_FORMAT,
            },
          },
        },
      });
      ws.send(
        `X-Timestamp:${jsDateString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${speechConfig}`
      );

      const requestId = crypto.randomUUID().replaceAll("-", "");
      // If innerSsml is provided, it's already-built markup (word text plus
      // <emphasis>/<break> tags for prosody) and must NOT be re-escaped —
      // only the plain-text path below needs escaping.
      const body = innerSsml != null ? innerSsml : escapeXml(text);
      const ssml =
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
        `<voice name='${voice}'><prosody pitch='${pitch}' rate='${rate}' volume='${volume}'>${body}` +
        `</prosody></voice></speak>`;
      ws.send(
        `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\n` +
          `X-Timestamp:${jsDateString()}Z\r\nPath:ssml\r\n\r\n${ssml}`
      );
    });

    ws.on("message", (raw, isBinary) => {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);

      if (isBinary) {
        if (buf.length < 2) return;
        const headerLength = buf.readUInt16BE(0);
        let headers = null;
        let data = null;
        if (headerLength > 0 && 2 + headerLength <= buf.length) {
          const headerText = buf.subarray(2, 2 + headerLength).toString("utf8");
          headers = {};
          for (const line of headerText.split("\r\n")) {
            const idx = line.indexOf(":");
            if (idx > 0) headers[line.slice(0, idx)] = line.slice(idx + 1);
          }
          data = buf.subarray(2 + headerLength);
        } else {
          // older framing: literal "Path:audio\r\n" prefix
          const separator = Buffer.from("Path:audio\r\n");
          const idx = buf.indexOf(separator);
          if (idx >= 0) data = buf.subarray(idx + separator.length);
          else return;
        }
        if ((!headers || headers.Path === "audio") && data && data.length) {
          audioChunks.push(data);
        }
        return;
      }

      const message = buf.toString("utf8");
      const separatorIdx = message.indexOf("\r\n\r\n");
      if (separatorIdx < 0) return;
      const headerText = message.slice(0, separatorIdx);
      const payload = message.slice(separatorIdx + 4);
      const path = /Path:([^\r\n]+)/.exec(headerText)?.[1];

      if (path === "audio.metadata") {
        try {
          const data = JSON.parse(payload);
          for (const metaObj of data.Metadata || []) {
            if (metaObj.Type === "WordBoundary") {
              boundaries.push({
                offsetNs: metaObj.Data.Offset,
                durationNs: metaObj.Data.Duration,
                word: (metaObj.Data.text && metaObj.Data.text.Text) || "",
              });
            }
          }
        } catch {
          /* ignore malformed metadata */
        }
      } else if (path === "turn.end") {
        finish();
      } else if (path === "response") {
        try {
          const data = JSON.parse(payload);
          if (data.type === "turn.end") finish();
        } catch {
          /* ignore */
        }
      }
    });
  });
}

/**
 * Synthesizes speech with Edge's neural voices, retrying once on a 403 with
 * the clock skew corrected from the server's Date header.
 * @param {string} text
 * @param {object} [options]
 * @param {string} [options.voice] e.g. "en-US-JennyNeural"
 * @param {string} [options.rate] e.g. "+0%", "+15%", "-10%"
 * @param {string} [options.pitch] e.g. "+0Hz"
 * @param {string} [options.volume] e.g. "+0%"
 * @param {string} [options.innerSsml] Pre-built, already-escaped SSML markup
 *   to use as the <prosody> body instead of plain `text` — lets callers add
 *   per-segment <emphasis>/<break> tags for prosody-aware delivery. When
 *   given, word-boundary metadata still refers to the underlying words, so
 *   `text` should still be the plain-text equivalent for logging/fallback.
 */
export async function synthesize(
  text,
  { voice = "en-US-JennyNeural", rate = "+0%", pitch = "+0Hz", volume = "+0%", innerSsml = null } = {}
) {
  const attempt = (skewSeconds) =>
    openAndSynthesize({ text, voice, rate, pitch, volume, skewSeconds, innerSsml });

  try {
    return await attempt(0);
  } catch (err) {
    if (!(err && err.code === 403 && err.serverDateSeconds != null)) throw err;
    const skew = err.serverDateSeconds - Date.now() / 1000;
    return await attempt(skew);
  }
}