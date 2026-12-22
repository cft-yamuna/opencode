import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/** Company provider definitions are now supplied by the signed-in integration. */
export function migrateCraftech360Models(text: string) {
  const errors: ParseError[] = []
  const config = record(parse(text, errors, { allowTrailingComma: true }))
  if (errors.length) return text
  // Earlier setup scripts also registered the company provider under "middleware".
  const retired = new Set(["sinorouter", "middleware"])
  const removals: string[][] = []
  for (const section of ["provider", "providers"]) {
    for (const [id, value] of Object.entries(record(config[section]))) {
      const provider = record(value)
      const baseURL = record(provider.settings).baseURL ?? record(provider.options).baseURL
      const company = retired.has(id) || /craftech360|sinorouter/i.test(id + " " + String(provider.name ?? "")) ||
        (typeof baseURL === "string" && /^(https?:\/\/)(ai\.craftech360\.com|token-tracker-k37ff\.ondigitalocean\.app|api\.sinorouter\.ai)(\/|$)/i.test(baseURL))
      if (!company) continue
      retired.add(id)
      removals.push([section, id])
    }
  }
  const obsolete = (value: unknown) => {
    const provider = typeof value === "string" ? value.split("/")[0] : record(value).providerID
    return typeof provider === "string" && retired.has(provider)
  }
  for (const key of ["model", "small_model"]) {
    if (obsolete(config[key])) removals.push([key])
  }
  for (const section of ["agent", "agents", "mode", "command", "commands"]) {
    for (const [id, value] of Object.entries(record(config[section]))) {
      if (obsolete(record(value).model)) removals.push([section, id, "model"])
    }
  }
  let updated = text
  for (const key of removals) {
    updated = applyEdits(updated, modify(updated, key, undefined, { formattingOptions: { tabSize: 2, insertSpaces: true } }))
  }
  for (const key of ["enabled_providers", "disabled_providers"]) {
    const ids = config[key]
    if (!Array.isArray(ids)) continue
    const hasRetired = ids.some((id) => typeof id === "string" && retired.has(id))
    const companyAllowlist = key === "enabled_providers" && ids.includes("craftech360") && !ids.includes("opencode")
    if (!hasRetired && !companyAllowlist) continue
    const remaining = ids.filter((id) => typeof id !== "string" || !retired.has(id))
    if (key === "enabled_providers") remaining.push("craftech360", "opencode")
    updated = applyEdits(updated, modify(updated, [key], [...new Set(remaining)], { formattingOptions: { tabSize: 2, insertSpaces: true } }))
  }
  return updated
}
