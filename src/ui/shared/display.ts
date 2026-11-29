export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

export function money(amountMinor: number, currency: string): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !/^[A-Za-z]{3}$/.test(currency)) return "Price unavailable";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase(), minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2 }).format(amountMinor / 100);
}

export function duration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return "the stated delivery window";
  const minutes = Math.ceil(milliseconds / 60_000);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.ceil(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.ceil(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

export function dateTime(milliseconds: number | null): string {
  return milliseconds === null || !Number.isFinite(milliseconds) ? "Not yet set" : new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(milliseconds));
}

export function titleCase(value: string): string { return value.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase()); }

export const fieldLimits = { displayName: 60, pronunciationHint: 80, interest: 160, achievement: 160, letter: 1000 } as const;
export interface ChildDraft {
  displayName: string;
  ageBand?: "under_5" | "5_7" | "8_10" | "11_plus";
  pronunciationHint?: string;
  interest?: string;
  achievement?: string;
  letter?: string;
}

export function normalizeChildren(children: readonly ChildDraft[]): ChildDraft[] {
  if (children.length < 1 || children.length > 4) throw new Error("Choose one to four children.");
  return children.map((child) => {
    const result: ChildDraft = { displayName: child.displayName.trim().normalize("NFC") };
    if (!result.displayName) throw new Error("Add a display name for each child.");
    for (const [field, maximum] of Object.entries(fieldLimits) as [keyof typeof fieldLimits, number][]) {
      const value = child[field]?.trim().normalize("NFC");
      if (value && ([...value].length > maximum || /[<>\u0000-\u0008\u000B\u000C\u000E-\u001F\u202A-\u202E\u2066-\u2069]/.test(value))) throw new Error("Check the field lengths and use plain text.");
      if (value) result[field] = value;
    }
    if (child.ageBand) {
      if (!["under_5", "5_7", "8_10", "11_plus"].includes(child.ageBand)) throw new Error("Choose an age band from the list.");
      result.ageBand = child.ageBand;
    }
    return result;
  });
}
