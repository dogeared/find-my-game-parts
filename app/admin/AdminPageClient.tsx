"use client";

import { useSession } from "next-auth/react";
import { useEffect, useState } from "react";
import { GameSearchField } from "@/components/GameSearchField";
import { MarkdownContent } from "@/components/MarkdownContent";
import { bggGameUrl, isValidBggId } from "@/lib/bgg";
import { formatExtendedPrice } from "@/lib/pricing";
import { triageCategory, type TriageCategory } from "@/lib/triage";

type Game = { id: string; title: string; bggId: string | null; inStock: boolean };
type Tab = "inventory" | "requests" | "about" | "email-footer";

export function AdminPageClient() {
  const { data: session, status } = useSession();
  const [tab, setTab] = useState<Tab>("inventory");

  if (status === "loading") return <main className="panel">Loading…</main>;
  if (!session?.user?.isAdmin) return <main className="panel">Admin access required.</main>;

  return (
    // Triage is two columns on desktop, so that tab gets a wider panel.
    <main className={`panel ${tab === "requests" ? "panel-wide" : ""}`}>
      <div className="tabs">
        <button
          className={`tab ${tab === "inventory" ? "tab-active" : ""}`}
          onClick={() => setTab("inventory")}
        >
          Inventory
        </button>
        <button
          className={`tab ${tab === "requests" ? "tab-active" : ""}`}
          onClick={() => setTab("requests")}
        >
          Requests
        </button>
        <button className={`tab ${tab === "about" ? "tab-active" : ""}`} onClick={() => setTab("about")}>
          About
        </button>
        <button
          className={`tab ${tab === "email-footer" ? "tab-active" : ""}`}
          onClick={() => setTab("email-footer")}
        >
          Email Footer
        </button>
      </div>

      {tab === "inventory" ? (
        <InventoryTab />
      ) : tab === "requests" ? (
        <RequestsTab />
      ) : tab === "about" ? (
        <AboutTab />
      ) : (
        <EmailFooterTab />
      )}
    </main>
  );
}

function InventoryTab() {
  const [games, setGames] = useState<Game[]>([]);
  // Set only via GameSearchField's onChoose — a deliberate pick or an
  // explicit "use this title anyway", never a silent server-side guess.
  // The bug this replaced: the old add-game route took whatever title the
  // admin typed and searched BGG for it server-side, taking the first
  // result as a match with no confirmation — e.g. typing "this is a test"
  // silently linked the game to an unrelated BGG entry.
  const [choice, setChoice] = useState<{ bggId: string | null; title: string } | null>(null);
  // Remounts GameSearchField after a successful add so its internal
  // query/results state resets — it has no external reset prop.
  const [searchKey, setSearchKey] = useState(0);

  async function loadGames() {
    const res = await fetch("/api/games");
    if (res.ok) {
      const data = await res.json();
      setGames(data.games ?? []);
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional fetch-on-mount for a single-admin panel; not worth a data-fetching library for this MVP.
    loadGames();
  }, []);

  async function addGame() {
    if (!choice?.title.trim()) return;
    const res = await fetch("/api/games", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: choice.title, bggId: choice.bggId }),
    });
    if (res.ok) {
      setChoice(null);
      setSearchKey((k) => k + 1);
      loadGames();
    }
  }

  async function toggleGame(id: string, inStock: boolean) {
    await fetch(`/api/games/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inStock: !inStock }),
    });
    loadGames();
  }

  return (
    <>
      <h2>Manage inventory</h2>

      <div className="field">
        <label>Add a game (search BGG, or use your typed title if there&apos;s no match)</label>
        <GameSearchField key={searchKey} placeholder="Game title" onChoose={setChoice} />
      </div>
      <button className="btn" onClick={addGame} disabled={!choice?.title.trim()}>
        Add game →
      </button>

      <h3>Games</h3>
      {games.map((game) => (
        <div className="game-row" key={game.id}>
          <span>
            {game.title} {game.bggId ? `(BGG #${game.bggId})` : "(manual entry — no BGG match)"}
          </span>
          <button className="btn btn-ghost" onClick={() => toggleGame(game.id, game.inStock)}>
            {game.inStock ? "Mark unavailable" : "Mark available"}
          </button>
        </div>
      ))}
    </>
  );
}

