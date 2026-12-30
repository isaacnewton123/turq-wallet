export default defineContentScript({
  matches: ["http://*/*", "https://*/*"],
  runAt: "document_start",
  noScriptStartedPostMessage: true,
  async main() {
    if (document.contentType !== "text/html" && document.contentType !== "application/xhtml+xml") {
      return;
    }

    window.addEventListener("message", (event) => {
      if (event.source !== window || !event.data || typeof event.data !== "object") {
        return;
      }
      const data = event.data as {
        channel?: string;
        id?: string;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (
        data.channel !== "turq:inpage->content" ||
        typeof data.id !== "string" ||
        typeof data.method !== "string"
      ) {
        return;
      }

      const targetOrigin = window.location.origin === "null" ? "*" : window.location.origin;

      void browser.runtime
        .sendMessage({
          type: "TURQ_DAPP_RPC",
          method: data.method,
          params: data.params ?? {},
        })
        .then(
          (resp: { ok?: boolean; result?: unknown; error?: { code: number; message: string } }) => {
            window.postMessage(
              {
                channel: "turq:content->inpage",
                id: data.id,
                ok: Boolean(resp?.ok),
                result: resp?.result,
                error: resp?.error,
              },
              targetOrigin,
            );
          },
        )
        .catch((err: unknown) => {
          window.postMessage(
            {
              channel: "turq:content->inpage",
              id: data.id,
              ok: false,
              error: {
                code: -32603,
                message: err instanceof Error ? err.message : "Turq Wallet extension unavailable.",
              },
            },
            targetOrigin,
          );
        });
    });

    browser.runtime.onMessage.addListener((message) => {
      if (!message || typeof message !== "object") return;
      const msg = message as { type?: string; event?: string; data?: unknown };
      if (msg.type === "TURQ_DAPP_EVENT" && typeof msg.event === "string") {
        const targetOrigin = window.location.origin === "null" ? "*" : window.location.origin;
        window.postMessage(
          {
            channel: "turq:content->inpage:event",
            event: msg.event,
            data: msg.data,
          },
          targetOrigin,
        );
      }
    });

    try {
      await injectScript("/inpage.js");
    } catch {
      // Some restricted pages disallow script injection
    }
  },
});
