# Aera — Advanced Feature Build Log

## ✅ Done
1. **Live partial (interim) speech-to-text captions** — while the mic is
   listening, the not-yet-final transcript now streams live as a caption
   above the composer, instead of only showing text once you stop talking.
   - `src/hooks/useSpeechRecognition.ts`: exposes `interimTranscript` +
     `onInterimResult`
   - `src/App.tsx`, `src/components/BottomDock.tsx`: wired the live caption UI
   - Checkpoint: `project_checkpoint_01.zip`

2. **Emotion-aware TTS prosody** — the avatar's voice now audibly shifts
   with detected sentiment (rate/pitch/volume), not just its facial
   mood/gestures. Excited/happy speeds up and rises in pitch; sad slows
   down and drops in pitch/volume; angry stays fast+loud but pitch dips
   (controlled-anger read, not a shout).
   - `src/lib/mood.ts`: new `emotionProsody(emotion, intensity)` →
     `{ rateMult, pitchHz, volumePct }`
   - `src/lib/talkingHeadAvatar.ts`: `remoteSpeechOptions()` applies the
     rate multiplier to `ttsRate`, and ships pitch/volume deltas as
     `pitchHz`/`volumePct` query params on the TTS endpoint URL (same
     pattern already used for the `engine` param)
   - `server/tts.js`: reads `pitchHz`/`volumePct` from the query string;
     applies them as real SSML `<prosody pitch/volume>` for Edge TTS, and
     as a damped rate nudge for Kokoro (which has no pitch control)
   - Checkpoint: `project_checkpoint_02.zip`

3. **Gesture cues tied to conversation intent** — hand gestures now
   respond to what the reply is *doing* (greeting, agreeing, declining,
   enumerating, suggesting, apologizing), not just its emotional tone.
   Checked before the existing emotion-based gesture picker so e.g. a
   flat "No, that's not right" gets a clear thumbdown instead of a
   random gesture.
   - `src/lib/talkingHeadAvatar.ts`: new `detectIntentGesture()` +
     updated `pickGesture()`
   - Checkpoint: `project_checkpoint_03.zip`

4. **Skipped — already implemented.** Checked `server/knowledge.js`
   before building: it already does Gemini-embedding cosine-similarity
   retrieval with automatic TF-IDF keyword fallback. No change needed.

5. **Webhook retry + dead-letter queue** — outbound webhooks (today:
   lead capture) now retry with exponential backoff + jitter on
   transient failures (timeouts/network errors/5xx/429), and anything
   that exhausts retries is written to a per-tenant dead-letter queue
   on disk instead of silently vanishing. Custom plugin webhooks (which
   run synchronously inside a live model turn and can't afford a full
   backoff chain) get one bounded fast retry instead.
   - `server/webhookDelivery.js` (new): `deliverWebhook()`,
     `listDeadLetters()`, `clearDeadLetters()`
   - `server/leadCapture.js`: `sendLeadWebhook()` now goes through
     `deliverWebhook()`
   - `server/plugins.js`: custom webhook tool calls get one retry
   - `server/index.js`: new admin routes `GET/DELETE
     /api/admin/webhook-dlq` (same admin-token gating as the rest)
   - Tested: retry-until-success and retry-until-DLQ paths both verified
     against a local test server
   - Checkpoint: `project_checkpoint_04.zip`

6. **Statistical significance testing for A/B persona analytics** —
   the admin dashboard's per-persona rates previously had no way to
   tell a real difference from sampling noise. Now every turn is
   tagged with its resolved persona, `getSummary()` breaks out
   `byPersona`, and a new comparison endpoint runs a two-proportion
   z-test (error/grounded/flagged rate) and Welch's t-test (response
   time) between any two personas, gated to require 20+ turns per side.
   - `server/analytics.js`: `logTurn()` now records `persona`;
     `getSummary()` returns `byPersona`; new `comparePersonas()`,
     `twoProportionZTest()`, `welchTTest()`
   - `server/index.js`: every `logTurnWithUsage()` call site now tags
     `persona: personaId || persona`; new route `GET
     /api/admin/analytics/compare-personas?personaA=...&personaB=...`
   - Tested: synthetic 30%-vs-5% error rate correctly flagged
     significant (p≈0); identical 5%-vs-5% rate correctly flagged NOT
     significant — verified against real (not just eyeballed) data
   - Checkpoint: `project_checkpoint_05.zip`

