export const isSupabaseConfigured =
  !!(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_URL.length > 10 &&
    !process.env.NEXT_PUBLIC_SUPABASE_URL.includes('your-project')
  )

export const isProduction = process.env.NODE_ENV === 'production'
