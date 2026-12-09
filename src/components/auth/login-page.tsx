'use client'

import { useState } from 'react'
import { motion } from 'framer-motion'
import { toast } from 'sonner'
import { z } from 'zod'
import { Mail, Lock, Zap, ArrowRight } from 'lucide-react'

import { ApiClientError } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { useI18n } from '@/lib/i18n/provider'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SsoLogin } from './sso-login'
import { MfaStep } from './mfa-step'
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from '@/components/ui/card'

const loginSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
})

type LoginForm = z.infer<typeof loginSchema>

const container = {
  hidden: { opacity: 0, y: 20 },
  show: {
    opacity: 1,
    y: 0,
    transition: { staggerChildren: 0.08, ease: 'easeOut' as const },
  },
}

const item = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.4, ease: 'easeOut' as const } },
}

export default function LoginPage() {
  const login = useAppStore((s) => s.login)
  const completeSignIn = useAppStore((s) => s.completeSignIn)
  const [mfaTicket, setMfaTicket] = useState<string | null>(null)
  const navigate = useAppStore((s) => s.navigate)

  const [form, setForm] = useState<LoginForm>({ email: '', password: '' })
  const [errors, setErrors] = useState<Partial<Record<keyof LoginForm, string>>>({})
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const { t } = useI18n()

  const handleChange = (field: keyof LoginForm, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }))
    if (errors[field]) {
      setErrors((prev) => {
        const next = { ...prev }
        delete next[field]
        return next
      })
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    const result = loginSchema.safeParse(form)
    if (!result.success) {
      const fieldErrors: Partial<Record<keyof LoginForm, string>> = {}
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof LoginForm
        fieldErrors[key] = issue.message
      }
      setErrors(fieldErrors)
      return
    }

    setIsSubmitting(true)

    try {
      const success = await login(form.email, form.password)
      setIsSubmitting(false)

      if (typeof success === 'object') {
        setMfaTicket(success.mfaTicket)
      } else if (success) {
        toast.success(t('auth.welcomeBack'))
        navigate('dashboard')
      } else {
        toast.error(t('auth.invalidCredentials'))
      }
    } catch (err) {
      setIsSubmitting(false)
      toast.error(err instanceof ApiClientError ? err.message : 'Invalid email or password')
    }
  }

  if (mfaTicket) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
        <MfaStep
          ticket={mfaTicket}
          onCancel={() => setMfaTicket(null)}
          onSuccess={async token => { await completeSignIn(token); toast.success(t('auth.welcomeBack')); navigate('dashboard') }}
        />
      </div>
    )
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 px-4 py-12">
      {/* Subtle background pattern */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -left-40 -top-40 h-[500px] w-[500px] rounded-full bg-emerald-100/60 blur-3xl" />
        <div className="absolute -bottom-40 -right-40 h-[500px] w-[500px] rounded-full bg-teal-100/50 blur-3xl" />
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
            LaylaFlow
          </h1>
          <p className="mt-1.5 text-sm text-slate-500">
            Orchestrate your workflows with confidence
          </p>
        </motion.div>

        {/* Card */}
        <motion.div variants={item}>
          <Card className="border-slate-200/80 bg-white/80 shadow-xl shadow-slate-900/5 backdrop-blur-sm">
            <CardHeader className="pb-0">
              <h2 className="text-lg font-semibold text-slate-900">
                {t('auth.signInTitle')}
              </h2>
              <p className="text-sm text-slate-500">
                {t('auth.signInSubtitle')}
              </p>
            </CardHeader>

            <CardContent className="pt-2">
              <div className="mb-6 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
                Sign in with the email and password associated with your LaylaFlow account.
              </div>

              {/* Form */}
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="email" className="text-slate-700">
                    {t('auth.email')}
                  </Label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="email"
                      type="email"
                      placeholder="you@company.com"
                      className="border-slate-200 bg-slate-50/50 pl-10 focus-visible:ring-emerald-500/20 focus-visible:border-emerald-500"
                      value={form.email}
                      onChange={(e) => handleChange('email', e.target.value)}
                      disabled={isSubmitting}
                    />
                  </div>
                  {errors.email && (
                    <p className="text-xs text-red-500">{errors.email}</p>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password" className="text-slate-700">
                      {t('auth.password')}
                    </Label>
                    <button
                      type="button"
                      className="text-xs font-medium text-emerald-600 hover:text-emerald-700 transition-colors"
                      onClick={() => navigate('forgot-password')}
                    >
                      {t('auth.forgotPassword')}
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder="••••••••"
                      className="border-slate-200 bg-slate-50/50 pl-10 pr-10 focus-visible:ring-emerald-500/20 focus-visible:border-emerald-500"
                      value={form.password}
                      onChange={(e) => handleChange('password', e.target.value)}
                      disabled={isSubmitting}
                    />
                    <button
                      type="button"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400 hover:text-slate-600 transition-colors"
                      onClick={() => setShowPassword(!showPassword)}
                      tabIndex={-1}
                    >
                      {showPassword ? t('auth.hide') : t('auth.show')}
                    </button>
                  </div>
                  {errors.password && (
                    <p className="text-xs text-red-500">{errors.password}</p>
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
                      transition={{ duration: 0.8, repeat: Infinity, ease: 'linear' }}
                    />
                  ) : (
                    <ArrowRight className="size-4" />
                  )}
                  {isSubmitting ? t('auth.signingIn') : t('auth.signIn')}
                </Button>
              </form>
            </CardContent>

            <CardFooter className="justify-center pb-6">
              <p className="text-sm text-slate-500">
                Don&apos;t have an account?{' '}
                <button
                  type="button"
                  className="font-semibold text-emerald-600 hover:text-emerald-700 transition-colors"
                  onClick={() => navigate('register')}
                >
                  Sign up
                </button>
              </p>
            </CardFooter>

            {/* SSO login — magic link + OAuth providers (Commit 38).
                Strictly additive: imported and rendered below the existing
                form. No existing JSX, logic, or styling is modified. */}
            <div className="px-6 pb-6">
              <SsoLogin />
            </div>
          </Card>
        </motion.div>

        {/* Bottom text */}
        <motion.p
          className="mt-6 text-center text-xs text-slate-400"
          variants={item}
        >
          By signing in, you agree to our Terms of Service and Privacy Policy
        </motion.p>
      </motion.div>
    </div>
  )
}
