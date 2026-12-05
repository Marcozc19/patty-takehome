import { redirect } from "next/navigation";
import { Sparkles } from "lucide-react";
import { getCtx } from "@/server/context";
import { createAppAction } from "@/server/apps/actions";
import { PageHeader } from "@/components/platform";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { ExampleChips } from "@/components/apps/example-chips";

export default async function NewAppPage() {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") redirect("/apps/request");
  return (
    <>
      <PageHeader title="Build an app" scope="Describe the tool you want. You'll approve a short plan before anything is built." />
      <Card className="max-w-3xl gap-0 p-5 shadow-none">
        <form action={createAppAction} className="flex flex-col gap-3">
          <label htmlFor="prompt" className="text-[13px] font-medium">What should it do, and who is it for?</label>
          <Textarea id="prompt" name="prompt" rows={5} required autoFocus className="bg-background text-[14px]"
            placeholder="e.g. Show our GMs the competitors around their store on a map and compare their menus and prices to ours." />
          <ExampleChips target="prompt" />
          <div><Button type="submit" className="bg-brand text-white hover:bg-brand/90"><Sparkles size={16} /> Start building</Button></div>
        </form>
      </Card>
    </>
  );
}
