// P8 T8.5 — Strict, dependency-free HL7 v2.x ORU^R01 parser.
//
// Parses incoming HL7 v2 ORU^R01 laboratory result messages into structured
// observations and MediClarity `ExtractedLab`-compatible rows (`source: "hl7"`).
//
// Transport note: MLLP over TCP is out of scope unless a pilot explicitly
// requires it (requires an ADR). Recommended ingress is authenticated HTTPS
// POST over TLS.
//
// Safety invariants enforced here:
// - Never invent reference ranges (N2): `refMin`/`refMax` come strictly from
//   OBX-7 via `parsePrintedRange`, otherwise absent; `rawRefText` is kept verbatim.
// - Never invent LOINC codes (N3): OBX-3 codes are passed through ONLY as
//   `sourceCode` metadata when the coding system is explicitly `LN` or `LOINC`,
//   and NEVER bypass `normalizeLab` / the curated analyte table.
// - No PHI in errors or logs: parser errors report structural codes and segment
//   indices only, never patient identifiers, names, or raw observation values.
// - Bounded input against DoS: enforces max payload bytes (default 1 MiB) and
//   max segment count (default 2,000 segments).

import type { ExtractedLab } from "../labs.ts";
import { parsePrintedRange } from "../range-parse.ts";

export const HL7_DEFAULT_MAX_BYTES = 1024 * 1024; // 1 MiB
export const HL7_DEFAULT_MAX_SEGMENTS = 2000;

export type Hl7ParseErrorCode =
  | "EMPTY_MESSAGE"
  | "PAYLOAD_TOO_LARGE"
  | "TOO_MANY_SEGMENTS"
  | "MALFORMED_MSH"
  | "UNSUPPORTED_MESSAGE_TYPE"
  | "MALFORMED_SEGMENT"
  | "MULTIPLE_MSH"
  | "OBX_WITHOUT_OBR"
  | "MISSING_OBSERVATION_IDENTIFIER";

export class Hl7ParseError extends Error {
  readonly code: Hl7ParseErrorCode;

  constructor(code: Hl7ParseErrorCode, message: string) {
    super(message);
    this.name = "Hl7ParseError";
    this.code = code;
  }
}

export type Hl7EncodingChars = {
  fieldSep: string;
  componentSep: string;
  repetitionSep: string;
  escapeChar: string;
  subcomponentSep: string;
  truncationChar?: string;
};

export type Hl7SourceCode = {
  code: string;
  system: "LN" | "LOINC";
  display?: string;
};

export type Hl7ObservationIdentifier = {
  code?: string;
  text?: string;
  codingSystem?: string;
  altCode?: string;
  altText?: string;
  altCodingSystem?: string;
};

export type Hl7ExtractedLab = ExtractedLab & {
  rawValue: string;
  rawUnit?: string;
  rawRefText?: string;
  sourceCode?: Hl7SourceCode;
  abnormalFlags: string[];
  resultStatus?: string;
  valueType: string;
  orderCode?: string;
  orderName?: string;
};

export type ParsedHl7Observation = {
  setId?: string;
  valueType: string;
  identifier: Hl7ObservationIdentifier;
  /** Present ONLY when OBX-3 coding system is explicitly `LN` or `LOINC`. */
  sourceCode?: Hl7SourceCode;
  testName: string;
  rawValue: string;
  rawValues: string[];
  numericValue?: number;
  rawUnit?: string;
  rawRefText?: string;
  refMin?: number;
  refMax?: number;
  abnormalFlags: string[];
  flag?: "normal" | "high" | "low";
  printedCritical?: boolean;
  resultStatus?: string;
  observationDateTime?: string;
  orderCode?: string;
  orderName?: string;
  notes: string[];
  /** Present for finite numeric, non-cancelled/deleted observations. */
  extractedLab?: Hl7ExtractedLab;
};

export type ParsedHl7OrderSection = {
  setId?: string;
  placerOrderNumber?: string;
  fillerOrderNumber?: string;
  universalServiceId: {
    code?: string;
    text?: string;
    codingSystem?: string;
  };
  observationDateTime?: string;
  resultStatus?: string;
  notes: string[];
  observations: ParsedHl7Observation[];
};

