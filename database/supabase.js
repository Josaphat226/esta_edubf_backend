const { createClient } = require('@supabase/supabase-js')

// Client Supabase côté serveur : sert uniquement au stockage des fichiers.
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  { auth: { persistSession: false } }
)

module.exports = supabase