import { Effect, Schema } from "effect"
import { define } from "@opencode/plugin/effect/plugin"
import { Credential } from "../../credential.js"
import { Integration } from "../../integration.js"
import { IntegrationConnection } from "../../integration/connection.js"
import { Model } from "../../model.js"
import { Provider } from "../../provider.js"
import { ProviderRefresh } from "./refresh.js"
import { Global } from "@opencode/util/global"
import { FSUtil } from "@opencode/util/fs-util"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"

const origin = "https://ai.craftech360.com"
const integrationID = Integration.ID.make("craftech360")
const providerID = Provider.ID.make("craftech360")
const methodID = Integration.MethodID.make("google")
const Device = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri_complete: Schema.String,
  expires_in: Schema.Number,
  interval: Schema.Number,
})
const Token = Schema.Union([
  Schema.Struct({ access_token: Schema.String }),
  Schema.Struct({ error: Schema.String }),
])
const DiscoveredModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  context_length: Schema.optional(Schema.Number),
  top_provider: Schema.optional(Schema.Struct({ max_completion_tokens: Schema.optional(Schema.NullOr(Schema.Number)) })),
  architecture: Schema.Struct({ input_modalities: Schema.Array(Schema.String) }),
  supported_parameters: Schema.Array(Schema.String),
})
type DiscoveredModel = typeof DiscoveredModel.Type
const Models = Schema.Struct({
  source: Schema.Literal("openrouter"),
  stale: Schema.Boolean,
  data: Schema.Array(DiscoveredModel),
})

class InvalidKeyError extends Error {}

function post(path: string, body: object) {
  return Effect.tryPromise(async () => {
    const response = await fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error(`Craftech360 sign-in failed (HTTP ${response.status})`)
    return response.json() as Promise<unknown>
  })
}

