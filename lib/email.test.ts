import { beforeEach, describe, expect, it, vi } from "vitest";

// `request` stands in for global fetch: the module POSTs straight to
// Mailjet's v3.1 send endpoint.
const request = vi.fn();
const findUniqueFooter = vi.fn();
vi.stubGlobal("fetch", request);

function mailjetReply(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

vi.mock("./prisma", () => ({
  prisma: { emailFooter: { findUnique: (...args: unknown[]) => findUniqueFooter(...args) } },
}));

process.env.MJ_APIKEY_PUBLIC = "test-public-key";
process.env.MJ_APIKEY_PRIVATE = "test-private-key";
const { sendOrderResponseEmail } = await import("./email");

function messageFrom(call: number) {
  return JSON.parse(request.mock.calls[call][1].body).Messages[0];
}

describe("sendOrderResponseEmail", () => {
  beforeEach(() => {
    request.mockReset();
    request.mockResolvedValue(mailjetReply(200, { Messages: [{ Status: "success" }] }));
    findUniqueFooter.mockReset();
    findUniqueFooter.mockResolvedValue(null);
  });

  it("sends a single-line summary when every item is available", async () => {
    const { sent } = await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        {
          partDescription: "Rohan Stealth card",
          quantityRequested: 1,
          status: "AVAILABLE",
          quantityAvailable: 1,
          price: "5.00",
        },
      ],
    });

    expect(sent).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    const message = messageFrom(0);
    expect(message.To).toEqual([{ Email: "buyer@example.com" }]);
    expect(message.Subject).toContain("everything you asked about");
    expect(message.TextPart).toContain("Rohan Stealth card (qty 1): available — $5.00");
    expect(message.TextPart).toContain("Each claim holds for 5 days");
  });

  it("flags a partial quantity and mixed subject when some items are available and some are not", async () => {
    const { sent } = await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        {
          partDescription: "Rohan Stealth card",
          quantityRequested: 1,
          status: "NOT_AVAILABLE",
        },
        {
          partDescription: "Shadow Warrior meeple",
          quantityRequested: 10,
          status: "AVAILABLE",
          quantityAvailable: 5,
          price: "20.00",
        },
      ],
    });

    expect(sent).toBe(true);
    const message = messageFrom(0);
    expect(message.Subject).toContain("some parts available");
    expect(message.TextPart).toContain("Rohan Stealth card (qty 1): not available");
    expect(message.TextPart).toContain(
      "Shadow Warrior meeple (qty 10): available (only 5 of 10 available) — $20.00 each — $100.00 total"
    );
  });

  it("uses the not-available subject and closing line when nothing is available", async () => {
    const { sent } = await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        { partDescription: "Rohan Stealth card", quantityRequested: 1, status: "NOT_AVAILABLE" },
      ],
    });

    expect(sent).toBe(true);
    const message = messageFrom(0);
    expect(message.Subject).not.toContain("everything");
    expect(message.Subject).not.toContain("some parts available");
    expect(message.TextPart).toContain("I'll keep the rest of your request on file");
  });

  // Regression: fulfilled items were emailed as "available — $X" with a payment prompt
  // Found by /ship on 2026-12-13 (red-team review)
  // Value: protects=a delivered item is never offered for payment again in the order email; fails_when=fulfilled items count as available or keep their price line; why_new=no case had a fulfilled item; seam=none; no_claim=Mailjet delivery (mocked client; unit only)
  it("lists fulfilled items as done, without a price or payment prompt", async () => {
    await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Wingspan",
      items: [
        { partDescription: "Egg tokens", quantityRequested: 2, status: "AVAILABLE", quantityAvailable: 2, price: "1.00", fulfilled: true },
        { partDescription: "Dice tower", quantityRequested: 1, status: "NOT_AVAILABLE" },
      ],
    });

    const message = messageFrom(0);
    expect(message.TextPart).toContain("Egg tokens (qty 2): fulfilled — thanks!");
    expect(message.TextPart).not.toContain("$2.00");
    expect(message.TextPart).not.toContain("arrange payment");
    expect(message.Subject).not.toContain("available");
  });

  it("shows still-pending items alongside decided ones", async () => {
    await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        { partDescription: "Rohan Stealth card", quantityRequested: 1, status: "AVAILABLE", price: "5.00" },
        { partDescription: "Shadow Warrior meeple", quantityRequested: 10, status: "PENDING" },
      ],
    });

    const message = messageFrom(0);
    expect(message.TextPart).toContain("Shadow Warrior meeple (qty 10): still checking");
  });

  it("appends the configured footer to every email", async () => {
    findUniqueFooter.mockResolvedValue({ text: "Find My Game Parts — findmygame.parts" });

    await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        { partDescription: "Rohan Stealth card", quantityRequested: 1, status: "AVAILABLE", price: "5.00" },
      ],
    });

    const message = messageFrom(0);
    expect(message.TextPart).toContain("Find My Game Parts — findmygame.parts");
    expect(message.TextPart.endsWith("Find My Game Parts — findmygame.parts")).toBe(true);
  });

  it("adds no extra blank lines when the footer is unset", async () => {
    await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        { partDescription: "Rohan Stealth card", quantityRequested: 1, status: "AVAILABLE", price: "5.00" },
      ],
    });

    const message = messageFrom(0);
    expect(message.TextPart.endsWith("Each claim holds for 5 days from now.")).toBe(true);
  });

  it("POSTs to Mailjet's v3.1 send endpoint with Basic auth from the API keys", async () => {
    await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        { partDescription: "Rohan Stealth card", quantityRequested: 1, status: "AVAILABLE", price: "5.00" },
      ],
    });

    const [url, init] = request.mock.calls[0];
    expect(url).toBe("https://api.mailjet.com/v3.1/send");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(
      `Basic ${Buffer.from("test-public-key:test-private-key").toString("base64")}`,
    );
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(messageFrom(0).To).toEqual([{ Email: "buyer@example.com" }]);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("logs Mailjet error codes but never the buyer's address", async () => {
    request.mockResolvedValue(
      mailjetReply(400, {
        Messages: [
          {
            Status: "error",
            Errors: [{ ErrorCode: "mj-0013", ErrorIdentifier: "id-1", ErrorMessage: '"buyer@example.com" is an invalid email address.' }],
          },
        ],
      }),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        { partDescription: "Rohan Stealth card", quantityRequested: 1, status: "AVAILABLE", price: "5.00" },
      ],
    });

    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain("mj-0013/id-1");
    expect(logged).not.toContain("buyer@example.com");
    errorSpy.mockRestore();
  });

  it.each([
    ["an HTTP error (bad keys)", mailjetReply(401, { ErrorMessage: "API key authentication/authorization failure" })],
    ["a per-message error status", mailjetReply(200, { Messages: [{ Status: "error" }] })],
    ["a non-JSON body", { ok: false, status: 502, json: async () => { throw new SyntaxError("bad json"); } }],
  ])("returns sent:false and logs when Mailjet answers with %s", async (_label, reply) => {
    request.mockResolvedValue(reply);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { sent } = await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        { partDescription: "Rohan Stealth card", quantityRequested: 1, status: "AVAILABLE", price: "5.00" },
      ],
    });

    expect(sent).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it.each([
    ["a network error", new Error("network error")],
    ["the 15s timeout", new DOMException("The operation was aborted due to timeout", "TimeoutError")],
  ])("returns sent:false and logs when the send request rejects with %s", async (_label, err) => {
    request.mockRejectedValue(err);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { sent } = await sendOrderResponseEmail({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        { partDescription: "Rohan Stealth card", quantityRequested: 1, status: "AVAILABLE", price: "5.00" },
      ],
    });

    expect(sent).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("returns sent:false without calling Mailjet when the API keys are unset", async () => {
    vi.resetModules();
    delete process.env.MJ_APIKEY_PUBLIC;
    delete process.env.MJ_APIKEY_PRIVATE;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { sendOrderResponseEmail: sendWithoutKeys } = await import("./email");
    const { sent } = await sendWithoutKeys({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        { partDescription: "Rohan Stealth card", quantityRequested: 1, status: "AVAILABLE", price: "5.00" },
      ],
    });

    expect(sent).toBe(false);
    expect(request).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    process.env.MJ_APIKEY_PUBLIC = "test-public-key";
    process.env.MJ_APIKEY_PRIVATE = "test-private-key";
  });
});
