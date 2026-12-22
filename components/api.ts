import type { GenieEvent } from "@/lib/genie/types";

/** JSON request that throws the server's own message, which is written for people. */
export async function api<T>(path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(path, { method, headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    .catch(() => { throw new Error("You seem to be offline. Check the connection and try again."); });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message ?? "Something went wrong. Try again.");
  return data as T;
}

/** Sends one message to Genie and hands over events as they arrive. */
export async function askGenie(body: { message: string; confirmation_id?: string }, onEvent: (e: GenieEvent) => void) {
  const res = await fetch("/api/genie", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .catch(() => { throw new Error("You seem to be offline. Check the connection and try again."); });
  if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error?.message ?? "Genie didn't answer. Try again.");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop()!;
    for (const chunk of chunks) if (chunk.startsWith("data: ")) onEvent(JSON.parse(chunk.slice(6)));
  }
}
