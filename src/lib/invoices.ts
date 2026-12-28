// Invoice capture: one upsert per provider invoice id (idempotent under
// webhook redelivery). Used by both provider webhook paths.
import connectDB from "./db.ts";
import Invoice from "@/models/invoice";

export type InvoiceSnapshot = {
  userId: string;
  provider: "stripe" | "razorpay";
  providerInvoiceId: string;
  number?: string;
  status: string;
  amountMinor: number;
  currency: string;
  hostedUrl?: string;
  subscriptionId?: string;
  issuedAt?: Date;
};

export async function recordInvoice(snapshot: InvoiceSnapshot): Promise<void> {
  await connectDB();
  const { isUserErased } = await import("./account-deletion.ts");
  if (await isUserErased(snapshot.userId)) return;
  if (typeof snapshot.provider !== "string" || typeof snapshot.providerInvoiceId !== "string") {
    throw new TypeError("Invalid invoice key");
  }
  await Invoice.findOneAndUpdate(
    {
      provider: { $eq: snapshot.provider },
      providerInvoiceId: { $eq: snapshot.providerInvoiceId },
    },
    {
      $set: {
        userId: snapshot.userId,
        number: snapshot.number,
        status: snapshot.status,
        amountMinor: snapshot.amountMinor,
        currency: snapshot.currency,
        hostedUrl: snapshot.hostedUrl,
        subscriptionId: snapshot.subscriptionId,
        issuedAt: snapshot.issuedAt ?? new Date(),
      },
      $setOnInsert: { provider: snapshot.provider, providerInvoiceId: snapshot.providerInvoiceId },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}
