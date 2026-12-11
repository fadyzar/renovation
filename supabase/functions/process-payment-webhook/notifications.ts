/**
 * The owner's payment notifications raised by the Stripe webhook (BUG-11).
 *
 * Stripe delivers webhooks at least once: a retry after a timeout, or a
 * replay from the dashboard, sends the same event again. Each insert here
 * carries an `idempotency_key` derived from the Stripe object id, and the
 * `uq_notifications_idempotency` unique index turns the second insert into a
 * no-op — so a retry never produces a second notification (or a second push).
 *
 * The success notice is raised only when Stripe reports the session as
 * `paid`. Wording no longer claims "Project is now active": this webhook does
 * not activate anything (verify-checkout-session does, after its own Stripe
 * check), and the same event fires for later stage payments.
 */

export interface NotificationInsert {
  user_id: string;
  type: string;
  title: string;
  message: string;
  metadata: Record<string, unknown>;
  idempotency_key: string;
}

interface CheckoutSessionLike {
  id: string;
  payment_status?: string | null;
  metadata?: Record<string, string> | null;
}

interface PaymentIntentLike {
  id: string;
  metadata?: Record<string, string> | null;
  last_payment_error?: { message?: string | null } | null;
}

export function ownerNotificationForCheckout(session: CheckoutSessionLike): NotificationInsert | null {
  const meta = session.metadata ?? {};
  if (!meta.owner_id || !meta.project_id) return null;
  if (session.payment_status !== "paid") return null;
  return {
    user_id: meta.owner_id,
    type: "project_update",
    title: "Payment Confirmed",
    message: "Stripe confirmed your payment. You can see it on the project's payments screen.",
    metadata: { project_id: meta.project_id, session_id: session.id, kind: "payment_confirmed" },
    idempotency_key: `stripe.checkout.completed:${session.id}`,
  };
}

export function ownerNotificationForFailedPayment(pi: PaymentIntentLike): NotificationInsert | null {
  const meta = pi.metadata ?? {};
  if (!meta.owner_id) return null;
  const reason = (pi.last_payment_error?.message ?? "").trim() || "Card declined";
  return {
    user_id: meta.owner_id,
    type: "project_update",
    title: "Payment Failed",
    message: `Your payment could not be processed: ${reason}. Please try again.`,
    metadata: { project_id: meta.project_id ?? null, payment_intent_id: pi.id, kind: "payment_failed" },
    idempotency_key: `stripe.payment_failed:${pi.id}`,
  };
}

/** Minimal surface of the Supabase client used here (keeps this testable). */
export interface InsertClient {
  from(table: string): {
    insert(row: Record<string, unknown>): PromiseLike<{ error: { code?: string; message: string } | null }>;
  };
}

/**
 * Inserts once. A unique violation on the idempotency key means this event
 * was already handled, which is success, not an error worth a 500 (a 500
 * would make Stripe retry, again and again).
 */
export async function insertOnce(
  db: InsertClient,
  row: NotificationInsert,
): Promise<"inserted" | "duplicate"> {
  const { error } = await db.from("notifications").insert(row as unknown as Record<string, unknown>);
  if (!error) return "inserted";
  if (error.code === "23505") return "duplicate";
  throw new Error(`notification insert failed: ${error.message}`);
}
