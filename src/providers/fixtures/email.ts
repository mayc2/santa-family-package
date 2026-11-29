import type { EmailProvider, NotificationCommand, ProviderOutcome } from "../contracts";
import { failed, validActionKey } from "../shared";
import { FixtureEngine } from "./engine";
import type { FixtureFault } from "./engine";

export class FixtureEmailProvider implements EmailProvider {
  readonly engine: FixtureEngine<{ state: "accepted" }>;
  readonly deliveries: { recipientId: string; purpose: NotificationCommand["purpose"] }[] = [];

  constructor(private readonly recipients: Readonly<Record<string, string>>, faults: readonly FixtureFault[] = []) {
    this.engine = new FixtureEngine("fixture_email", faults);
  }

  async send(command: NotificationCommand): Promise<ProviderOutcome<{ state: "accepted" }>> {
    const address = this.recipients[command.recipientId];
    if (!validActionKey(command.recipientId) || !address || !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(address)
      || !["access", "ready", "refund", "reminder", "retention_notice", "access_expiry", "otp"].includes(command.purpose)
      || (command.purpose === "otp" ? !/^\d{6}$/.test(command.otpCode ?? "") : command.otpCode !== undefined)) return failed("invalid_request");
    return this.engine.execute(command.idempotencyKey, command, () => {
      this.deliveries.push({ recipientId: command.recipientId, purpose: command.purpose });
      return { state: "accepted" };
    }, { units: 1, unit: "request", costUsdMicros: 100, certainty: "known" });
  }
}
