# Aera

Aera is a face-to-face 3D hologram-avatar chat platform: a talking-head
avatar (React/TS + Three.js) backed by an Express API that routes to
Google Gemini for conversation and to Kokoro (local, neural) or Edge TTS
(cloud, fallback) for speech.

- **Frontend:** React 18 + TypeScript + Vite + Tailwind, Three.js avatar
- **Backend:** Node/Express, WebSocket + SSE chat streaming
- **LLM:** Gemini (chat + vision), configurable model fallback chain
- **TTS:** Kokoro (local Python sidecar, neural, multi-language) with
  automatic fallback to Microsoft Edge TTS, and browser Web Speech as a
  last resort

---

## Quick start

```bash
npm install
cp .env.example .env    # then add your GEMINI_API_KEY
npm run dev              # runs Vite (web) + the API server together
```

- Web app: http://localhost:5173
- API: http://localhost:3001 (proxied by Vite in dev)
- Embed widget preview: http://localhost:5173/widget?key=YOUR_EMBED_KEY
- Admin analytics dashboard: http://localhost:5173/admin

Optional — for local neural TTS (Kokoro), install its Python dependencies:

```bash
pip install -r server/requirements.txt
```

If Kokoro's sidecar isn't running or fails to start (missing deps, no
GPU, etc.), the server automatically falls back to Edge TTS, and the
client automatically falls back further to the browser's built-in Web
Speech if neither remote engine is reachable — the avatar always has
something to speak with.

Other scripts:

```bash
npm run dev:web     # Vite only
npm run dev:api     # API server only (--watch)
npm run build        # tsc -b && vite build → dist/
npm run preview      # preview the production build
npm run start        # run the built API server (production)
npm run lint          # eslint
```

See `.env.example` for every environment variable the server reads
(Gemini key/model chain, ports, admin/superadmin tokens, embed keys,
retention window, etc.).

---

## Feature guide

Each feature below notes what it does, where the code lives, and how to
actually use/exercise it.

### 1. RAG grounding (knowledge base)
Per-device document store the avatar cites when answering. Upload plain
text (`.txt`, `.md`, `.csv`, `.json`) or paste text directly from the
**Knowledge** panel (book icon in the top toolbar). Chunks relevant to
the current question are retrieved and grounded into the reply with
citations.
- Backend: `server/knowledge.js`, routes at `/api/knowledge/:deviceId`
- Frontend: `src/components/KnowledgePanel.tsx`, `src/hooks/useKnowledge.ts`

### 2. Embed SDK
Drop Aera into any website as a chat bubble/panel widget.
- Loader script: `public/embed.js` (spec/reference copy in `public/embed-spec/`)
- Widget app: `src/EmbedWidget.tsx`, served at `/widget?key=YOUR_KEY`
- Validates the key against `/api/embed/validate/:key`, which also
  resolves white-label tenant branding (see Feature 12) when the key
  belongs to a tenant
- Host-page bridge (open/close/resize/events): `src/lib/embedBridge.ts`

### 3. Admin dashboard
Aggregate usage analytics — turns, sessions, error rate, grounded-reply
rate, flagged-message rate, response time, breakdown by vertical/day.
Visit `/admin`. Gate it in production by setting `AERA_ADMIN_TOKEN` and
passing `?token=...`. A second tab, **Leads**, configures and browses
the lead-capture webhook (Feature 19) — no curl required, same admin
token as Analytics.
- Backend: `server/analytics.js`, route at `/api/admin/analytics`
- Frontend: `src/AdminDashboard.tsx` (Analytics + Leads tabs)

### 4. Trust & safety (moderation)
Every inbound message is screened before it reaches the model; every
reply is screened before it reaches the user. Hard-blocked categories
short-circuit with a safe refusal instead of a model call; softer flags
still get a reply but are logged for the admin dashboard. Runs
transparently on both the SSE and WebSocket chat paths — no UI toggle
needed.
- Backend: `server/moderation.js`, wired into both handlers in `server/index.js`

### 5. Data retention
Per-device retention window for stored history/memory, with a summary
endpoint showing what's kept and for how long.
- Backend: `server/retention.js`, route at `/api/retention/:deviceId`
- Configure the default window via `AERA_DEFAULT_RETENTION_DAYS`

### 6. Plugins / tool-calling (incl. custom webhooks)
The model can call tools mid-conversation. Built-in tools plus
user-defined custom plugins that POST to a webhook URL you provide (with
an optional shared secret header) and return the result back to the
model.
- Manage plugins from the **Plugins** panel (toolbar icon) — enable/
  disable built-ins, or register a custom webhook plugin with a name,
  description, JSON argument schema, and `webhookUrl`