type AdminItem = {
  id: string;
  partDescription: string;
  quantityRequested: number;
  quantityAvailable: number | null;
  editionNote: string | null;
  maxPrice: string | null;
  criticalityTag: "UNSET" | "UNIQUE" | "FUNGIBLE";
  status: "PENDING" | "AVAILABLE" | "NOT_AVAILABLE";
  price: string | null;
  archivedAt: string | null;
  fulfilledAt: string | null;
  notifiedAt: string | null;
  createdAt: string;
};

type AdminOrder = {
  id: string;
  gameId: string;
  game: { id: string; title: string; bggId: string | null };
  requester: { email: string };
  createdAt: string;
  items: AdminItem[];
};

type AvailabilityDraft = { price: string; quantityAvailable: number };

// The four colors: both archived sections share one, since "archived" is
// the thing to notice about them, not the original answer.
type TriageColor = "new" | "available" | "not-available" | "archived";

const SECTIONS: Record<TriageCategory, { title: string; color: TriageColor; empty: string }> = {
  new: { title: "New — needs a response", color: "new", empty: "Nothing waiting. Nice." },
  available: { title: "Responded — available", color: "available", empty: "No open available items." },
  "available-archived": {
    title: "Archived — available & fulfilled",
    color: "archived",
    empty: "Nothing archived yet.",
  },
  "not-available": {
    title: "Responded — not available",
    color: "not-available",
    empty: "No open not-available items.",
  },
  "not-available-archived": {
    title: "Archived — not available",
    color: "archived",
    empty: "Nothing archived yet.",
  },
};

type GameGroup = {
  gameId: string;
  title: string;
  bggId: string | null;
  orders: Array<{ order: AdminOrder; items: AdminItem[] }>;
};

