import { logger } from "@/lib/logger";
import { storage as uploader, type UploadResult } from "../../../lib/storage";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { getReportQuota, quotaExceededResponse } from "@/lib/report-quota";
import {
  HeicDecodeUnavailableError,
  MAX_UPLOAD_BODY_BYTES,
  safeUploadFileName,
  stripImageMetadata,
  validateReportFile,
} from "@/lib/upload-security";

export const runtime = "nodejs";

interface CloudinaryResponse {
  success: boolean;
  result?: UploadResult;
  error?: Error;
}

const uploadToCloudinary = (fileUri: string, fileName: string): Promise<CloudinaryResponse> => {
  return new Promise((resolve, reject) => {
    uploader
      .upload(fileUri, {
        invalidate: true,
        resource_type: "auto",
        filename_override: fileName,
        folder: "med_insight",
        use_filename: true,
      })
      .then((result: UploadResult) => {
        resolve({ success: true, result });
      })
      .catch((error: Error) => {
        reject({ success: false, error });
      });
  });
};

export async function POST(req: NextRequest) {
  try {
    const { userId } = await auth();

    if (!userId) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const quota = await getReportQuota(userId);
    if (!quota.allowed) return quotaExceededResponse(quota);

    const contentLength = Number(req.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BODY_BYTES) {
      return NextResponse.json({ message: "Report upload is limited to 15 MB" }, { status: 413 });
    }

    const formData = await req.formData();
    const file = formData.get("file");

    if (!file || !(file instanceof File)) {
      return NextResponse.json({ message: "No file provided" }, { status: 400 });
    }

    let fileBytes: Uint8Array;
    try {
      fileBytes = await validateReportFile(file);
    } catch (error) {
      return NextResponse.json(
        { message: error instanceof Error ? error.message : "Invalid report file" },
        { status: 400 },
      );
    }
    let mimeType = file.type;
    // Strip EXIF/GPS before storage (Suite 8 F4): this legacy route
    // previously stored raw bytes, bypassing the ingest strip.
    // IMPORTANT (Tech recheck R1): strip with the ORIGINAL mime so the
    // coded HEIC-decode path fires; relabel to JPEG only afterwards
    // for the data URI (the re-encode output is JPEG for HEIC input).
    if (file.type.startsWith("image/")) {
      try {
        fileBytes = await stripImageMetadata(fileBytes, file.type);
      } catch (error) {
        if (error instanceof HeicDecodeUnavailableError) {
          return NextResponse.json({ message: error.message, code: error.code }, { status: 422 });
        }
        return NextResponse.json(
          { message: error instanceof Error ? error.message : "Invalid report file" },
          { status: 400 },
        );
      }
      if (mimeType === "image/heic" || mimeType === "image/heif") mimeType = "image/jpeg";
    }
    const encoding = "base64";
    const base64Data = Buffer.from(fileBytes).toString("base64");

    const fileUri = `data:${mimeType};${encoding},${base64Data}`;

    const storedName = safeUploadFileName(file.name).replace(/\.(heic|heif)$/i, ".jpg");
    const res = await uploadToCloudinary(fileUri, storedName);

    if (res.success && res.result) {
      return NextResponse.json({
        message: "success",
        imgUrl: res.result.secure_url,
        publicId: res.result.public_id,
      });
    } else {
      return NextResponse.json({ message: "upload failed" }, { status: 500 });
    }
  } catch (error) {
    logger.error({ err: error }, "Upload error:");
    return NextResponse.json({ message: "Upload failed" }, { status: 500 });
  }
}
