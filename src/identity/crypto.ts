const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  return [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]{64}$/i.test(value)) return null;
  return Uint8Array.from(value.match(/../g) ?? [], pair => Number.parseInt(pair, 16));
}

/** Domain-separated HMACs protect low-entropy OTPs against offline database guessing. */
export class IdentityCrypto {
  private readonly key: Promise<CryptoKey>;

  constructor(pepper: string) {
    const bytes = fromHex(pepper);
    if (!bytes) throw new Error("identity_secret_configuration_invalid");
    this.key = crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  }

  async hash(purpose: string, value: string): Promise<string> {
    const signature = await crypto.subtle.sign("HMAC", await this.key, encoder.encode(JSON.stringify([purpose, value])));
    return toHex(new Uint8Array(signature));
  }

  async verify(purpose: string, value: string, expectedHash: string): Promise<boolean> {
    const expected = fromHex(expectedHash);
    if (!expected) return false;
    return crypto.subtle.verify("HMAC", await this.key, expected, encoder.encode(JSON.stringify([purpose, value])));
  }

  token(): string {
    return toHex(crypto.getRandomValues(new Uint8Array(32)));
  }

  otp(): string {
    const range = 100_000_000;
    const ceiling = Math.floor(0x1_0000_0000 / range) * range;
    let value: number;
    do { value = crypto.getRandomValues(new Uint32Array(1))[0]!; } while (value >= ceiling);
    return (value % range).toString().padStart(8, "0");
  }
}

export function normalizeAdultEmail(value: string): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(normalized)) return null;
  const [local, domain] = normalized.split("@");
  if (!local || !domain || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..") || domain.includes("..")) return null;
  return normalized;
}

export function validOpaqueInput(value: string, maxLength = 256): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(value);
}
