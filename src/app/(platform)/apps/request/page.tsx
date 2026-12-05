import { getCtx } from "@/server/context";
import { SubmitButton } from "@/components/pending";
import { requestToolAction } from "@/server/apps/actions";
import { PageHeader } from "@/components/platform";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export default async function RequestToolPage({ searchParams }: { searchParams: Promise<{ sent?: string }> }) {
  const ctx = await getCtx();
  const { sent } = await searchParams;
  return (
    <>
      <PageHeader title="Request a tool" scope={`Ask the ${ctx.tenant.name} corporate team for a tool. They can build it in minutes.`} />
      <Card className="max-w-2xl gap-0 p-5 shadow-none">
        {sent ? <p className="text-sm">Thanks, your request was sent to the corporate team.</p> : (
          <form action={requestToolAction} className="flex flex-col gap-3">
            <label className="text-[13px] font-medium" htmlFor="title">What do you need?</label>
            <Input id="title" name="title" required placeholder="e.g. See competitors near my store" className="bg-background" />
            <label className="text-[13px] font-medium" htmlFor="body">Details (optional)</label>
            <Textarea id="body" name="body" rows={4} className="bg-background" placeholder="What decisions would it help you make?" />
            <div><SubmitButton className="bg-brand text-white hover:bg-brand/90" pendingLabel="Sending…">Send request</SubmitButton></div>
          </form>
        )}
      </Card>
    </>
  );
}