export type ParsedHl7OruMessage = {
  encoding: Hl7EncodingChars;
  msh: {
    sendingApplication?: string;
    sendingFacility?: string;
    receivingApplication?: string;
    receivingFacility?: string;
    messageDateTime?: string;
    messageType: string;
    messageControlId?: string;
    processingId?: string;
    versionId?: string;
  };
  /** Minimal de-identified patient metadata (no names/IDs/DOB retained). */
  patient: {
    hasPatientId: boolean;
    patientSex?: "male" | "female";
    patientAge?: number;
  };
  visit: {
    present: boolean;
    patientClass?: string;
  };
  orders: ParsedHl7OrderSection[];
  observations: ParsedHl7Observation[];
  extractedLabs: Hl7ExtractedLab[];
};

export type ParseHl7Options = {
  maxBytes?: number;
  maxSegments?: number;
  sourceCountry?: string;
};

const SEGMENT_ID_RE = /^[A-Z][A-Z0-9]{2}$/;
const STRICT_NUMBER_RE = /^[+-]?\d+(?:\.\d+)?$/;

function unescapeHl7(value: string, enc: Hl7EncodingChars): string {
  if (!value || !value.includes(enc.escapeChar)) return value;
  const esc = enc.escapeChar;
  let out = "";
  let i = 0;
  while (i < value.length) {
    if (value[i] !== esc) {
      out += value[i];
      i += 1;
      continue;
    }
    const closeIdx = value.indexOf(esc, i + 1);
    if (closeIdx === -1) {
      out += value.slice(i);
      break;
    }
    const token = value.slice(i + 1, closeIdx);
    switch (token) {
      case "F":
        out += enc.fieldSep;
        break;
      case "S":
        out += enc.componentSep;
        break;
      case "T":
        out += enc.subcomponentSep;
        break;
      case "R":
        out += enc.repetitionSep;
        break;
      case "E":
        out += enc.escapeChar;
        break;
      case ".br":
        out += "\n";
        break;
      case ".sp":
        out += "\n";
        break;
      case "H":
      case "N":
        // Highlight start/end formatting markers: strip cleanly.
        break;
      default:
        // Preserve unrecognized escape sequences verbatim so no data is lost.
        out += `${esc}${token}${esc}`;
        break;
    }
    i = closeIdx + 1;
  }
  return out;
}

function splitUnescapedComponents(raw: string, enc: Hl7EncodingChars): string[] {
  return raw.split(enc.componentSep).map((part) => unescapeHl7(part, enc));
}

function splitRepetitions(raw: string, enc: Hl7EncodingChars): string[] {
  if (!raw) return [];
  return raw.split(enc.repetitionSep);
}

function parseMshHeader(segment: string): { encoding: Hl7EncodingChars; fields: string[] } {
  if (!segment.startsWith("MSH") || segment.length < 8) {
    throw new Hl7ParseError("MALFORMED_MSH", "Message must begin with a valid MSH segment");
  }
  const fieldSep = segment[3];
  if (!fieldSep || /[A-Za-z0-9\r\n\s]/.test(fieldSep)) {
    throw new Hl7ParseError("MALFORMED_MSH", "Invalid MSH-1 field separator");
  }
  const secondSepIdx = segment.indexOf(fieldSep, 4);
  if (secondSepIdx === -1) {
    throw new Hl7ParseError("MALFORMED_MSH", "MSH segment is missing fields after MSH-2");
  }
  const encRaw = segment.slice(4, secondSepIdx);
  if (encRaw.length < 4 || encRaw.length > 5) {
    throw new Hl7ParseError("MALFORMED_MSH", "MSH-2 encoding characters must be 4 or 5 characters");
  }
  const [componentSep, repetitionSep, escapeChar, subcomponentSep, truncationChar] = encRaw;
  const chars = [fieldSep, componentSep, repetitionSep, escapeChar, subcomponentSep];
  if (truncationChar !== undefined) chars.push(truncationChar);
  if (new Set(chars).size !== chars.length || chars.some((ch) => /\s/.test(ch))) {
    throw new Hl7ParseError(
      "MALFORMED_MSH",
      "MSH encoding characters must be distinct and non-space",
    );
  }

  const encoding: Hl7EncodingChars = {
    fieldSep,
    componentSep,
    repetitionSep,
    escapeChar,
    subcomponentSep,
    ...(truncationChar ? { truncationChar } : {}),
  };
  const rest = segment.slice(secondSepIdx + 1).split(fieldSep);
  // 1-indexed MSH fields: fields[1] = MSH-1, fields[2] = MSH-2, fields[3] = MSH-3, ...
  const fields = ["MSH", fieldSep, encRaw, ...rest];
  return { encoding, fields };
}

