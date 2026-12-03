const endpoint = process.env.NYANINJA_HEALTH_URL || "https://nyaninja.cryptchat.chat/health";
const expected = new URL("https://nyaninja.cryptchat.chat/health");
const target = new URL(endpoint);
if (target.origin !== expected.origin || target.pathname !== expected.pathname) {
  throw new Error("PRODUCTION_HEALTH_URL_NOT_ALLOWED");
}

let lastFailure = "no response";
for (let attempt = 1; attempt <= 18; attempt++) {
  try {
    const response = await fetch(target, { signal: AbortSignal.timeout(5_000) });
    const body = await response.json().catch(() => null);
    if (response.ok && body?.ok === true && body?.service === "nyaninja-repair-control") {
      console.log(JSON.stringify({
        status: "passed",
        endpoint: target.href,
        httpStatus: response.status,
        service: body.service,
        attempts: attempt
      }));
      process.exit(0);
    }
    lastFailure = "HTTP " + response.status + " with unexpected health payload";
  } catch (error) {
    lastFailure = String(error?.message ?? error).slice(0, 180);
  }
  if (attempt < 18) await new Promise(resolve => setTimeout(resolve, 5_000));
}
throw new Error("PRODUCTION_HEALTH_SMOKE_FAILED: " + lastFailure);
