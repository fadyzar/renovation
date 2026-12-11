import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  insertOnce,
  ownerNotificationForCheckout,
  ownerNotificationForFailedPayment,
  type NotificationInsert,
} from "./notifications.ts";

const session = {
  id: "cs_test_1",
  payment_status: "paid",
  metadata: { owner_id: "owner-1", project_id: "project-1" },
};

Deno.test("paid checkout → one owner notification keyed by the session", () => {
  const note = ownerNotificationForCheckout(session)!;
  assertEquals(note.user_id, "owner-1");
  assertEquals(note.idempotency_key, "stripe.checkout.completed:cs_test_1");
  assertEquals(note.metadata.project_id, "project-1");
});

Deno.test("same session twice → same key (so the index refuses the second)", () => {
  assertEquals(
    ownerNotificationForCheckout(session)!.idempotency_key,
    ownerNotificationForCheckout({ ...session })!.idempotency_key,
  );
});

Deno.test("unpaid session → no 'Payment Confirmed'", () => {
  assertEquals(ownerNotificationForCheckout({ ...session, payment_status: "unpaid" }), null);
  assertEquals(ownerNotificationForCheckout({ ...session, payment_status: undefined }), null);
});

Deno.test("no owner or project in metadata → nothing", () => {
  assertEquals(ownerNotificationForCheckout({ ...session, metadata: { project_id: "p" } }), null);
  assertEquals(ownerNotificationForCheckout({ ...session, metadata: { owner_id: "o" } }), null);
});

Deno.test("does not claim the project became active", () => {
  const note = ownerNotificationForCheckout(session)!;
  assertEquals(/active/i.test(note.message), false);
});

Deno.test("failed payment keyed by the payment intent", () => {
  const note = ownerNotificationForFailedPayment({
    id: "pi_1",
    metadata: { owner_id: "o", project_id: "p" },
    last_payment_error: { message: "Your card was declined" },
  })!;
  assertEquals(note.idempotency_key, "stripe.payment_failed:pi_1");
  assertEquals(note.message.includes("Your card was declined"), true);
});

function fakeDb(existing: Set<string>) {
  return {
    inserts: 0,
    from(_t: string) {
      return {
        insert: (row: Record<string, unknown>) => {
          const key = String(row.idempotency_key);
          if (existing.has(key)) {
            return Promise.resolve({ error: { code: "23505", message: "duplicate key" } });
          }
          existing.add(key);
          (this as { inserts: number }).inserts++;
          return Promise.resolve({ error: null });
        },
      };
    },
  };
}

Deno.test("webhook retry → second insert is a quiet duplicate, not an error", async () => {
  const db = fakeDb(new Set());
  const note = ownerNotificationForCheckout(session) as NotificationInsert;
  assertEquals(await insertOnce(db, note), "inserted");
  assertEquals(await insertOnce(db, note), "duplicate");
  assertEquals(db.inserts, 1);
});

Deno.test("other insert errors still surface", async () => {
  const db = {
    from: () => ({ insert: () => Promise.resolve({ error: { code: "42501", message: "denied" } }) }),
  };
  await assertRejects(() => insertOnce(db, ownerNotificationForCheckout(session)!));
});
