// JSON schemas for the structured output of portal-ai's document actions, and
// the severity scale the deviation scan shares with them.
//
// These lived in portal-api and were left behind when the AI actions moved to
// portal-ai (2026-09-16), so every action that named one threw ReferenceError.
// They live here so a function imports what it uses instead of assuming it.
export const SEVERITIES = ["Critical", "High", "Medium", "Low", "Info"];
export const DOCUMENT_DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    proposed_changes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          rationale: { type: "string" },
        },
        required: ["title", "description", "rationale"],
      },
    },
    draft_text: { type: "string" },
    version_hint: { type: "string" },
    file_name_hint: { type: "string" },
  },
  required: ["summary", "proposed_changes", "draft_text", "version_hint", "file_name_hint"],
};
export const STANDARD_META_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    code: { type: "string" },
    title: { type: "string" },
    category: { type: "string" },
    reg_type: { type: "string" },
    jurisdiction: { type: "string" },
    version: { type: "string" },
    effective_date: { type: "string" },
    summary: { type: "string" },
  },
  required: ["code", "title", "category", "reg_type", "jurisdiction", "version", "effective_date", "summary"],
};
export const FILE_META_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: { type: "string" },
    category: { type: "string" },
    version: { type: "string" },
    effective_date: { type: "string" },
    kind: { type: "string" },
    summary: { type: "string" },
  },
  required: ["name", "category", "version", "effective_date", "kind", "summary"],
};
export const COMPONENT_META_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    part_number: { type: "string" },
    oem_number:  { type: "string" },
    name:        { type: "string" },
    type:        { type: "string" },
    description: { type: "string" },
    summary:     { type: "string" },
  },
  required: ["part_number", "oem_number", "name", "type", "description", "summary"],
};
export const FINDINGS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          severity: { type: "string", enum: SEVERITIES },
          title: { type: "string" },
          description: { type: "string" },
          document: { type: "string" },
          standard: { type: "string" },
          recommendation: { type: "string" },
        },
        required: ["severity", "title", "description", "document", "standard", "recommendation"],
      },
    },
  },
  required: ["summary", "findings"],
};
