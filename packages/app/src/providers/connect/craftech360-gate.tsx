import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { createEffect, onCleanup, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { useLanguage } from "@/runtime/i18n/language"
import { useIntegrations } from "@/providers/catalog/integrations"
import { useServerSDK } from "@/runtime/server/client"
import { ServerProvider, useData } from "@/runtime/server/current"
import { useServers } from "@/runtime/server/registry"
import { DialogConnectProvider, useProviderConnectController } from "./dialog"

export function Craftech360Gate() {
  const servers = useServers()
  const sidecar = () => servers.list.find((server) => server.type === "sidecar")

  return (
    <Show when={sidecar()} keyed>
      {(server) => (
        <ServerProvider conn={server}>
          <Craftech360SignIn />
        </ServerProvider>
      )}
    </Show>
  )
}

function Craftech360SignIn() {
  const integrations = useIntegrations(() => undefined)
  const sdk = useServerSDK()
  const data = useData()
  const language = useLanguage()
  const dialog = useDialog()
  const controller = useProviderConnectController()
  const gateID = "craftech360-connect"
  let initialConnectionChecked = false

  const available = () => integrations.list().some((integration) => integration.id === "craftech360")

  const connected = () =>
    integrations.list().some((integration) =>
      integration.id === "craftech360" && Boolean(integration.connections[0] && !integration.connections[0].status),
    )

  const open = () => {
    if (!available() || connected()) return
    controller.select("craftech360")
    void dialog.show(
      () => <DialogConnectProvider defaultLocation standalone controller={controller} />,
      undefined,
      gateID,
    )
  }

  const retry = () => {
    void data.location
      .syncInfo()
      .then(() => data.location.integration.sync(data.location.default()))
      .catch(() => undefined)
  }
  createEffect(() => {
    if (!integrations.ready() || !available()) return
    const signedIn = connected()
    if (!initialConnectionChecked) {
      initialConnectionChecked = true
      // A provider that was already connected when this window opened may have a stale
      // catalog. Fresh sign-ins are refreshed by the provider's credential-switch hook.
      if (signedIn) void sdk.api.location.reload().catch(() => undefined)
    }
    if (signedIn) dialog.close(gateID)
  })
  createEffect(() => {
    if (connected()) return
    const root = document.getElementById("root")
    if (!root) return
    const previous = root.inert
    root.inert = true
    onCleanup(() => {
      root.inert = previous
    })
  })
  onCleanup(() => dialog.close(gateID))

  return (
    <Show when={!connected()}>
      <Portal>
        <div
          data-component="craftech360-sign-in-gate"
          role="dialog"
          aria-modal="true"
          aria-labelledby="craftech360-sign-in-title"
          class="fixed inset-0 z-40 flex items-center justify-center bg-v2-background-bg-base p-6"
        >
          <div class="flex w-full max-w-md flex-col gap-4 rounded-xl border border-v2-border-border-base bg-v2-background-bg-layer-02 p-6 text-v2-text-text-base">
            <h1 id="craftech360-sign-in-title" class="text-18-medium">{language.t("craftech360.signIn.title")}</h1>
            <p class="text-13-regular text-v2-text-text-muted">{language.t("craftech360.signIn.description")}</p>
            <Show
              when={integrations.ready() && available()}
              fallback={
                <>
                  <p role="status" class="text-13-regular text-v2-text-text-muted">
                    {language.t(integrations.ready() ? "craftech360.signIn.unavailable" : "common.loading")}
                  </p>
                  <Button onClick={retry}>{language.t("common.retry")}</Button>
                </>
              }
            >
              <Button onClick={open}>{language.t("craftech360.signIn.button")}</Button>
            </Show>
          </div>
        </div>
      </Portal>
    </Show>
  )
}
