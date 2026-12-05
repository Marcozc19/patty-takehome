import "dotenv/config";
import { client as sql } from "../src/db";
import { markReceived } from "../src/server/data/purchases";
import { replyToReview } from "../src/server/data/reviews";
async function ctxFor(id: number) {
  const [u] = await sql`select * from users where id = ${id}`;
  const locs = await sql`select * from locations where tenant_id = ${u.tenant_id} ${u.role !== "corporate" ? sql`and id = ${u.location_id}` : sql``}`;
  return { user: { id: u.id }, tenantId: u.tenant_id, role: u.role, locationIds: locs.map((l) => l.id), locations: [] } as any;
}
const attempt = async (label: string, fn: () => Promise<unknown>) => {
  try { await fn(); console.log("ALLOWED ", label); } catch (e) { console.log("REJECTED", label, "→", (e as Error).message); }
};
(async () => {
  const mei = await ctxFor(3), hannah = await ctxFor(6);
  const [own] = await sql`select id from purchase_orders where location_id = 2 and status = 'ordered' limit 1`;
  const [other] = await sql`select id from purchase_orders where location_id = 1 and status = 'ordered' limit 1`;
  const [ownRev] = await sql`select id from reviews where location_id = 2 and reply is null limit 1`;
  const [otherRev] = await sql`select id from reviews where location_id = 1 and reply is null limit 1`;
  await attempt(`GM Downtown marks own PO ${own.id} received`, () => markReceived(mei, own.id));
  await attempt(`GM Downtown marks Santana Row PO ${other.id} received`, () => markReceived(mei, other.id));
  await attempt(`Green Bowl corporate marks Taco Fiesta PO ${other.id}`, () => markReceived(hannah, other.id));
  await attempt(`GM Downtown replies to own review ${ownRev.id}`, () => replyToReview(mei, ownRev.id, "Thanks!"));
  await attempt(`GM Downtown replies to Santana Row review ${otherRev.id}`, () => replyToReview(mei, otherRev.id, "Thanks!"));
  // restore the two allowed writes so the demo data stays untouched
  await sql`update purchase_orders set status = 'ordered', received_at = null where id = ${own.id}`;
  await sql`update reviews set reply = null, replied_at = null, replied_by = null where id = ${ownRev.id}`;
  await sql.end();
})();
