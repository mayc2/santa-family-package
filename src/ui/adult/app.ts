import { ApiClient, ApiError, errorMessage, safeLocalAsset, safeNavigation, takeFragment } from "../shared/client";
import { dateTime, duration, escapeHtml as e, fieldLimits, money, normalizeChildren, titleCase } from "../shared/display";
import type { ChildDraft } from "../shared/display";
import { deliveryHelpMessage } from "../shared/delivery";
import type { DeliveryHelpResult } from "../shared/delivery";

interface Principal { role: "purchaser" | "checkout" | "helper"; orderId?: string; expiresAt: number; }
interface Session { principal: Principal | null; csrfToken: string | null; }
interface Configuration {
  mode: "synthetic" | "staging" | "production";
  salesEnabled: boolean;
  childDataApproved: boolean;
  syntheticOnly?: boolean;
  offer: { amountMinor: number; currency: string; maxChildren: number; productionWindowMs: number; correctionWindowMs: number; maxCorrections: number; accessWindowMs: number; };
}
interface OrderSummary {
  id: string; paymentState: string; personalizationState: string; fulfillmentState: string;
  activeRevisionId: string | null; correctionsUsed: number; maxCorrections: number; maxChildren: number;
  accessExpiresAt: number | null; refundState?: string; amountMinor?: number; currency?: string;
}
interface Draft { version: number; payload: { children: ChildDraft[] } | null; }
interface OrderView {
  order: OrderSummary; draft: Draft | null;
  revision: { id: string; status: string; submittedAt: number; deadlineAt: number; readyAt: number | null } | null;
  assets: { slot: number; kind: "letter_pdf" | "certificate_pdf" | "audio_mp3"; url: string }[];
}
interface Share { capabilityId: string; url: string; expiresAt: number; }
interface Authority { required: boolean; accepted: boolean; policy: { version: string; notice: string; method: string; expiresInMs: number } | null; }

const client = new ApiClient();
const root = document.querySelector<HTMLElement>("#main")!;
const helperToken = takeFragment(window.location, window.history);
let session: Session = { principal: null, csrfToken: null };
let configuration: Configuration | null = null;
let checkoutAttempt = crypto.randomUUID();
let currentOrder: OrderView | null = null;
let correctionMode = false;
let submissionKey = crypto.randomUUID();
let dirty = false;

function html(content: string): void { root.innerHTML = content; }
function message(text: string, failed = false, selector = "#feedback"): void {
  const area = root.querySelector<HTMLElement>(selector);
  if (!area) return;
  area.textContent = text;
  area.className = failed ? "feedback error" : "feedback";
  area.setAttribute("role", failed ? "alert" : "status");
  area.hidden = false;
}
function feedback(): string { return '<p id="feedback" class="feedback" role="status" hidden></p>'; }
function pageHeading(eyebrow: string, title: string, text: string): string {
  return `<div class="page-heading"><p class="eyebrow">${e(eyebrow)}</p><h1>${e(title)}</h1><p>${e(text)}</p></div>`;
}
function action(button: HTMLButtonElement, work: () => Promise<void>): void {
  const original = button.textContent;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.textContent = "Just a moment…";
  void work().catch((error: unknown) => message(errorMessage(error), true)).finally(() => {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    button.textContent = original;
  });
}
function setSession(value: Session): void {
  session = value;
  client.setCsrfToken(value.csrfToken);
  document.querySelector<HTMLButtonElement>("#sign-out")!.hidden = !value.principal;
}
function navigate(value: string, checkout = false): void {
  const path = safeNavigation(value, location.origin, checkout);
  if (!path) throw new ApiError(0, "invalid_destination", "The next page could not be verified. Open your account to check this purchase.");
  dirty = false;
  location.assign(path);
}
function orderUrl(id: string): string { return `/order?orderId=${encodeURIComponent(id)}`; }
function orderPath(id: string): string { return `/api/orders/${encodeURIComponent(id)}`; }
function readOrderId(): string | null {
  const value = new URLSearchParams(location.search).get("orderId");
  return value && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) ? value : null;
}

