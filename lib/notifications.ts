import { prisma } from "@/lib/prisma";
import { sendOrderResponseEmail } from "@/lib/email";

// Shared by both the manual "Send notification" action and the automatic
// send that fires once every line item in an order has been triaged
// (see app/api/admin/requests/[id]/route.ts) — both need the exact same
// "fetch the order's current state, summarize it, email the buyer"
// behavior, just triggered differently. A successful send stamps
// notifiedAt on the decided items it covered.
export async function notifyOrder(orderId: string): Promise<{ sent: boolean }> {
  const order = await prisma.partOrder.findUnique({
    where: { id: orderId },
    include: { game: true, requester: true, items: { orderBy: { createdAt: "asc" } } },
  });
  if (!order) {
    return { sent: false };
  }

  const result = await sendOrderResponseEmail({
    to: order.requester.email,
    gameTitle: order.game.title,
    items: order.items.map((item) => ({
      partDescription: item.partDescription,
      quantityRequested: item.quantityRequested,
      status: item.status,
      quantityAvailable: item.quantityAvailable,
      price: item.price?.toString() ?? null,
      fulfilled: item.fulfilledAt != null,
    })),
  });

  // Mark exactly the decided items this email described as notified, so
  // the admin triage view can show which statuses the buyer has seen. Each
  // match includes the status the email showed, so an item re-decided
  // while the send was in flight stays "not notified".
  if (result.sent) {
    const described = order.items
      .filter((item) => item.status !== "PENDING")
      .map((item) => ({ id: item.id, status: item.status }));
    if (described.length > 0) {
      await prisma.partRequest.updateMany({
        where: { OR: described },
        data: { notifiedAt: new Date() },
      });
    }
  }

  return result;
}
