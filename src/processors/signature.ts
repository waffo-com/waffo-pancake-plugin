import { verifyWebhook } from "@waffo/pancake-ts";
import { logger } from "../utils/logger";

/** Whether the request was signed by Pancake for this mode. Anything that cannot be verified is rejected. */
export function verifyWebhookSignature(
  body: string,
  signatureHeader: string | undefined,
  mode: "test" | "prod" | undefined,
): boolean {
  try {
    verifyWebhook(body, signatureHeader, { environment: mode });
    return true;
  } catch (err) {
    logger.warn(`Webhook rejected: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
