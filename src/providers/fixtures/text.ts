import type { ChildPersonalization, GeneratedChildText, ProviderOutcome, TextCommand, TextProvider } from "../contracts";
import { failed, validScope } from "../shared";
import { FixtureEngine } from "./engine";
import type { FixtureFault } from "./engine";
import { countWords, validateChild, validateGeneratedText } from "../../rendering/schema";

export function syntheticChildText(input: ChildPersonalization): GeneratedChildText {
  const child = validateChild(input);
  const detail = child.interest
    ? `Your interest in ${child.interest} is a wonderful part of your own story.`
    : child.achievement
      ? `The effort you put into ${child.achievement} is something you can feel proud of.`
      : "Your ideas, curiosity, and everyday acts of kindness make your story wonderfully your own.";
  const paragraphs = [
    `Dear ${child.displayName},`,
    `Warm wishes from our imaginary North Pole workshop! The paper stars are hanging above the desks, the ribbons are neatly sorted, and a fresh page is ready for a cheerful holiday message just for you. ${detail}`,
  ];
  const closing = "Wishing you a peaceful, playful holiday season,\nSanta";
  const sentences = [
    "There are many ways to make this season special.",
    "You might share a favorite story, help with a small task, make something with your hands, or enjoy a quiet moment with someone you trust.",
    "Small thoughtful choices matter, even when nobody is keeping score.",
    "Trying something new can take patience, and it is fine to pause, ask for help, and try again another day.",
    "You do not have to do everything perfectly to be valued.",
    "There is room for different talents, different feelings, and different ways of celebrating in every family.",
    "As the festive days arrive, take time for the things that bring you comfort and curiosity.",
    "A kind word, a shared laugh, or a handmade surprise can become a lovely memory.",
    "Keep asking questions, noticing little wonders, and finding your own bright ideas.",
    "Thank you for making room for kindness in your own special way.",
  ];
  const body: string[] = [];
  for (const sentence of sentences) {
    const current = countWords([...paragraphs, body.join(" "), closing].join(" "));
    if (current >= 200) break;
    if (current + countWords(sentence) <= 220) body.push(sentence);
  }
  paragraphs.push(body.slice(0, Math.ceil(body.length / 2)).join(" "));
  paragraphs.push(body.slice(Math.ceil(body.length / 2)).join(" "), closing);
  const letter = paragraphs.filter(Boolean).join("\n\n");
  const audioScript = `Hello ${child.displayName}! Here is a warm holiday greeting from our imaginary North Pole workshop. ` +
    "The stars on the paper decorations are shining, and the workshop is full of cheerful stories. " +
    "This season, there is time for curiosity, kindness, and the things you enjoy. " +
    "You can make a lovely memory by sharing a story, helping with a little task, or laughing with someone you trust. " +
    "Remember that trying, resting, and asking for help are all part of learning. " +
    "Wishing you a peaceful and playful celebration, with plenty of room for your own bright ideas. Happy holidays!";
  return validateGeneratedText(child, { slot: child.slot, displayName: child.displayName, letter, audioScript });
}

export class FixtureTextProvider implements TextProvider {
  readonly engine: FixtureEngine<GeneratedChildText>;

  constructor(faults: readonly FixtureFault[] = []) { this.engine = new FixtureEngine("fixture_text", faults); }

  async generate(command: TextCommand): Promise<ProviderOutcome<GeneratedChildText>> {
    if (!validScope(command.scope) || command.scope.slot !== command.child.slot) return failed("invalid_request");
    let output: GeneratedChildText;
    try { output = syntheticChildText(command.child); } catch { return failed("invalid_request"); }
    return this.engine.execute(command.idempotencyKey, command, () => output, {
      units: output.letter.length + output.audioScript.length,
      unit: "character", costUsdMicros: 1_000, certainty: "known",
    });
  }

  reconcile(idempotencyKey: string): Promise<ProviderOutcome<GeneratedChildText>> {
    return this.engine.reconcile(idempotencyKey);
  }
}
