const express = require('express')
const bcrypt = require('bcrypt')
const rateLimit = require('express-rate-limit')
const db = require('../database/database')
const supabase = require('../database/supabase')
const { requireAdmin } = require('../middleware/admin')

const router = express.Router()

const BUCKET = 'sujets'
const PAR_PAGE = 25

// Hash factice : on fait toujours un calcul bcrypt, même si l'e-mail est
// inconnu, pour qu'on ne puisse pas deviner quels e-mails sont admins.
const HASH_FACTICE = bcrypt.hashSync('mot-de-passe-factice-' + Math.random(), 12)

function fail(res, status, message) {
  return res.status(status).json({ error: message })
}

function lireId(req) {
  const id = Number(req.params.id)
  return Number.isInteger(id) && id > 0 ? id : null
}

function lirePage(req) {
  const page = Number.parseInt(req.query.page, 10)
  return Number.isInteger(page) && page > 0 ? page : 1
}

// Protège la recherche : % et _ sont des caractères spéciaux de LIKE
const echapperLike = (texte) => texte.replace(/[\\%_]/g, '\\$&')

// Supprime le fichier du stockage puis la ligne en base.
async function supprimerDocument(id) {
  const { rows } = await db.query('SELECT fichier_chemin FROM documents WHERE id = $1', [id])
  if (!rows[0]) return false
  const { error } = await supabase.storage.from(BUCKET).remove([rows[0].fichier_chemin])
  if (error) console.error('Erreur suppression du fichier :', error.message)
  await db.query('DELETE FROM documents WHERE id = $1', [id])
  return true
}

// ========== CONNEXION ADMIN ==========
// Séparée de celle des étudiants : seuls les comptes de la table "admins"
// passent. Aucun formulaire ne permet de créer un admin (voir creer-admin.js).

const limiterConnexionAdmin = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de tentatives. Réessaie dans 15 minutes.' },
})

router.post('/admin/login', limiterConnexionAdmin, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim()
    const motDePasse = req.body.mot_de_passe
    if (!email || typeof motDePasse !== 'string' || !motDePasse) {
      return fail(res, 400, 'E-mail et mot de passe requis.')
    }

    const { rows } = await db.query('SELECT id, nom, email, mot_de_passe FROM admins WHERE lower(email) = $1', [email])
    const admin = rows[0]
    const correct = await bcrypt.compare(motDePasse, admin ? admin.mot_de_passe : HASH_FACTICE)
    if (!admin || !correct) return fail(res, 401, 'E-mail ou mot de passe incorrect.')

    const compte = { id: admin.id, nom: admin.nom, email: admin.email }
    req.session.regenerate((err) => {
      if (err) return next(err)
      req.session.admin = compte
      req.session.save((err2) => {
        if (err2) return next(err2)
        res.json({ admin: compte })
      })
    })
  } catch (err) { next(err) }
})

// Ne ferme que la session admin (un éventuel compte étudiant reste connecté)
router.post('/admin/logout', (req, res, next) => {
  delete req.session.admin
  req.session.save((err) => {
    if (err) return next(err)
    res.json({ success: true })
  })
})

router.get('/admin/me', async (req, res, next) => {
  try {
    if (!req.session.admin) return res.json({ admin: null })
    const { rows } = await db.query('SELECT id FROM admins WHERE id = $1', [req.session.admin.id])
    if (!rows[0]) {
      delete req.session.admin
      return res.json({ admin: null })
    }
    res.json({ admin: req.session.admin })
  } catch (err) { next(err) }
})

// Tout ce qui suit exige d'être admin
router.use('/admin', requireAdmin)

// ========== STATISTIQUES ==========

