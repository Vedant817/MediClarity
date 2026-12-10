import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { GSTIN_PATTERN } from "@/models/billingProfile";
import BillingProfile from "@/models/billingProfile";

const profileSchema = z.object({
  legalName: z.string().trim().max(200).optional(),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(GSTIN_PATTERN, "GSTIN must be a valid 15-character Indian GST number")
    .nullable()
    .optional(),
  address: z
    .object({
      line1: z.string().trim().max(200).optional(),
      line2: z.string().trim().max(200).optional(),
      city: z.string().trim().max(100).optional(),
      state: z.string().trim().max(100).optional(),
      postalCode: z.string().trim().max(12).optional(),
      country: z.string().trim().length(2).optional(),
    })
    .optional(),
});

export async function GET() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const profile = await BillingProfile.findOne({ userId }).lean();
  return Response.json({ profile: profile ?? null });
}

export async function PUT(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = profileSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid billing details" },
      { status: 400 },
    );
  }
  await connectDB();
  const profile = await BillingProfile.findOneAndUpdate(
    { userId },
    { $set: parsed.data },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  return Response.json({
    profile: {
      legalName: profile.legalName ?? null,
      gstin: profile.gstin ?? null,
      address: profile.address ?? null,
    },
  });
}