function landing(): void {
  const offer = configuration?.offer;
  const price = offer ? money(offer.amountMinor, offer.currency) : "Price unavailable";
  html(`<section class="hero"><div class="hero-copy"><p class="eyebrow"><span aria-hidden="true">✦</span> For the people who make Christmas magical</p><h1>A little magic.<br>A letter <em>just for them.</em></h1><p class="lead">Turn the little things you love about them into a keepsake from Santa. One thoughtful package, for your whole family.</p><a class="button" href="#package">Create your family package <span aria-hidden="true">↗</span></a><p class="quiet hero-note">For 1–4 children · Digital keepsakes · Set up by a grown-up</p></div><div class="hero-art" aria-label="Illustration of a letter and North Pole envelope"><span class="art-star star-one" aria-hidden="true">✦</span><span class="art-star star-two" aria-hidden="true">✧</span><div class="letter-preview"><div class="letter-top"><span>THE NORTH POLE</span><span aria-hidden="true">✦</span></div><p class="sample-label">A little peek at the magic</p><p class="sample-greeting">Dear little dreamer,</p><div class="letter-lines" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div><p class="sample-signature">With warmth,<br><strong>Santa</strong></p></div><div class="envelope"><span class="postmark">SPECIAL<br>DELIVERY<br><b>90° N</b></span><span class="envelope-address">To a very special family</span><span class="wax-seal" aria-hidden="true">✦</span></div><span class="art-caption">Little details. A lovely big moment.</span></div></section>
    <section id="included" class="included-section"><div class="section-heading"><p class="eyebrow">One package. Plenty of wonder.</p><h2>Something to read.<br>Something to keep.</h2><p>Every child gets their own set, made from the details you choose to share.</p></div><div class="feature-grid"><article><span class="feature-number">01</span><h3>A letter from Santa</h3><p>A personal, 180–220 word letter celebrating their interests and little achievements. Ready to print or read together.</p><span class="feature-tag">Printable PDF</span></article><article><span class="feature-number">02</span><h3>A North Pole keepsake</h3><p>A named certificate to tuck into a memory box, put on the fridge, or save for Christmas morning.</p><span class="feature-tag">Printable PDF</span></article><article><span class="feature-number">03</span><h3>A message to listen to</h3><p>A separate, shorter Santa message for a quiet moment together. Play it when the time feels right.</p><span class="feature-tag">45–90 second MP3</span></article></div></section>
    <section class="how-section"><div><p class="eyebrow">Your part is the personal part</p><h2>Three small steps.<br>One lovely surprise.</h2></div><ol class="steps"><li><span>1</span><div><h3>Choose the family package</h3><p>Use your adult email. No child email or account is needed.</p></div></li><li><span>2</span><div><h3>Finish Santa’s helper checklist</h3><p>Pay first, then add 1–4 children. You can save it for later or invite another grown-up to help.</p></div></li><li><span>3</span><div><h3>Review, then share the magic</h3><p>Submit the checklist to start production. Review the files and open a separate, simple North Pole presentation page.</p></div></li></ol></section>
    <section id="package" class="purchase-section"><div class="purchase-copy"><p class="eyebrow">The family package</p><h2>All the magic.<br>One simple price.</h2><p class="price">${e(price)}<span>per family</span></p><ul class="check-list"><li>1–4 personalized sets</li><li>Letter, certificate & audio for each child</li><li>A separate presentation page</li><li>${offer ? e(offer.maxCorrections) : "1"} family correction ${offer ? `within ${e(duration(offer.correctionWindowMs))} of first readiness` : "window"}</li></ul><p class="promise"><span aria-hidden="true">✦</span> Ready within ${e(duration(offer?.productionWindowMs ?? 0))} after a valid checklist is submitted. If we miss that deadline, we verify it and automatically refund the payment.</p><p class="quiet">An unfinished checklist stays unfinished until you submit it. Buying the package does not start production.</p></div><div class="purchase-card"><span class="card-stamp" aria-hidden="true">NORTH POLE POST</span><h3>Let’s make their Christmas</h3><p>Start with your email. The fun details come after checkout.</p><form id="purchase-form"><label for="purchase-email">Your adult email</label><input id="purchase-email" name="email" type="email" autocomplete="email" inputmode="email" maxlength="254" placeholder="you@example.com" required><p class="field-help">Receipts, account access and package updates go to this address.</p><label class="checkbox"><input type="checkbox" name="adult" required><span>I’m an adult and have read the <a href="/terms" target="_blank" rel="noopener noreferrer">package & delivery terms</a>.</span></label><button class="button wide" type="submit" ${configuration?.salesEnabled ? "" : "disabled"}>${configuration?.mode === "synthetic" ? "Try the family package" : `Continue to checkout · ${e(price)}`}</button></form>${feedback()}<p class="quiet centered">${configuration?.salesEnabled ? "Secure checkout · No subscription" : "New purchases are not available yet."}</p></div></section>
    <section class="faq-section"><p class="eyebrow">A few helpful details</p><h2>Before the sleigh leaves</h2><details><summary>Can a grandparent buy it?</summary><p>Yes. Use your own email to buy the package, then finish the checklist yourself or create a private helper invitation for a parent or guardian. Children never need email accounts.</p></details><details><summary>Will the children see the payment details?</summary><p>The package opens on a separate presentation page with no checkout, prices, or receipts. Your adult account stays separate. Share the presentation link, not your account page.</p></details><details><summary>What information do I need?</summary><p>A display name for each child is enough to begin. An age band, pronunciation hint, interest, achievement, or a pasted letter are optional. Leave out addresses, exact birth dates, medical details, and other sensitive information.</p></details><details><summary>What happens if I need more time?</summary><p>Save the checklist and come back when you are ready. The production deadline starts when you submit a valid checklist. An unfinished checklist is not automatically refunded. Retention notices explain if saved personalization is due for removal; the paid entitlement remains resumable.</p></details><details><summary>How long can I open the package?</summary><p>${offer ? `Access lasts ${e(duration(offer.accessWindowMs))} from first readiness.` : "The access window is shown with the offer."} Download the files to keep them. Your adult account shows the exact expiry date.</p></details></section>`);
  root.querySelector<HTMLFormElement>("#purchase-form")!.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const button = form.querySelector<HTMLButtonElement>("button")!;
    action(button, async () => {
      const email = String(new FormData(form).get("email") ?? "").trim();
      const result = await client.mutate<{ checkoutUrl: string }>("/api/checkout", { email, attemptKey: checkoutAttempt });
      navigate(result.checkoutUrl, true);
    });
  });
}

