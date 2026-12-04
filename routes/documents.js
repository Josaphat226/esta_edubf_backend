const express = require('express')
const crypto = require('crypto')
const multer = require('multer')
const rateLimit = require('express-rate-limit')
const db = require('../database/database')
const supabase = require('../database/supabase')
const { requireAuth } = require('../middleware/auth')

const router = express.Router()

const BUCKET = 'sujets'
const TAILLE_MAX = 10 * 1024 * 1024 // 10 Mo
const PAR_PAGE = 20
const LIMITE_TELECHARGEMENTS_PAR_JOUR = 40
const LIMITE_VUES_PAR_JOUR = 150

const ANNEES = ['L1', 'L2', 'L3', 'M1', 'M2']
const TYPES = ['sujet', 'examen_bts', 'examen_dts', 'corrige', 'cours', 'td', 'tp', 'autre']
const MOTIFS = ['illisible', 'mauvais_classement', 'contenu_inapproprie', 'droit_auteur', 'autre']

// Colonnes renvoyées au site (jamais le chemin du fichier)
const COLONNES = `d.id, d.titre, d.type_document, d.matiere, d.filiere, d.annee,
  d.annee_academique, d.type_fichier, d.taille_octets, d.nb_telechargements, d.date_depot`

function fail(res, status, message) {
  return res.status(status).json({ error: message })
}

// ========== OUTILS ==========

function lireId(req) {
  const id = Number(req.params.id)
  return Number.isInteger(id) && id > 0 ? id : null
}

// Reconnaît le vrai type du fichier d'après ses premiers octets : on ne fait
// pas confiance au nom ni au type annoncé par le navigateur.
function detecterFichier(buf) {
  if (buf.length < 12) return null
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') {
    return { ext: 'pdf', mime: 'application/pdf', type: 'pdf' }
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg', type: 'image' }
  }
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', mime: 'image/png', type: 'image' }
  }
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp', type: 'image' }
  }
  return null
}

// La filière existe-t-elle dans ce cycle ? (ex. SSI : master seulement)
async function filiereValide(filiere, annee) {
  const { rows } = await db.query('SELECT a_licence, a_master FROM filieres WHERE code = $1', [filiere])
  if (!rows[0]) return false
  return annee.startsWith('M') ? rows[0].a_master : rows[0].a_licence
}

// "Examen Réseaux 2024" + "pdf" → "Examen-Reseaux-2024.pdf"
function nomDeFichier(titre, extension) {
  const base = titre
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'document'
  return `${base}.${extension}`
}

// Protège la recherche : % et _ sont des caractères spéciaux de LIKE
const echapperLike = (texte) => texte.replace(/[\\%_]/g, '\\$&')

async function chargerDocumentPublie(id) {
  const { rows } = await db.query(
    "SELECT id, titre, fichier_chemin, type_fichier FROM documents WHERE id = $1 AND statut = 'publie'",
    [id]
  )
  return rows[0] || null
}

// ========== LIMITES ==========

