const express = require('express')
const bcrypt = require('bcrypt')
const crypto = require('crypto')
const rateLimit = require('express-rate-limit')
const db = require('../database/database')
const { verifierTurnstile } = require('../services/turnstile')
const { envoyerEmailConfirmation, envoyerEmailReset } = require('../services/email')

const router = express.Router()

const ANNEES = ['L1', 'L2', 'L3', 'M1', 'M2']
const TABLES_JETONS = ['email_verifications', 'reset_tokens']

function fail(res, status, message, code) {
  const corps = { error: message }
  if (code) corps.code = code
  return res.status(status).json(corps)
}

// ========== LIMITES ==========
// Beaucoup d'étudiants partagent la même connexion (wifi du campus, réseau
// mobile) : on garde des limites assez larges pour ne pas les bloquer.

const limiterInscription = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de tentatives. Réessaie dans quelques minutes.' },
})

// Pour la connexion, seules les tentatives ÉCHOUÉES comptent
const limiterConnexion = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de tentatives de connexion. Réessaie dans 15 minutes.' },
})

const limiterEmail = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de demandes. Réessaie dans une heure.' },
})

// ========== OUTILS ==========

const hacher = (valeur) => crypto.createHash('sha256').update(valeur).digest('hex')

function urlSite() {
  return (process.env.FRONTEND_URLS || 'http://localhost:3001').split(',')[0].trim()
}

function motDePasseValide(mdp) {
  return typeof mdp === 'string' && mdp.length >= 8 && mdp.length <= 72
}

// Crée un jeton à usage unique. Seul son "hash" est stocké en base : si la
// base fuit, les liens ne sont pas utilisables.
async function creerJeton(table, userId, heures) {
  if (!TABLES_JETONS.includes(table)) throw new Error('Table de jetons inconnue')
  const jeton = crypto.randomBytes(32).toString('hex')
  await db.query(`UPDATE ${table} SET utilise = TRUE WHERE user_id = $1 AND utilise = FALSE`, [userId])
  await db.query(
    `INSERT INTO ${table} (user_id, token, expire_le) VALUES ($1, $2, now() + make_interval(hours => $3::int))`,
    [userId, hacher(jeton), heures]
  )
  return jeton
}

// Consomme un jeton : renvoie l'id de l'utilisateur, ou null s'il est
// invalide, expiré ou déjà utilisé. L'opération est atomique.
async function consommerJeton(table, jeton) {
  if (!TABLES_JETONS.includes(table)) throw new Error('Table de jetons inconnue')
  const { rows } = await db.query(
    `UPDATE ${table} SET utilise = TRUE
     WHERE token = $1 AND utilise = FALSE AND expire_le > now()
     RETURNING user_id`,
    [hacher(String(jeton))]
  )
  return rows[0] ? rows[0].user_id : null
}

// ========== FILIÈRES ==========

router.get('/filieres', async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT code, nom, a_licence, a_master FROM filieres ORDER BY code')
    res.json({ filieres: rows })
  } catch (err) { next(err) }
})

// ========== INSCRIPTION ==========