export const Craftech360Plugin = define({
  id: "opencode.provider.craftech360",
  effect: Effect.fn(function* (ctx) {
    const global = yield* Global.Service
    const fs = yield* FSUtil.Service
    const active = { connection: yield* ctx.integration.connection.active(integrationID), key: "", stale: false, models: [] as readonly DiscoveredModel[] }

    yield* ctx.integration.transform((editor) => {
      editor.update(integrationID, (integration) => (integration.name = "Craftech360 AI"))
      editor.method.update({
        integrationID,
        method: { id: methodID, type: "oauth", label: "Sign in with Google" },
        authorize: () =>
          Effect.gen(function* () {
            const device = yield* post("/api/auth/device/start", {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Device)))
            const expires = Date.now() + device.expires_in * 1000
            const poll = (): Effect.Effect<Credential.OAuth, unknown> =>
              Effect.gen(function* () {
                yield* Effect.sleep(device.interval * 1000)
                if (Date.now() >= expires) return yield* Effect.fail(new Error("Craftech360 sign-in expired"))
                const token = yield* post("/api/auth/device/token", { device_code: device.device_code }).pipe(
                  Effect.flatMap(Schema.decodeUnknownEffect(Token)),
                )
                if ("access_token" in token)
                  return { type: "oauth" as const, methodID, access: token.access_token, refresh: "", expires: 0 }
                if (token.error === "authorization_pending") return yield* poll()
                return yield* Effect.fail(new Error(`Craftech360 sign-in failed: ${token.error}`))
              })
            return {
              mode: "auto" as const,
              url: device.verification_uri_complete,
              instructions: `Approve code ${device.user_code} in your browser`,
              callback: poll(),
            }
          }),
      })
    })

    const refresh = Effect.fn("Craftech360.refresh")(function* () {
      const connection = yield* ctx.integration.connection.active(integrationID)
      const credential = connection && (yield* ctx.integration.connection.resolve(connection))
      const key = credential?.type === "oauth" ? credential.access : ""
      const cache = path.join(global.cache, `craftech360-openrouter-${createHash("sha256").update(key).digest("hex")}.json`)
      const cached = key
        ? yield* fs.readJson(cache).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Models)), Effect.orElseSucceed(() => undefined))
        : undefined
      const discovery = key
        ? yield* Effect.tryPromise({
            try: async () => {
              const response = await fetch(`${origin}/v1/models`, {
                headers: { Authorization: `Bearer ${key}` },
                signal: AbortSignal.timeout(10_000),
              })
              if (response.status === 401 || response.status === 403) {
                const body: unknown = await response.json().catch(() => undefined)
                const authError = Schema.decodeUnknownOption(
                  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
                )(body)
                if (authError._tag === "Some" && /^(Invalid or missing API key\.|Account disabled\.)/.test(authError.value.error.message))
                  throw new InvalidKeyError("Craftech360 key is no longer valid")
              }
              if (!response.ok) throw new Error(`Craftech360 models failed (HTTP ${response.status})`)
              return response.json() as Promise<unknown>
            },
            catch: (cause) => cause,
          }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Models)),
            Effect.flatMap((result) =>
              Effect.gen(function* () {
                if (result.stale) return { state: "retry" as const, models: cached?.data ?? result.data }
                const temporary = `${cache}.${randomUUID()}.tmp`
                yield* fs.writeJson(temporary, result).pipe(
                  Effect.andThen(fs.rename(temporary, cache)),
                  Effect.ensuring(fs.remove(temporary).pipe(Effect.ignore)),
                  Effect.ignore,
                )
                return { state: "ok" as const, models: result.data }
              }),
            ),
            Effect.catch((cause) =>
              Effect.succeed({
                state: cause instanceof InvalidKeyError ? ("unauthorized" as const) : ("retry" as const),
                models: key === active.key && active.models.length ? active.models : cached?.data ?? [],
              }),
            ),
          )
        : { state: "ok" as const, models: [] }
      if (discovery.state === "retry")
        yield* Effect.logWarning("Could not verify the OpenRouter free-model list. Reload configuration to retry.")
      if (connection && discovery.state !== "retry")
        yield* ctx.integration.connection.status({
          integrationID,
          connection,
          status:
            discovery.state === "unauthorized"
              ? { status: "needs_auth", message: "Sign in to Craftech360 AI again" }
              : undefined,
        })
      const models = discovery.state === "unauthorized" ? [] : discovery.models
      const availableKey = discovery.state === "unauthorized" ? "" : key
      if (
        availableKey === active.key &&
        active.stale === (discovery.state === "retry") &&
        IntegrationConnection.key(connection) === IntegrationConnection.key(active.connection) &&
        JSON.stringify(models) === JSON.stringify(active.models)
      ) return
      active.connection = connection
      active.key = availableKey
      active.stale = discovery.state === "retry"
      active.models = models
      yield* ctx.provider.reload()
    })

    yield* ctx.provider.transform((providers) => {
      if (!active.key) return
      providers.add({
        info: {
          id: providerID,
          integrationID,
          name: active.stale ? "Craftech360 AI (model verification failed — reload to retry)" : "Craftech360 AI (OpenRouter Free)",
          activation: "auto",
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `${origin}/v1`, apiKey: active.key },
        },
        models: active.models.map((model) => {
          const base = Model.Info.default(providerID, Model.ID.make(model.id))
          const tools = model.supported_parameters.includes("tools")
          return {
            ...base,
            name: tools ? model.name : `${model.name} (chat only)`,
            capabilities: { tools, input: model.architecture.input_modalities, output: ["text"] },
            limit: {
              context: model.context_length || base.limit.context,
              output: model.top_provider?.max_completion_tokens || Math.min(base.limit.output, model.context_length || base.limit.context),
            },
          }
        }),
        sourceConnection: active.connection,
      })
    })
    const checked = refresh().pipe(
      Effect.catch((cause) => Effect.logWarning("failed to load Craftech360 models", { cause })),
    )
    yield* checked
    yield* ProviderRefresh.onSwitch(integrationID, checked)
  }),
})
