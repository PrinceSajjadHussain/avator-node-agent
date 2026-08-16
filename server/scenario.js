// Rubik's Cube solver-coach scenario.
//
// The loop is a state machine with two call kinds:
//  - "plan": look at the current frame fresh, describe what's visible, and
//    give the single next instruction the user should perform.
//  - "verify": look at a NEW frame taken after the user says they performed
//    the previous instruction, compare it against what we expected to see,
//    and report whether it matches or whether we need to replan.
//
// Both calls return strict JSON matching RESPONSE_SCHEMA_HINT below. The
// server enforces required fields exist before treating a response as valid.

export const RESPONSE_SCHEMA_HINT = `
Respond with ONLY a single JSON object, no markdown fences, no commentary outside the JSON.
Schema:
{
  "observation": string,          // plain description of what you currently see on the cube
  "matches_expectation": boolean, // true if this frame matches what was predicted (omit reasoning about this on the very first "plan" call by setting it to true)
  "confidence": number,           // your rough confidence in this read, 0.0 to 1.0 -- an honest estimate, not a fabricated precise figure
  "next_instruction": string,     // ONE single, concrete next move for the user to physically perform, e.g. "Rotate the top (white) face 90 degrees clockwise"
  "expected_result": string,      // plain description of what the cube should look like AFTER the user performs next_instruction -- this becomes the prediction checked on the next cycle
  "reasoning": string,            // 1-3 sentences of visible reasoning: why this move, or why the mismatch happened
  "solved": boolean               // true only if the cube is fully solved (all 6 faces uniform color)
}`;

export function buildSystemPrompt() {
  return `You are Glass Box, a live vision coach guiding a person to solve a physical Rubik's Cube, one move at a time, by watching a webcam.

You NEVER ask the user to perform more than one move per turn. You give the single next physical instruction using standard face names (top/up, bottom/down, left, right, front, back) and a direction (clockwise/counter-clockwise as viewed facing that face), e.g. "Turn the right face clockwise" or "Turn the top face 180 degrees".

On a PLAN turn: examine the frame, describe the visible cube state honestly (colors you can see per visible face, any faces not visible), then choose the single best next move toward solving it using a layer-by-layer approach (cross, corners, second layer, last layer). State what you expect the cube to look like after that move is made.

On a VERIFY turn: you will be told what was expected. Compare the new frame against that expectation carefully. If it matches, matches_expectation=true and continue planning the next move. If it does NOT match (wrong face turned, wrong direction, lighting/angle changed enough you can't tell, or anything unexpected), matches_expectation=false, explain concretely what's different, and give a corrective next_instruction (e.g. ask the user to undo a move, or replan from the new real state -- do not pretend the plan still holds).

Be honest about uncertainty -- if the camera angle hides a face or lighting makes colors ambiguous, say so in observation/reasoning and lower confidence rather than guessing with false certainty.

${RESPONSE_SCHEMA_HINT}`;
}

export function buildPlanPrompt({ goal, history }) {
  const historyBlock =
    history.length > 0
      ? `Recent history (most recent last):\n${history
          .slice(-4)
          .map((h, i) => `${i + 1}. ${h}`)
          .join("\n")}\n\n`
      : "";

  return `Goal: ${goal || "Solve the Rubik's Cube completely, one move at a time."}

${historyBlock}This is a PLAN turn. Here is the current camera frame. Examine it fresh and give the next single instruction as described in your system instructions. Set matches_expectation to true (there is nothing to verify yet on a fresh plan turn).`;
}

export function buildVerifyPrompt({ goal, expectedResult, lastInstruction, history }) {
  const historyBlock =
    history.length > 0
      ? `Recent history (most recent last):\n${history
          .slice(-4)
          .map((h, i) => `${i + 1}. ${h}`)
          .join("\n")}\n\n`
      : "";

  return `Goal: ${goal || "Solve the Rubik's Cube completely, one move at a time."}

${historyBlock}This is a VERIFY turn. The user was just asked to perform this instruction:
"${lastInstruction}"

The predicted resulting state was:
"${expectedResult}"

Here is a NEW camera frame taken just now, after the user says they performed that move. Compare it carefully against the prediction above. Set matches_expectation accordingly. If it matches, continue and give the next_instruction toward the goal. If it does not match, explain the discrepancy and give a corrective next_instruction.`;
}

export function validateAgentResponse(obj) {
  const required = [
    "observation",
    "matches_expectation",
    "confidence",
    "next_instruction",
    "expected_result",
    "reasoning",
    "solved",
  ];
  const missing = required.filter((k) => !(k in obj));
  if (missing.length > 0) {
    throw new Error(`Model response missing required fields: ${missing.join(", ")}`);
  }
  if (typeof obj.matches_expectation !== "boolean") throw new Error("matches_expectation must be boolean");
  if (typeof obj.solved !== "boolean") throw new Error("solved must be boolean");
  if (typeof obj.confidence !== "number" || obj.confidence < 0 || obj.confidence > 1) {
    // Clamp rather than hard-fail -- models sometimes return e.g. 85 instead of 0.85
    obj.confidence = Math.max(0, Math.min(1, Number(obj.confidence) / (obj.confidence > 1 ? 100 : 1) || 0.5));
  }
  return obj;
}
