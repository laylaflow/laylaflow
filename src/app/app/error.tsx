'use client'

export default function AppSegmentError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main role="alert" className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <section className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold text-slate-900">LaylaFlow could not load this page</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">An unexpected application error occurred. No internal error details are shown here.</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="button" onClick={reset} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white">Try again</button>
          <a href="/app" className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700">Return to dashboard</a>
        </div>
      </section>
    </main>
  )
}
