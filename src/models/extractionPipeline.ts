import { Schema, type InferSchemaType } from "mongoose";

export const extractionPipelineSchema = new Schema(
  {
    ocrProvider: { type: String, required: true },
    ocrModel: { type: String, default: null },
    llmProvider: { type: String, required: true },
    llmModel: { type: String, required: true },
    promptVersion: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    normVersion: { type: String, required: true },
    temperature: { type: Number, required: true },
    seed: { type: Number, default: null },
  },
  { _id: false },
);

export type ExtractionPipeline = InferSchemaType<typeof extractionPipelineSchema>;
