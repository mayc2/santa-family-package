import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb } from "pdf-lib";
import type { PDFFont, PDFPage } from "pdf-lib";
import type { ChildPersonalization, FamilyPersonalization, GeneratedChildText } from "../providers/contracts";
import { ContentValidationError, validateGeneratedText, validatePersonalization } from "./schema";
import { notoSansBytes } from "./fonts/noto-sans";

export const TEMPLATE_VERSION = "north-pole-1";
const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 56;
const CONTENT_WIDTH = PAGE_WIDTH - 2 * MARGIN;
const GREEN = rgb(0.10, 0.27, 0.23);
const RED = rgb(0.55, 0.14, 0.20);
const INK = rgb(0.16, 0.19, 0.18);
const GOLD = rgb(0.63, 0.45, 0.19);

function requireGlyphs(font: PDFFont, text: string): void {
  const supported = new Set(font.getCharacterSet());
  for (const character of text) {
    if (character === "\n" || character === "\r") continue;
    const codepoint = character.codePointAt(0);
    if (codepoint === undefined || !supported.has(codepoint)) {
      throw new ContentValidationError("unsupported_glyph", "rendered_text");
    }
  }
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= width) { line = candidate; continue; }
    if (line) lines.push(line);
    line = "";
    // An unusually long name is wrapped at code-point boundaries, never clipped.
    for (const character of word) {
      if (font.widthOfTextAtSize(line + character, size) > width) {
        if (!line) throw new ContentValidationError("layout_overflow", "rendered_text");
        lines.push(line);
        line = "";
      }
      line += character;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function centered(page: PDFPage, font: PDFFont, text: string, y: number, size: number, color = GREEN): void {
  const width = font.widthOfTextAtSize(text, size);
  if (width > CONTENT_WIDTH) throw new ContentValidationError("layout_overflow", "heading");
  page.drawText(text, { x: (PAGE_WIDTH - width) / 2, y, size, font, color });
}

async function newDocument(title: string): Promise<{ document: PDFDocument; page: PDFPage; font: PDFFont }> {
  const document = await PDFDocument.create({ updateMetadata: false });
  document.registerFontkit(fontkit);
  const font = await document.embedFont(notoSansBytes(), { subset: true, customName: "NorthPoleText" });
  document.setTitle(title);
  document.setAuthor("North Pole");
  document.setCreator("Santa Family Package");
  document.setProducer("Santa Family Package");
  document.setCreationDate(new Date("2000-01-01T00:00:00.000Z"));
  document.setModificationDate(new Date("2000-01-01T00:00:00.000Z"));
  const page = document.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  page.drawRectangle({ x: 28, y: 28, width: 556, height: 736, borderWidth: 1, borderColor: GOLD });
  page.drawLine({ start: { x: MARGIN, y: 686 }, end: { x: PAGE_WIDTH - MARGIN, y: 686 }, color: GOLD, thickness: 0.8 });
  centered(page, font, "NORTH POLE POST", 730, 14, RED);
  return { document, page, font };
}

async function letterPdf(letter: string): Promise<Uint8Array> {
  const { document, page, font } = await newDocument("A letter from Santa");
  requireGlyphs(font, letter);
  centered(page, font, "A little holiday magic", 702, 23);
  let y = 652;
  const size = 11.5;
  for (const paragraph of letter.split(/\n\s*\n/u)) {
    for (const explicitLine of paragraph.split("\n")) {
      for (const line of wrap(explicitLine, font, size, CONTENT_WIDTH)) {
        if (y < 116) throw new ContentValidationError("layout_overflow", "letter");
        page.drawText(line, { x: MARGIN, y, size, font, color: INK });
        y -= 17;
      }
    }
    y -= 10;
  }
  centered(page, font, "Warm wishes, bright ideas, and room for everyone.", 72, 9, GREEN);
  return document.save({ useObjectStreams: false });
}

async function certificatePdf(displayName: string): Promise<Uint8Array> {
  const { document, page, font } = await newDocument("North Pole certificate");
  requireGlyphs(font, displayName);
  centered(page, font, "Certificate of Holiday Cheer", 626, 25);
  centered(page, font, "Presented with warm wishes to", 580, 13, INK);
  const nameLines = wrap(displayName, font, 30, CONTENT_WIDTH);
  if (nameLines.length > 4) throw new ContentValidationError("layout_overflow", "displayName");
  let y = 526;
  for (const line of nameLines) {
    centered(page, font, line, y, 30, RED);
    y -= 42;
  }
  centered(page, font, "For curiosity, kindness, and being wonderfully yourself.", 292, 13, INK);
  centered(page, font, "There is a place for every kind of bright idea.", 264, 12, INK);
  page.drawCircle({ x: PAGE_WIDTH / 2, y: 180, size: 34, borderColor: GOLD, borderWidth: 1.5 });
  centered(page, font, "NP", 171, 22, GREEN);
  centered(page, font, "From Santa and the North Pole workshop", 106, 11, GREEN);
  return document.save({ useObjectStreams: false });
}

export async function renderChildPdfs(
  child: ChildPersonalization,
  generated: GeneratedChildText,
): Promise<{ letter: Uint8Array; certificate: Uint8Array; templateVersion: string }> {
  const text = validateGeneratedText(child, generated);
  // Sequential documents bound memory during font subsetting.
  const letter = await letterPdf(text.letter);
  const certificate = await certificatePdf(text.displayName);
  return { letter, certificate, templateVersion: TEMPLATE_VERSION };
}

export async function validatePrintableFamily(value: unknown): Promise<FamilyPersonalization> {
  const family = validatePersonalization(value);
  const { font } = await newDocument("Font validation");
  for (const child of family.children) {
    requireGlyphs(font, child.displayName);
    if (child.interest) requireGlyphs(font, child.interest);
    if (child.achievement) requireGlyphs(font, child.achievement);
  }
  return family;
}