function getField(fields: string[], index: number): string {
  return fields[index] ?? "";
}

function parseHl7Timestamp(raw: string): {
  iso?: string;
  year?: number;
  month?: number;
  day?: number;
} {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const match =
    /^(\d{4})(?:(\d{2})(?:(\d{2})(?:(\d{2})(?:(\d{2})(?:(\d{2}))?)?)?)?)?(?:\.\d{1,4})?([+-]\d{4}|Z)?$/.exec(
      trimmed,
    );
  if (!match) return {};
  const year = Number(match[1]);
  const month = match[2] ? Number(match[2]) : undefined;
  const day = match[3] ? Number(match[3]) : undefined;
  const hour = match[4] ? Number(match[4]) : undefined;
  const minute = match[5] ? Number(match[5]) : undefined;
  const second = match[6] ? Number(match[6]) : undefined;
  const tzRaw = match[7];

  if (month !== undefined && (month < 1 || month > 12)) return {};
  if (day !== undefined) {
    if (day < 1 || day > 31 || month === undefined) return {};
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return {};
    }
  }
  if (hour !== undefined && (hour < 0 || hour > 23)) return {};
  if (minute !== undefined && (minute < 0 || minute > 59)) return {};
  if (second !== undefined && (second < 0 || second > 59)) return {};

  if (month === undefined || day === undefined) {
    return { year };
  }
  const datePart = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (hour === undefined) {
    return { iso: datePart, year, month, day };
  }
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute ?? 0).padStart(2, "0");
  const ss = String(second ?? 0).padStart(2, "0");
  let tz = "";
  if (tzRaw === "Z") {
    tz = "Z";
  } else if (tzRaw) {
    tz = `${tzRaw.slice(0, 3)}:${tzRaw.slice(3, 5)}`;
  }
  return { iso: `${datePart}T${hh}:${mm}:${ss}${tz}`, year, month, day };
}

function computeAgeYears(
  dob: { year?: number; month?: number; day?: number },
  ref: { year?: number; month?: number; day?: number },
): number | undefined {
  if (!dob.year || !dob.month || !dob.day || !ref.year || !ref.month || !ref.day) {
    return undefined;
  }
  let age = ref.year - dob.year;
  if (ref.month < dob.month || (ref.month === dob.month && ref.day < dob.day)) {
    age -= 1;
  }
  return age >= 0 && age <= 120 ? age : undefined;
}

function parseSourceCode(identifier: Hl7ObservationIdentifier): Hl7SourceCode | undefined {
  const check = (
    code: string | undefined,
    system: string | undefined,
    display: string | undefined,
  ): Hl7SourceCode | undefined => {
    const cleanCode = code?.trim();
    const cleanSys = system?.trim().toUpperCase();
    if (!cleanCode || (cleanSys !== "LN" && cleanSys !== "LOINC")) return undefined;
    return {
      code: cleanCode,
      system: cleanSys,
      ...(display?.trim() ? { display: display.trim() } : {}),
    };
  };
  return (
    check(identifier.code, identifier.codingSystem, identifier.text) ??
    check(identifier.altCode, identifier.altCodingSystem, identifier.altText)
  );
}