function RequestsTab() {
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  // Double-approve nudge (Architecture Review AR-1 / D2): other still-pending
  // items for the same game as whatever was just marked available.
  const [nudge, setNudge] = useState<{
    approvedId: string;
    others: Array<{ id: string; partDescription: string; createdAt: string }>;
  } | null>(null);
  // Draft price/quantity per pending item, keyed by item id — lets the admin
  // adjust both before submitting a single "mark available" action instead
  // of two sequential window.prompt() calls.
  const [drafts, setDrafts] = useState<Record<string, AvailabilityDraft>>({});
  // Per-order feedback for both the manual "Send notification" button and
  // the automatic send that fires once an order's last item is decided —
  // persists until overwritten by the next notify action on that order.
  const [notifyFeedback, setNotifyFeedback] = useState<Record<string, string>>({});
  const [filingError, setFilingError] = useState<string | null>(null);

  function draftFor(item: AdminItem): AvailabilityDraft {
    return drafts[item.id] ?? { price: "", quantityAvailable: item.quantityRequested };
  }

  function updateDraft(item: AdminItem, patch: Partial<AvailabilityDraft>) {
    setDrafts((prev) => ({ ...prev, [item.id]: { ...draftFor(item), ...patch } }));
  }

  async function loadOrders() {
    const res = await fetch("/api/admin/requests");
    if (res.ok) {
      const data = await res.json();
      setOrders(data.orders ?? []);
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional fetch-on-mount for a single-admin panel; not worth a data-fetching library for this MVP.
    loadOrders();
  }, []);

  async function patchItem(id: string, body: Record<string, unknown>, orderId?: string) {
    const res = await fetch(`/api/admin/requests/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.otherPendingForGame?.length > 0) {
        setNudge({ approvedId: id, others: data.otherPendingForGame });
      }
      if (orderId && data.orderNotified) {
        setNotifyFeedback((prev) => ({ ...prev, [orderId]: "Buyer notified — every item is decided." }));
      }
      loadOrders();
    }
  }

  async function markNotAvailable(id: string, orderId?: string) {
    await patchItem(id, { status: "NOT_AVAILABLE" }, orderId);
    setNudge((prev) =>
      prev ? { ...prev, others: prev.others.filter((o) => o.id !== id) } : prev
    );
  }

  function markAvailable(item: AdminItem, orderId: string) {
    const draft = draftFor(item);
    patchItem(
      item.id,
      { status: "AVAILABLE", price: draft.price, quantityAvailable: draft.quantityAvailable },
      orderId
    );
    setDrafts((prev) => {
      const { [item.id]: _removed, ...rest } = prev;
      return rest;
    });
  }

  // Archive / unarchive / fulfil one or more items. Filing never changes
  // status or emails the buyer.
  async function file(ids: string[], body: { archived?: boolean; fulfilled?: boolean }) {
    setFilingError(null);
    const results = await Promise.all(
      ids.map((id) =>
        fetch(`/api/admin/requests/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      )
    );
    if (results.some((r) => !r.ok)) setFilingError("Some items couldn't be updated — try again.");
    loadOrders();
  }

  async function sendNotification(orderId: string) {
    const res = await fetch(`/api/admin/orders/${orderId}/notify`, { method: "POST" });
    const data = res.ok ? await res.json() : { sent: false };
    setNotifyFeedback((prev) => ({
      ...prev,
      [orderId]: data.sent ? "Notification sent." : "Notification failed to send.",
    }));
    // Refresh so each item's notified badge reflects the send.
    if (data.sent) loadOrders();
  }

  // Grouped by game, in the order the API already returns (gameId asc, then
  // createdAt asc) — no automatic part-bucket grouping (office-hours R3-1);
  // the admin reads this chronologically and uses judgment. Each section
  // shows only that section's items, so a mixed order can appear in more
  // than one column.
  function groupsFor(category: TriageCategory): GameGroup[] {
    const groups: GameGroup[] = [];
    for (const order of orders) {
      const items = order.items.filter((item) => triageCategory(item) === category);
      if (items.length === 0) continue;
      let group = groups.find((g) => g.gameId === order.gameId);
      if (!group) {
        group = { gameId: order.gameId, title: order.game.title, bggId: order.game.bggId, orders: [] };
        groups.push(group);
      }
      group.orders.push({ order, items });
    }
    return groups;
  }

  function countFor(category: TriageCategory): number {
    return orders.reduce(
      (n, order) => n + order.items.filter((item) => triageCategory(item) === category).length,
      0
    );
  }

  function renderItem(item: AdminItem, orderId: string, category: TriageCategory) {
    const color = SECTIONS[category].color;
    const chip =
      category === "new"
        ? "New"
        : item.fulfilledAt
          ? "Fulfilled"
          : item.archivedAt
            ? "Archived"
            : item.status === "AVAILABLE"
              ? "Available"
              : "Not available";
    const filedOn = item.fulfilledAt ?? item.archivedAt;

    return (
      <div key={item.id} className={`triage-item triage--${color}`}>
        <div>
          <span className="triage-chip">{chip}</span> <b>{item.partDescription}</b> (qty{" "}
          {item.quantityRequested})
          {item.editionNote && <span> — {item.editionNote}</span>}
          {item.maxPrice && <span> — up to ${item.maxPrice}</span>}
        </div>
        {item.status !== "PENDING" && (
          <div>
            {item.notifiedAt ? (
              <span className="notify-badge notify-badge--sent">
                ✓ Buyer notified {new Date(item.notifiedAt).toLocaleDateString()}
              </span>
            ) : (
              <span className="notify-badge notify-badge--unsent">✗ Buyer not notified of this status</span>
            )}
          </div>
        )}
        {item.status === "AVAILABLE" && item.quantityAvailable != null && (
          <div>
            {item.quantityAvailable} of {item.quantityRequested} available
            {formatExtendedPrice(item.price, item.quantityAvailable) && (
              <> — {formatExtendedPrice(item.price, item.quantityAvailable)}</>
            )}
          </div>
        )}
        {filedOn && (
          <div className="triage-meta">
            {item.fulfilledAt ? "Fulfilled" : "Archived"} {new Date(filedOn).toLocaleDateString()}
            {item.status === "NOT_AVAILABLE" && " — was not available"}
          </div>
        )}
        <div>
          <label>
            Criticality:{" "}
            <select
              value={item.criticalityTag}
              onChange={(e) => patchItem(item.id, { criticalityTag: e.target.value })}
            >
              <option value="UNSET">Unset</option>
              <option value="UNIQUE">Unique</option>
              <option value="FUNGIBLE">Fungible</option>
            </select>
          </label>
        </div>
        {/* A decided item can be flipped either way; that never emails
            the buyer (it clears the notified badge instead). */}
        {(category === "new" || category === "not-available") && (
          <div>
            <label>
              Price per item:{" "}
              <input
                type="text"
                value={draftFor(item).price}
                onChange={(e) => updateDraft(item, { price: e.target.value })}
                placeholder="$2"
              />
            </label>{" "}
            {item.quantityRequested > 1 && (
              <label>
                Qty available (of {item.quantityRequested}):{" "}
                <input
                  type="number"
                  min={1}
                  max={item.quantityRequested}
                  value={draftFor(item).quantityAvailable}
                  onChange={(e) => updateDraft(item, { quantityAvailable: Number(e.target.value) })}
                />
              </label>
            )}
          </div>
        )}
        {category === "new" && (
          <div className="triage-actions">
            <button
              className="btn-ghost"
              onClick={() => markAvailable(item, orderId)}
              disabled={!draftFor(item).price.trim()}
            >
              Mark available
            </button>
            <button className="btn-ghost" onClick={() => markNotAvailable(item.id, orderId)}>
              Mark not available
            </button>
          </div>
        )}
        {category === "available" && (
          <div className="triage-actions">
            <button className="btn-ghost" onClick={() => file([item.id], { fulfilled: true })}>
              Mark fulfilled
            </button>
            <button className="btn-ghost" onClick={() => markNotAvailable(item.id, orderId)}>
              Mark not available
            </button>
            <button className="btn-ghost" onClick={() => file([item.id], { archived: true })}>
              Archive
            </button>
          </div>
        )}
        {category === "not-available" && (
          <div className="triage-actions">
            <button
              className="btn-ghost"
              onClick={() => markAvailable(item, orderId)}
              disabled={!draftFor(item).price.trim()}
            >
              Mark available
            </button>
            <button className="btn-ghost" onClick={() => file([item.id], { archived: true })}>
              Archive
            </button>
          </div>
        )}
        {(category === "available-archived" || category === "not-available-archived") && (
          <div className="triage-actions">
            <button className="btn-ghost" onClick={() => file([item.id], { archived: false })}>
              Unarchive
            </button>
          </div>
        )}
      </div>
    );
  }

  function renderSection(category: TriageCategory, collapsible = false) {
    const { title, color, empty } = SECTIONS[category];
    const groups = groupsFor(category);
    const archivable = category === "available" || category === "not-available";
    const head = (
      <>
        {title} <span className="triage-count">{countFor(category)}</span>
      </>
    );

    const body =
      groups.length === 0 ? (
        <p className="triage-empty">{empty}</p>
      ) : (
        groups.map((group) => (
          <div key={group.gameId} className="triage-game">
            <h4>
              {group.title}
              {isValidBggId(group.bggId) && (
                <>
                  {" "}
                  <a href={bggGameUrl(group.bggId)} target="_blank" rel="noopener noreferrer">
                    (BGG #{group.bggId})
                  </a>
                </>
              )}
            </h4>
            {group.orders.map(({ order, items }) => (
              <div key={order.id} className="triage-order">
                <div className="triage-order-head">
                  {order.requester.email} — {new Date(order.createdAt).toLocaleString()}{" "}
                  <button className="btn-ghost btn-small" onClick={() => sendNotification(order.id)}>
                    Send notification
                  </button>
                  {archivable && items.length > 1 && (
                    <button
                      className="btn-ghost btn-small"
                      onClick={() => file(items.map((i) => i.id), { archived: true })}
                    >
                      Archive all {items.length}
                    </button>
                  )}
                  {notifyFeedback[order.id] && <span> — {notifyFeedback[order.id]}</span>}
                </div>
                {items.map((item) => renderItem(item, order.id, category))}
              </div>
            ))}
          </div>
        ))
      );

    return collapsible ? (
      <details className={`triage-section triage--${color}`}>
        <summary className="triage-section-head">{head}</summary>
        {body}
      </details>
    ) : (
      <section className={`triage-section triage--${color}`}>
        <h3 className="triage-section-head">{head}</h3>
        {body}
      </section>
    );
  }

  return (
    <>
      <h2>Triage requests</h2>

      {nudge && (
        <div className="panel panel-dashed">
          <b>You just approved a request.</b> Other pending requests for the same game —
          check if any of these are for the same physical part:
          <ul>
            {nudge.others.map((o) => (
              <li key={o.id}>
                {o.partDescription}{" "}
                <button className="btn-ghost" onClick={() => markNotAvailable(o.id)}>
                  Mark not available
                </button>
              </li>
            ))}
          </ul>
          <button className="btn-ghost" onClick={() => setNudge(null)}>
            Dismiss
          </button>
        </div>
      )}

      {filingError && <p className="error-text">{filingError}</p>}

      <div className="triage-grid">
        <div className="triage-column">
          {renderSection("new")}
          {renderSection("available")}
          {renderSection("available-archived", true)}
        </div>
        <div className="triage-column">
          {renderSection("not-available")}
          {renderSection("not-available-archived", true)}
        </div>
      </div>
    </>
  );
}