- Backend: `server/plugins.js`, CRUD at `/api/plugins`
- Frontend: `src/components/PluginsPanel.tsx`

### 7. Live language/voice matching
The avatar detects the dominant script of the text it's about to speak
(Latin/Hindi/Arabic/Russian/Japanese/Chinese/Thai/Gujarati) and picks a
matching TTS voice and language automatically, so replies in another
language aren't spoken in an English voice.
- `resolveSpeechLang()` in `src/lib/talkingHeadAvatar.ts` (client-side,
  runs on every streamed chunk). A server-side twin with the same
  script-detection approach lives at `server/languageDetect.js` for use
  by any future server-driven voice selection.

### 8. Webhooks
See Feature 6 — outbound tool-call webhooks are part of the plugin
system (`webhookUrl` / `webhookSecret` on a custom plugin). There's no
separate webhook feature to configure; registering a plugin *is*
registering a webhook.

### 9. A/B persona testing
Compare how different personas/system prompts perform using the same
analytics the admin dashboard already tracks (turns, error rate,
grounded rate, flag rate) broken out by persona — swap `persona` /
`personaId` per session or per tenant and read the comparison from
`/api/admin/analytics`.
- Backend: persona resolution in `server/personas.js`, `server/index.js`;
  metrics in `server/analytics.js`

### 10. Vertical modes
Industry-specific system-prompt add-ons and compliance footers (e.g.
healthcare, finance) layered on top of whatever persona is active.
Choose one from **Settings → Vertical mode**.
- Backend: `server/verticals.js`, routes at `/api/verticals`
- Frontend: vertical picker inside `src/components/SettingsPanel.tsx`

### 11. No-code persona builder
Create a fully custom persona (name, description, system prompt, voice/
appearance defaults) from a form — no code required — then select it
from Settings.
- Open via **Settings → Custom persona → Edit**
- Backend: `server/personas.js`, CRUD at `/api/personas`
- Frontend: `src/components/PersonaBuilderPanel.tsx`

### 12. Multi-tenant / white-label
Register tenants with their own brand name, logo, colors, and one or
more embed keys; the embed widget picks up that branding automatically
when loaded with a tenant's key, and every chat turn/analytics record
made through that key is tagged with the tenant's id.
- Backend: `server/tenants.js`; superadmin-gated CRUD at `/api/tenants`
  (gate with `AERA_SUPERADMIN_TOKEN`); tenant resolution in
  `/api/embed/validate/:key`; `tenantId` threaded through `/api/chat`,
  `/ws/chat`, and `/api/admin/analytics`
- Frontend: `src/EmbedWidget.tsx` applies `brandName` / `logoUrl` /
  `primaryColor` / `accentColor` from the validated tenant, and passes
  `embedKey` through `useChat`'s `sendMessage` so `tenantId` tagging
  reaches the server on every message (both SSE and WS)

Try it:
```bash
curl -X POST localhost:3001/api/tenants -H "Content-Type: application/json" \
  -d '{"id":"acme","brandName":"Acme Co","primaryColor":"#ff5500","accentColor":"#00aaff"}'
curl -X PATCH localhost:3001/api/tenants/acme -H "Content-Type: application/json" \
  -d '{"embedKeys":["acme-key-1"]}'
# then visit /widget?key=acme-key-1
```

### 13. Voice biometrics
A soft speaker-similarity signal (not secure authentication — see the
caveat in `server/voiceBiometrics.js`). Enroll a short mic sample, and
later verify a new sample against it via cosine similarity — useful for
UX continuity signals like "this sounds like the same person," never
for gating access to anything sensitive.
- **Settings → Voice biometrics**: Enroll / Verify / Forget, with live
  status
- Frontend hook: `src/hooks/useVoiceBiometrics.ts` — captures ~1.8s of
  mic audio via a Web Audio `AnalyserNode`, reduces it to a 32-bin
  averaged FFT energy vector (must stay in sync with
  `VOICE_FEATURE_DIMS` in `server/voiceBiometrics.js`)
- Backend: `server/voiceBiometrics.js`, routes at `/api/voice/*`

### 14. Screen-share co-browsing
Share your screen with the avatar; the most recently captured frame is
sent along automatically with your next message (as if you'd just
screenshotted and attached it) so the avatar can see what you're
looking at.
- Toggle from the toolbar screen-share icon
- Frontend: `src/hooks/useScreenShare.ts`, wired into `src/App.tsx`

