import { GroupOrder } from "@/components/group-order";
import { Logo } from "@/components/icons";
import { getDb } from "@/lib/db";
import { groupView } from "@/lib/domain/group";
import { TwiggyError } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const metadata = { title: "Join a group order on Twiggy", robots: { index: false } };

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const view = await groupView(await getDb(), code, null).catch((e: unknown) => { if (e instanceof TwiggyError) return null; throw e; });
  if (view) return <GroupOrder code={code} initial={view} />;
  return <main className="group"><Logo /><h1>This group order has ended</h1><p>Ask your friend for a new link.</p><a className="button button-primary" href="/">Order your own food</a></main>;
}
