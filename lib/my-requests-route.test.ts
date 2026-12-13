// Value: protects=GET /api/my-requests is scoped to the signed-in buyer and never sends admin-only archivedAt; fails_when=the requesterId filter or the archivedAt omit is dropped, or anonymous callers get data; why_new=no route test covered the buyer API; seam=none (module mocks only, same vi.mock style as notifications.test.ts); no_claim=Prisma's own omit semantics and real DB rows (mocked prisma; unit only)
import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
let session: unknown = null;

vi.mock("next-auth", () => ({ getServerSession: async () => session }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/claims", () => ({ expireStaleClaims: async () => 0 }));
vi.mock("@/lib/prisma", () => ({
  prisma: { partOrder: { findMany: (...a: unknown[]) => findMany(...a) } },
}));

import { GET } from "@/app/api/my-requests/route";

describe("GET /api/my-requests", () => {
  beforeEach(() => {
    findMany.mockReset().mockResolvedValue([]);
    session = null;
  });

  it("rejects anonymous callers without querying", async () => {
    expect((await GET()).status).toBe(401);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("only reads the caller's own orders and omits archivedAt from items", async () => {
    session = { user: { id: "u1" } };
    expect((await GET()).status).toBe(200);
    const args = findMany.mock.calls[0][0];
    expect(args.where).toEqual({ requesterId: "u1" });
    expect(args.include.items.omit).toEqual({ archivedAt: true });
  });
});
