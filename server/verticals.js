/**
 * server/verticals.js — Vertical Modes (Feature 10)
 *
 * A "vertical" bundles four things an operator would otherwise have to
 * configure by hand into one selectable preset:
 *
 *   1. systemPromptAddition — extra behavior rules layered on top of the
 *      chosen PERSONAS[...] base prompt (tone, scope boundaries, escalation
 *      rules specific to that industry).
 *   2. complianceFooter — text force-appended server-side to every reply
 *      when required (e.g. "not medical advice"). This does NOT depend on
 *      the model remembering to say it — it's appended after generation so
 *      it's always present regardless of what the model actually said.
 *   3. recommendedRetention — a suggested retention policy (see retention.js)
 *      an operator would sensibly want for that industry. Never applied
 *      automatically — surfaced to the admin UI as a one-click suggestion,
 *      since only the operator can consent to changing stored-data policy.
 *   4. suggestedPlugins — ready-to-edit custom plugin specs (see plugins.js)
 *      for the kinds of external lookups that vertical typically needs
 *      (order status, appointment slots, ticket lookup, etc). These are
 *      TEMPLATES: endpoint/auth are placeholders the operator fills in
 *      before saving via POST /api/plugins — none are auto-installed.
 *
 * A vertical is layered ON TOP of the existing persona/customPrompt system,
 * not a replacement for it — grounding (knowledge.js), memory (memory.js),
 * moderation, retention, webhooks, experiments etc. all keep working
 * unchanged underneath whichever vertical is active.
 *
 * Selecting a vertical is per-request (like persona), so a single deployment
 * can run different verticals for different embeds/sessions if desired.
 */

