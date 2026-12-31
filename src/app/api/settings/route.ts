import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { tenantRepos, REGION_PROFILES, SUPPORTED_LOCALES } from "@/server/repositories";

const preferenceSchema = z.object({
  locale: z.enum(SUPPORTED_LOCALES),
  regionProfile: z.enum(REGION_PROFILES),
  dateFormat: z.enum(["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"]),
  labs: z.boolean().optional(),
  privacyMode: z.boolean().optional(),
  textSize: z.enum(["standard", "large"]).optional(),
  reportRetentionMonths: z.number().int().min(1).max(120).nullable().optional(),
});

export async function GET() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const stored = await tenantRepos(userId).preferences.findOne({ userId }).lean();
  // Merge over defaults so legacy docs missing newer fields (e.g.
  // reportRetentionMonths) still produce complete preferences.
  const preferences = stored
    ? {
        locale: "en",
        regionProfile: "GLOBAL",
        dateFormat: "YYYY-MM-DD",
        labs: false,
        privacyMode: false,
        textSize: "standard",
        reportRetentionMonths: null,
        ...stored,
      }
    : null;
  return Response.json({
    preferences: preferences ?? {
      locale: "en",
      regionProfile: "GLOBAL",
      dateFormat: "YYYY-MM-DD",
      labs: false,
      privacyMode: false,
      textSize: "standard",
      reportRetentionMonths: null,
    },
  });
}

export async function PUT(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = preferenceSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid preferences" }, { status: 400 });
  await connectDB();
  const preferences = await tenantRepos(userId).preferences.findOneAndUpdate(
    { userId },
    { $set: parsed.data },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  return Response.json({ preferences });
}