function mapAbnormalFlags(
  rawField: string,
  enc: Hl7EncodingChars,
): {
  abnormalFlags: string[];
  flag?: "normal" | "high" | "low";
  printedCritical?: boolean;
} {
  const abnormalFlags = splitRepetitions(rawField, enc)
    .map((rep) => splitUnescapedComponents(rep, enc)[0]?.trim().toUpperCase() ?? "")
    .filter(Boolean);

  const hasHigh = abnormalFlags.some((f) => f === "H" || f === "HH" || f === ">" || f === "HU");
  const hasLow = abnormalFlags.some((f) => f === "L" || f === "LL" || f === "<" || f === "LU");
  const hasNormal = abnormalFlags.some((f) => f === "N");
  const printedCritical = abnormalFlags.some(
    (f) => f === "HH" || f === "LL" || f === "AA" || f === "CRIT" || f === "CRITICAL",
  );

  let flag: "normal" | "high" | "low" | undefined;
  if (hasHigh && !hasLow) flag = "high";
  else if (hasLow && !hasHigh) flag = "low";
  else if (hasNormal && !hasHigh && !hasLow) flag = "normal";

  return {
    abnormalFlags,
    ...(flag ? { flag } : {}),
    ...(printedCritical ? { printedCritical: true } : {}),
  };
}

function parseObxValue(
  rawObx5: string,
  valueType: string,
  enc: Hl7EncodingChars,
): { rawValue: string; rawValues: string[]; numericValue?: number } {
  if (!rawObx5) {
    return { rawValue: "", rawValues: [] };
  }
  const reps = splitRepetitions(rawObx5, enc);
  const rawValues: string[] = [];

  for (const rep of reps) {
    if (valueType === "CE" || valueType === "CWE" || valueType === "CF") {
      const comps = splitUnescapedComponents(rep, enc);
      const display = (comps[1] || comps[0] || unescapeHl7(rep, enc)).trim();
      rawValues.push(display);
    } else if (valueType === "SN") {
      const comps = splitUnescapedComponents(rep, enc);
      // Structured numeric: comparator ^ num1 ^ separator/suffix ^ num2
      const joined = comps
        .map((c) => c.trim())
        .filter(Boolean)
        .join(" ");
      rawValues.push(joined || unescapeHl7(rep, enc));
    } else {
      rawValues.push(unescapeHl7(rep, enc));
    }
  }

  const rawValue = rawValues.length === 1 ? rawValues[0] : rawValues.join("; ");

  let numericValue: number | undefined;
  if (reps.length === 1) {
    if (valueType === "NM") {
      const trimmed = rawValue.trim();
      if (STRICT_NUMBER_RE.test(trimmed)) {
        const num = Number(trimmed);
        if (Number.isFinite(num)) numericValue = num;
      }
    } else if (valueType === "SN") {
      const comps = splitUnescapedComponents(reps[0], enc).map((c) => c.trim());
      const comparator = comps[0] ?? "";
      const num1 = comps[1] ?? "";
      // Only treat SN as an exact numeric value when there is no inequality comparator
      // and no secondary range component (so `> 60` or `10 - 20` is never flattened).
      if (
        (comparator === "" || comparator === "=") &&
        !comps[2] &&
        !comps[3] &&
        STRICT_NUMBER_RE.test(num1)
      ) {
        const num = Number(num1);
        if (Number.isFinite(num)) numericValue = num;
      }
    }
  }

  return { rawValue, rawValues, ...(numericValue !== undefined ? { numericValue } : {}) };
}

/**
 * Parse a single HL7 v2.x `ORU^R01` message strictly without external dependencies.
 * Rejects oversized, non-ORU^R01, or structurally malformed payloads fail-closed.
 */
