import type { FamilyChecklist } from "../domain/order-types";
import type { ChildPersonalization, ChildSlot, FamilyPersonalization } from "../providers/contracts";
import { validatePrintableFamily } from "../rendering/pdf";
import { validatePersonalization } from "../rendering/schema";

const AGE_BANDS = { under_5: "under-5", "5_7": "5-7", "8_10": "8-10", "11_plus": "11-plus" } as const;

/** Keep the storage and provider schemas explicit at the only conversion boundary. */
export function familyPersonalization(checklist: FamilyChecklist): FamilyPersonalization {
  const children: ChildPersonalization[] = checklist.children.map((child, index) => ({
    slot: (index + 1) as ChildSlot,
    displayName: child.displayName,
    ...(child.ageBand ? { ageBand: AGE_BANDS[child.ageBand] } : {}),
    ...(child.pronunciationHint ? { pronunciationHint: child.pronunciationHint } : {}),
    ...(child.interest ? { interest: child.interest } : {}),
    ...(child.achievement ? { achievement: child.achievement } : {}),
    ...(child.letter ? { pastedLetter: child.letter } : {}),
  }));
  return validatePersonalization({ version: 1, children });
}

export async function printableFamily(checklist: FamilyChecklist): Promise<FamilyPersonalization> {
  return validatePrintableFamily(familyPersonalization(checklist));
}
