'use client'

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <main role="alert" className="flex min-h-screen items-center justify-center bg-slate-50 p-6 font-sans text-slate-900">
          <section className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <h1 className="text-xl font-semibold">LaylaFlow could not render the application</h1>
            <p className="mt-2 text-sm leading-6 text-slate-600">A rendering error occurred. Internal details have been withheld.</p>
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" onClick={reset} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white">Try again</button>
              <a href="/" className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700">Open public site</a>
            </div>
          </section>
        </main>
      </body>
    </html>
  )
}
