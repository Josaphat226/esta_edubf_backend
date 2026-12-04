if (process.env.NODE_ENV !== 'test') require('dotenv').config()

const express = require('express')
const cors = require('cors')
const session = require('express-session')
const pgSession = require('connect-pg-simple')(session)
const helmet = require('helmet')
const rateLimit = require('express-rate-limit')
const db = require('./database/database')
const { middlewareJournal } = require('./services/journal')

const app = express()
const PORT = process.env.PORT || 3000
const isProd = process.env.NODE_ENV === 'production'

// ========== SÉCURITÉ ==========

// Derrière Vercel puis Render : 2 intermédiaires avant l'API.
// Réglable sur Render avec la variable TRUST_PROXY, sans toucher au code.
app.set('trust proxy', Number(process.env.TRUST_PROXY || 2))
app.use(helmet())

// Les réponses de l'API sont privées : jamais gardées en cache
// (navigateur, proxy, CDN).
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

// Le site (Next.js) est sur une autre adresse : on l'autorise à appeler
// l'API avec les cookies de session.
const allowedOrigins = (process.env.FRONTEND_URLS || 'http://localhost:3001')
  .split(',')
  .map(url => url.trim())

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) callback(null, true)
    else callback(new Error('Origine non autorisee par CORS: ' + origin))
  },
  credentials: true
}))

// Limite générale : 500 requêtes par IP toutes les 15 minutes
app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de requêtes. Réessaie dans 15 minutes.' }
}))

// ========== CONFIGURATION ==========

app.use(express.urlencoded({ extended: true }))
app.use(express.json({ limit: '2mb' }))

app.use(session({
  store: new pgSession({
    pool: db,
    tableName: 'sessions',
    createTableIfMissing: true
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 1000 * 60 * 60 * 24 * 7,
    httpOnly: true,
    secure: isProd,
       sameSite: 'lax'
  }
}))

// Journal d'activité : note les inscriptions, connexions, dépôts, actions admin...
app.use(middlewareJournal)

// Protection CSRF : un navigateur envoie toujours l'en-tête Origin sur une
// requête qui modifie des données. Présent et inconnu → refus.
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next()
  const origin = req.headers.origin
  if (origin && !allowedOrigins.includes(origin)) {
    return res.status(403).json({ error: 'Origine non autorisée.' })
  }
  next()
})

// ========== ROUTES ==========

// TEMPORAIRE : sert à vérifier l'IP vue par l'API. À SUPPRIMER après le test.
app.get('/api/mon-ip', (req, res) => {
  res.json({ ip: req.ip, xff: req.headers['x-forwarded-for'] })
})

// Route légère pour garder le serveur éveillé et vérifier qu'il tourne
app.get('/health', (req, res) => {
  res.status(200).send('OK')
})

// Vérifie que la connexion à la base de données fonctionne
app.get('/health/db', async (req, res) => {
  try {
    await db.query('SELECT 1')
    res.json({ db: 'ok' })
  } catch (err) {
    console.error('Erreur base de données:', err.message)
    res.status(500).json({ db: 'erreur' })
  }
})

// Inscription, connexion et filières
app.use('/api', require('./routes/auth'))
// Sujets : liste, dépôt, aperçu, téléchargement, signalement
app.use('/api', require('./routes/documents'))
// Administration
app.use('/api', require('./routes/admin'))
// Administration : tableau de bord, statistiques, journal
app.use('/api', require('./routes/admin-stats'))

// ========== ERREURS ==========

app.use((req, res) => {
  res.status(404).json({ error: 'Route introuvable.' })
})

app.use((err, req, res, next) => {
  console.error(err.stack)
  res.status(500).json({ error: 'Une erreur est survenue. Réessaie plus tard.' })
})

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Serveur démarré sur http://localhost:${PORT}`)
  })
}

module.exports = app