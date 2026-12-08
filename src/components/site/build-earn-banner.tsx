import Link from 'next/link'

/**
 * "Build & Earn" ecosystem banner: the card that sits right above the footer
 * on the landing page and invites developers into the Builder Program and
 * partners into the investor pipeline.
 */
export function BuildEarnBanner() {
  return (
    <section aria-labelledby="build-earn-heading" className="mx-auto max-w-6xl px-4 pb-16">
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-violet-950 via-indigo-950 to-slate-950 p-8 sm:p-12">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgba(139,92,246,0.25),transparent_55%)]" aria-hidden />
        <div className="relative flex flex-col gap-8 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-300">Builder program</p>
            <h2 id="build-earn-heading" className="mt-3 text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Build on LaylaFlow. Get paid.
            </h2>
            <p className="mt-3 text-slate-300">
              Ship paid workflow templates, AI employee desk packs and MCP connectors. Earn revenue share on every install,
              or take a paid integration bounty. Approved by a person, paid like a product.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-4">
              <Link
                href="/builders"
                className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-6 py-3 font-semibold text-white shadow-lg shadow-violet-500/30 transition-all hover:from-violet-500 hover:to-indigo-500"
              >
                Join the Builder Program
              </Link>
              <Link
                href="/invest"
                className="rounded-xl border border-violet-400/30 bg-white/5 px-6 py-3 font-medium text-violet-200 backdrop-blur transition-all hover:bg-white/10"
              >
                Partner &amp; invest
              </Link>
            </div>
          </div>
          <ul className="grid shrink-0 gap-3 text-sm text-slate-300 lg:w-80">
            <li className="rounded-2xl border border-violet-400/20 bg-white/5 px-4 py-3 backdrop-blur">
              Revenue share on paid templates and AI employee desks
            </li>
            <li className="rounded-2xl border border-violet-400/20 bg-white/5 px-4 py-3 backdrop-blur">
              Paid bounties for integrations and MCP connectors
            </li>
            <li className="rounded-2xl border border-violet-400/20 bg-white/5 px-4 py-3 backdrop-blur">
              Public credit: your name on every template you build
            </li>
          </ul>
        </div>
      </div>
    </section>
  )
}