7. **Signed, compliance-grade transcript export** — the existing
   client-side exporter (`src/lib/exportTranscript.ts`) builds
   Markdown/PDF from in-browser state a user could edit first, which
   isn't good enough for a support/legal-dispute "prove what the bot
   said" use case. Added a server-side signing layer on top: the
   server builds a canonical bundle from the submitted turn history,
   HMAC-SHA256 signs it with a server-only secret, and logs an
   independent audit-trail entry — so a signed export can be verified
   later, and "was this conversation ever exported" has an answer even
   if the file itself is lost.
   - `server/transcriptExport.js` (new): `buildExportBundle()` (strips
     any field beyond role/text/ts per turn), `signBundle()` /
     `verifyBundle()` (HMAC-SHA256 + constant-time compare),
     `appendAuditLog()` / `listAuditLog()` (per-tenant, append-only)
   - `server/index.js`: new routes `POST /api/transcript/export`
     (signs + audit-logs), `POST /api/transcript/verify` (no auth
     needed — verifying only requires the bundle you already have),
     `GET /api/admin/transcript-audit` (admin-token gated, same
     pattern as the rest of the operator endpoints)
   - Tested: unmodified bundle verifies true; a single-character edit
     to a turn's text after export is correctly caught as invalid;
     a bundle missing its signature block is rejected; an injected
     extra field on a turn is silently stripped before signing
   - Checkpoint: `project_checkpoint_06.zip`

