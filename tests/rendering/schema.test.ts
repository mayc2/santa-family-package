import { describe, expect, it } from "vitest";
import { countWords, escapeSpeechText, validateGeneratedText, validatePersonalization } from "../../src/rendering/schema";
import { syntheticChildText } from "../../src/providers/fixtures/text";
import type { ChildPersonalization } from "../../src/providers/contracts";

const child: ChildPersonalization = { slot: 1, displayName: "Zoë", interest: "painting" };

describe("bounded personalization and output", () => {
  it("accepts one through four distinct child slots and normalizes names", () => {
    expect(validatePersonalization({ version: 1, children: [{ ...child, displayName: "  Zoe\u0308  " }] }).children[0]?.displayName).toBe("Zoë");
    expect(validatePersonalization({ version: 1, children: [1, 2, 3, 4].map((slot) => ({ ...child, slot })) }).children).toHaveLength(4);
  });

  it.each([
    { version: 1, children: [] },
    { version: 1, children: [1, 2, 3, 4, 5].map((slot) => ({ ...child, slot })) },
    { version: 1, children: [child, child] },
    { version: 1, children: [{ ...child, email: "synthetic@example.invalid" }] },
    { version: 1, children: [{ ...child, displayName: "A".repeat(61) }] },
    { version: 1, children: [{ ...child, displayName: "Name\u202e" }] },
    { version: 1, children: [{ ...child, interest: "<audio src='https://example.invalid'/>" }] },
    { version: 1, children: [{ ...child, pastedLetter: "X".repeat(1_001) }] },
    { version: 1, children: [child], tools: [{ name: "refund" }] },
  ])("rejects invalid or unexpected input %#", (value) => {
    expect(() => validatePersonalization(value)).toThrow();
  });

  it("honors letter/audio bounds and preserves personalization at maximum field lengths", () => {
    for (const candidate of [child, { ...child, displayName: "A ".repeat(30).trim(), interest: "a ".repeat(80).trim() }]) {
      const generated = syntheticChildText(candidate);
      expect(countWords(generated.letter)).toBeGreaterThanOrEqual(180);
      expect(countWords(generated.letter)).toBeLessThanOrEqual(220);
      expect(countWords(generated.audioScript)).toBeGreaterThanOrEqual(75);
      expect(countWords(generated.audioScript)).toBeLessThanOrEqual(140);
      expect(generated.letter).toContain(candidate.interest);
    }
  });

  it("rejects wrong-child output, short output, markup, missing details, and targeted unsafe claims", () => {
    const generated = syntheticChildText(child);
    expect(() => validateGeneratedText(child, { ...generated, slot: 2 })).toThrow("child_mismatch");
    expect(() => validateGeneratedText(child, { ...generated, letter: "Hello Zoë" })).toThrow("word_count");
    expect(() => validateGeneratedText(child, { ...generated, audioScript: `<speak>${generated.audioScript}</speak>` })).toThrow("plain_text_required");
    expect(() => validateGeneratedText(child, { ...generated, letter: generated.letter.replace("painting", "gardening") })).toThrow("missing_personalization");
    expect(() => validateGeneratedText(child, { ...generated, letter: generated.letter.replace("Warm wishes", "Watching you") })).toThrow("prohibited_claim");
  });

  it("escapes literal speech markup characters instead of executing user markup", () => {
    expect(escapeSpeechText('<break time="9s"/> & text')).toBe("&lt;break time=&quot;9s&quot;/&gt; &amp; text");
  });
});
