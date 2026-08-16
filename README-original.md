# Hologram

A face-to-face 3D voice agent: talk to a stylized hologram avatar, it listens,
thinks, and answers out loud — powered by Gemini for the brain and your
browser's built-in speech APIs for ears and voice (so there's no extra paid
service for STT/TTS).

## Setup

```bash
npm install
cp .env.example .env
# edit .env and set GEMINI_API_KEY=your_key_here
npm start
```

Open `http://localhost:3001` in **Chrome or Edge** (Web Speech API support is
inconsistent elsewhere — Firefox and Safari either lack `SpeechRecognition`
entirely or restrict it). Tap the mic, talk, and the avatar will listen, show
a thinking state while it calls Gemini, then speak the reply while its mouth
moves in time with the words.

## How it works

- **Ears (speech-to-text):** the browser's native `SpeechRecognition` API —
  free, no server round-trip for audio, works offline-ish in Chrome.
- **Brain (reasoning):** your message + a bounded rolling history is sent to
  `/api/chat`, which calls Gemini with a system prompt tuned for short,
  natural, spoken-style replies (no markdown, no bullet points, 1–3 sentences).
- **Voice (text-to-speech):** the browser's native `SpeechSynthesis` API —
  also free, no audio file round-trip.
- **Face (Three.js avatar):** a procedural, primitive-built 3D head/torso —
  no external model file to load or license. It breathes, blinks on a
  randomized timer, leans in while listening, tilts while thinking, and opens
  its mouth on each spoken word boundary (`SpeechSynthesisUtterance.onboundary`)
  for an approximate lip-sync, since the Web Speech API doesn't expose live
  waveform data for synthesized speech the way it does for microphone input.

## Model resolution (no hardcoding)

`GEMINI_MODEL_CHAIN` in `.env` lists candidate text models in priority order.
At startup, `server/gemini.js` sends a trivial "say hello" probe to each model
in turn and uses the first one that responds with real text. Default order is
tuned to your account's free-tier headroom as of setup:

1. `gemini-3.5-flash-lite` — largest daily quota room left (22/500 used)
2. `gemini-2.5-flash` — solid fallback with real usage history on your key
3. `gemini-3.1-flash-lite` — second fallback

Edit the chain any time without touching code.

## Architecture

- **`server/index.js`** — Express app: startup model resolution, per-session
  chat history (bounded to the last 16 turns to control token usage), and the
  `/api/chat` endpoint.
- **`server/gemini.js`** — thin wrapper around Gemini's `generateContent` REST
  endpoint: model resolution probe + the actual chat call.
- **`public/js/avatar.js`** — the Three.js scene: head, shoulders, eyes,
  blinking, breathing idle motion, and the `setMouthOpen` / `setListening` /
  `setThinking` API the app layer drives.
- **`public/js/app.js`** — wires the mic button to `SpeechRecognition`, calls
  `/api/chat`, and drives `SpeechSynthesis` + the avatar's lip-sync and state
  chip (LISTENING / THINKING / SPEAKING / ERROR).

## Notes & limitations

- Web Speech STT/TTS quality and voice selection vary by OS and browser — on
  Windows/Chrome you'll typically get a decent natural-sounding voice
  automatically; the code prefers any voice with "Natural," "Google," or
  "Neural" in its name if the browser exposes one.
- Lip-sync is word-boundary-driven, not true phoneme-level viseme mapping —
  it reads as natural-enough talking motion without needing an audio
  amplitude analyser, which `SpeechSynthesisUtterance` doesn't expose.
- No conversation audio is stored server-side — only the text transcript
  history, kept in memory per session and lost on server restart.
