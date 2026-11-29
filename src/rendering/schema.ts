import type { ChildPersonalization, ChildSlot, FamilyPersonalization, GeneratedChildText } from "../providers/contracts";

export const PACKAGE_LIMITS = Object.freeze({
  children: 4,
  displayName: 60,
  pronunciationHint: 80,
  interest: 160,
  achievement: 160,
  pastedLetter: 1_000,
  requestBytes: 20_000,
  letterWords: [180, 220] as const,
  audioWords: [75, 140] as const,
  outputCharacters: 5_000,
});

export class ContentValidationError extends Error {
  constructor(public readonly code: string, public readonly field: string) {
    super(`Content validation failed: ${code} (${field})`);
    this.name = "ContentValidationError";
  }
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ContentValidationError("object_required", field);
  }
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], field: string): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new ContentValidationError("unexpected_field", field);
  }
}

function plainText(value: unknown, field: string, maximum: number, multiline = false): string {
  if (typeof value !== "string") throw new ContentValidationError("text_required", field);
  const text = value.normalize("NFC").trim();
  if (!text || [...text].length > maximum) throw new ContentValidationError("length", field);
  const controls = multiline ? /[\p{Cf}\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u : /[\p{Cc}\p{Cf}\p{Cs}]/u;
  if (controls.test(text) || /[<>]/u.test(text) || /(?:https?:\/\/|javascript:|data:)/iu.test(text)) {
    throw new ContentValidationError("plain_text_required", field);
  }
  return text;
}

export function countWords(value: string): number {
  return value.trim().split(/\s+/u).filter(Boolean).length;
}

export function validateChild(value: unknown): ChildPersonalization {
  const item = record(value, "child");
  onlyKeys(item, ["slot", "displayName", "ageBand", "pronunciationHint", "interest", "achievement", "pastedLetter"], "child");
  if (!Number.isInteger(item.slot) || Number(item.slot) < 1 || Number(item.slot) > 4) {
    throw new ContentValidationError("slot", "child.slot");
  }
  const child: ChildPersonalization = {
    slot: item.slot as ChildSlot,
    displayName: plainText(item.displayName, "displayName", PACKAGE_LIMITS.displayName),
  };
  if (item.ageBand !== undefined) {
    if (!["under-5", "5-7", "8-10", "11-plus"].includes(String(item.ageBand))) {
      throw new ContentValidationError("age_band", "ageBand");
    }
    child.ageBand = item.ageBand as NonNullable<ChildPersonalization["ageBand"]>;
  }
  for (const key of ["pronunciationHint", "interest", "achievement", "pastedLetter"] as const) {
    if (item[key] !== undefined && item[key] !== "") {
      child[key] = plainText(item[key], key, PACKAGE_LIMITS[key], key === "pastedLetter");
    }
  }
  return child;
}

export function validatePersonalization(value: unknown): FamilyPersonalization {
  let encoded: string;
  try { encoded = JSON.stringify(value); } catch { throw new ContentValidationError("json", "family"); }
  if (typeof encoded !== "string" || new TextEncoder().encode(encoded).length > PACKAGE_LIMITS.requestBytes) {
    throw new ContentValidationError("request_size", "family");
  }
  const family = record(value, "family");
  onlyKeys(family, ["version", "children"], "family");
  if (family.version !== 1 || !Array.isArray(family.children) || family.children.length < 1 || family.children.length > 4) {
    throw new ContentValidationError("family_shape", "family");
  }
  const children = family.children.map(validateChild);
  if (new Set(children.map((child) => child.slot)).size !== children.length) {
    throw new ContentValidationError("duplicate_slot", "children");
  }
  return { version: 1, children };
}

export function validateAudioScript(value: unknown): string {
  const script = plainText(value, "audioScript", 1_800, true);
  const words = countWords(script);
  if (words < PACKAGE_LIMITS.audioWords[0] || words > PACKAGE_LIMITS.audioWords[1]) {
    throw new ContentValidationError("word_count", "audioScript");
  }
  return script;
}

export function validateGeneratedText(childInput: ChildPersonalization, value: unknown): GeneratedChildText {
  const child = validateChild(childInput);
  const output = record(value, "output");
  onlyKeys(output, ["slot", "displayName", "letter", "audioScript"], "output");
  if (output.slot !== child.slot || output.displayName !== child.displayName) {
    throw new ContentValidationError("child_mismatch", "output");
  }
  const letter = plainText(output.letter, "letter", PACKAGE_LIMITS.outputCharacters, true);
  const audioScript = validateAudioScript(output.audioScript);
  const words = countWords(letter);
  if (words < PACKAGE_LIMITS.letterWords[0] || words > PACKAGE_LIMITS.letterWords[1]) {
    throw new ContentValidationError("word_count", "letter");
  }
  if (!letter.includes(child.displayName) || !audioScript.includes(child.displayName)) {
    throw new ContentValidationError("missing_name", "output");
  }
  const details = [child.interest, child.achievement].filter((item): item is string => Boolean(item));
  if (details.length && !details.some((detail) => letter.toLowerCase().includes(detail.toLowerCase()))) {
    throw new ContentValidationError("missing_personalization", "letter");
  }
  // Targeted checks supplement the approved template and provider quality review.
  const prohibited = /\b(?:naughty|punish(?:ed|ment)?|surveillance|watching you|spying on|better than your|worst child|bad child|promise (?:you |to bring)|will bring you|guaranteed gift)\b/iu;
  if (prohibited.test(letter) || prohibited.test(audioScript)) {
    throw new ContentValidationError("prohibited_claim", "output");
  }
  return { slot: child.slot, displayName: child.displayName, letter, audioScript };
}

export function escapeSpeechText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