// Limite par étudiant (et non par adresse IP, partagée sur le campus)
const limiterDepot = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 15,
  keyGenerator: (req) => `depot-${req.session.user.id}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Tu as déposé beaucoup de fichiers. Réessaie dans une heure.' },
})

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TAILLE_MAX, files: 1 },
})

function recevoirFichier(req, res, next) {
  upload.single('fichier')(req, res, (err) => {
    if (!err) return next()
    if (err.code === 'LIMIT_FILE_SIZE') return fail(res, 413, 'Le fichier dépasse 10 Mo.')
    return fail(res, 400, 'Fichier invalide.')
  })
}

// ========== LISTE ==========

router.get('/documents', requireAuth, async (req, res, next) => {
  try {
    const filtres = ["d.statut = 'publie'"]
    const valeurs = []
    const ajouter = (sql, valeur) => {
      valeurs.push(valeur)
      filtres.push(sql.replaceAll('?', `$${valeurs.length}`))
    }

    if (req.query.mes === '1') ajouter('d.depose_par = ?', req.session.user.id)

    const filiere = String(req.query.filiere || '').toUpperCase()
    if (/^[A-Z]{2,10}$/.test(filiere)) ajouter('d.filiere = ?', filiere)

    const annee = String(req.query.annee || '').toUpperCase()
    if (ANNEES.includes(annee)) ajouter('d.annee = ?', annee)

    const type = String(req.query.type || '')
    if (TYPES.includes(type)) ajouter('d.type_document = ?', type)

    const q = String(req.query.q || '').trim().slice(0, 100)
    if (q) ajouter('(d.titre ILIKE ? OR d.matiere ILIKE ?)', `%${echapperLike(q)}%`)

    const page = Math.max(1, parseInt(req.query.page, 10) || 1)
    const where = filtres.join(' AND ')

    const { rows: comptage } = await db.query(
      `SELECT COUNT(*)::int AS total FROM documents d WHERE ${where}`, valeurs
    )

    const n = valeurs.length
    const { rows } = await db.query(
      `SELECT ${COLONNES}, (d.depose_par = $${n + 1}) AS est_a_moi
       FROM documents d
       WHERE ${where}
       ORDER BY d.date_depot DESC, d.id DESC
       LIMIT $${n + 2} OFFSET $${n + 3}`,
      [...valeurs, req.session.user.id, PAR_PAGE, (page - 1) * PAR_PAGE]
    )

    res.json({ documents: rows, total: comptage[0].total, page, par_page: PAR_PAGE })
  } catch (err) { next(err) }
})

// ========== DÉTAIL ==========

router.get('/documents/:id', requireAuth, async (req, res, next) => {
  try {
    const id = lireId(req)
    if (!id) return fail(res, 404, 'Document introuvable.')

    const { rows } = await db.query(
      `SELECT ${COLONNES}, (d.depose_par = $2) AS est_a_moi
       FROM documents d
       WHERE d.id = $1 AND d.statut = 'publie'`,
      [id, req.session.user.id]
    )
    if (!rows[0]) return fail(res, 404, 'Document introuvable.')
    res.json({ document: rows[0] })
  } catch (err) { next(err) }
})

// ========== DÉPÔT ==========

router.post('/documents', requireAuth, limiterDepot, recevoirFichier, async (req, res, next) => {
  try {
    const titre = String(req.body.titre || '').trim()
    const typeDocument = String(req.body.type_document || '').trim()
    const matiere = String(req.body.matiere || '').trim()
    const filiere = String(req.body.filiere || '').trim().toUpperCase()
    const annee = String(req.body.annee || '').trim().toUpperCase()
    let anneeAcademique = String(req.body.annee_academique || '').trim()

    if (!req.file) return fail(res, 400, 'Choisis un fichier à déposer.')
    if (titre.length < 3 || titre.length > 200) {
      return fail(res, 400, 'Le titre doit faire entre 3 et 200 caractères.')
    }
    if (!TYPES.includes(typeDocument)) return fail(res, 400, 'Type de document invalide.')
    if (matiere.length < 2 || matiere.length > 150) {
      return fail(res, 400, 'La matière doit faire entre 2 et 150 caractères.')
    }
    if (!ANNEES.includes(annee)) return fail(res, 400, 'Année invalide.')
    if (!(await filiereValide(filiere, annee))) {
      return fail(res, 400, `La filière ${filiere || ''} n'existe pas pour cette année.`)
    }

    if (anneeAcademique) {
      const m = anneeAcademique.match(/^(\d{4})-(\d{4})$/)
      if (!m || Number(m[2]) !== Number(m[1]) + 1) {
        return fail(res, 400, "L'année académique doit ressembler à 2023-2024.")
      }
    } else {
      anneeAcademique = null
    }

    const fichier = detecterFichier(req.file.buffer)
    if (!fichier) {
      return fail(res, 400, 'Format non accepté. Dépose un PDF, une image JPG, PNG ou WebP.')
    }

    // Nom aléatoire : on n'utilise jamais le nom choisi par l'étudiant
    const chemin = `${filiere}/${annee}/${crypto.randomUUID()}.${fichier.ext}`
    const { error: erreurStockage } = await supabase.storage
      .from(BUCKET)
      .upload(chemin, req.file.buffer, { contentType: fichier.mime, upsert: false })
    if (erreurStockage) throw new Error("Envoi du fichier impossible : " + erreurStockage.message)

    try {
      const { rows } = await db.query(
        `INSERT INTO documents
           (titre, type_document, matiere, filiere, annee, annee_academique,
            fichier_chemin, type_fichier, taille_octets, depose_par)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, titre`,
        [titre, typeDocument, matiere, filiere, annee, anneeAcademique,
         chemin, fichier.type, req.file.size, req.session.user.id]
      )
      res.status(201).json({ document: rows[0], message: 'Document déposé. Merci pour ta contribution !' })
    } catch (err) {
      // Si l'enregistrement échoue, on retire le fichier pour ne pas laisser d'orphelin
      await supabase.storage.from(BUCKET).remove([chemin])
      throw err
    }
  } catch (err) { next(err) }
})

// ========== APERÇU ET TÉLÉCHARGEMENT ==========
// Le serveur ne transmet pas le fichier : il donne une adresse temporaire
// et le navigateur le récupère directement depuis le stockage.