router.get('/admin/stats', async (req, res, next) => {
  try {
    const { rows } = await db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM users) AS comptes,
        (SELECT COUNT(*)::int FROM users WHERE email_verifie) AS comptes_verifies,
        (SELECT COUNT(*)::int FROM users WHERE statut = 'suspendu') AS comptes_suspendus,
        (SELECT COUNT(*)::int FROM users WHERE date_inscription > now() - interval '7 days') AS inscriptions_7j,
        (SELECT COUNT(*)::int FROM documents) AS documents,
        (SELECT COUNT(*)::int FROM documents WHERE statut = 'masque') AS documents_masques,
        (SELECT COUNT(*)::int FROM documents WHERE date_depot > now() - interval '7 days') AS depots_7j,
        (SELECT COALESCE(SUM(nb_telechargements), 0)::int FROM documents) AS telechargements,
        (SELECT COUNT(*)::int FROM signalements WHERE traite = FALSE) AS signalements_en_attente
    `)
    res.json({ stats: rows[0] })
  } catch (err) { next(err) }
})

// ========== COMPTES ==========

router.get('/admin/users', async (req, res, next) => {
  try {
    const conditions = []
    const params = []

    const q = String(req.query.q || '').trim().slice(0, 100)
    if (q) {
      params.push(`%${echapperLike(q)}%`)
      const n = params.length
      conditions.push(`(u.nom ILIKE $${n} OR u.prenom ILIKE $${n} OR u.email ILIKE $${n} OR u.matricule::text ILIKE $${n})`)
    }
    if (['actif', 'suspendu'].includes(req.query.statut)) {
      params.push(req.query.statut)
      conditions.push(`u.statut = $${params.length}`)
    }
    if (req.query.verifie === '0') conditions.push('u.email_verifie = FALSE')
    if (req.query.filiere) {
      params.push(String(req.query.filiere))
      conditions.push(`u.filiere = $${params.length}`)
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const page = lirePage(req)

    const total = (await db.query(`SELECT COUNT(*)::int AS n FROM users u ${where}`, params)).rows[0].n

    const { rows } = await db.query(
      `SELECT u.id, u.nom, u.prenom, u.email, u.matricule, u.filiere, u.annee,
              u.email_verifie, u.statut, u.date_inscription, u.derniere_connexion,
              (SELECT COUNT(*)::int FROM documents d WHERE d.depose_par = u.id) AS nb_documents
       FROM users u ${where}
       ORDER BY u.date_inscription DESC, u.id DESC
       LIMIT ${PAR_PAGE} OFFSET ${(page - 1) * PAR_PAGE}`,
      params
    )
    res.json({ users: rows, total, page, par_page: PAR_PAGE })
  } catch (err) { next(err) }
})

router.patch('/admin/users/:id/statut', async (req, res, next) => {
  try {
    const id = lireId(req)
    const statut = String(req.body.statut || '')
    if (!id) return fail(res, 404, 'Compte introuvable.')
    if (!['actif', 'suspendu'].includes(statut)) return fail(res, 400, 'Statut invalide.')

    const { rows } = await db.query('UPDATE users SET statut = $2 WHERE id = $1 RETURNING id, statut', [id, statut])
    if (!rows[0]) return fail(res, 404, 'Compte introuvable.')
    res.json({
      user: rows[0],
      message: statut === 'suspendu' ? 'Compte suspendu.' : 'Compte réactivé.',
    })
  } catch (err) { next(err) }
})

// Supprimer un compte libère son matricule. Ses documents restent
// disponibles pour les autres étudiants (l'auteur n'est plus indiqué).
router.delete('/admin/users/:id', async (req, res, next) => {
  try {
    const id = lireId(req)
    if (!id) return fail(res, 404, 'Compte introuvable.')
    const { rowCount } = await db.query('DELETE FROM users WHERE id = $1', [id])
    if (!rowCount) return fail(res, 404, 'Compte introuvable.')
    res.json({ message: 'Compte supprimé. Le matricule est de nouveau libre.' })
  } catch (err) { next(err) }
})

// ========== DOCUMENTS ==========

router.get('/admin/documents', async (req, res, next) => {
  try {
    const conditions = []
    const params = []

    const q = String(req.query.q || '').trim().slice(0, 100)
    if (q) {
      params.push(`%${echapperLike(q)}%`)
      const n = params.length
      conditions.push(`(d.titre ILIKE $${n} OR d.matiere ILIKE $${n})`)
    }
    if (['publie', 'masque'].includes(req.query.statut)) {
      params.push(req.query.statut)
      conditions.push(`d.statut = $${params.length}`)
    }
    if (req.query.filiere) {
      params.push(String(req.query.filiere))
      conditions.push(`d.filiere = $${params.length}`)
    }
    if (req.query.signales === '1') {
      conditions.push('EXISTS (SELECT 1 FROM signalements s WHERE s.document_id = d.id AND s.traite = FALSE)')
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const page = lirePage(req)

    const total = (await db.query(`SELECT COUNT(*)::int AS n FROM documents d ${where}`, params)).rows[0].n

    const { rows } = await db.query(
      `SELECT d.id, d.titre, d.type_document, d.matiere, d.filiere, d.annee, d.annee_academique,
              d.type_fichier, d.taille_octets, d.statut, d.nb_telechargements, d.date_depot,
              u.nom AS auteur_nom, u.prenom AS auteur_prenom, u.matricule AS auteur_matricule,
              (SELECT COUNT(*)::int FROM signalements s WHERE s.document_id = d.id AND s.traite = FALSE) AS signalements_en_attente
       FROM documents d
       LEFT JOIN users u ON u.id = d.depose_par
       ${where}
       ORDER BY d.date_depot DESC, d.id DESC
       LIMIT ${PAR_PAGE} OFFSET ${(page - 1) * PAR_PAGE}`,
      params
    )
    res.json({ documents: rows, total, page, par_page: PAR_PAGE })
  } catch (err) { next(err) }
})

// Lecture d'un document par l'admin, même s'il est masqué
router.get('/admin/documents/:id/apercu', async (req, res, next) => {
  try {
    const id = lireId(req)
    if (!id) return fail(res, 404, 'Document introuvable.')
    const { rows } = await db.query('SELECT fichier_chemin, type_fichier FROM documents WHERE id = $1', [id])
    if (!rows[0]) return fail(res, 404, 'Document introuvable.')

    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(rows[0].fichier_chemin, 300)
    if (error) throw new Error("Impossible de préparer l'aperçu : " + error.message)
    res.json({ url: data.signedUrl, type_fichier: rows[0].type_fichier })
  } catch (err) { next(err) }
})

router.patch('/admin/documents/:id/statut', async (req, res, next) => {
  try {
    const id = lireId(req)
    const statut = String(req.body.statut || '')
    if (!id) return fail(res, 404, 'Document introuvable.')
    if (!['publie', 'masque'].includes(statut)) return fail(res, 400, 'Statut invalide.')

    const { rows } = await db.query('UPDATE documents SET statut = $2 WHERE id = $1 RETURNING id, statut', [id, statut])
    if (!rows[0]) return fail(res, 404, 'Document introuvable.')
    res.json({
      document: rows[0],
      message: statut === 'masque' ? 'Document masqué.' : 'Document republié.',
    })
  } catch (err) { next(err) }
})

router.delete('/admin/documents/:id', async (req, res, next) => {
  try {
    const id = lireId(req)
    if (!id || !(await supprimerDocument(id))) return fail(res, 404, 'Document introuvable.')
    res.json({ message: 'Document supprimé.' })
  } catch (err) { next(err) }
})

// ========== SIGNALEMENTS ==========

router.get('/admin/signalements', async (req, res, next) => {
  try {
    const traite = req.query.traite === '1'
    const page = lirePage(req)

    const total = (await db.query('SELECT COUNT(*)::int AS n FROM signalements WHERE traite = $1', [traite])).rows[0].n

    const { rows } = await db.query(
      `SELECT s.id, s.motif, s.details, s.traite, s.date_signalement,
              d.id AS document_id, d.titre, d.matiere, d.filiere, d.annee, d.type_fichier,
              d.statut AS document_statut,
              u.nom AS auteur_signalement_nom, u.prenom AS auteur_signalement_prenom
       FROM signalements s
       JOIN documents d ON d.id = s.document_id
       LEFT JOIN users u ON u.id = s.user_id
       WHERE s.traite = $1
       ORDER BY s.date_signalement DESC, s.id DESC
       LIMIT ${PAR_PAGE} OFFSET ${(page - 1) * PAR_PAGE}`,
      [traite]
    )
    res.json({ signalements: rows, total, page, par_page: PAR_PAGE })
  } catch (err) { next(err) }
})

// action : "ignorer" (le signalement est classé), "masquer" (le document
// disparaît pour les étudiants) ou "supprimer" (document et fichier effacés).
router.post('/admin/signalements/:id/traiter', async (req, res, next) => {
  try {
    const id = lireId(req)
    const action = String(req.body.action || '')
    if (!id) return fail(res, 404, 'Signalement introuvable.')
    if (!['ignorer', 'masquer', 'supprimer'].includes(action)) return fail(res, 400, 'Action invalide.')

    const { rows } = await db.query('SELECT document_id FROM signalements WHERE id = $1', [id])
    if (!rows[0]) return fail(res, 404, 'Signalement introuvable.')
    const documentId = rows[0].document_id

    if (action === 'ignorer') {
      await db.query('UPDATE signalements SET traite = TRUE WHERE id = $1', [id])
      return res.json({ message: 'Signalement classé.' })
    }
    if (action === 'masquer') {
      await db.query("UPDATE documents SET statut = 'masque' WHERE id = $1", [documentId])
      await db.query('UPDATE signalements SET traite = TRUE WHERE document_id = $1', [documentId])
      return res.json({ message: 'Document masqué.' })
    }
    await supprimerDocument(documentId) // les signalements partent avec lui
    res.json({ message: 'Document supprimé.' })
  } catch (err) { next(err) }
})

module.exports = router