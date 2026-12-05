import type { Manifest } from "@/server/apps/manifest";
import type { AppRun } from "@/server/apps/runs";
import { describeInput, type InputValue } from "@/server/apps/inputs";
import { ROLE_LABEL, type Role } from "@/server/context";
import { Section, Flag, EmptyState, th, td } from "@/components/platform";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { date, int } from "@/lib/format";

const when = (d: Date | string) => date(d, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const ROLE_ONE: Record<Role, string> = { corporate: "Corporate", gm: "General manager", agm: "Assistant GM", kitchen_manager: "Kitchen manager" };

/**
 * Run history for one app: every time it was opened, by whom, with what inputs, and how it went.
 * Corporate sees the whole organization's runs; location staff see their own.
 */
export function AppRuns({ runs, total, manifest, everyone }: { runs: AppRun[]; total: number; manifest: Manifest; everyone: boolean }) {
  const chosen = (r: AppRun) => manifest.inputs
    .filter((d) => r.inputs[d.key] !== undefined && r.inputs[d.key] !== null && r.inputs[d.key] !== "")
    .map((d) => `${d.label}: ${describeInput(d, r.inputs[d.key] as InputValue)}`);
  return (
    <Section title="Run history"
      description={everyone ? "Every time someone in your organization opened this app." : "Every time you opened this app."}
      aside={total > runs.length ? <span className="text-xs text-ink-3">Latest {runs.length} of {int(total)}</span> : undefined}>
      {runs.length === 0 ? <EmptyState>No runs yet. The first one appears here after the app is opened.</EmptyState> : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={th}>When</TableHead>
              {everyone && <TableHead className={th}>Who</TableHead>}
              <TableHead className={th}>Inputs</TableHead>
              <TableHead className={th}>Version</TableHead>
              <TableHead className={`${th} text-right`}>Calls</TableHead>
              <TableHead className={th}>Result</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.map((r) => {
              const inputs = chosen(r);
              return (
                <TableRow key={r.id}>
                  <TableCell className={`${td} whitespace-nowrap`}>{when(r.startedAt)}</TableCell>
                  {everyone && (
                    <TableCell className={td}>
                      <div className="font-medium">{r.userName}</div>
                      <div className="text-xs text-ink-3">
                        {ROLE_ONE[r.userRole as Role] ?? ROLE_LABEL[r.userRole as Role] ?? r.userRole}{r.location ? `, ${r.location}` : ""}
                        {r.viewedBy ? ` (viewed by ${r.viewedBy})` : ""}
                      </div>
                    </TableCell>
                  )}
                  <TableCell className={`${td} max-w-[320px] text-ink-2`}>{inputs.length ? inputs.join(" · ") : "Defaults"}</TableCell>
                  <TableCell className={`${td} whitespace-nowrap`}>
                    v{r.version}{r.preview && <span className="ml-1.5"><Flag tone="muted">Draft</Flag></span>}
                  </TableCell>
                  <TableCell className={`${td} text-right tabular-nums`}>{int(r.calls)}</TableCell>
                  <TableCell className={td}>
                    {r.errors > 0
                      ? <span title={r.lastError ?? undefined}><Flag tone="warn">{r.errors === 1 ? "1 call refused" : `${r.errors} calls refused`}</Flag></span>
                      : r.calls > 0 ? <Flag tone="pos">OK</Flag> : <Flag tone="muted">Opened</Flag>}
                    {r.errors > 0 && r.lastError && <div className="mt-1 max-w-[280px] text-xs text-ink-3">{r.lastError}</div>}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}