function signIn(): void {
  html(`<section class="narrow-page">${pageHeading("Your adult account", "Welcome back, helper.", "Use the email from checkout. We’ll send a one-time code; there’s no password to remember.")}${session.principal?.orderId ? `<p class="notice">You can still <a href="${e(orderUrl(session.principal.orderId))}">continue this package</a>. Verify your purchaser email for account and payment controls.</p>` : ""}<div class="form-card"><form id="email-form"><label for="sign-in-email">Your adult email</label><input id="sign-in-email" name="email" type="email" autocomplete="email" maxlength="254" required><button class="button wide" type="submit">Send a sign-in code</button></form><form id="code-form" hidden><label for="sign-in-code">Six-digit code</label><input id="sign-in-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" minlength="6" maxlength="6" required><button class="button wide" type="submit">Open my account</button><button class="text-button" id="change-email" type="button">Use a different email</button></form>${feedback()}<p class="quiet">Only the purchaser’s verified email unlocks payment and refund controls.</p></div></section>`);
  let challengeId: string | null = null;
  const emailForm = root.querySelector<HTMLFormElement>("#email-form")!;
  const codeForm = root.querySelector<HTMLFormElement>("#code-form")!;
  emailForm.addEventListener("submit", (event) => {
    event.preventDefault();
    action(emailForm.querySelector<HTMLButtonElement>("button")!, async () => {
      const result = await client.mutate<{ challengeId: string; expiresAt: number }>("/api/auth/otp/request", { email: String(new FormData(emailForm).get("email") ?? "").trim() });
      challengeId = result.challengeId;
      emailForm.hidden = true;
      codeForm.hidden = false;
      message(`If this address can receive account access, a code is on its way. The code expires ${dateTime(result.expiresAt)}.`);
      root.querySelector<HTMLInputElement>("#sign-in-code")!.focus();
    });
  });
  codeForm.addEventListener("submit", (event) => {
    event.preventDefault();
    action(codeForm.querySelector<HTMLButtonElement>("button")!, async () => {
      const value = await client.mutate<Session>("/api/auth/otp/verify", { challengeId, code: String(new FormData(codeForm).get("code") ?? "") });
      setSession(value);
      await account();
    });
  });
  root.querySelector<HTMLButtonElement>("#change-email")!.addEventListener("click", () => {
    challengeId = null; codeForm.reset(); codeForm.hidden = true; emailForm.hidden = false; message("");
  });
}

async function account(): Promise<void> {
  if (session.principal?.role !== "purchaser") { signIn(); return; }
  const result = await client.get<{ orders: OrderSummary[] }>("/api/account/orders");
  html(`<section class="account-page">${pageHeading("Your adult account", "A little magic, in progress.", "Everything you’ve bought, saved, and made ready to share.")}<div class="order-grid">${result.orders.length ? result.orders.map((order) => `<article class="order-card"><span class="status-chip">${e(titleCase(order.fulfillmentState))}</span><h2>Family package</h2><p>${order.fulfillmentState === "ready" ? "Your keepsakes are ready." : order.personalizationState === "submitted" ? "Your checklist is with the workshop." : "Your next step: finish the helper checklist."}</p><dl><div><dt>Order</dt><dd class="order-id">${e(order.id)}</dd></div>${order.accessExpiresAt ? `<div><dt>Access until</dt><dd>${e(dateTime(order.accessExpiresAt))}</dd></div>` : ""}</dl><a class="button secondary" href="${e(orderUrl(order.id))}">Open package <span aria-hidden="true">↗</span></a></article>`).join("") : '<div class="form-card"><h2>No packages here yet</h2><p>Purchases made with this verified email appear here.</p><a class="button" href="/#package">Explore the family package</a></div>'}</div><section class="account-settings"><h2>Account preferences</h2><form id="preferences-form"><label class="checkbox"><input id="reminders" type="checkbox" name="reminders"><span>Send optional reminders to finish my checklist.</span></label><p class="quiet">Required account, delivery, retention, and refund notices are separate.</p><button class="button secondary" type="submit">Save preference</button></form>${feedback()}</section></section>`);
  try {
    const preferences = await client.get<{ remindersAllowed: boolean }>("/api/account/preferences");
    root.querySelector<HTMLInputElement>("#reminders")!.checked = preferences.remindersAllowed;
  } catch { message("Your reminder preference could not be loaded. You can try again later.", true); }
  root.querySelector<HTMLFormElement>("#preferences-form")!.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    action(form.querySelector<HTMLButtonElement>("button")!, async () => {
      await client.mutate("/api/account/preferences", { remindersAllowed: root.querySelector<HTMLInputElement>("#reminders")!.checked });
      message("Your reminder preference is saved.");
    });
  });
  if (result.orders.length) {
    root.querySelector<HTMLElement>(".account-page")!.insertAdjacentHTML("beforeend", `<section class="account-settings"><h2>Your family’s information</h2><p class="quiet">Download the information currently stored for a package, or request removal of its family content.</p><label for="rights-order">Choose a package</label><select id="rights-order">${result.orders.map(order => `<option value="${e(order.id)}">Family package · ${e(order.id)}</option>`).join("")}</select><button class="button secondary" id="export-package" type="button">Download my stored information</button><details class="delete-details"><summary>Remove family content and presentation access</summary><p>Removal deletes the package’s saved family details and files, and revokes presentation access. It cannot be undone. Required purchase records may be retained separately.</p><label class="checkbox"><input id="confirm-deletion" type="checkbox"><span>I understand that this removes family content and access. This is not a refund request; existing payment obligations remain separate.</span></label><button class="button secondary" id="delete-package" type="button">Request content removal</button></details><p id="rights-feedback" class="feedback" role="status" hidden></p></section>`);
    root.querySelector<HTMLButtonElement>("#export-package")!.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => {
      const orderId = root.querySelector<HTMLSelectElement>("#rights-order")!.value;
      const data = await client.mutate<unknown>("/api/account/rights", { kind: "export", orderId });
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const link = document.createElement("a"); link.href = url; link.download = "family-package-information.json"; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      message("Your information download is ready. Keep this file private.", false, "#rights-feedback");
    }));
    root.querySelector<HTMLButtonElement>("#delete-package")!.addEventListener("click", (event) => {
      if (!root.querySelector<HTMLInputElement>("#confirm-deletion")!.checked) { message("Read and confirm the removal notice first.", true, "#rights-feedback"); return; }
      action(event.currentTarget as HTMLButtonElement, async () => {
        const orderId = root.querySelector<HTMLSelectElement>("#rights-order")!.value;
        const outcome = await client.mutate<{ status: "pending" | "completed" }>("/api/account/rights", { kind: "delete_content", orderId });
        message(outcome.status === "completed" ? "Family content removal is complete." : "Content removal is recorded and is being completed. Access is revoked as part of this process.", false, "#rights-feedback");
        root.querySelector<HTMLInputElement>("#confirm-deletion")!.checked = false;
      });
    });
  }
}