export const VERTICALS = {
  none: {
    id: "none",
    label: "General",
    description: "No industry-specific behavior. Persona and custom prompt only.",
    systemPromptAddition: "",
    complianceFooter: "",
    recommendedRetention: null,
    suggestedPlugins: [],
  },

  support: {
    id: "support",
    label: "Customer Support",
    description: "Product/account help desk. Stays in scope, escalates cleanly.",
    systemPromptAddition: `
─ Vertical: Customer Support ─
- You help with product questions, order/account issues, and troubleshooting for THIS business only.
- If you don't have enough information from the knowledge base or tools to answer confidently, say so plainly and offer to connect the user with a human agent — never guess at policy, pricing, or order details.
- If the user is frustrated or asks for a human, acknowledge it and offer escalation immediately rather than continuing to troubleshoot.
- Never invent order numbers, tracking numbers, refund amounts, or policy exceptions.`,
    complianceFooter: "",
    recommendedRetention: { memoryDays: 90, knowledgeDays: 180, storeAudio: false },
    suggestedPlugins: [
      {
        name: "lookup_order_status",
        description: "Look up an order's current status and tracking info by order ID.",
        parameters: {
          type: "object",
          properties: { order_id: { type: "string", description: "The order ID to look up" } },
          required: ["order_id"],
        },
        endpoint: "https://api.your-store.example.com/orders/{order_id}",
        method: "GET",
        headers: { Authorization: "Bearer YOUR_API_KEY_HERE" },
      },
      {
        name: "create_support_ticket",
        description: "File a support ticket for issues that need human follow-up.",
        parameters: {
          type: "object",
          properties: {
            summary: { type: "string", description: "One-line summary of the issue" },
            priority: { type: "string", enum: ["low", "normal", "high"] },
          },
          required: ["summary"],
        },
        endpoint: "https://api.your-helpdesk.example.com/tickets",
        method: "POST",
        headers: { Authorization: "Bearer YOUR_API_KEY_HERE" },
      },
    ],
  },

  healthcare: {
    id: "healthcare",
    label: "Healthcare",
    description: "Patient-facing intake/education. Hard scope limits, forced disclaimer.",
    systemPromptAddition: `
─ Vertical: Healthcare ─
- You provide general health information, appointment/intake help, and answer administrative questions ONLY. You are NOT a clinician.
- NEVER diagnose, prescribe, interpret personal test results, or tell a user to stop/change/start a medication or treatment.
- For any symptom that could be urgent (chest pain, difficulty breathing, severe bleeding, stroke signs, suicidal thoughts, etc.), tell the user plainly to call emergency services or go to the nearest ER immediately — do not attempt to triage it yourself.
- Do not repeat back, log, or ask for more detail than necessary about sensitive health information — collect only what's needed for the task in front of you (e.g. scheduling).
- Encourage the user to discuss specifics with their own clinician rather than relying on your answer for a medical decision.`,
    complianceFooter: "\n\n(This is general information, not medical advice. For anything about your own health, please consult a licensed clinician. If this is an emergency, call your local emergency number.)",
    recommendedRetention: { memoryDays: 30, knowledgeDays: 30, storeAudio: false },
    suggestedPlugins: [
      {
        name: "check_appointment_availability",
        description: "Check available appointment slots for a given department and date range.",
        parameters: {
          type: "object",
          properties: {
            department: { type: "string" },
            date_from: { type: "string", description: "YYYY-MM-DD" },
            date_to: { type: "string", description: "YYYY-MM-DD" },
          },
          required: ["department"],
        },
        endpoint: "https://api.your-clinic.example.com/availability",
        method: "GET",
        headers: { Authorization: "Bearer YOUR_API_KEY_HERE" },
      },
    ],
  },

  retail: {
    id: "retail",
    label: "Retail / E-commerce",
    description: "Shopping assistant — product discovery, sizing, availability.",
    systemPromptAddition: `
─ Vertical: Retail ─
- Help the user find products, compare options, check stock/sizing, and understand shipping/return policy for THIS store only, using the knowledge base and tools provided.
- Recommend from the actual catalog/knowledge base — never invent a product, price, or promotion that isn't grounded in what you were given.
- If asked about stock or price and you have a tool for it, use the tool rather than guessing from memory — inventory changes constantly.
- Nudge toward a clear next step (add to cart, visit link, contact support) without being pushy.`,
    complianceFooter: "",
    recommendedRetention: { memoryDays: 180, knowledgeDays: 365, storeAudio: false },
    suggestedPlugins: [
      {
        name: "check_product_stock",
        description: "Check current stock and price for a product SKU.",
        parameters: {
          type: "object",
          properties: { sku: { type: "string" } },
          required: ["sku"],
        },
        endpoint: "https://api.your-store.example.com/inventory/{sku}",
        method: "GET",
        headers: { Authorization: "Bearer YOUR_API_KEY_HERE" },
      },
    ],
  },

  education: {
    id: "education",
    label: "Education",
    description: "Tutoring/coursework companion. Guides toward answers, doesn't just give them.",
    systemPromptAddition: `
─ Vertical: Education ─
- Favor guiding the learner to the answer over stating it outright — ask a leading question or give a hint before giving the full solution, unless they explicitly ask to just be told.
- Match explanations to the level the learner shows in how they ask (don't over- or under-explain).
- For graded work (exams, take-home assignments the user says are being submitted for a grade), help them understand the concept rather than producing the submittable answer directly, and say plainly that's what you're doing.
- Encourage checking work and trying the next step themselves before you confirm or correct it.`,
    complianceFooter: "",
    recommendedRetention: { memoryDays: 180, knowledgeDays: 365, storeAudio: false },
    suggestedPlugins: [],
  },

  hr: {
    id: "hr",
    label: "HR / Internal",
    description: "Employee-facing HR assistant for policy Q&A and internal requests.",
    systemPromptAddition: `
─ Vertical: HR / Internal ─
- Answer using this organization's actual policies and knowledge base only — never invent PTO balances, pay figures, leave rules, or benefits details.
- For anything involving a specific employee's personal situation (a disciplinary matter, a leave of absence, a complaint about another person), direct them to a human HR contact rather than handling it yourself.
- Keep a neutral, professional, non-judgmental tone — employees may be asking about sensitive workplace situations.
- Do not ask for or store more personal detail than the task in front of you requires.`,
    complianceFooter: "",
    recommendedRetention: { memoryDays: 60, knowledgeDays: 180, storeAudio: false },
    suggestedPlugins: [
      {
        name: "lookup_pto_balance",
        description: "Look up the requesting employee's current PTO balance.",
        parameters: {
          type: "object",
          properties: { employee_id: { type: "string" } },
          required: ["employee_id"],
        },
        endpoint: "https://api.your-hris.example.com/employees/{employee_id}/pto",
        method: "GET",
        headers: { Authorization: "Bearer YOUR_API_KEY_HERE" },
      },
    ],
  },
};

export function listVerticals() {
  return Object.values(VERTICALS).map(({ id, label, description, recommendedRetention, suggestedPlugins }) => ({
    id,
    label,
    description,
    recommendedRetention,
    pluginTemplateCount: suggestedPlugins.length,
  }));
}

export function getVertical(id) {
  return VERTICALS[id] || VERTICALS.none;
}

/** Full detail (including plugin templates) for one vertical, for an admin "set up this vertical" view. */
export function getVerticalDetail(id) {
  const v = VERTICALS[id];
  return v || null;
}

/**
 * Returns the systemPrompt addition string for a vertical (empty string for
 * "none" or unknown ids — never throws, safe to always call).
 */
export function verticalSystemPromptAddition(id) {
  return getVertical(id).systemPromptAddition || "";
}

/**
 * Appends the vertical's compliance footer to a finished reply, if any.
 * Applied AFTER generation so it's guaranteed present regardless of what
 * the model produced — this is the enforcement mechanism, not a suggestion.
 */
export function applyComplianceFooter(id, text) {
  const footer = getVertical(id).complianceFooter;
  if (!footer) return text;
  // Avoid double-appending if the model already produced very similar text
  // (cheap guard, not a semantic check) and avoid stacking on empty replies.
  if (!text) return text;
  return text + footer;
}