router.post('/auth/register', limiterInscription, async (req, res, next) => {
  try {
    const nom = String(req.body.nom || '').trim()
    const prenom = String(req.body.prenom || '').trim()
    const email = String(req.body.email || '').toLowerCase().trim()
    const motDePasse = req.body.mot_de_passe
    const matricule = String(req.body.matricule || '').trim()
    const filiere = String(req.body.filiere || '').trim().toUpperCase()
    const annee = String(req.body.annee || '').trim().toUpperCase()
    const { turnstileToken } = req.body

    if (!nom || !prenom || !email || !motDePasse || !matricule || !filiere || !annee) {
      return fail(res, 400, 'Tous les champs sont obligatoires.')
    }
    if (nom.length < 2 || nom.length > 100 || prenom.length < 2 || prenom.length > 100) {
      return fail(res, 400, 'Le nom et le prénom doivent faire entre 2 et 100 caractères.')
    }
    if (email.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return fail(res, 400, 'Adresse e-mail invalide.')
    }
    if (!motDePasseValide(motDePasse)) {
      return fail(res, 400, 'Le mot de passe doit faire entre 8 et 72 caractères.')
    }
    if (!/^\d{5}$/.test(matricule)) {
      return fail(res, 400, 'Le matricule doit contenir exactement 5 chiffres.')
    }
    if (!ANNEES.includes(annee)) {
      return fail(res, 400, 'Année invalide.')
    }

    const humain = await verifierTurnstile(turnstileToken, req.ip)
    if (!humain) {
      return fail(res, 400, 'Vérification de sécurité échouée. Recharge la page et réessaie.')
    }

    // La filière doit exister, et exister dans ce cycle (ex. SSI : master seulement)
    const { rows: filieres } = await db.query('SELECT * FROM filieres WHERE code = $1', [filiere])
    if (!filieres[0]) return fail(res, 400, 'Filière invalide.')
    const estMaster = annee.startsWith('M')
    if ((estMaster && !filieres[0].a_master) || (!estMaster && !filieres[0].a_licence)) {
      return fail(res, 400, `La filière ${filiere} n'existe pas en ${estMaster ? 'master' : 'licence'}.`)
    }

    // Un compte jamais confirmé ne bloque pas son e-mail ni son matricule :
    // sinon quelqu'un pourrait "réserver" le matricule d'un camarade.
    await db.query(
      'DELETE FROM users WHERE email_verifie = FALSE AND (email = $1 OR matricule = $2)',
      [email, matricule]
    )

    const hash = await bcrypt.hash(motDePasse, 12)
    let user
    try {
      const { rows } = await db.query(
        `INSERT INTO users (nom, prenom, email, mot_de_passe, matricule, filiere, annee)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, prenom, email`,
        [nom, prenom, email, hash, matricule, filiere, annee]
      )
      user = rows[0]
    } catch (err) {
      if (err.code === '23505') {
        if (String(err.constraint || '').includes('matricule')) {
          return fail(res, 409, 'Ce matricule est déjà associé à un compte.', 'MATRICULE_UTILISE')
        }
        return fail(res, 409, 'Cet e-mail est déjà utilisé.', 'EMAIL_UTILISE')
      }
      throw err
    }

    const jeton = await creerJeton('email_verifications', user.id, 24)
    const lien = `${urlSite()}/confirmer-email/${jeton}`
    let emailEnvoye = true
    try {
      await envoyerEmailConfirmation(user.email, user.prenom, lien)
    } catch (err) {
      console.error('Erreur envoi e-mail de confirmation:', err.message)
      emailEnvoye = false
    }

    res.status(201).json({
      message: emailEnvoye
        ? 'Compte créé. Un e-mail de confirmation vient de t\'être envoyé.'
        : "Compte créé, mais l'e-mail n'a pas pu être envoyé. Demande un nouveau lien depuis la page de connexion.",
      email_envoye: emailEnvoye,
    })
  } catch (err) { next(err) }
})

// ========== CONFIRMATION D'E-MAIL ==========
// POST (et non GET) : certains logiciels de messagerie "visitent" les liens
// avant l'utilisateur et consommeraient le jeton par erreur.

router.post('/auth/verify-email/:token', limiterEmail, async (req, res, next) => {
  try {
    const userId = await consommerJeton('email_verifications', req.params.token)
    if (!userId) return fail(res, 400, 'Ce lien est invalide ou a expiré.')
    await db.query('UPDATE users SET email_verifie = TRUE WHERE id = $1', [userId])
    res.json({ message: 'Adresse e-mail confirmée. Tu peux te connecter.' })
  } catch (err) { next(err) }
})

router.post('/auth/resend-verification', limiterEmail, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim()
    const message = "Si ce compte existe et n'est pas encore confirmé, un nouveau lien a été envoyé."

    const { rows } = await db.query(
      'SELECT id, prenom, email, email_verifie FROM users WHERE email = $1', [email]
    )
    const user = rows[0]
    if (user && !user.email_verifie) {
      const jeton = await creerJeton('email_verifications', user.id, 24)
      const lien = `${urlSite()}/confirmer-email/${jeton}`
      try {
        await envoyerEmailConfirmation(user.email, user.prenom, lien)
      } catch (err) {
        console.error('Erreur envoi e-mail de confirmation:', err.message)
      }
    }
    res.json({ message })
  } catch (err) { next(err) }
})