function childFields(child: ChildDraft, index: number, removable: boolean): string {
  const field = (key: keyof typeof fieldLimits, label: string, help: string, multiline = false) => `<div class="field ${multiline ? "full-width" : ""}"><label for="child-${index}-${key}">${e(label)}${key === "displayName" ? "" : ' <span class="optional">Optional</span>'}</label>${multiline ? `<textarea id="child-${index}-${key}" name="${key}" rows="4" maxlength="${fieldLimits[key]}">${e(child[key] ?? "")}</textarea>` : `<input id="child-${index}-${key}" name="${key}" value="${e(child[key] ?? "")}" maxlength="${fieldLimits[key]}" ${key === "displayName" ? "required" : ""} autocomplete="off">`}<p class="field-help">${e(help)}</p></div>`;
  return `<fieldset class="child-fields" data-child="${index}"><legend><span class="child-number">${index + 1}</span> Little details, big smiles</legend>${removable ? `<button class="text-button remove-child" type="button" data-remove="${index}">Remove child ${index + 1}</button>` : ""}<div class="field-grid">${field("displayName", "Their display name", "A first name or nickname, up to 60 characters.")}<div class="field"><label for="child-${index}-ageBand">Age band <span class="optional">Optional</span></label><select id="child-${index}-ageBand" name="ageBand"><option value="">Prefer not to say</option>${[["under_5", "Under 5"], ["5_7", "5–7"], ["8_10", "8–10"], ["11_plus", "11+"]].map(([value, label]) => `<option value="${value}" ${child.ageBand === value ? "selected" : ""}>${label}</option>`).join("")}</select><p class="field-help">No exact birthday is needed.</p></div>${field("pronunciationHint", "How do you say their name?", "A simple hint, up to 80 characters.")}${field("interest", "Something they love", "Dinosaurs, drawing, the moon… up to 160 characters.")}${field("achievement", "A little moment to celebrate", "Something kind, brave, or new. Up to 160 characters.")}</div><details class="letter-input"><summary>Have a letter they wrote to Santa?</summary><p class="field-help">Paste plain text only. Leave out addresses, contact details, private health information, and requests that promise gifts.</p>${field("letter", "Their letter", "Up to 1,000 characters. No files or photos.", true)}</details></fieldset>`;
}

function readChildren(form: HTMLFormElement): ChildDraft[] {
  return [...form.querySelectorAll<HTMLFieldSetElement>("[data-child]")].map((fieldset) => {
    const child: ChildDraft = { displayName: "" };
    for (const control of fieldset.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input,textarea,select")) {
      if (control.name === "ageBand") { if (control.value) child.ageBand = control.value as NonNullable<ChildDraft["ageBand"]>; }
      else if (Object.hasOwn(fieldLimits, control.name)) child[control.name as keyof typeof fieldLimits] = control.value;
    }
    return child;
  });
}

