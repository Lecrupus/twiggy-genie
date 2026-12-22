/** A server-sent event stream. `run` may take as long as it likes; the signal aborts when the browser leaves. */
export function sse(request: Request, run: (send: (event: unknown) => void, signal: AbortSignal) => Promise<void>) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: unknown) => {
        if (!request.signal.aborted) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      try {
        await run(send, request.signal);
      } catch (error) {
        if (!request.signal.aborted) {
          console.error(error);
          send({ type: "error", message: "Something broke on our side. Nothing was ordered. Try again." });
        }
      }
      if (!request.signal.aborted) controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" } });
}
