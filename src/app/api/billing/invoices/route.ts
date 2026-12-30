import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import Invoice from "@/models/invoice";
import BillingProfile from "@/models/billingProfile";

export const runtime = "nodejs";

/**
 * The caller's invoice history (Goal 6/7): provider snapshots captured
 * from webhooks, with GST identity joined from the billing profile at
 * read time. Hosted provider documents remain the system of record.
 */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const [invoices, profile] = await Promise.all([
    Invoice.find({ userId }).sort({ issuedAt: -1 }).limit(100).lean(),
    BillingProfile.findOne({ userId }).select({ gstin: 1, legalName: 1, email: 1 }).lean(),
  ]);
  return NextResponse.json({
    gstin: profile?.gstin ?? null,
    legalName: profile?.legalName ?? null,
    invoices: invoices.map((inv) => ({
      id: inv.providerInvoiceId,
      provider: inv.provider,
      number: inv.number ?? null,
      status: inv.status,
      amountMinor: inv.amountMinor,
      currency: inv.currency,
      hostedUrl: inv.hostedUrl ?? null,
      issuedAt: inv.issuedAt,
    })),
  });
}
