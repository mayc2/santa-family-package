import { beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { renderChildPdfs, validatePrintableFamily } from "../../src/rendering/pdf";
import { syntheticChildText } from "../../src/providers/fixtures/text";
import { FONT_SHA256, notoSansBytes } from "../../src/rendering/fonts/noto-sans";
import { sha256 } from "../../src/providers/shared";
import type { ChildPersonalization } from "../../src/providers/contracts";

const child: ChildPersonalization = { slot: 1, displayName: "Zoë García", interest: "painting winter animals" };
let output: Awaited<ReturnType<typeof renderChildPdfs>>;

beforeAll(async () => { output = await renderChildPdfs(child, syntheticChildText(child)); });

describe("deterministic embedded-font PDFs", () => {
  it("embeds the exact documented font and produces valid one-page PDFs", async () => {
    expect(await sha256(notoSansBytes())).toBe(FONT_SHA256);
    for (const bytes of [output.letter, output.certificate]) {
      const document = await PDFDocument.load(bytes, { updateMetadata: false });
      expect(document.getPageCount()).toBe(1);
      expect(document.getPages()[0]?.getSize()).toEqual({ width: 612, height: 792 });
      expect(new TextDecoder("latin1").decode(bytes)).toContain("/FontFile2");
      expect(document.getAuthor()).toBe("North Pole");
      expect(document.getTitle()).not.toContain(child.displayName);
    }
  });

  it("generates identical bytes for the same validated revision", async () => {
    const again = await renderChildPdfs(child, syntheticChildText(child));
    expect(await sha256(again.letter)).toBe(await sha256(output.letter));
    expect(await sha256(again.certificate)).toBe(await sha256(output.certificate));
  });

  it("wraps a maximum-width name and supports accented names without clipping", async () => {
    const long = { ...child, displayName: "W".repeat(60) };
    const rendered = await renderChildPdfs(long, syntheticChildText(long));
    expect((await PDFDocument.load(rendered.certificate)).getPageCount()).toBe(1);
    expect(await validatePrintableFamily({ version: 1, children: [child] })).toMatchObject({ children: [child] });
  });

  it("rejects unsupported glyphs before a revision can be accepted", async () => {
    await expect(validatePrintableFamily({ version: 1, children: [{ ...child, displayName: "雪" }] }))
      .rejects.toThrow("unsupported_glyph");
    await expect(renderChildPdfs({ ...child, displayName: "🎄" }, syntheticChildText({ ...child, displayName: "🎄" })))
      .rejects.toThrow("unsupported_glyph");
  });
});
