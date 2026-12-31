"use client";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import AiDisclaimer from "@/components/AiDisclaimer";
import Markdown from "@/components/Markdown";
import ChatWithAI from "@/components/ChatWithAI";
import TextToSpeechButton from "@/components/TextToSpeechButton";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SelectGroup,
  SelectLabel,
} from "@/components/ui/select";

export const languageOptions = [
  { code: "en", label: "English" },
  { code: "hi", label: "Hindi" },
  // F11: served only when the server enables FEATURE_LANGUAGE_ACCESS;
  // when off, the translate route rejects it and the previous
  // language (with the original text) stays on screen.
  { code: "hinglish", label: "Hinglish" },
  { code: "pa", label: "Punjabi" },
  { code: "bn", label: "Bengali" },
  { code: "ta", label: "Tamil" },
  { code: "te", label: "Telugu" },
  { code: "mr", label: "Marathi" },
  { code: "es", label: "Spanish" },
  { code: "ar", label: "Arabic" },
  { code: "pt", label: "Portuguese" },
  { code: "fr", label: "French" },
];

type UploadResultsProps = {
  summary: string;
  translatedSummary: string;
  selectedLang: string;
  translating?: boolean;
  translationError?: string;
  onLanguageChange: (value: string) => void;
  ocrResult: string | null;
};

/**
 * Post-upload results (summary, translation, chat, read-aloud). Loaded
 * lazily via next/dynamic so the upload route itself stays light and
 * navigating to it feels instant even on a cold dev compile.
 */
export default function UploadResults({
  summary,
  translatedSummary,
  selectedLang,
  translating = false,
  translationError = "",
  onLanguageChange,
  ocrResult,
}: UploadResultsProps) {
  const [showChat, setShowChat] = useState(false);

  return (
    <>
      <div className="space-y-4 p-4">
        <div className="relative space-y-2 rounded-md bg-yellow-50 p-3" aria-busy={translating}>
          <p className="text-sm font-medium text-yellow-800">Summary:</p>
          <div
            lang={selectedLang}
            className={`text-xs leading-relaxed text-yellow-900 transition-opacity ${translating ? "opacity-50" : ""}`}
          >
            <Markdown>{translatedSummary || summary}</Markdown>
          </div>
          {/* F11: original stays one tap away beside any translation,
              so a reader (or screen reader) can always cross-check. */}
          {selectedLang !== "en" && translatedSummary && translatedSummary !== summary && (
            <details className="text-xs text-yellow-900">
              <summary className="cursor-pointer font-medium">Original (English)</summary>
              <div lang="en" className="mt-1 leading-relaxed">
                <Markdown>{summary}</Markdown>
              </div>
            </details>
          )}
          {translating && (
            <div
              className="absolute inset-0 grid place-items-center rounded-md bg-yellow-50/60"
              role="status"
            >
              <span className="flex items-center gap-2 rounded-full bg-card px-3 py-1.5 text-xs font-medium text-yellow-800 shadow-sm">
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                <span className="sr-only">Translating summary…</span>
              </span>
            </div>
          )}
        </div>
        {translationError && (
          <p
            className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
            role="alert"
          >
            {translationError}
          </p>
        )}
        <AiDisclaimer variant="summary" />
        <div className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          {!showChat && (
            <Button
              onClick={() => setShowChat(true)}
              className="w-full cursor-pointer bg-primary text-primary-foreground hover:bg-primary/90 sm:w-auto sm:flex-1"
            >
              Have a chat with report
            </Button>
          )}
          <div className="w-full sm:w-auto">
            <TextToSpeechButton text={translatedSummary || summary} lang={selectedLang} />
          </div>
          <div className="flex w-full items-center gap-2 sm:w-44">
            <Select value={selectedLang} onValueChange={onLanguageChange} disabled={translating}>
              <SelectTrigger className="w-full" aria-label="Summary language">
                <SelectValue placeholder="Select a language" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup className="w-full items-center justify-center">
                  <SelectLabel>Languages</SelectLabel>
                  {languageOptions.map((lang) => (
                    <SelectItem key={lang.code} value={lang.code}>
                      {lang.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>
      {showChat && summary && ocrResult !== null && (
        <div className="p-4 pt-0">
          <ChatWithAI summary={summary} ocr={ocrResult} />
        </div>
      )}
    </>
  );
}
