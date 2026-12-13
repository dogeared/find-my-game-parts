import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
const sendOrderResponseEmail = vi.fn();
const updateMany = vi.fn();

vi.mock("./prisma", () => ({
  prisma: {
    partOrder: { findUnique: (...args: unknown[]) => findUnique(...args) },
    partRequest: { updateMany: (...args: unknown[]) => updateMany(...args) },
  },
}));

vi.mock("./email", () => ({
  sendOrderResponseEmail: (...args: unknown[]) => sendOrderResponseEmail(...args),
}));

import { notifyOrder } from "./notifications";

describe("notifyOrder", () => {
  beforeEach(() => {
    findUnique.mockReset();
    sendOrderResponseEmail.mockReset();
    updateMany.mockReset();
  });

  it("returns sent:false without emailing when the order doesn't exist", async () => {
    findUnique.mockResolvedValue(null);

    const result = await notifyOrder("missing-id");

    expect(result).toEqual({ sent: false });
    expect(sendOrderResponseEmail).not.toHaveBeenCalled();
  });

  it("fetches the order and sends a summary of its current item states", async () => {
    findUnique.mockResolvedValue({
      id: "order-1",
      game: { title: "Fate of the Fellowship" },
      requester: { email: "buyer@example.com" },
      items: [
        {
          id: "item-1",
          partDescription: "Rohan Stealth card",
          quantityRequested: 1,
          status: "AVAILABLE",
          quantityAvailable: 1,
          price: { toString: () => "5.00" },
          fulfilledAt: new Date(0),
        },
        {
          id: "item-2",
          partDescription: "Shadow Warrior meeple",
          quantityRequested: 10,
          status: "PENDING",
          quantityAvailable: null,
          price: null,
          fulfilledAt: null,
        },
      ],
    });
    sendOrderResponseEmail.mockResolvedValue({ sent: true });

    const result = await notifyOrder("order-1");

    expect(result).toEqual({ sent: true });
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: "order-1" },
      include: { game: true, requester: true, items: { orderBy: { createdAt: "asc" } } },
    });
    expect(sendOrderResponseEmail).toHaveBeenCalledWith({
      to: "buyer@example.com",
      gameTitle: "Fate of the Fellowship",
      items: [
        {
          partDescription: "Rohan Stealth card",
          quantityRequested: 1,
          status: "AVAILABLE",
          quantityAvailable: 1,
          price: "5.00",
          fulfilled: true,
        },
        {
          partDescription: "Shadow Warrior meeple",
          quantityRequested: 10,
          status: "PENDING",
          quantityAvailable: null,
          price: null,
          fulfilled: false,
        },
      ],
    });
  });

  it("propagates sent:false when the underlying email send fails", async () => {
    findUnique.mockResolvedValue({
      id: "order-1",
      game: { title: "Fate of the Fellowship" },
      requester: { email: "buyer@example.com" },
      items: [],
    });
    sendOrderResponseEmail.mockResolvedValue({ sent: false });

    const result = await notifyOrder("order-1");

    expect(result).toEqual({ sent: false });
  });

  it("stamps notifiedAt on only the decided items, at the status the email showed", async () => {
    findUnique.mockResolvedValue({
      id: "order-1",
      game: { title: "Wingspan" },
      requester: { email: "buyer@example.com" },
      items: [
        { id: "a", partDescription: "egg", quantityRequested: 1, status: "AVAILABLE", quantityAvailable: 1, price: null },
        { id: "b", partDescription: "card", quantityRequested: 1, status: "NOT_AVAILABLE", quantityAvailable: 0, price: null },
        { id: "c", partDescription: "die", quantityRequested: 1, status: "PENDING", quantityAvailable: null, price: null },
      ],
    });
    sendOrderResponseEmail.mockResolvedValue({ sent: true });

    await notifyOrder("order-1");

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { id: "a", status: "AVAILABLE" },
          { id: "b", status: "NOT_AVAILABLE" },
        ],
      },
      data: { notifiedAt: expect.any(Date) },
    });
  });

  it("leaves notifiedAt alone when the send fails", async () => {
    findUnique.mockResolvedValue({
      id: "order-1",
      game: { title: "Wingspan" },
      requester: { email: "buyer@example.com" },
      items: [
        { id: "a", partDescription: "egg", quantityRequested: 1, status: "AVAILABLE", quantityAvailable: 1, price: null },
      ],
    });
    sendOrderResponseEmail.mockResolvedValue({ sent: false });

    await notifyOrder("order-1");

    expect(updateMany).not.toHaveBeenCalled();
  });
});
