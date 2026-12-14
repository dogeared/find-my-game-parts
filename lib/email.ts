// Transactional email helper (Recommended Approach, plan-eng-review R3-2 /
// TODOS.md): notifies a buyer when the admin responds to their request.
// Failure here is a known accepted gap for the MVP (no in-app status page,
// no retry) — logged so it's at least visible, not silent.
//
// Bundled part requests: one order can have several line items, each
// triaged independently, so this sends one email per order summarizing
// every item's current state rather than one email per item. It's called
// again after each per-item triage action, so the buyer always sees the
// order's full current picture (not just what just changed).

import { prisma } from "@/lib/prisma";
import { formatExtendedPrice } from "@/lib/pricing";

const EMAIL_FOOTER_ID = "footer";

// Lives here (not in the caller) so every email this function ever sends
// gets the footer automatically — a future email type added elsewhere
// can't forget to append it.
async function getFooterText(): Promise<string> {
  const footer = await prisma.emailFooter.findUnique({ where: { id: EMAIL_FOOTER_ID } });
  return footer?.text.trim() ?? "";
}

// Same provider Keycloak already sends through for this domain (SMTP,
// keycloak/setup-realm.sh) — consolidating here avoids a second
// domain-verification/deliverability setup for one extra service.
//
// Called with fetch rather than the node-mailjet SDK: the SDK ships its
// own bundled copy of an old axios that dependency scanners can't see or
// patch, and this app only ever needs this one endpoint.
const MAILJET_SEND_URL = "https://api.mailjet.com/v3.1/send";
const MAILJET_TIMEOUT_MS = 15_000;
const mailjetAuth =
  process.env.MJ_APIKEY_PUBLIC && process.env.MJ_APIKEY_PRIVATE
    ? `Basic ${Buffer.from(`${process.env.MJ_APIKEY_PUBLIC}:${process.env.MJ_APIKEY_PRIVATE}`).toString("base64")}`
    : null;
// claim@ (not noreply@) — buyers can reply to arrange payment/shipping;
// the reply lands in a real inbox via Cloudflare Email Routing, and the
// admin's reply back goes out under this same address via the email
// provider's "send as" alias feature (see README's "Two-way claim email").
const FROM_ADDRESS = process.env.EMAIL_FROM ?? "claim@findmygame.parts";

export type OrderEmailItem = {
  partDescription: string;
  quantityRequested: number;
  status: "PENDING" | "AVAILABLE" | "NOT_AVAILABLE";
  quantityAvailable?: number | null;
  price?: string | null;
  // Paid for and delivered: never "available" again in a buyer email.
  fulfilled?: boolean;
};

export async function sendOrderResponseEmail(params: {
  to: string;
  gameTitle: string;
  items: OrderEmailItem[];
}): Promise<{ sent: boolean }> {
  if (!mailjetAuth) {
    console.error("MJ_APIKEY_PUBLIC/MJ_APIKEY_PRIVATE not configured — email not sent");
    return { sent: false };
  }

  // Fulfilled items are done: listed, but never counted as claimable.
  const decided = params.items.filter((item) => item.status !== "PENDING" && !item.fulfilled);
  const allAvailable = decided.length > 0 && decided.every((item) => item.status === "AVAILABLE");
  const anyAvailable = decided.some((item) => item.status === "AVAILABLE");

  const subject = allAvailable
    ? `Good news — everything you asked about for ${params.gameTitle} is available`
    : anyAvailable
      ? `Update on your request for ${params.gameTitle} — some parts available`
      : `Update on your request for ${params.gameTitle}`;

  const lines = params.items.map((item) => {
    if (item.fulfilled) {
      return `- ${item.partDescription} (qty ${item.quantityRequested}): fulfilled — thanks!`;
    }
    if (item.status === "PENDING") {
      return `- ${item.partDescription} (qty ${item.quantityRequested}): still checking`;
    }
    if (item.status === "NOT_AVAILABLE") {
      return `- ${item.partDescription} (qty ${item.quantityRequested}): not available`;
    }
    const qtyNote =
      item.quantityAvailable != null && item.quantityAvailable < item.quantityRequested
        ? ` (only ${item.quantityAvailable} of ${item.quantityRequested} available)`
        : "";
    const price =
      formatExtendedPrice(item.price, item.quantityAvailable ?? item.quantityRequested) ?? "TBD";
    return `- ${item.partDescription} (qty ${item.quantityRequested}): available${qtyNote} — ${price}`;
  });

  const footerText = await getFooterText();

  const body = [
    `Here's where things stand on your request for ${params.gameTitle}:`,
    "",
    ...lines,
    "",
    anyAvailable
      ? "Reply to this email to arrange payment and shipping for the available part(s). Each claim holds for 5 days from now."
      : "I'll keep the rest of your request on file in case that changes.",
    ...(footerText ? ["", footerText] : []),
  ].join("\n");

  try {
    const res = await fetch(MAILJET_SEND_URL, {
      method: "POST",
      headers: { Authorization: mailjetAuth, "Content-Type": "application/json" },
      body: JSON.stringify({
        Messages: [
          {
            From: { Email: FROM_ADDRESS },
            To: [{ Email: params.to }],
            Subject: subject,
            TextPart: body,
          },
        ],
      }),
      signal: AbortSignal.timeout(MAILJET_TIMEOUT_MS),
    });
    // Mailjet answers 200 with a per-message Status; anything else
    // (bad keys, rejected sender, malformed body) is a failed send.
    const result = (await res.json().catch(() => null)) as {
      Messages?: Array<{ Status?: string; Errors?: Array<{ ErrorCode?: string; ErrorIdentifier?: string }> }>;
      ErrorIdentifier?: string;
    } | null;
    if (!res.ok || result?.Messages?.[0]?.Status !== "success") {
      // Codes only: Mailjet's error messages can echo the buyer's address.
      const codes = [
        result?.ErrorIdentifier,
        ...(result?.Messages ?? []).flatMap((m) => (m.Errors ?? []).map((e) => `${e.ErrorCode}/${e.ErrorIdentifier}`)),
      ].filter(Boolean);
      console.error("Mailjet rejected order-response email", res.status, codes.join(", "));
      return { sent: false };
    }
    return { sent: true };
  } catch (error) {
    console.error("Failed to send order-response email", error);
    return { sent: false };
  }
}
