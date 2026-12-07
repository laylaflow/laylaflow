'use client'

import { checkNewPassword } from '@/lib/password-policy'
import { useState } from 'react'
import { motion } from 'framer-motion'
import { toast } from 'sonner'
import { z } from 'zod'
import {
  Mail,
  Lock,
  Zap,
  ArrowRight,
  Building2,
  Eye,
  EyeOff,
} from 'lucide-react'

import { ApiClientError } from '@/lib/api-client'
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

const registerSchema = z
  .object({
    email: z.string().email('Please enter a valid email address'),
    password: z.string().superRefine((value, ctx) => { const problem = checkNewPassword(value); if (problem) ctx.addIssue({ code: 'custom', message: problem }) }),
    confirmPassword: z.string().min(1, 'Please confirm your password'),
    orgName: z.string().min(1, 'Organization name is required'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })

type RegisterForm = z.infer<typeof registerSchema>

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

export default function RegisterPage() {
  const register = useAppStore((s) => s.register)
  const navigate = useAppStore((s) => s.navigate)

  const [form, setForm] = useState<RegisterForm>({
    email: '',
    password: '',
    confirmPassword: '',
    orgName: '',
  })
  const [errors, setErrors] = useState<Partial<Record<keyof RegisterForm, string>>>({})
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)

  const handleChange = (field: keyof RegisterForm, value: string) => {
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

    const result = registerSchema.safeParse(form)
    if (!result.success) {
      const fieldErrors: Partial<Record<keyof RegisterForm, string>> = {}
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof RegisterForm
        fieldErrors[key] = issue.message
      }
      setErrors(fieldErrors)
      return
    }

    setIsSubmitting(true)

    try {
      const success = await register(form.email, form.password, form.orgName)
      setIsSubmitting(false)

      if (success) {
        if (useAppStore.getState().isAuthenticated) {
          toast.success('Account created! Welcome to LaylaFlow.')
          navigate('dashboard')
        } else {
          toast.success('Account created. Check your email to confirm your account, then log in.')
          navigate('login')
        }
      } else {
        toast.error('Registration failed. Please try again.')
      }
    } catch (err) {
      setIsSubmitting(false)
      toast.error(err instanceof ApiClientError ? err.message : 'Registration failed. Please try again.')
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 px-4 py-12">
      {/* Subtle background pattern */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -right-40 -top-40 h-[500px] w-[500px] rounded-full bg-emerald-100/60 blur-3xl" />
        <div className="absolute -bottom-40 -left-40 h-[500px] w-[500px] rounded-full bg-teal-100/50 blur-3xl" />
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
            Create your workspace in seconds
          </p>
        </motion.div>

        {/* Card */}
        <motion.div variants={item}>
          <Card className="border-slate-200/80 bg-white/80 shadow-xl shadow-slate-900/5 backdrop-blur-sm">
            <CardHeader className="pb-0">
              <h2 className="text-lg font-semibold text-slate-900">
                Create your account
              </h2>
              <p className="text-sm text-slate-500">
                Start building powerful workflows today
              </p>
            </CardHeader>

            <CardContent className="pt-2">
              <form onSubmit={handleSubmit} className="space-y-4">
                {/* Organization Name */}
                <div className="space-y-2">
                  <Label htmlFor="orgName" className="text-slate-700">
                    Organization name
                  </Label>
                  <div className="relative">
                    <Building2 className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="orgName"
                      type="text"
                      placeholder="Acme Inc."
                      className="border-slate-200 bg-slate-50/50 pl-10 focus-visible:ring-emerald-500/20 focus-visible:border-emerald-500"
                      value={form.orgName}
                      onChange={(e) => handleChange('orgName', e.target.value)}
                      disabled={isSubmitting}
                    />
                  </div>
                  {errors.orgName && (
                    <p className="text-xs text-red-500">{errors.orgName}</p>
                  )}
                </div>

                {/* Email */}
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
                      onChange={(e) => handleChange('email', e.target.value)}
                      disabled={isSubmitting}
                    />
                  </div>
                  {errors.email && (
                    <p className="text-xs text-red-500">{errors.email}</p>
                  )}
                </div>

                {/* Password */}
                <div className="space-y-2">
                  <Label htmlFor="password" className="text-slate-700">
                    Password
                  </Label>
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
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 transition-colors"
                      onClick={() => setShowPassword(!showPassword)}
                      tabIndex={-1}
                    >
                      {showPassword ? (
                        <EyeOff className="size-4" />
                      ) : (
                        <Eye className="size-4" />
                      )}
                    </button>
                  </div>
                  {errors.password && (
                    <p className="text-xs text-red-500">{errors.password}</p>
                  )}
                </div>

                {/* Confirm Password */}
                <div className="space-y-2">
                  <Label
                    htmlFor="confirmPassword"
                    className="text-slate-700"
                  >
                    Confirm password
                  </Label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="confirmPassword"
                      type={showConfirm ? 'text' : 'password'}
                      placeholder="••••••••"
                      className="border-slate-200 bg-slate-50/50 pl-10 pr-10 focus-visible:ring-emerald-500/20 focus-visible:border-emerald-500"
                      value={form.confirmPassword}
                      onChange={(e) =>
                        handleChange('confirmPassword', e.target.value)
                      }
                      disabled={isSubmitting}
                    />
                    <button
                      type="button"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 transition-colors"
                      onClick={() => setShowConfirm(!showConfirm)}
                      tabIndex={-1}
                    >
                      {showConfirm ? (
                        <EyeOff className="size-4" />
                      ) : (
                        <Eye className="size-4" />
                      )}
                    </button>
                  </div>
                  {errors.confirmPassword && (
                    <p className="text-xs text-red-500">
                      {errors.confirmPassword}
                    </p>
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
                    <ArrowRight className="size-4" />
                  )}
                  {isSubmitting ? 'Creating account...' : 'Create account'}
                </Button>
              </form>
            </CardContent>

            <CardFooter className="justify-center pb-6">
              <p className="text-sm text-slate-500">
                Already have an account?{' '}
                <button
                  type="button"
                  className="font-semibold text-emerald-600 hover:text-emerald-700 transition-colors"
                  onClick={() => navigate('login')}
                >
                  Sign in
                </button>
              </p>
            </CardFooter>
          </Card>
        </motion.div>

        {/* Bottom text */}
        <motion.p
          className="mt-6 text-center text-xs text-slate-400"
          variants={item}
        >
          By creating an account, you agree to our Terms of Service and Privacy
          Policy
        </motion.p>
      </motion.div>
    </div>
  )
}
