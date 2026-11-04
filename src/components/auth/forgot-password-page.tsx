import { fetchWithTimeout } from '@/lib/api-client'
'use client'

import { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { toast } from 'sonner'
import { z } from 'zod'
import { Mail, Zap, ArrowLeft, CheckCircle2 } from 'lucide-react'

import { useAppStore } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from '@/components/ui/card'

const forgotSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
})

type ForgotForm = z.infer<typeof forgotSchema>

const container = {
  hidden: { opacity: 0, y: 20 },
  show: {
    opacity: 1,
    y: 0,
    transition: { staggerChildren: 0.07, ease: 'easeOut' as const },
  },
}

const item = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.4, ease: 'easeOut' as const } },
}

export default function ForgotPasswordPage() {
  const navigate = useAppStore((s) => s.navigate)

  const [form, setForm] = useState<ForgotForm>({ email: '' })
  const [error, setError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isSuccess, setIsSuccess] = useState(false)

  const handleChange = (value: string) => {
    setForm({ email: value })
    if (error) setError(null)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    const result = forgotSchema.safeParse(form)
    if (!result.success) {
      setError(result.error.issues[0].message)
      return
    }

    setIsSubmitting(true)

    try {
      const res = await fetchWithTimeout('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.email, action: 'forgot-password' }),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(json.error || 'Failed to send reset link')
      }

      setIsSubmitting(false)
      setIsSuccess(true)
      toast.success('Reset link sent!')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send reset link')
      setIsSubmitting(false)
      return
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 px-4 py-12">
      {/* Subtle background pattern */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute left-1/2 -translate-x-1/2 -top-40 h-[500px] w-[500px] rounded-full bg-emerald-100/50 blur-3xl" />
        <div
          className="absolute inset-0 opacity-[0.03]"
          style={{
            backgroundImage:
              'radial-gradient(circle at 1px 1px, rgb(0 0 0 / 0.3) 1px, transparent 0)',
            backgroundSize: '32px 32px',
          }}
        />
      </div>

      <motion.div
        className="relative z-10 w-full max-w-md"
        variants={container}
        initial="hidden"
        animate="show"
      >
        {/* Branding */}
        <motion.div className="mb-8 text-center" variants={item}>
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-600 shadow-lg shadow-emerald-600/25">
            <Zap className="size-7 text-white" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            FlowPilot
          </h1>
        </motion.div>

        {/* Card */}
        <motion.div variants={item}>
          <Card className="border-slate-200/80 bg-white/80 shadow-xl shadow-slate-900/5 backdrop-blur-sm">
            <AnimatePresence mode="wait">
              {!isSuccess ? (
                <motion.div
                  key="form"
                  initial={{ opacity: 0, x: 0 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.3 }}
                >
                  <CardHeader className="pb-0">
                    <h2 className="text-lg font-semibold text-slate-900">
                      Forgot your password?
                    </h2>
                    <p className="text-sm text-slate-500">
                      No worries. Enter your email and we&apos;ll send you a
                      reset link.
                    </p>
                  </CardHeader>

                  <CardContent className="pt-4">
                    <form onSubmit={handleSubmit} className="space-y-4">
                      <div className="space-y-2">
                        <Label htmlFor="email" className="text-slate-700">
                          Email
                        </Label>
                        <div className="relative">
                          <Mail className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                          <Input
                            id="email"
                            type="email"
                            placeholder="you@company.com"
                            className="border-slate-200 bg-slate-50/50 pl-10 focus-visible:ring-emerald-500/20 focus-visible:border-emerald-500"
                            value={form.email}
                            onChange={(e) => handleChange(e.target.value)}
                            disabled={isSubmitting}
                          />
                        </div>
                        {error && (
                          <p className="text-xs text-red-500">{error}</p>
                        )}
                      </div>

                      <Button
                        type="submit"
                        className="w-full bg-emerald-600 text-white hover:bg-emerald-700 focus-visible:ring-emerald-500/30 shadow-md shadow-emerald-600/20"
                        disabled={isSubmitting}
                      >
                        {isSubmitting ? (
                          <motion.div
                            className="size-4 rounded-full border-2 border-white/30 border-t-white"
                            animate={{ rotate: 360 }}
                            transition={{
                              duration: 0.8,
                              repeat: Infinity,
                              ease: 'linear',
                            }}
                          />
                        ) : (
                          <Mail className="size-4" />
                        )}
                        {isSubmitting
                          ? 'Sending...'
                          : 'Send Reset Link'}
                      </Button>
                    </form>
                  </CardContent>

                  <CardFooter className="justify-center pb-6">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-700 transition-colors"
                      onClick={() => navigate('login')}
                    >
                      <ArrowLeft className="size-3.5" />
                      Back to sign in
                    </button>
                  </CardFooter>
                </motion.div>
              ) : (
                <motion.div
                  key="success"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.3 }}
                >
                  <CardHeader className="pb-0">
                    <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50">
                      <CheckCircle2 className="size-7 text-emerald-600" />
                    </div>
                    <h2 className="text-center text-lg font-semibold text-slate-900">
                      Check your email
                    </h2>
                    <p className="text-center text-sm text-slate-500">
                      We&apos;ve sent a password reset link to{' '}
                      <span className="font-medium text-slate-700">
                        {form.email}
                      </span>
                    </p>
                  </CardHeader>

                  <CardContent className="pt-2">
                    <p className="text-center text-xs text-slate-400">
                      Didn&apos;t receive the email? Check your spam folder or{' '}
                      <button
                        type="button"
                        className="font-medium text-emerald-600 hover:text-emerald-700 transition-colors"
                        onClick={() => {
                          setIsSuccess(false)
                          setForm({ email: '' })
                        }}
                      >
                        try another email
                      </button>
                      .
                    </p>
                  </CardContent>

                  <CardFooter className="justify-center pb-6">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-700 transition-colors"
                      onClick={() => navigate('login')}
                    >
                      <ArrowLeft className="size-3.5" />
                      Back to sign in
                    </button>
                  </CardFooter>
                </motion.div>
              )}
            </AnimatePresence>
          </Card>
        </motion.div>
      </motion.div>
    </div>
  )
}