function checklist(view: OrderView, children = view.draft?.payload?.children ?? [{ displayName: "" }]): void {
  const maxChildren = Math.min(view.order.maxChildren ?? 4, 4);
  const editable = configuration?.childDataApproved === true;
  html(`<section class="checklist-page">${pageHeading(correctionMode ? "One family correction" : "Santa’s helper checklist", correctionMode ? "Let’s get the details right." : "You know them best.", "A few thoughtful details make this feel like it was meant just for them.")}<ol class="progress-steps" aria-label="Package progress"><li class="done">1 <span>Package chosen</span></li><li class="current" aria-current="step">2 <span>Little details</span></li><li>3 <span>Review & finish</span></li></ol><div class="checklist-layout"><form id="checklist-form"><div id="children">${children.map((child, index) => childFields(child, index, children.length > 1)).join("")}</div><button id="add-child" class="button secondary" type="button" ${children.length >= maxChildren ? "disabled" : ""}>+ Add another child <span class="quiet">${children.length}/${maxChildren}</span></button><div class="authority-card"><label class="checkbox"><input id="authority" type="checkbox" name="authority" required><span>I’m the responsible adult, or I have permission from their parent or guardian to provide these details.</span></label><p class="quiet">Only share what belongs in a cheerful letter. No child email, address, exact date of birth, school, or sensitive information is needed.</p></div><div class="form-actions"><button class="button secondary" id="save-draft" type="submit" ${editable ? "" : "disabled"}>Save checklist</button><button class="button" id="review-draft" type="button" ${editable ? "" : "disabled"}>Review & finish <span aria-hidden="true">→</span></button></div>${feedback()}<p id="save-state" class="quiet">${view.draft?.payload ? "Your previous saved details are loaded." : "Not saved yet."} Details are saved when you press Save checklist or Review & finish.</p></form><aside class="checklist-aside"><span aria-hidden="true" class="aside-star">✦</span><h2>No need to rush.</h2><p>Save your checklist and come back when you’re ready.</p><p>Production begins only after you review and submit. We’ll show the delivery deadline as soon as it starts.</p>${session.principal?.role !== "helper" ? '<button id="invite-helper" class="text-button" type="button">Invite a grown-up to help ↗</button><div id="share-area"></div>' : '<p class="quiet">You’re helping with the personal details. The purchaser manages payment and sharing.</p>'}<p class="quiet">English-language package. Unsupported characters are checked before submission.</p></aside></div></section>`);
  const form = root.querySelector<HTMLFormElement>("#checklist-form")!;
  form.addEventListener("input", () => { dirty = true; root.querySelector<HTMLElement>("#save-state")!.textContent = "You have changes that have not been saved."; });
  const renderChildren = (next: ChildDraft[]) => {
    root.querySelector<HTMLElement>("#children")!.innerHTML = next.map((child, index) => childFields(child, index, next.length > 1)).join("");
    root.querySelector<HTMLButtonElement>("#add-child")!.disabled = next.length >= maxChildren;
    dirty = true;
  };
  root.querySelector<HTMLButtonElement>("#add-child")!.addEventListener("click", () => {
    const next = readChildren(form); if (next.length < maxChildren) { next.push({ displayName: "" }); renderChildren(next); root.querySelector<HTMLInputElement>(`#child-${next.length - 1}-displayName`)!.focus(); }
  });
  form.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-remove]");
    if (target) renderChildren(readChildren(form).filter((_, index) => index !== Number(target.dataset.remove)));
  });
  const save = async () => {
    if (!form.reportValidity()) return false;
    let normalized: ChildDraft[];
    try { normalized = normalizeChildren(readChildren(form)); }
    catch (error) { message(error instanceof Error ? error.message : "Check the family details.", true); return false; }
    const result = await client.mutate<{ draft: Draft }>(`${orderPath(view.order.id)}/draft`, { expectedVersion: currentOrder?.draft?.version ?? 0, authorityConfirmed: true, children: normalized }, "PATCH");
    view.draft = result.draft;
    dirty = false;
    root.querySelector<HTMLElement>("#save-state")!.textContent = "Checklist saved. You can return to this page later.";
    return true;
  };
  form.addEventListener("submit", (event) => { event.preventDefault(); action(root.querySelector<HTMLButtonElement>("#save-draft")!, async () => { if (await save()) message("Your checklist is saved. Production has not started yet."); }); });
  root.querySelector<HTMLButtonElement>("#review-draft")!.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => { if (await save()) reviewChecklist(view); }));
  root.querySelector<HTMLButtonElement>("#invite-helper")?.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => { await createShare(view.order.id, "invitations"); }));
}

function reviewChecklist(view: OrderView): void {
  const children = view.draft?.payload?.children ?? [];
  html(`<section class="narrow-page">${pageHeading("One last look", "Ready for the workshop?", "Check every name and detail. Production starts when you press the button below.")}<ol class="progress-steps"><li class="done">1 <span>Package chosen</span></li><li class="done">2 <span>Little details</span></li><li class="current" aria-current="step">3 <span>Review & finish</span></li></ol><div class="review-list">${children.map((child, index) => `<article><span class="eyebrow">Child ${index + 1}</span><h2>${e(child.displayName)}</h2><dl>${Object.entries(child).filter(([key, value]) => key !== "displayName" && value).map(([key, value]) => `<div><dt>${e(({ ageBand: "Age band", pronunciationHint: "Pronunciation", interest: "Interest", achievement: "Achievement", letter: "Their letter" } as Record<string, string>)[key] ?? key)}</dt><dd>${e(value)}</dd></div>`).join("")}</dl></article>`).join("")}</div><div class="notice"><strong>What happens next</strong><p>We create one letter, certificate, and audio message per child. The delivery window is ${e(duration(configuration?.offer.productionWindowMs ?? 0))} from accepted submission. Your account will show the exact deadline.</p></div><div class="form-actions"><button class="button secondary" id="edit-details">Edit details</button><button class="button" id="final-submit">${correctionMode ? "Submit family correction" : "Send to Santa’s workshop"}</button></div>${feedback()}</section>`);
  root.querySelector<HTMLButtonElement>("#edit-details")!.addEventListener("click", () => checklist(view));
  root.querySelector<HTMLButtonElement>("#final-submit")!.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => {
    await client.mutate(`${orderPath(view.order.id)}/${correctionMode ? "corrections" : "submit"}`, { expectedDraftVersion: view.draft!.version, submissionKey });
    correctionMode = false; submissionKey = crypto.randomUUID(); await openOrder(view.order.id);
  }));
}

