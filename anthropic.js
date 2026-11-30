export function anthropicClient(apiKey, model = "claude-sonnet-5-5") {
  return async ({ system, messages, tools, toolChoice, signal }) => {
    if (!apiKey) throw new Error("Set ANTHROPIC_API_KEY in the workspace .env file and restart the agent.");
    let response;
    try {
      response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "anthropic-version": "2023-06-01",
          "x-api-key": apiKey
        },
        body: JSON.stringify({
          model, max_tokens: 4096, system, messages, tools,
          ...(toolChoice ? { tool_choice: toolChoice } : {})
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(65000)])
      });
    } catch (error) {
      const causes = [error, error.cause, ...(error.cause?.errors ?? [])];
      if (causes.some(cause => cause?.code === "EACCES" || cause?.code === "EPERM")) {
        throw new Error("Network policy blocked the agent from connecting to api.anthropic.com on port 443. Anthropic did not receive the request.");
      }
      if (causes.some(cause => cause?.name === "TimeoutError" || cause?.code === "UND_ERR_CONNECT_TIMEOUT")) {
        throw new Error("The connection to api.anthropic.com timed out. Try again or check outbound HTTPS access.");
      }
      throw new Error("Could not reach api.anthropic.com. Check outbound HTTPS access and try again.");
    }
    if (!response.ok) {
      await response.body?.cancel();
      const hints = {
        400: "Check the configured model and whether web search is enabled for the Anthropic workspace.",
        401: "Check ANTHROPIC_API_KEY in the workspace .env file.",
        403: "Check Anthropic API access and web search settings for the workspace.",
        404: "Check the ANTHROPIC_MODEL setting and model availability.",
        429: "Wait briefly and retry, or check the Anthropic API usage limits."
      };
      throw new Error(`Anthropic returned HTTP ${response.status}. ${hints[response.status] ?? "Try again shortly."}`);
    }
    return response.json();
  };
}
