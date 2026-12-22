import { isFinal } from "@/lib/domain/lifecycle";
import { trackOrder } from "@/lib/domain/orders";
import { userRoute } from "@/lib/http";
import { sse } from "@/lib/sse";

export const maxDuration = 300;
const POLL_MS = 1500;

/** Pushes the order each time its status changes, until it is final. EventSource reconnects by itself if a host cuts the stream. */
export const GET = userRoute(async ({ request, db, user, params }) => {
  await trackOrder(db, user, params.id); // 404 before the stream opens
  return sse(request, async (send, signal) => {
    let last = "";
    const until = Date.now() + (maxDuration - 20) * 1000;
    while (!signal.aborted && Date.now() < until) {
      const order = await trackOrder(db, user, params.id);
      if (order.status !== last) send({ type: "order", order });
      last = order.status;
      if (isFinal(order.status)) return;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  });
});