### 15. Production hardening — CORS, rate limiting, usage metering
Closes the gaps between "runs on my machine" and "safe to put in front of
real client traffic": a browser-origin allowlist (global + per-tenant), a
per-IP+tenant rate limiter, and a lightweight usage ledger a billing
integration (Stripe metered usage, etc.) can read from.
- Backend: `server/security.js`; wired in as Express middleware near the
  top of `server/index.js`
- Configure via `AERA_ALLOWED_ORIGINS`, `AERA_RATE_LIMIT_MAX`,
  `AERA_RATE_LIMIT_WINDOW_MS` (see `.env.example`)
- Usage: `GET /api/admin/usage` (same admin-token gating as analytics)

### 16. Tenant data isolation
Memory, knowledge base, retention policy, and voice biometrics are now
namespaced per-tenant (`tenantId__deviceId` on disk), so two different
clients' embeds can never collide or read/overwrite each other's data —
even if their browsers happen to generate the same client-side deviceId.
Falls back to the raw deviceId with zero behavior change for
non-tenant/local usage.
- Backend: `scopedId()` helper in `server/index.js`, applied at every
  memory/knowledge/retention/voice route and both chat paths (SSE + WS)

### 17. API key auth for direct API access
Optional gate on `/api/chat` and `/ws/chat` for callers that aren't going
through a registered tenant's embed key — e.g. a server-to-server
integration calling the API directly. Off by default (today's fully-open
behavior); registered tenant embeds are always exempt.
- Backend: `requireApiKey()` in `server/security.js`
- Configure via `AERA_API_KEYS` (comma-separated) in `.env`
- Pass a key via `X-API-Key` header or `?apiKey=` query param

### 18. Health / readiness endpoints + structured error codes
The standard liveness/readiness pair load balancers, uptime monitors, and
orchestrators (Docker/Kubernetes/PM2) expect, plus a machine-readable
`code` field on error responses so an integrating client can branch on it
instead of string-matching the message.
- `GET /api/health` — liveness: 200 whenever the process is up
- `GET /api/ready` — readiness: 200 once a text model has resolved, 503
  while resolving or if resolution failed

### 19. Lead capture / CRM webhook
Turns conversations into leads in a client's existing CRM (HubSpot,
Salesforce, a Zapier/Make webhook, their own backend) — paste in a
webhook URL, no custom integration project. Fires once a conversation
crosses a configurable turn-count threshold, reusing the long-term-memory
facts already extracted for that session as the lead's notes (no extra
LLM call).
- Backend: `server/leadCapture.js`
- Configure: `PUT /api/leads/config` (admin-token gated) with
  `{ webhookUrl, webhookSecret, minTurns, enabled }`, or set
  `LEAD_WEBHOOK_URL` / `LEAD_WEBHOOK_SECRET` env vars for a single-tenant
  global default
- View captured leads: `GET /api/leads`
- Or skip curl entirely — configure and browse leads from `/admin` →
  **Leads** tab

---

## Project layout

```
server/            Express API, Gemini/TTS routing, all feature backends
  index.js           routes + WS/SSE chat handlers
  gemini.js          model resolution, streaming, tag parsing (mood/suggest)
  tts.js / kokoro.js / edgeTts.js / kokoro_server.py   TTS routing + sidecar
  personas.js verticals.js plugins.js tenants.js
  moderation.js retention.js analytics.js memory.js knowledge.js
  voiceBiometrics.js languageDetect.js

src/
  App.tsx             main avatar chat app
  EmbedWidget.tsx      embeddable widget (served at /widget)
  AdminDashboard.tsx   analytics dashboard (served at /admin)
  hooks/               useChat, useKnowledge, useVoiceBiometrics,
                        useScreenShare, useAudioLevel, useSpeechRecognition, ...
  components/          SettingsPanel, PluginsPanel, PersonaBuilderPanel,
                        KnowledgePanel, AvatarStage, ...
  lib/                 talkingHeadAvatar.ts (3D avatar + TTS streaming),
                        remoteTts.ts, embedBridge.ts, avatarEngine.ts
```

## Known environment limitations (not bugs)

- Kokoro's sidecar needs its Python deps (`pip install -r
  server/requirements.txt`) and downloads model weights from Hugging
  Face on first run — set `HF_TOKEN` to avoid rate limits. Without it,
  the server just falls back to Edge TTS automatically.
- Gemini calls require outbound network access to
  `generativelanguage.googleapis.com` and a valid `GEMINI_API_KEY`.