async function createShare(orderId: string, kind: "invitations" | "presentation"): Promise<void> {
  const share = await client.mutate<Share>(`${orderPath(orderId)}/${kind}`, {});
  const url = new URL(share.url);
  if (url.username || url.password || !/^[A-Za-z0-9_-]{32,256}$/.test(url.hash.slice(1))
    || !["/", "/helper"].includes(url.pathname) || url.search
    || !(url.protocol === "https:" || url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new ApiError(0, "invalid_share", "The sharing link could not be verified.");
  const area = root.querySelector<HTMLElement>("#share-area")!;
  area.innerHTML = `<div class="share-card"><label for="share-url">${kind === "presentation" ? "Private presentation link" : "Private helper invitation"}</label><input id="share-url" type="text" readonly value="${e(share.url)}" autocomplete="off" spellcheck="false"><p class="quiet">Anyone with this link can ${kind === "presentation" ? "open this package" : "help edit these details"}. Share it only with someone you trust. Expires ${e(dateTime(share.expiresAt))}.</p><div class="form-actions"><button class="button secondary" id="copy-share">Copy link</button><button class="text-button" id="revoke-share">Revoke this link</button></div><p id="share-feedback" role="status"></p></div>`;
  root.querySelector<HTMLButtonElement>("#copy-share")!.addEventListener("click", () => {
    void navigator.clipboard.writeText(share.url).then(() => message("Link copied.", false, "#share-feedback")).catch(() => { root.querySelector<HTMLInputElement>("#share-url")!.select(); message("Select and copy the link above.", false, "#share-feedback"); });
  });
  root.querySelector<HTMLButtonElement>("#revoke-share")!.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => {
    await client.mutate(`${orderPath(orderId)}/sharing/revoke`, { capabilityId: share.capabilityId });
    area.replaceChildren(); message("That sharing link has been revoked.");
  }));
}

async function openOrder(id: string): Promise<void> {
  currentOrder = await client.get<OrderView>(orderPath(id));
  const view = currentOrder;
  if (!view.revision || correctionMode || (view.order.personalizationState !== "submitted" && !view.order.activeRevisionId)) {
    const authority = await client.get<Authority>(`${orderPath(id)}/authority`);
    if (authority.required && !authority.accepted) { authorityStep(view, authority); return; }
    checklist(view); return;
  }
  const ready = view.assets.length > 0 && view.order.activeRevisionId !== null;
  const purchaser = session.principal?.role === "purchaser";
  const hasCorrection = ready && view.order.correctionsUsed < view.order.maxCorrections;
  html(`<section class="order-page">${pageHeading(ready ? "Special delivery" : "In Santa’s workshop", ready ? "Your family’s magic is ready." : "The little details are becoming magic.", ready ? "Have a look first, then share the moment together." : "Your checklist is submitted. You can leave this page and come back to check the status.")}<div class="status-panel"><span class="status-chip">${e(titleCase(view.revision.status))}</span><dl><div><dt>Order ID</dt><dd class="order-id">${e(view.order.id)}</dd></div><div><dt>Checklist submitted</dt><dd>${e(dateTime(view.revision.submittedAt))}</dd></div><div><dt>Delivery deadline</dt><dd>${e(dateTime(view.revision.deadlineAt))}</dd></div>${view.order.accessExpiresAt ? `<div><dt>Download before</dt><dd>${e(dateTime(view.order.accessExpiresAt))}</dd></div>` : ""}</dl><button class="text-button" id="refresh-status">Refresh status ↻</button></div>${ready ? `<div class="asset-grid">${[...new Set(view.assets.map(asset => asset.slot))].map(slot => `<article class="asset-card"><span class="eyebrow">Child ${slot}</span><h2>${e(view.draft?.payload?.children[slot - 1]?.displayName ?? `A special delivery`)}</h2>${view.assets.filter(asset => asset.slot === slot).map(asset => {
    const url = safeLocalAsset(asset.url); if (!url) return "";
    return asset.kind === "audio_mp3" ? `<label class="audio-label">Santa’s audio message<audio controls preload="none" src="${e(url)}">Your browser does not support audio. <a href="${e(url)}" download>Download the MP3</a>.</audio></label><a class="download-link" href="${e(url)}" download>Download audio <span aria-hidden="true">↓</span></a>` : `<a class="download-link" href="${e(url)}" target="_blank" rel="noopener noreferrer">${asset.kind === "letter_pdf" ? "Open the letter" : "Open the certificate"} <span aria-hidden="true">↗</span></a>`;
  }).join("")}</article>`).join("")}</div><section class="share-section"><div><p class="eyebrow">Keep the surprise in its own little world</p><h2>Ready to share the magic?</h2><p>Create a private presentation link. It opens on a separate page with the keepsakes and no account or payment details.</p></div>${session.principal?.role !== "helper" ? '<button class="button" id="share-presentation">Create presentation link ↗</button><div id="share-area"></div>' : ""}</section>${hasCorrection ? '<div class="notice"><h3>Something to adjust?</h3><p>Your included correction applies to the family package. The server checks the correction deadline before accepting it.</p><button class="button secondary" id="correct-package">Edit family details</button></div>' : ""}` : '<div class="workshop-card"><span class="aside-star" aria-hidden="true">✦</span><h2>A little patience, a little wonder.</h2><p>We’re preparing and checking the complete package. Files appear together when everything is ready.</p></div>'}<section class="help-section"><h2>Need delivery help?</h2><p>We monitor the delivery deadline and package files. A requested check uses server records and may reuse a recent verified result. If a delivery failure qualifies for a refund, the account shows its progress separately from payment-provider confirmation. An email delay does not remove package access from this account.</p>${purchaser ? '<button class="button secondary" id="delivery-help">Check delivery & refund status</button>' : '<p class="quiet"><a href="/account">Verify the purchaser email</a> to view payment and refund information.</p>'}<p id="refund-result" role="status"></p></section>${feedback()}</section>`);
  root.querySelector<HTMLButtonElement>("#refresh-status")!.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => { await openOrder(id); }));
  root.querySelector<HTMLButtonElement>("#share-presentation")?.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => { await createShare(id, "presentation"); }));
  root.querySelector<HTMLButtonElement>("#correct-package")?.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => { correctionMode = true; submissionKey = crypto.randomUUID(); await openOrder(id); }));
  root.querySelector<HTMLButtonElement>("#delivery-help")?.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => {
    const result = await client.mutate<DeliveryHelpResult>(`${orderPath(id)}/help`, {});
    message(deliveryHelpMessage(result), false, "#refund-result");
  }));
}

