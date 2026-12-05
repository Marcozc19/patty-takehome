# Code structure (a skeleton, not an app: every name below is a placeholder; write the real thing for the request)

File layout (keep it this small; add a file only when one gets long):
  App.tsx                 root: reads inputs and context, picks the view by role, composes the sections
  components/<View>.tsx   one file per main section of the screen
  lib/<logic>.ts          pure functions: calculations, formatting, the calls to outside services

App.tsx outline:
  import { platform } from "@platform/sdk";
  import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

  export default function App() {
    const { user, locations } = platform.context;
    const isCorporate = user.role === "corporate";
    // 1. read what the person chose:        platform.inputs.<key>
    // 2. read the fixed rules:              platform.settings.<key>
    // 3. load data with the hooks below; show <Skeleton /> while loading and a plain sentence on error
    // 4. answer first, then how it was worked out, then details
    return <div className="space-y-4">{/* sections */}</div>;
  }

# How each SDK call is used (shapes only)

Read platform data (already limited to what this person may see):
  const { data, loading, error } = useData("<resource>", { from, to, locationId });

Inputs chosen per run and rules fixed by corporate:
  const month = platform.inputs.<monthKey> as string;                 // "YYYY-MM"
  const place = platform.inputs.<locationKey> as PlaceInput;          // { locationId, name, lat, lng }
  const rate = Number(platform.settings.<key>);                       // or platform.settingsFor(locationId).<key>

The app's own records (collection declared in the manifest):
  type Item = { <field>: string; <field>: number };
  const { records, reload, collection } = useCollection<Item>("<collection>");
  try { await collection.insert({ ... }); reload(); } catch (e) { setError((e as Error).message); }   // blocked writes reject with a plain message
  await collection.update(record.id, { <field>: <value> });

An outside service through a connection (the key never reaches the app):
  const res = await platform.fetch<{ <shape> }>("<connection>", { path: "<allowed path>", method: "POST", body: { ... }, fieldMask: "<fields>" });
  const isSample = Boolean((res.data as { _mock?: boolean })._mock);   // say so on screen when true

AI with a saved answer shape (declared in the manifest under aiOutputs):
  type Result = { <section>: string; <section>: string[]; anythingElse: string };
  const { data } = await platform.ai.complete<Result>({ prompt: `<facts gathered above>\n<what to produce>\nFocus: ${platform.inputs.focus ?? ""}`, output: "<aiOutputs name>" });
  // on a button press, never on load; then save `data` in a collection so it can be reopened
