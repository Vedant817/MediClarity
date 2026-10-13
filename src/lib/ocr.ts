import { serverEnv } from "./env.ts";
import { Mistral } from "@mistralai/mistralai";

// The client is built on first use rather than at module scope: importing this
// module must not fail because configuration is incomplete, and a build-time
// import must not freeze the key into the module graph.
let client: Mistral | undefined;

function mistralClient(): Mistral {
  if (!client) {
    const apiKey = serverEnv.MISTRAL_API_KEY;
    if (!apiKey) throw new Error("MISTRAL_API_KEY is not configured");
    client = new Mistral({ apiKey });
  }
  return client;
}

function ocrModel(): string {
  const configured = serverEnv.MISTRAL_OCR_MODEL?.trim();
  if (configured) return configured;
  if (serverEnv.NODE_ENV !== "production") return "mistral-ocr-latest";
  throw new Error("MISTRAL_OCR_MODEL must be configured in production");
}

export async function runOcrFromImageUrl(imageUrl: string) {
  const ocrResponse = await mistralClient().ocr.process({
    model: ocrModel(),
    document: {
      type: "image_url",
      imageUrl,
    },
  });

  return ocrResponse;
}

export async function runOcrFromPdfUrl(pdfUrl: string) {
  const uploadedPdf = await mistralClient().ocr.process({
    model: ocrModel(),
    document: {
      type: "document_url",
      documentUrl: pdfUrl,
    },
  });
  return uploadedPdf;
}
