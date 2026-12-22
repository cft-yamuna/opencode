import { expect, test } from "bun:test"
import { parse } from "jsonc-parser"
import { migrateCraftech360Models } from "../../src/config/craftech360-migration"

test("removes entire retired company catalogs and their model references while preserving unrelated JSONC", () => {
  const source = `{
    // Keep this setting and its comment.
    "theme": "dark",
    "providers": {
      "sinorouter": { "models": { "unknown-old-model": {}, "another-old-model": {} } },
      "different-company-id": { "name": "Craftech360 AI", "models": { "undocumented": {} } },
      "personal": { "name": "Personal", "models": { "keep": {} } }
    },
    "provider": {
      "middleware": { "options": { "baseURL": "https://ai.craftech360.com/v1" }, "models": { "old": {} } }
    },
    "model": "sinorouter/unknown-old-model",
    "small_model": "middleware/old",
    "enabled_providers": ["sinorouter", "personal"],
    "disabled_providers": ["middleware", "another-personal"],
    "agents": {
      "coding": { "model": { "providerID": "different-company-id", "model": "undocumented" }, "description": "Keep me" }
    }
  }`
  const migrated = migrateCraftech360Models(source)
  expect(parse(migrated)).toEqual({
    theme: "dark",
    providers: { personal: { name: "Personal", models: { keep: {} } } },
    provider: {},
    enabled_providers: ["personal", "craftech360", "opencode"],
    disabled_providers: ["another-personal"],
    agents: { coding: { description: "Keep me" } },
  })
  expect(migrated).toContain("// Keep this setting and its comment.")
  expect(migrateCraftech360Models(migrated)).toBe(migrated)
})

test("restores native OpenCode models for an already-migrated company allowlist", () => {
  const source = '{"enabled_providers":["craftech360"]}'
  const migrated = migrateCraftech360Models(source)
  expect(parse(migrated)).toEqual({ enabled_providers: ["craftech360", "opencode"] })
  expect(migrateCraftech360Models(migrated)).toBe(migrated)
})

test("removes legacy middleware selections even when their provider definition lives in another file", () => {
  const source = '{"model":"middleware/retired-model","enabled_providers":["middleware"]}'
  expect(parse(migrateCraftech360Models(source))).toEqual({ enabled_providers: ["craftech360", "opencode"] })
})
