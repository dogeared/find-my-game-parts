// Which admin triage column a line item belongs in. Pure so it can be unit
// tested and shared by the admin UI. Categorized per item, not per order:
// one order can hold an available card and an unavailable meeple.

export type TriageCategory =
  | "new"
  | "available"
  | "available-archived"
  | "not-available"
  | "not-available-archived";

export type TriageItemFields = {
  status: "PENDING" | "AVAILABLE" | "NOT_AVAILABLE";
  archivedAt: string | Date | null;
  fulfilledAt: string | Date | null;
};

export function triageCategory(item: TriageItemFields): TriageCategory {
  if (item.status === "PENDING") return "new";
  const archived = item.archivedAt != null || item.fulfilledAt != null;
  if (item.status === "AVAILABLE") return archived ? "available-archived" : "available";
  return archived ? "not-available-archived" : "not-available";
}