export function parseHl7OruR01(raw: string, options: ParseHl7Options = {}): ParsedHl7OruMessage {
  if (typeof raw !== "string") {
    throw new Hl7ParseError("EMPTY_MESSAGE", "HL7 payload must be a string");
  }
  const maxBytes = options.maxBytes ?? HL7_DEFAULT_MAX_BYTES;
  const maxSegments = options.maxSegments ?? HL7_DEFAULT_MAX_SEGMENTS;

  if (Buffer.byteLength(raw, "utf8") > maxBytes) {
    throw new Hl7ParseError(
      "PAYLOAD_TOO_LARGE",
      `HL7 payload exceeds max size of ${maxBytes} bytes`,
    );
  }

  const segments = raw
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.length > 0);

  if (segments.length === 0) {
    throw new Hl7ParseError("EMPTY_MESSAGE", "HL7 message contains no segments");
  }
  if (segments.length > maxSegments) {
    throw new Hl7ParseError(
      "TOO_MANY_SEGMENTS",
      `HL7 message exceeds max segment count of ${maxSegments}`,
    );
  }

  const { encoding, fields: mshFields } = parseMshHeader(segments[0]);
  const msgTypeParts = splitUnescapedComponents(getField(mshFields, 9), encoding);
  const msgCode = msgTypeParts[0]?.trim();
  const triggerEvent = msgTypeParts[1]?.trim();
  if (msgCode !== "ORU" || triggerEvent !== "R01") {
    throw new Hl7ParseError(
      "UNSUPPORTED_MESSAGE_TYPE",
      "Only HL7 v2 ORU^R01 messages are supported",
    );
  }

  const mshDate = parseHl7Timestamp(
    splitUnescapedComponents(getField(mshFields, 7), encoding)[0] ?? "",
  );
  const sendingFacility =
    splitUnescapedComponents(getField(mshFields, 4), encoding)[0]?.trim() || undefined;
  const sendingApplication =
    splitUnescapedComponents(getField(mshFields, 3), encoding)[0]?.trim() || undefined;
  const receivingApplication =
    splitUnescapedComponents(getField(mshFields, 5), encoding)[0]?.trim() || undefined;
  const receivingFacility =
    splitUnescapedComponents(getField(mshFields, 6), encoding)[0]?.trim() || undefined;
  const messageControlId = unescapeHl7(getField(mshFields, 10), encoding).trim() || undefined;
  const processingId =
    splitUnescapedComponents(getField(mshFields, 11), encoding)[0]?.trim() || undefined;
  const versionId =
    splitUnescapedComponents(getField(mshFields, 12), encoding)[0]?.trim() || undefined;

  let hasPatientId = false;
  let patientSex: "male" | "female" | undefined;
  let dobParts: { year?: number; month?: number; day?: number } = {};
  let patientAge: number | undefined;
  let visitPresent = false;
  let patientClass: string | undefined;

  const orders: ParsedHl7OrderSection[] = [];
  const observations: ParsedHl7Observation[] = [];
  let currentOrder: ParsedHl7OrderSection | null = null;
  let lastObservation: ParsedHl7Observation | null = null;

  for (let idx = 1; idx < segments.length; idx += 1) {
    const seg = segments[idx];
    const sepIdx = seg.indexOf(encoding.fieldSep);
    const segId = sepIdx === -1 ? seg : seg.slice(0, sepIdx);
    if (!SEGMENT_ID_RE.test(segId) || (sepIdx === -1 && seg.length !== 3)) {
      throw new Hl7ParseError(
        "MALFORMED_SEGMENT",
        `Malformed segment header at segment index ${idx}`,
      );
    }
    if (segId === "MSH") {
      throw new Hl7ParseError(
        "MULTIPLE_MSH",
        `Unexpected additional MSH segment at segment index ${idx}`,
      );
    }

    const fields = seg.split(encoding.fieldSep);

    if (segId === "PID") {
      hasPatientId = Boolean(getField(fields, 3).trim());
      dobParts = parseHl7Timestamp(
        splitUnescapedComponents(getField(fields, 7), encoding)[0] ?? "",
      );
      if (mshDate.year) {
        patientAge = computeAgeYears(dobParts, mshDate);
      }
      const sexCode = splitUnescapedComponents(getField(fields, 8), encoding)[0]
        ?.trim()
        .toUpperCase();
      patientSex = sexCode === "M" ? "male" : sexCode === "F" ? "female" : undefined;
      lastObservation = null;
      continue;
    }

    if (segId === "PV1") {
      visitPresent = true;
      const cls = splitUnescapedComponents(getField(fields, 2), encoding)[0]?.trim();
      patientClass = cls || undefined;
      lastObservation = null;
      continue;
    }

    if (segId === "OBR") {
      const obr4 = splitUnescapedComponents(getField(fields, 4), encoding);
      const obrDate = parseHl7Timestamp(
        splitUnescapedComponents(getField(fields, 7), encoding)[0] ||
          splitUnescapedComponents(getField(fields, 22), encoding)[0] ||
          "",
      );
      if (patientAge === undefined && dobParts.year && obrDate.year) {
        patientAge = computeAgeYears(dobParts, obrDate);
      }
      currentOrder = {
        setId: unescapeHl7(getField(fields, 1), encoding).trim() || undefined,
        placerOrderNumber:
          splitUnescapedComponents(getField(fields, 2), encoding)[0]?.trim() || undefined,
        fillerOrderNumber:
          splitUnescapedComponents(getField(fields, 3), encoding)[0]?.trim() || undefined,
        universalServiceId: {
          code: obr4[0]?.trim() || undefined,
          text: obr4[1]?.trim() || undefined,
          codingSystem: obr4[2]?.trim() || undefined,
        },
        observationDateTime: obrDate.iso ?? mshDate.iso,
        resultStatus: unescapeHl7(getField(fields, 25), encoding).trim() || undefined,
        notes: [],
        observations: [],
      };
      orders.push(currentOrder);
      lastObservation = null;
      continue;
    }

    if (segId === "NTE") {
      const noteText = splitRepetitions(getField(fields, 3), encoding)
        .map((rep) => unescapeHl7(rep, encoding).trim())
        .filter(Boolean)
        .join("\n");
      if (noteText) {
        if (lastObservation) lastObservation.notes.push(noteText);
        else if (currentOrder) currentOrder.notes.push(noteText);
      }
      continue;
    }

    if (segId === "OBX") {
      if (!currentOrder) {
        throw new Hl7ParseError(
          "OBX_WITHOUT_OBR",
          `OBX segment at index ${idx} appeared without a preceding OBR segment`,
        );
      }

      const setId = unescapeHl7(getField(fields, 1), encoding).trim() || undefined;
      const valueType = unescapeHl7(getField(fields, 2), encoding).trim().toUpperCase();
      const resultStatus =
        unescapeHl7(getField(fields, 11), encoding).trim().toUpperCase() || undefined;

      const obx3Comps = splitUnescapedComponents(getField(fields, 3), encoding);
      const identifier: Hl7ObservationIdentifier = {
        code: obx3Comps[0]?.trim() || undefined,
        text: obx3Comps[1]?.trim() || undefined,
        codingSystem: obx3Comps[2]?.trim() || undefined,
        altCode: obx3Comps[3]?.trim() || undefined,
        altText: obx3Comps[4]?.trim() || undefined,
        altCodingSystem: obx3Comps[5]?.trim() || undefined,
      };
      const testName =
        identifier.text || identifier.altText || identifier.code || identifier.altCode || "";
      if (!testName && resultStatus !== "X" && resultStatus !== "D") {
        throw new Hl7ParseError(
          "MISSING_OBSERVATION_IDENTIFIER",
          `OBX segment at index ${idx} is missing an OBX-3 observation identifier`,
        );
      }

      const sourceCode = parseSourceCode(identifier);
      const { rawValue, rawValues, numericValue } = parseObxValue(
        getField(fields, 5),
        valueType,
        encoding,
      );

      const obx6Comps = splitUnescapedComponents(getField(fields, 6), encoding);
      const rawUnit = (obx6Comps[0] || obx6Comps[1] || "").trim() || undefined;

      const rawRefText = unescapeHl7(getField(fields, 7), encoding).trim() || undefined;
      const parsedRange = rawRefText ? parsePrintedRange(rawRefText) : null;
      const refMin =
        parsedRange && (parsedRange.kind === "interval" || parsedRange.kind === "above")
          ? parsedRange.min
          : undefined;
      const refMax =
        parsedRange && (parsedRange.kind === "interval" || parsedRange.kind === "below")
          ? parsedRange.max
          : undefined;

      const { abnormalFlags, flag, printedCritical } = mapAbnormalFlags(
        getField(fields, 8),
        encoding,
      );

      const obxDate = parseHl7Timestamp(
        splitUnescapedComponents(getField(fields, 14), encoding)[0] ?? "",
      );
      const observationDateTime = obxDate.iso ?? currentOrder.observationDateTime ?? mshDate.iso;

      const isActiveNumeric =
        numericValue !== undefined &&
        testName.length > 0 &&
        resultStatus !== "X" &&
        resultStatus !== "D";

      const orderCode = currentOrder.universalServiceId.code;
      const orderName =
        currentOrder.universalServiceId.text || currentOrder.universalServiceId.code;

      const extractedLab: Hl7ExtractedLab | undefined = isActiveNumeric
        ? {
            test: testName.slice(0, 160),
            value: numericValue,
            ...(rawUnit ? { unit: rawUnit.slice(0, 40) } : {}),
            ...(refMin !== undefined ? { refMin } : {}),
            ...(refMax !== undefined ? { refMax } : {}),
            ...(rawRefText ? { refText: rawRefText.slice(0, 200) } : {}),
            ...(flag ? { flag } : {}),
            ...(patientAge !== undefined ? { patientAge } : {}),
            ...(patientSex ? { patientSex } : {}),
            ...(printedCritical ? { printedCritical: true } : {}),
            ...(observationDateTime ? { reportDate: observationDateTime.slice(0, 40) } : {}),
            source: "hl7",
            ...(sendingFacility ? { sourceLab: sendingFacility.slice(0, 160) } : {}),
            ...(options.sourceCountry ? { sourceCountry: options.sourceCountry.slice(0, 80) } : {}),
            rawValue,
            ...(rawUnit ? { rawUnit } : {}),
            ...(rawRefText ? { rawRefText } : {}),
            ...(sourceCode ? { sourceCode } : {}),
            abnormalFlags,
            ...(resultStatus ? { resultStatus } : {}),
            valueType,
            ...(orderCode ? { orderCode } : {}),
            ...(orderName ? { orderName } : {}),
          }
        : undefined;

      const observation: ParsedHl7Observation = {
        ...(setId ? { setId } : {}),
        valueType,
        identifier,
        ...(sourceCode ? { sourceCode } : {}),
        testName,
        rawValue,
        rawValues,
        ...(numericValue !== undefined ? { numericValue } : {}),
        ...(rawUnit ? { rawUnit } : {}),
        ...(rawRefText ? { rawRefText } : {}),
        ...(refMin !== undefined ? { refMin } : {}),
        ...(refMax !== undefined ? { refMax } : {}),
        abnormalFlags,
        ...(flag ? { flag } : {}),
        ...(printedCritical ? { printedCritical: true } : {}),
        ...(resultStatus ? { resultStatus } : {}),
        ...(observationDateTime ? { observationDateTime } : {}),
        ...(orderCode ? { orderCode } : {}),
        ...(orderName ? { orderName } : {}),
        notes: [],
        ...(extractedLab ? { extractedLab } : {}),
      };

      currentOrder.observations.push(observation);
      observations.push(observation);
      lastObservation = observation;
      continue;
    }

    // Other valid HL7 v2 segments (e.g., ORC, SPM, TQ1, NK1, SFT) are accepted
    // without failing while keeping observation focus reset for NTE scoping.
    lastObservation = null;
  }

  const extractedLabs = observations
    .map((obs) => obs.extractedLab)
    .filter((lab): lab is Hl7ExtractedLab => lab !== undefined);

  return {
    encoding,
    msh: {
      ...(sendingApplication ? { sendingApplication } : {}),
      ...(sendingFacility ? { sendingFacility } : {}),
      ...(receivingApplication ? { receivingApplication } : {}),
      ...(receivingFacility ? { receivingFacility } : {}),
      ...(mshDate.iso ? { messageDateTime: mshDate.iso } : {}),
      messageType: `${msgCode}^${triggerEvent}`,
      ...(messageControlId ? { messageControlId } : {}),
      ...(processingId ? { processingId } : {}),
      ...(versionId ? { versionId } : {}),
    },
    patient: {
      hasPatientId,
      ...(patientSex ? { patientSex } : {}),
      ...(patientAge !== undefined ? { patientAge } : {}),
    },
    visit: {
      present: visitPresent,
      ...(patientClass ? { patientClass } : {}),
    },
    orders,
    observations,
    extractedLabs,
  };
}

/**
 * Convenience helper returning `ExtractedLab`-compatible rows ready for
 * `normalizeLabs(labs)` from `src/lib/labs.ts`.
 */
export function hl7OruToExtractedLabs(
  raw: string,
  options: ParseHl7Options = {},
): Hl7ExtractedLab[] {
  return parseHl7OruR01(raw, options).extractedLabs;
}