function authorityStep(view: OrderView, authority: Authority): void {
  html(`<section class="narrow-page">${pageHeading("Before the little details", "A moment for the grown-up.", "Please read this notice before providing any child details.")}<div class="form-card">${authority.policy ? `<p class="authority-notice">${e(authority.policy.notice)}</p><form id="authority-form"><label class="checkbox"><input type="checkbox" name="confirmed" required><span>I have read this notice and confirm the adult authority it describes.</span></label><button class="button wide" type="submit">Continue to the helper checklist</button></form>` : '<p>Personalization is not available until the applicable adult authority notice is published. Your paid package can be completed when setup is available.</p>'}${feedback()}</div>${session.principal?.role !== "helper" ? '<p class="quiet">Need a parent or guardian to finish this part?</p><button id="authority-invite" class="text-button">Create a private helper invitation</button><div id="share-area"></div>' : ""}</section>`);
  root.querySelector<HTMLFormElement>("#authority-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    action(form.querySelector<HTMLButtonElement>("button")!, async () => {
      await client.mutate(`${orderPath(view.order.id)}/authority`, { policyVersion: authority.policy!.version, confirmed: true });
      await openOrder(view.order.id);
    });
  });
  root.querySelector<HTMLButtonElement>("#authority-invite")?.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => { await createShare(view.order.id, "invitations"); }));
}

function helper(): void {
  html(`<section class="narrow-page">${pageHeading("A grown-up’s helping hand", "You’ve been invited to help.", "This private invitation lets you add or edit the family details. It does not give access to payment or refunds.")}<div class="form-card">${helperToken ? '<button class="button wide" id="claim-helper">Open the helper checklist</button>' : '<p>This invitation is missing or unavailable. Ask the purchaser for a new link.</p>'}${feedback()}</div></section>`);
  root.querySelector<HTMLButtonElement>("#claim-helper")?.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => {
    const grant = await client.mutate<Session & { orderId: string }>("/api/helper/claim", { token: helperToken });
    setSession(grant); history.replaceState(null, "", orderUrl(grant.orderId)); await openOrder(grant.orderId);
  }));
}

function fixtureCheckout(): void {
  const orderId = readOrderId();
  html(`<section class="narrow-page">${pageHeading("Local preview checkout", "Try the whole journey.", "This is a synthetic checkout. No card is collected and no money moves.")}<div class="form-card"><p>Use invented family details in the checklist. The audio fixture is a quiet tone, not a Santa voice.</p><button id="fixture-pay" class="button wide" ${orderId && configuration?.mode === "synthetic" ? "" : "disabled"}>Complete preview checkout</button>${feedback()}<a class="text-link" href="/">Return to the package</a></div></section>`);
  root.querySelector<HTMLButtonElement>("#fixture-pay")!.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => {
    const result = await client.mutate<{ returnUrl: string }>("/api/fixtures/checkout/pay", { orderId }); navigate(result.returnUrl);
  }));
}

async function checkoutReturn(): Promise<void> {
  const orderId = readOrderId();
  if (!orderId) throw new ApiError(400, "purchase_missing", "The purchase reference is missing. Sign in with the email used at checkout.");
  html(`<section class="narrow-page">${pageHeading("Your family package", "Confirming your checkout…", "We’re checking the payment before opening the checklist.")}${feedback()}</section>`);
  const result = await client.mutate<Session & { orderId: string }>("/api/checkout/return", { orderId });
  setSession(result); history.replaceState(null, "", orderUrl(result.orderId)); await openOrder(result.orderId);
}

