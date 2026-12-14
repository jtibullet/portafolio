/** Email through Resend's HTTP API. The key and addresses come from environment variables, never from code. */
export interface EmailConfig {
  apiKey: string;
  to: string;
  from: string;
}

export function loadEmailConfig(env: NodeJS.ProcessEnv = process.env): EmailConfig | null {
  const apiKey = env.RESEND_API_KEY ?? "";
  const to = env.ALERT_EMAIL_TO ?? "";
  if (!apiKey || !to) return null;
  // Resend's shared test sender only delivers to the account owner's own address, which is enough for personal alerts
  return { apiKey, to, from: env.ALERT_EMAIL_FROM || "Quant Portfolio <onboarding@resend.dev>" };
}

export type SendResult = "sent" | "skipped" | "failed";

/** "skipped" means email is not configured; "failed" means Resend refused or was unreachable. */
export async function sendEmail(
  config: EmailConfig | null,
  message: { subject: string; text: string },
  fetchImpl: typeof fetch = fetch,
): Promise<SendResult> {
  if (!config) return "skipped";
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      // A hung request must not stall the alert rounds forever
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ from: config.from, to: [config.to], subject: message.subject, text: message.text }),
    });
    if (!res.ok) {
      console.error(`Resend rejected the email (HTTP ${res.status}): ${(await res.text()).slice(0, 200)}`);
      return "failed";
    }
    return "sent";
  } catch (err) {
    console.error("Could not reach Resend:", err);
    return "failed";
  }
}
