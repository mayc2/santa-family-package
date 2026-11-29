import { ApiClient, ApiError, errorMessage, safeLocalAsset, takeFragment } from "../shared/client";
import { escapeHtml as e } from "../shared/display";

interface Presentation { title: string; expiresAt: number; children: { slot: number; displayName: string; letterUrl: string; certificateUrl: string; audioUrl: string }[]; }

// Remove the bearer from the address bar before any request or explicit redemption.
let token = takeFragment(window.location, window.history);
const client = new ApiClient();
const area = document.querySelector<HTMLElement>("#viewer-content")!;

function waiting(message = "Ask your grown-up for your special link, then open it together."): void {
  area.innerHTML = `<div class="closed-envelope" aria-hidden="true"><span>✦</span></div><p class="gentle-message">${e(message)}</p>`;
}

function presentation(value: Presentation): void {
  if (!Array.isArray(value.children) || value.children.length < 1 || value.children.length > 4 || value.expiresAt <= Date.now()) {
    waiting("This post is resting for now. Ask your grown-up for help."); return;
  }
  const main = document.querySelector<HTMLElement>("#main")!;
  main.innerHTML = `<section class="delivery-heading"><p class="eyebrow">Special delivery from the North Pole</p><h1>A little Christmas<br><em>magic, for you.</em></h1><p>A letter to read. A message to hear. A moment to keep.</p></section><div class="deliveries">${value.children.map((child) => {
    const letter = safeLocalAsset(child.letterUrl);
    const certificate = safeLocalAsset(child.certificateUrl);
    const audio = safeLocalAsset(child.audioUrl);
    if (!letter || !certificate || !audio) throw new ApiError(0, "post_unavailable", "This post is resting for now.");
    return `<article class="delivery"><div class="delivery-seal" aria-hidden="true">✦</div><p class="eyebrow">A special delivery for</p><h2>${e(child.displayName)}</h2><p class="delivery-note">Find a cozy spot. This one has your name on it.</p><a class="letter-link" href="${e(letter)}" target="_blank" rel="noopener noreferrer"><span class="paper-icon" aria-hidden="true">✉</span><span><strong>Open your letter</strong><small>A little note from Santa</small></span><span aria-hidden="true">↗</span></a><div class="audio-card"><label for="audio-${child.slot}">A message from Santa</label><p>Press play when you’re ready.</p><audio id="audio-${child.slot}" controls preload="none" src="${e(audio)}">Your browser does not support audio. <a href="${e(audio)}">Open the audio file.</a></audio><a class="download" href="${e(audio)}" download>Save the audio message ↓</a></div><a class="certificate-link" href="${e(certificate)}" target="_blank" rel="noopener noreferrer">Your North Pole keepsake <span aria-hidden="true">↗</span></a><p class="reading-note">Prefer a quiet moment? Your letter is ready to read.</p></article>`;
  }).join("")}</div>`;
}

async function openCurrent(): Promise<void> {
  try { presentation(await client.get<Presentation>("/api/presentation")); }
  catch { waiting("This post is resting for now. Ask your grown-up for your special link."); }
}

if (token) {
  area.innerHTML = '<div class="closed-envelope" aria-hidden="true"><span>✦</span></div><button class="open-post" id="open-post">Open our special delivery <span aria-hidden="true">↗</span></button><p class="gentle-message">Find your grown-up, then open it together.</p><p id="viewer-feedback" role="status"></p>';
  const button = document.querySelector<HTMLButtonElement>("#open-post")!;
  button.addEventListener("click", () => {
    button.disabled = true;
    button.textContent = "Opening your post…";
    void client.mutate("/api/presentation/redeem", { token }).then(async () => { token = null; await openCurrent(); }).catch((error: unknown) => {
      const feedback = document.querySelector<HTMLElement>("#viewer-feedback");
      if (feedback) feedback.textContent = error instanceof ApiError && error.status === 0 ? errorMessage(error) : "This post couldn’t be opened. Ask your grown-up for a fresh link.";
      button.disabled = false;
      button.textContent = "Open our special delivery ↗";
    });
  });
} else {
  // Reading an existing HttpOnly viewer session never consumes a link capability.
  void openCurrent();
}