## Also fixed this session
- **`server/tts.js` `toPitchString()` crash** (`Cannot access 'hz'
  before initialization`, seen in logs as every `/api/tts` call
  502'ing): the function read its own `hz` inside the expression that
  defines `hz` — `Math.round(hz)` should have been `Math.round(pitchHz)`.
  Fixed; TTS requests with a pitch adjustment no longer 502.
- **Kokoro `401`/"Repository Not Found" on voice download**: not a
  code bug — the `HF_TOKEN` in the local `.env` is an expired/revoked
  Hugging Face token, so Kokoro can't fetch voice weights and silently
  falls back to Edge TTS. Generate a fresh token at
  huggingface.co/settings/tokens and set `HF_TOKEN` to fix.
- **`ECONNRESET` on `/api/tts` at dev-server startup**: the Vite proxy
  hitting the API before it's finished booting Kokoro; self-resolves
  once the server's up, no fix needed.

8. **CDN / edge-caching headers for static assets** — `express.static`
   was serving `public/`+`dist/` with only a bare ETag, so any CDN put
   in front of the app (Cloudflare/Fastly/CloudFront) had to revalidate
   every request, including multi-MB `.glb` avatar models. Added
   asset-aware `Cache-Control`: Vite's content-hashed build output
   (`/assets/*.js|css`) → 1yr immutable; `.glb/.gltf/texture/font`
   files → 1-day cache with `stale-while-revalidate`; any HTML
   (including the SPA fallback's `index.html`) → `no-store`, so a new
   deploy is never stuck behind a stale cached shell.
   - `server/index.js`: new `assetCacheHeaders()`, wired into both
     `express.static` calls (public + dist) and the SPA fallback route
   - This is header logic only, not a CDN account — it's what a real
     CDN's origin would read once one is put in front of the server
   - Tested: 6 representative asset paths (hashed JS, stable-name glb,
     nested texture, index.html, root, an /api/ path that should get
     no override) all produced the exact expected header
   - Checkpoint: `project_checkpoint_07.zip`

9. **Persona handoff detection** (scoped — see note). The original item
   ("multiple simultaneous avatars in one scene, handoff between
   personas") as written implies two 3D avatars rendered together —
   a large Three.js scene-compositing feature on its own. Built the
   practical, self-contained half instead: server-side detection of
   *when* a conversation has drifted into another persona's territory
   (e.g. a companion chat suddenly needs billing help), surfaced as a
   `handoff` suggestion on the chat response so the client can prompt
   the user and swap the same avatar's persona — no dual-rendering
   required. True simultaneous multi-avatar compositing stays queued
   separately below as a larger frontend feature.
   - `server/personaHandoff.js` (new): `suggestHandoff()` — keyword
     + phrase matching against support/sales/billing signal sets,
     requires 2+ signal weight before suggesting (avoids one
     incidental word false-triggering), never suggests the persona
     already active, never suggests a persona that isn't configured
   - `server/index.js`: both chat paths (SSE `/api/chat` and the WS
     handler) now compute `handoff` and include it in the final
     `done` payload
   - Zero added latency/cost — keyword matching, no extra model call
   - Tested: 6 cases incl. a clearly support-worthy message, a
     sales-worthy message, a billing-worthy message, an ordinary
     greeting (no false positive), a single weak keyword below
     threshold (no false positive), and "already on the suggested
     persona" correctly suppressing self-suggestion — all passed
   - Checkpoint: `project_checkpoint_08.zip`

10. **Auto-refresh knowledge base from URL/sitemap** — knowledge base
    docs previously had to be pasted/uploaded by hand every time source
    content changed. Added a source layer on top of `knowledge.js`:
    register a URL (or a whole sitemap.xml, which registers every URL
    in it as its own source) with a refresh interval, and a background
    sweep keeps re-fetching and re-ingesting it — but only actually
    touches the knowledge base when the content genuinely changed
    (SHA-256 hash comparison), so an unchanged page doesn't churn
    embeddings on every tick.
    - `server/knowledgeSource.js` (new): `registerSource()`,
      `registerSitemap()`, `refreshSource()` (hash-gated re-ingest,
      replaces the old doc rather than duplicating), `runDueRefreshes()`
      (periodic sweep, fails open per-source), `htmlToText()`,
      `parseSitemapUrls()`
    - `server/index.js`: new routes `POST/GET /api/knowledge/:deviceId/sources`,
      `POST /api/knowledge/:deviceId/sources/:sourceId/refresh`,
      `DELETE /api/knowledge/:deviceId/sources/:sourceId`; a 30-minute
      background sweep timer (mirrors the existing retention-sweep
      pattern), each source's own `refreshMs` (default 24h, min 15min)
      gates whether it's actually due
    - Fetch failures (site down, DNS, timeout) log a warning and leave
      the previously-ingested content untouched — a transient outage
      doesn't blow away good knowledge
    - Tested: HTML→text extraction (script/style/comments stripped,
      entities decoded, structure-preserving) — 6/6; sitemap URL
      parsing — 1/1; full refresh lifecycle with a mocked fetch — first
      fetch ingests, identical content on re-fetch is correctly a no-op
      (no duplicate doc), changed content correctly replaces the old
      doc instead of duplicating it, and removal cleans up both the
      source record and its ingested doc — all verified against the
      real `knowledge.js` storage, not just asserted
    - Checkpoint: `project_checkpoint_09.zip`

11. **Visual persona handoff — two-avatar crossfade** (scoped — see
    note). The underlying TalkingHead library owns one WebGL
    scene/renderer per container it's given, and there's no supported
    way to merge two instances into one shared THREE.Scene, so a
    literal "two skeletons in one scene graph" wasn't buildable inside
    this library without forking it. Built the same user-visible
    result a different way: two independent avatar instances mounted
    in stacked containers, crossfaded via CSS opacity when a handoff
    is triggered — the user sees one avatar smoothly replaced by
    another. Wired to consume the `handoff` suggestion already coming
    back from `server/personaHandoff.js` (feature 9) on chat responses.
    - `src/components/AvatarHandoffStage.tsx` (new): wraps
      `createAvatar()` (existing `avatarEngine.ts`) in a `forwardRef`
      component exposing the full `AvatarHandle` surface (proxied to
      whichever avatar is currently "live") plus a new `handoff(prefs)`
      method — builds the incoming avatar off-stage, crossfades
      opacity, disposes the outgoing avatar, and swaps which slot is
      "live." Guards against overlapping handoffs (an in-flight build
      superseded by a newer call is disposed instead of raced onto
      the stage) rather than assuming callers won't double-trigger it.
    - Drop-in replacement for wherever a single avatar container is
      mounted today — not yet wired into `App.tsx`'s existing avatar
      mount point, since that's a 1300-line file and swapping its
      single-avatar container for this one is a separate, riskier
      integration step better done as its own reviewed change.
    - Tested: real `npx tsc --noEmit` against the full project (not
      just this file in isolation) — zero new type errors; the only
      two errors reported are the pre-existing unrelated unused-var
      warnings in `FloatingWidget.tsx` noted in earlier sessions.
      Runtime/visual behavior (the actual crossfade, dual WebGL
      contexts) could not be exercised in this sandbox — no browser
      environment here — so that part is unverified beyond the type
      check and code review.
    - Checkpoint: `project_checkpoint_10.zip`

## ⏳ Remaining
11. Real billing integration (Stripe metered usage wired to existing usage ledger)
12. SSO/SAML for admin dashboard (replace static token)
13. Move memory/knowledge/analytics to Postgres + pgvector (multi-instance ready)
14. Redis pub/sub for horizontal WebSocket scaling

All four need real external accounts/infra (a Stripe key, an identity
provider, a DB host, a Redis instance) — holding for your input.