function AboutTab() {
  const [markdown, setMarkdown] = useState("");
  const [loading, setLoading] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const res = await fetch("/api/about");
      if (res.ok) {
        const data = await res.json();
        setMarkdown(data.markdown ?? "");
      }
      setLoading(false);
    })();
  }, []);

  async function save() {
    setStatus(null);
    const res = await fetch("/api/about", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown }),
    });
    setStatus(res.ok ? "Saved." : "Save failed — check the content and try again.");
  }

  if (loading) return <p>Loading…</p>;

  return (
    <>
      <h2>Edit the About page</h2>

      {previewing ? (
        <div className="about-preview panel-dashed">
          <MarkdownContent markdown={markdown} />
        </div>
      ) : (
        <div className="field">
          <label>Markdown content</label>
          <textarea rows={20} value={markdown} onChange={(e) => setMarkdown(e.target.value)} />
        </div>
      )}

      <button className="btn btn-ghost" onClick={() => setPreviewing((p) => !p)}>
        {previewing ? "Edit" : "Preview"}
      </button>
      {!previewing && (
        <button className="btn" onClick={save}>
          Save
        </button>
      )}
      {status && <p className={status === "Saved." ? undefined : "error-text"}>{status}</p>}
    </>
  );
}

function EmailFooterTab() {
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const res = await fetch("/api/admin/email-footer");
      if (res.ok) {
        const data = await res.json();
        setText(data.text ?? "");
      }
      setLoading(false);
    })();
  }, []);

  async function save() {
    setStatus(null);
    const res = await fetch("/api/admin/email-footer", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    setStatus(res.ok ? "Saved." : "Save failed — check the content and try again.");
  }

  if (loading) return <p>Loading…</p>;

  return (
    <>
      <h2>Edit the email footer</h2>
      <p>
        Appended to the end of every notification email sent to buyers. Plain text (not markdown)
        for now.
      </p>

      <div className="field">
        <label>Footer text</label>
        <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} />
      </div>

      <button className="btn" onClick={save}>
        Save
      </button>
      {status && <p className={status === "Saved." ? undefined : "error-text"}>{status}</p>}
    </>
  );
}