function policies(kind: "privacy" | "terms"): void {
  const offer = configuration?.offer;
  html(`<article class="policy-page">${kind === "privacy" ? `${pageHeading("Privacy & cookies", "A little information, thoughtfully handled.", "An adult manages the purchase, the details, and who can open the package.")}<h2>What the package uses</h2><p>The purchaser email is used for account access, purchase records, and necessary service notices. The checklist accepts a child’s display name and optional age band, pronunciation hint, interest, achievement, and pasted letter. Do not provide a child’s email, address, exact birth date, school, health details, or other sensitive information.</p><h2>Account and presentation cookies</h2><p>Essential, first-party cookies keep the adult account or private presentation session open. This interface does not use advertising trackers, analytics cookies, or browser storage for family details. There is no optional tracking to accept.</p><h2>Sharing</h2><p>Private helper and presentation links act as invitations. Anyone who receives one may be able to use it until it expires or is revoked. Share them deliberately. The child-facing presentation page is separate from purchase and account pages.</p><h2>Saved details and access</h2><p>Access expires on the date shown in the adult account. Download keepsakes before then. Retention notices explain when inactive saved personalization is due for removal; an unfinished paid entitlement remains resumable. Required financial records may be retained separately.</p><h2>Before public launch</h2><p>The current build is a synthetic preview. Use invented details only. Real sales and real child data remain disabled until the operator identity, jurisdiction-specific privacy notice, lawful authority process, processor agreements, retention schedule, and rights request channel are approved and published.</p>` : `${pageHeading("Package & delivery terms", "One family package, clearly explained.", "This page explains the current package flow. Public sales remain gated until the final seller and regional terms are published.")}<h2>What is included</h2><p>One digital family package covers 1–4 children. Each child receives a personalized 180–220 word letter PDF, a named certificate PDF, and a separate 45–90 second MP3 message. No physical mail, toys, or promised gifts are included.</p><h2>Payment, then personalization</h2><p>Purchase comes first. The purchaser or an invited grown-up then finishes the helper checklist. Production starts only after a valid completed checklist is submitted. An unfinished checklist is not automatically refunded simply because it has not been completed.</p><h2>Delivery guarantee</h2><p>The production window is ${e(duration(offer?.productionWindowMs ?? 0))} from accepted submission. The adult account shows the exact deadline. If the complete, accessible package is not ready in that window, the system verifies the order and creates a full refund obligation. Payment-provider confirmation is separate from the eligibility decision. Email delivery is not the source of truth for package readiness.</p><h2>Corrections and access</h2><p>${offer ? `${e(offer.maxCorrections)} included family correction is available within ${e(duration(offer.correctionWindowMs))} of first readiness. Package access lasts ${e(duration(offer.accessWindowMs))} from first readiness.` : "The offer and adult account show the correction and access windows."} Download the files before access expires. A correction does not restart the original access window.</p><h2>Help and statutory rights</h2><p>The verified purchaser can request a delivery check from the order page. Refunds return through the original payment provider; no new payment destination is collected. Mandatory consumer rights apply independently of this delivery promise. Final cancellation information and any required digital-performance consent must be in place before public sales.</p><h2>Synthetic preview</h2><p>No real payment moves in this preview. Use invented child details. Fixture audio is an intentionally synthetic tone for format testing.</p>`}<a class="button secondary" href="/">Back to the family package</a></article>`);
}

function failurePage(error: unknown): void {
  html(`<section class="narrow-page">${pageHeading("A small pause", "We couldn’t open that just yet.", errorMessage(error))}<div class="form-actions"><button class="button" id="retry-page">Try again</button><a class="button secondary" href="/account">Open my account</a></div></section>`);
  root.querySelector<HTMLButtonElement>("#retry-page")!.addEventListener("click", () => location.reload());
}

async function start(): Promise<void> {
  const [configResult, sessionResult] = await Promise.allSettled([client.get<Configuration>("/api/config"), client.get<Session>("/api/session")]);
  if (configResult.status === "fulfilled") configuration = configResult.value;
  if (sessionResult.status === "fulfilled") setSession(sessionResult.value);
  if (configuration?.mode === "synthetic" || configuration?.syntheticOnly) {
    const banner = document.querySelector<HTMLElement>("#preview-banner")!;
    banner.textContent = "Local preview · invented details only · no charge"; banner.hidden = false;
  }
  switch (location.pathname) {
    case "/": landing(); break;
    case "/account": await account(); break;
    case "/order": { const id = readOrderId(); if (id) await openOrder(id); else throw new ApiError(400, "purchase_missing", "Choose a package from your adult account."); break; }
    case "/helper": helper(); break;
    case "/checkout/fixture": fixtureCheckout(); break;
    case "/checkout/return": await checkoutReturn(); break;
    case "/privacy": policies("privacy"); break;
    case "/terms": policies("terms"); break;
    default: throw new ApiError(404, "page_missing", "This page was not found.");
  }
}

document.querySelector<HTMLButtonElement>("#sign-out")!.addEventListener("click", (event) => action(event.currentTarget as HTMLButtonElement, async () => {
  await client.mutate("/api/auth/logout", {}); setSession({ principal: null, csrfToken: null }); dirty = false; location.assign("/account");
}));
window.addEventListener("beforeunload", (event) => { if (dirty) { event.preventDefault(); event.returnValue = ""; } });
void start().catch(failurePage);
