import Link from "next/link";

export default function NotFound() {
  return (
    <div className="py-24 text-center">
      <h1 className="text-xl font-semibold">Not found</h1>
      <p className="mt-2 text-sm text-ink-2">This page doesn&apos;t exist, or it belongs to a location you don&apos;t have access to.</p>
      <Link href="/dashboard" className="mt-4 inline-block text-sm underline">Go to dashboard</Link>
    </div>
  );
}
