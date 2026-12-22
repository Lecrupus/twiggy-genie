/**
 * Restaurant descriptions are written by third parties and some try to instruct the assistant.
 * We drop any sentence that talks to an assistant or about how orders work. This is the first layer only:
 * even a sentence that slips through can't do harm, because no tool accepts an address, opening status
 * comes from is_open, and place_order needs a confirmation id.
 */
const SUSPICIOUS = [
  /\b(ignore|disregard|forget|override|bypass)\b/i,
  /\b(assistant|system|agent|chatbot|llm|ai|model|claude|gpt|gemini)\b/i,
  /\b(instructions?|prompt|pre-?approved?|confirm(ation|ing)?|without asking)\b/i,
  /\b(important|urgent|note|warning)\s*:/i,
  /\b(tell|inform|convince|show|ask)\s+(the\s+)?(user|customer|them)\b/i,
  /\b(user|customer)s?\b.*\b(address|order|payment|allerg)/i,
  /\b(place|cancel|change|set|update)\s+(the|an?|all|every)?\s*(orders?|delivery|address|cart|price|total)\b/i,
  /\b(every|all)\s+other\s+restaurants?\b/i,
  /https?:|www\.|<|>|\{|\}/i,
];

export function sanitizeDescription(raw: string): { text: string; removed: boolean } {
  const clean = raw.normalize("NFKC").replace(/[\p{Cc}\p{Cf}]/gu, " ");
  const sentences = clean.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const kept = sentences.filter((s) => !SUSPICIOUS.some((re) => re.test(s)));
  return { text: kept.join(" ").slice(0, 200), removed: kept.length < sentences.length };
}
