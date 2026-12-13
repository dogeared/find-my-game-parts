// Value: protects=PATCH /api/admin/requests/[id] filing guards, unarchive claim restart, NOT_AVAILABLE cleanup and first-decision-only auto-notify; fails_when=a guard is dropped, unarchive stops restarting claimedAt, notifiedAt/price aren't cleared, or re-decisions start emailing buyers; why_new=no route handler tests existed, only lib helpers were covered; seam=none (module mocks only, same vi.mock style as notifications.test.ts); no_claim=does not cover the admin UI, real DB writes, or auth config
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
const findMany = vi.fn();
const update = vi.fn();
const notifyOrder = vi.fn();
let session: unknown = null;

vi.mock("next-auth", () => ({ getServerSession: async () => session }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    partRequest: {
      findUnique: (...a: unknown[]) => findUnique(...a),
      findMany: (...a: unknown[]) => findMany(...a),
      update: (...a: unknown[]) => update(...a),
    },
  },
}));
vi.mock("@/lib/notifications", () => ({ notifyOrder: (...a: unknown[]) => notifyOrder(...a) }));

import { PATCH } from "@/app/api/admin/requests/[id]/route";

function call(body: unknown) {
  return PATCH(new Request("http://x/api/admin/requests/r1", { method: "PATCH", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: "r1" }),
  });
}

function existing(overrides: Record<string, unknown> = {}) {
  return {
    id: "r1",
    orderId: "o1",
    status: "AVAILABLE",
    quantityRequested: 1,
    archivedAt: null,
    fulfilledAt: null,
    order: { gameId: "g1" },
    ...overrides,
  };
}

describe("PATCH /api/admin/requests/[id]", () => {
  beforeEach(() => {
    session = { user: { isAdmin: true } };
    findUnique.mockReset();
    findMany.mockReset().mockResolvedValue([]);
    update.mockReset().mockResolvedValue({ id: "r1" });
    notifyOrder.mockReset().mockResolvedValue({ sent: true });
  });

  it("rejects archiving or fulfilling a PENDING item, and fulfilling a NOT_AVAILABLE one", async () => {
    findUnique.mockResolvedValue(existing({ status: "PENDING" }));
    expect((await call({ archived: true })).status).toBe(400);
    expect((await call({ fulfilled: true })).status).toBe(400);

    findUnique.mockResolvedValue(existing({ status: "NOT_AVAILABLE" }));
    expect((await call({ fulfilled: true })).status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });

  it("unarchive clears both flags, restarts the claim window and clears notified for an AVAILABLE item", async () => {
    findUnique.mockResolvedValue(existing({ archivedAt: new Date(0), fulfilledAt: new Date(0) }));
    const res = await call({ archived: false });
    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: { archivedAt: null, fulfilledAt: null, claimedAt: expect.any(Date), notifiedAt: null },
    });

    update.mockClear();
    findUnique.mockResolvedValue(existing({ status: "NOT_AVAILABLE", archivedAt: new Date(0) }));
    await call({ archived: false });
    expect(update.mock.calls[0][0].data).toEqual({ archivedAt: null, fulfilledAt: null });
  });

  it("fulfilling keeps an existing archivedAt and does not notify", async () => {
    const archivedAt = new Date(0);
    findUnique.mockResolvedValue(existing({ archivedAt }));
    await call({ fulfilled: true });
    expect(update.mock.calls[0][0].data).toEqual({ fulfilledAt: expect.any(Date), archivedAt });
    expect(notifyOrder).not.toHaveBeenCalled();
  });

  it("NOT_AVAILABLE clears price, claimedAt and notifiedAt", async () => {
    findUnique.mockResolvedValue(existing({ status: "AVAILABLE" }));
    findMany.mockResolvedValue([{ status: "NOT_AVAILABLE" }]);
    await call({ status: "NOT_AVAILABLE" });
    expect(update.mock.calls[0][0].data).toMatchObject({
      status: "NOT_AVAILABLE",
      quantityAvailable: 0,
      price: null,
      claimedAt: null,
      notifiedAt: null,
    });
  });

  it("archiving sets only archivedAt and never emails", async () => {
    findUnique.mockResolvedValue(existing({ status: "NOT_AVAILABLE" }));
    await call({ archived: true });
    expect(update.mock.calls[0][0].data).toEqual({ archivedAt: expect.any(Date) });
    expect(notifyOrder).not.toHaveBeenCalled();
  });

  it("re-deciding NOT_AVAILABLE -> AVAILABLE clears notifiedAt and does not email", async () => {
    findUnique.mockResolvedValue(existing({ status: "NOT_AVAILABLE" }));
    findMany.mockResolvedValue([{ status: "AVAILABLE" }]);
    await call({ status: "AVAILABLE", price: "4.00" });
    expect(update.mock.calls[0][0].data).toMatchObject({ status: "AVAILABLE", price: "4.00", notifiedAt: null });
    expect(notifyOrder).not.toHaveBeenCalled();
  });

  it("rejects non-admins without touching the row", async () => {
    session = { user: { isAdmin: false } };
    expect((await call({ archived: true })).status).toBe(403);
    expect(findUnique).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("auto-notifies only on the first decision that completes the order", async () => {
    findMany.mockResolvedValue([{ status: "NOT_AVAILABLE" }]);

    findUnique.mockResolvedValue(existing({ status: "PENDING" }));
    const first = await (await call({ status: "NOT_AVAILABLE" })).json();
    expect(notifyOrder).toHaveBeenCalledTimes(1);
    expect(first.orderNotified).toBe(true);

    notifyOrder.mockClear();
    findUnique.mockResolvedValue(existing({ status: "AVAILABLE" }));
    const redecide = await (await call({ status: "NOT_AVAILABLE" })).json();
    expect(notifyOrder).not.toHaveBeenCalled();
    expect(redecide.orderNotified).toBe(false);

    findUnique.mockResolvedValue(existing({ status: "PENDING" }));
    findMany.mockResolvedValue([{ status: "NOT_AVAILABLE" }, { status: "PENDING" }]);
    await call({ status: "NOT_AVAILABLE" });
    expect(notifyOrder).not.toHaveBeenCalled();
  });
});
