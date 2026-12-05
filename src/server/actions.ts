"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCtx, USER_COOKIE } from "./context";
import { replyToReview } from "./data/reviews";
import { markReceived } from "./data/purchases";

export async function switchUser(formData: FormData) {
  const uid = String(formData.get("uid") ?? "");
  (await cookies()).set(USER_COOKIE, uid, { path: "/", httpOnly: true, sameSite: "lax" });
  redirect("/dashboard");
}

export async function replyAction(formData: FormData) {
  const ctx = await getCtx();
  await replyToReview(ctx, Number(formData.get("reviewId")), String(formData.get("reply") ?? ""));
  revalidatePath("/reviews");
  revalidatePath("/dashboard");
}

export async function markReceivedAction(formData: FormData) {
  const ctx = await getCtx();
  await markReceived(ctx, Number(formData.get("poId")));
  revalidatePath("/purchases");
  revalidatePath("/dashboard");
}
