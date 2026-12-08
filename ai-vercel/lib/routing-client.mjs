const endpoint = "https://pongbot-drill-generator.vercel.app/api/routing";

export async function routingCall(token, action, feature, payload = {}, timeout = 2500, fetcher = fetch) {
  if (!token) throw new Error("routing_not_configured");
  const response = await fetcher(endpoint, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(timeout),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ action, feature, ...payload }),
  });
  let data = null;
  try { data = await response.json(); }
  catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") throw error;
    throw Object.assign(new Error(response.ok ? "routing_invalid_response" : "routing_unavailable"), { status: response.status });
  }
  if (!response.ok) {
    const reason = typeof data?.error === "string" && /^[a-z0-9_]{1,60}$/i.test(data.error)
      ? data.error : "routing_unavailable";
    throw Object.assign(new Error(reason), { status: response.status });
  }
  return data;
}
