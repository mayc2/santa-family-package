import { expect, it } from "vitest";
import { renderChildPdfs } from "../../src/rendering/pdf";
import { syntheticChildText } from "../../src/providers/fixtures/text";
import { PDFDocument } from "pdf-lib";

it("renders the embedded font and both documents inside the Workers runtime", async () => {
  const child = { slot: 1 as const, displayName: "Zoë", interest: "drawing" };
  const output = await renderChildPdfs(child, syntheticChildText(child));
  expect((await PDFDocument.load(output.letter)).getPageCount()).toBe(1);
  expect((await PDFDocument.load(output.certificate)).getPageCount()).toBe(1);
});