// ========== CONNEXION ==========

router.post('/auth/login', limiterConnexion, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim()
    const motDePasse = req.body.mot_de_passe
    if (!email || typeof motDePasse !== 'string' || !motDePasse) {
      return fail(res, 400, 'E-mail et mot de passe requis.')
    }

    const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [email])
    const user = rows[0]

    if (!user || !(await bcrypt.compare(motDePasse, user.mot_de_passe))) {
      return fail(res, 401, 'E-mail ou mot de passe incorrect.')
    }
    if (user.statut !== 'actif') {
      return fail(res, 403, 'Ton compte a été suspendu.')
    }
    if (!user.email_verifie) {
      return fail(res, 403, 'Confirme ton adresse e-mail avant de te connecter.', 'EMAIL_NON_VERIFIE')
    }

    await db.query('UPDATE users SET derniere_connexion = now() WHERE id = $1', [user.id])

    const utilisateur = {
      id: user.id,
      nom: user.nom,
      prenom: user.prenom,
      email: user.email,
      matricule: user.matricule,
      filiere: user.filiere,
      annee: user.annee,
    }

    req.session.regenerate((err) => {
      if (err) return next(err)
      req.session.user = utilisateur
      req.session.save((err2) => {
        if (err2) return next(err2)
        res.json({ user: utilisateur })
      })
    })
  } catch (err) { next(err) }
})

router.post('/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid')
    res.json({ success: true })
  })
})

// Qui est connecté ? On revérifie le statut en base : un compte suspendu
// est déconnecté immédiatement.
router.get('/auth/me', async (req, res, next) => {
  try {
    if (!req.session.user) return res.json({ user: null })
    const { rows } = await db.query('SELECT statut FROM users WHERE id = $1', [req.session.user.id])
    if (!rows[0] || rows[0].statut !== 'actif') {
      return req.session.destroy(() => res.json({ user: null }))
    }
    res.json({ user: req.session.user })
  } catch (err) { next(err) }
})

// ========== MOT DE PASSE OUBLIÉ ==========

router.post('/auth/forgot-password', limiterEmail, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim()
    const message = 'Si cet e-mail existe, un lien de réinitialisation a été envoyé.'

    const { rows } = await db.query('SELECT id, prenom, email FROM users WHERE email = $1', [email])
    const user = rows[0]
    if (user) {
      const jeton = await creerJeton('reset_tokens', user.id, 1)
      const lien = `${urlSite()}/reinitialiser-mot-de-passe/${jeton}`
      try {
        await envoyerEmailReset(user.email, user.prenom, lien)
      } catch (err) {
        console.error('Erreur envoi e-mail de réinitialisation:', err.message)
      }
    }
    res.json({ message })
  } catch (err) { next(err) }
})

router.get('/auth/reset-password/:token', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      'SELECT 1 FROM reset_tokens WHERE token = $1 AND utilise = FALSE AND expire_le > now()',
      [hacher(String(req.params.token))]
    )
    res.json({ valid: rows.length > 0 })
  } catch (err) { next(err) }
})

router.post('/auth/reset-password/:token', limiterEmail, async (req, res, next) => {
  try {
    const { mot_de_passe, confirmation } = req.body
    if (mot_de_passe !== confirmation) return fail(res, 400, 'Les mots de passe ne correspondent pas.')
    if (!motDePasseValide(mot_de_passe)) return fail(res, 400, 'Le mot de passe doit faire entre 8 et 72 caractères.')

    const userId = await consommerJeton('reset_tokens', req.params.token)
    if (!userId) return fail(res, 400, 'Ce lien est invalide ou a expiré.')

    // Recevoir ce lien par e-mail prouve que l'adresse est bien la sienne :
    // on la marque donc aussi comme confirmée.
    const hash = await bcrypt.hash(mot_de_passe, 12)
    await db.query('UPDATE users SET mot_de_passe = $1, email_verifie = TRUE WHERE id = $2', [hash, userId])

    res.json({ message: 'Mot de passe modifié ! Tu peux maintenant te connecter.' })
  } catch (err) { next(err) }
})

module.exports = router