router.get('/documents/:id/apercu', requireAuth, async (req, res, next) => {
  try {
    const id = lireId(req)
    const doc = id && await chargerDocumentPublie(id)
    if (!doc) return fail(res, 404, 'Document introuvable.')

    // Limite quotidienne : l'aperçu donne accès au fichier entier,
    // il ne doit donc pas permettre d'aspirer toute la bibliothèque.
    const { rows } = await db.query(
      `SELECT COUNT(*)::int AS n FROM actions
       WHERE user_id = $1 AND action = 'vue' AND date_action > now() - interval '24 hours'`,
      [req.session.user.id]
    )
    if (rows[0].n >= LIMITE_VUES_PAR_JOUR) {
      return fail(res, 429, `Tu as atteint la limite de ${LIMITE_VUES_PAR_JOUR} lectures par jour. Réessaie demain.`)
    }

    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(doc.fichier_chemin, 120)
    if (error) throw new Error("Impossible de préparer l'aperçu : " + error.message)

    db.query("INSERT INTO actions (user_id, document_id, action) VALUES ($1, $2, 'vue')",
      [req.session.user.id, doc.id]).catch(() => {})

    res.json({ url: data.signedUrl, type_fichier: doc.type_fichier })
  } catch (err) { next(err) }
})

router.get('/documents/:id/telecharger', requireAuth, async (req, res, next) => {
  try {
    const id = lireId(req)
    const doc = id && await chargerDocumentPublie(id)
    if (!doc) return fail(res, 404, 'Document introuvable.')

    // Limite quotidienne : empêche d'aspirer toute la bibliothèque
    const { rows } = await db.query(
      `SELECT COUNT(*)::int AS n FROM actions
       WHERE user_id = $1 AND action = 'telechargement' AND date_action > now() - interval '24 hours'`,
      [req.session.user.id]
    )
    if (rows[0].n >= LIMITE_TELECHARGEMENTS_PAR_JOUR) {
      return fail(res, 429, `Tu as atteint la limite de ${LIMITE_TELECHARGEMENTS_PAR_JOUR} téléchargements par jour. Réessaie demain.`)
    }

    const extension = doc.fichier_chemin.split('.').pop()
    const { data, error } = await supabase.storage
      .from(BUCKET)
      .createSignedUrl(doc.fichier_chemin, 60, { download: nomDeFichier(doc.titre, extension) })
    if (error) throw new Error('Impossible de préparer le téléchargement : ' + error.message)

    await db.query('UPDATE documents SET nb_telechargements = nb_telechargements + 1 WHERE id = $1', [doc.id])
    await db.query("INSERT INTO actions (user_id, document_id, action) VALUES ($1, $2, 'telechargement')",
      [req.session.user.id, doc.id])

    res.json({ url: data.signedUrl })
  } catch (err) { next(err) }
})

// ========== SIGNALEMENT ==========

router.post('/documents/:id/signaler', requireAuth, async (req, res, next) => {
  try {
    const id = lireId(req)
    const doc = id && await chargerDocumentPublie(id)
    if (!doc) return fail(res, 404, 'Document introuvable.')

    const motif = String(req.body.motif || '')
    const details = String(req.body.details || '').trim().slice(0, 500) || null
    if (!MOTIFS.includes(motif)) return fail(res, 400, 'Motif invalide.')

    try {
      await db.query(
        'INSERT INTO signalements (document_id, user_id, motif, details) VALUES ($1, $2, $3, $4)',
        [doc.id, req.session.user.id, motif, details]
      )
    } catch (err) {
      if (err.code === '23505') return fail(res, 409, 'Tu as déjà signalé ce document.')
      throw err
    }
    res.status(201).json({ message: 'Merci, ton signalement a été envoyé.' })
  } catch (err) { next(err) }
})

// ========== SUPPRESSION DE SES PROPRES DÉPÔTS ==========

router.delete('/documents/:id', requireAuth, async (req, res, next) => {
  try {
    const id = lireId(req)
    if (!id) return fail(res, 404, 'Document introuvable.')

    const { rows } = await db.query(
      'SELECT fichier_chemin FROM documents WHERE id = $1 AND depose_par = $2',
      [id, req.session.user.id]
    )
    if (!rows[0]) return fail(res, 404, 'Document introuvable.')

    const { error } = await supabase.storage.from(BUCKET).remove([rows[0].fichier_chemin])
    if (error) console.error('Erreur suppression du fichier :', error.message)

    await db.query('DELETE FROM documents WHERE id = $1', [id])
    res.json({ message: 'Document supprimé.' })
  } catch (err) { next(err) }
})

module.exports = router