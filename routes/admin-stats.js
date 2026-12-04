// ============================================================
// ADMINISTRATION : tableau de bord, statistiques détaillées,
// journal d'activité et fiche d'un étudiant.
// (Les routes de gestion — comptes, documents, signalements —
// sont dans routes/admin.js.)
// ============================================================

const express = require('express')
const db = require('../database/database')
const { requireAdmin } = require('../middleware/admin')

const router = express.Router()
router.use('/admin', requireAdmin)

const PAR_PAGE = 30
const PERIODES = [7, 30, 90, 365]

const lireId = (req) => {
  const id = Number(req.params.id)
  return Number.isInteger(id) && id > 0 ? id : null
}
const lirePage = (req) => {
  const page = Number.parseInt(req.query.page, 10)
  return Number.isInteger(page) && page > 0 ? page : 1
}
const echapperLike = (texte) => texte.replace(/[\\%_]/g, '\\$&')
const lirePeriode = (req) => {
  const jours = Number.parseInt(req.query.jours, 10)
  return PERIODES.includes(jours) ? jours : 30
}

// ------------------------------------------------------------
// Jour par jour : inscriptions, dépôts, lectures, téléchargements, connexions
// ------------------------------------------------------------
async function serieJours(jours) {
  const { rows } = await db.query(
    `SELECT to_char(j.jour, 'YYYY-MM-DD') AS jour,
            COALESCE(ins.n, 0)::int AS inscriptions,
            COALESCE(dep.n, 0)::int AS depots,
            COALESCE(vu.n, 0)::int AS vues,
            COALESCE(tel.n, 0)::int AS telechargements,
            COALESCE(con.n, 0)::int AS connexions
     FROM generate_series((current_date - ($1::int - 1))::timestamp, current_date::timestamp, interval '1 day') AS j(jour)
     LEFT JOIN (
       SELECT date_inscription::date AS jr, COUNT(*) AS n FROM users
       WHERE date_inscription >= current_date - ($1::int - 1) GROUP BY 1
     ) ins ON ins.jr = j.jour::date
     LEFT JOIN (
       SELECT date_depot::date AS jr, COUNT(*) AS n FROM documents
       WHERE date_depot >= current_date - ($1::int - 1) GROUP BY 1
     ) dep ON dep.jr = j.jour::date
     LEFT JOIN (
       SELECT date_action::date AS jr, COUNT(*) AS n FROM actions
       WHERE action = 'vue' AND date_action >= current_date - ($1::int - 1) GROUP BY 1
     ) vu ON vu.jr = j.jour::date
     LEFT JOIN (
       SELECT date_action::date AS jr, COUNT(*) AS n FROM actions
       WHERE action = 'telechargement' AND date_action >= current_date - ($1::int - 1) GROUP BY 1
     ) tel ON tel.jr = j.jour::date
     LEFT JOIN (
       SELECT date_evenement::date AS jr, COUNT(*) AS n FROM journal
       WHERE action = 'connexion' AND date_evenement >= current_date - ($1::int - 1) GROUP BY 1
     ) con ON con.jr = j.jour::date
     ORDER BY j.jour`,
    [jours]
  )
  return rows
}

// ========== TABLEAU DE BORD ==========

router.get('/admin/overview', async (req, res, next) => {
  try {
    const [totaux, serie, inscrits, activite, matieres, types] = await Promise.all([
      db.query(`
        SELECT
          (SELECT COUNT(*)::int FROM users) AS comptes,
          (SELECT COUNT(*)::int FROM users WHERE email_verifie) AS comptes_verifies,
          (SELECT COUNT(*)::int FROM users WHERE statut = 'suspendu') AS comptes_suspendus,
          (SELECT COUNT(*)::int FROM users WHERE derniere_connexion > now() - interval '7 days') AS actifs_7j,
          (SELECT COUNT(*)::int FROM users WHERE date_inscription > now() - interval '7 days') AS inscriptions_7j,
          (SELECT COUNT(*)::int FROM users
             WHERE date_inscription > now() - interval '14 days' AND date_inscription <= now() - interval '7 days') AS inscriptions_7j_avant,
          (SELECT COUNT(*)::int FROM documents WHERE statut = 'publie') AS documents,
          (SELECT COUNT(*)::int FROM documents WHERE statut = 'masque') AS documents_masques,
          (SELECT COUNT(*)::int FROM documents WHERE date_depot > now() - interval '7 days') AS depots_7j,
          (SELECT COUNT(*)::int FROM documents
             WHERE date_depot > now() - interval '14 days' AND date_depot <= now() - interval '7 days') AS depots_7j_avant,
          (SELECT COALESCE(SUM(nb_telechargements), 0)::int FROM documents) AS telechargements,
          (SELECT COUNT(*)::int FROM actions WHERE action = 'vue') AS vues,
          (SELECT COUNT(*)::int FROM signalements WHERE traite = FALSE) AS signalements_en_attente,
          (SELECT COALESCE(SUM(taille_octets), 0)::float8 FROM documents) AS stockage_octets
      `),
      serieJours(30),
      db.query(`
        SELECT id, prenom, nom, email, filiere, annee, email_verifie, date_inscription
        FROM users ORDER BY date_inscription DESC, id DESC LIMIT 8
      `),
      db.query(`
        SELECT id, date_evenement, acteur_type, acteur_nom, action, cible
        FROM journal ORDER BY date_evenement DESC, id DESC LIMIT 8
      `),
      db.query(`
        SELECT matiere, SUM(nb_telechargements)::int AS telechargements
        FROM documents GROUP BY matiere HAVING SUM(nb_telechargements) > 0
        ORDER BY telechargements DESC, matiere LIMIT 6
      `),
      db.query(`
        SELECT type_document AS type, COUNT(*)::int AS documents
        FROM documents WHERE statut = 'publie' GROUP BY 1 ORDER BY 2 DESC
      `),
    ])

    res.json({
      totaux: totaux.rows[0],
      serie,
      derniers_inscrits: inscrits.rows,
      activite: activite.rows,
      matieres: matieres.rows,
      types: types.rows,
    })
  } catch (err) { next(err) }
})

// ========== STATISTIQUES DÉTAILLÉES ==========

router.get('/admin/stats/detail', async (req, res, next) => {
  try {
    const jours = lirePeriode(req)
    const periode = [jours]

    const [serie, filieres, annees, types, heures, topTelecharges, topVus, deposants, actifs, sante] = await Promise.all([
      serieJours(jours),
      db.query(`
        SELECT f.code, f.nom,
          (SELECT COUNT(*)::int FROM users u WHERE u.filiere = f.code) AS etudiants,
          (SELECT COUNT(*)::int FROM documents d WHERE d.filiere = f.code AND d.statut = 'publie') AS documents,
          (SELECT COALESCE(SUM(d.nb_telechargements), 0)::int FROM documents d WHERE d.filiere = f.code) AS telechargements
        FROM filieres f ORDER BY etudiants DESC, f.code
      `),
      db.query(`
        SELECT a.annee,
          (SELECT COUNT(*)::int FROM users u WHERE u.annee = a.annee) AS etudiants,
          (SELECT COUNT(*)::int FROM documents d WHERE d.annee = a.annee AND d.statut = 'publie') AS documents,
          (SELECT COALESCE(SUM(d.nb_telechargements), 0)::int FROM documents d WHERE d.annee = a.annee) AS telechargements
        FROM (VALUES ('L1'), ('L2'), ('L3'), ('M1'), ('M2')) AS a(annee)
      `),
      db.query(`
        SELECT type_document AS type, COUNT(*)::int AS documents,
               COALESCE(SUM(nb_telechargements), 0)::int AS telechargements
        FROM documents WHERE statut = 'publie' GROUP BY 1 ORDER BY 2 DESC
      `),
      db.query(`
        SELECT EXTRACT(HOUR FROM date_action)::int AS heure, COUNT(*)::int AS n
        FROM actions WHERE date_action > now() - ($1::int * interval '1 day')
        GROUP BY 1 ORDER BY 1
      `, periode),
      db.query(`
        SELECT d.id, d.titre, d.matiere, d.filiere, d.annee, d.type_document, d.nb_telechargements,
               (SELECT COUNT(*)::int FROM actions a WHERE a.document_id = d.id AND a.action = 'vue') AS vues
        FROM documents d WHERE d.statut = 'publie'
        ORDER BY d.nb_telechargements DESC, d.id LIMIT 10
      `),
      db.query(`
        SELECT d.id, d.titre, d.matiere, d.filiere, d.annee, d.type_document, COUNT(*)::int AS vues
        FROM actions a JOIN documents d ON d.id = a.document_id
        WHERE a.action = 'vue' AND a.date_action > now() - ($1::int * interval '1 day')
        GROUP BY d.id ORDER BY vues DESC, d.id LIMIT 10
      `, periode),
      db.query(`
        SELECT u.id, u.prenom, u.nom, u.filiere, u.annee,
               COUNT(d.id)::int AS documents,
               COALESCE(SUM(d.nb_telechargements), 0)::int AS telechargements
        FROM users u JOIN documents d ON d.depose_par = u.id
        GROUP BY u.id ORDER BY documents DESC, telechargements DESC, u.id LIMIT 10
      `),
      db.query(`
        SELECT u.id, u.prenom, u.nom, u.filiere, u.annee, COUNT(*)::int AS actions
        FROM actions a JOIN users u ON u.id = a.user_id
        WHERE a.date_action > now() - ($1::int * interval '1 day')
        GROUP BY u.id ORDER BY actions DESC, u.id LIMIT 10
      `, periode),
      db.query(`
        SELECT
          (SELECT COUNT(*)::int FROM users) AS comptes,
          (SELECT COUNT(*)::int FROM users WHERE email_verifie) AS verifies,
          (SELECT COUNT(*)::int FROM users WHERE NOT email_verifie) AS non_verifies,
          (SELECT COUNT(*)::int FROM users WHERE email_verifie AND derniere_connexion IS NULL) AS jamais_connectes,
          (SELECT COUNT(*)::int FROM users WHERE derniere_connexion > now() - interval '24 hours') AS actifs_24h,
          (SELECT COUNT(*)::int FROM users WHERE derniere_connexion > now() - interval '7 days') AS actifs_7j,
          (SELECT COUNT(*)::int FROM users WHERE derniere_connexion > now() - interval '30 days') AS actifs_30j,
          (SELECT COUNT(*)::int FROM users WHERE statut = 'suspendu') AS suspendus,
          (SELECT COUNT(*)::int FROM documents WHERE statut = 'publie') AS documents,
          (SELECT COUNT(*)::int FROM documents WHERE statut = 'masque') AS masques,
          (SELECT COUNT(*)::int FROM documents WHERE statut = 'publie' AND nb_telechargements = 0) AS jamais_telecharges,
          (SELECT COUNT(DISTINCT depose_par)::int FROM documents WHERE depose_par IS NOT NULL) AS deposants,
          (SELECT COALESCE(SUM(taille_octets), 0)::float8 FROM documents) AS stockage_octets,
          (SELECT COALESCE(AVG(taille_octets), 0)::float8 FROM documents) AS taille_moyenne,
          (SELECT COALESCE(SUM(nb_telechargements), 0)::int FROM documents) AS telechargements,
          (SELECT COUNT(*)::int FROM actions WHERE action = 'vue') AS vues,
          (SELECT COUNT(*)::int FROM signalements WHERE traite = FALSE) AS signalements_attente,
          (SELECT COUNT(*)::int FROM signalements WHERE traite = TRUE) AS signalements_traites
      `),
    ])

    // Les 24 heures de la journée, même celles sans activité
    const parHeure = Array.from({ length: 24 }, (_, h) => ({ heure: h, n: 0 }))
    heures.rows.forEach((l) => { parHeure[l.heure].n = l.n })

    const somme = (cle) => serie.reduce((t, j) => t + j[cle], 0)

    res.json({
      jours,
      serie,
      periode: {
        inscriptions: somme('inscriptions'),
        depots: somme('depots'),
        vues: somme('vues'),
        telechargements: somme('telechargements'),
        connexions: somme('connexions'),
      },
      par_filiere: filieres.rows,
      par_annee: annees.rows,
      par_type: types.rows,
      par_heure: parHeure,
      top_telecharges: topTelecharges.rows,
      top_vus: topVus.rows,
      top_deposants: deposants.rows,
      plus_actifs: actifs.rows,
      sante: sante.rows[0],
    })
  } catch (err) { next(err) }
})

// ========== JOURNAL D'ACTIVITÉ ==========

router.get('/admin/journal', async (req, res, next) => {
  try {
    const conditions = []
    const params = []

    if (['etudiant', 'admin', 'systeme'].includes(req.query.type)) {
      params.push(req.query.type)
      conditions.push(`acteur_type = $${params.length}`)
    }
    if (req.query.action) {
      params.push(String(req.query.action).slice(0, 40))
      conditions.push(`action = $${params.length}`)
    }
    const q = String(req.query.q || '').trim().slice(0, 100)
    if (q) {
      params.push(`%${echapperLike(q)}%`)
      const n = params.length
      conditions.push(`(acteur_nom ILIKE $${n} OR cible ILIKE $${n})`)
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const page = lirePage(req)

    const total = (await db.query(`SELECT COUNT(*)::int AS n FROM journal ${where}`, params)).rows[0].n
    const { rows } = await db.query(
      `SELECT id, date_evenement, acteur_type, acteur_id, acteur_nom, action, cible, details
       FROM journal ${where}
       ORDER BY date_evenement DESC, id DESC
       LIMIT ${PAR_PAGE} OFFSET ${(page - 1) * PAR_PAGE}`,
      params
    )
    res.json({ evenements: rows, total, page, par_page: PAR_PAGE })
  } catch (err) { next(err) }
})

// ========== FICHE D'UN ÉTUDIANT ==========

router.get('/admin/users/:id', async (req, res, next) => {
  try {
    const id = lireId(req)
    if (!id) return res.status(404).json({ error: 'Compte introuvable.' })

    const { rows } = await db.query(
      `SELECT id, nom, prenom, email, matricule, filiere, annee, email_verifie, statut,
              date_inscription, derniere_connexion
       FROM users WHERE id = $1`, [id])
    if (!rows[0]) return res.status(404).json({ error: 'Compte introuvable.' })

    const [documents, compteurs, consultations, journal] = await Promise.all([
      db.query(
        `SELECT id, titre, type_document, matiere, statut, nb_telechargements, date_depot
         FROM documents WHERE depose_par = $1 ORDER BY date_depot DESC, id DESC LIMIT 50`, [id]),
      db.query(
        `SELECT
           (SELECT COUNT(*)::int FROM actions WHERE user_id = $1 AND action = 'vue') AS vues,
           (SELECT COUNT(*)::int FROM actions WHERE user_id = $1 AND action = 'telechargement') AS telechargements,
           (SELECT COUNT(*)::int FROM signalements WHERE user_id = $1) AS signalements_faits,
           (SELECT COUNT(*)::int FROM journal WHERE acteur_type = 'etudiant' AND acteur_id = $1 AND action = 'connexion') AS connexions`,
        [id]),
      db.query(
        `SELECT a.action, a.date_action, d.id AS document_id, d.titre
         FROM actions a LEFT JOIN documents d ON d.id = a.document_id
         WHERE a.user_id = $1 ORDER BY a.date_action DESC, a.id DESC LIMIT 15`, [id]),
      db.query(
        `SELECT id, date_evenement, action, cible, details
         FROM journal WHERE acteur_type = 'etudiant' AND acteur_id = $1
         ORDER BY date_evenement DESC, id DESC LIMIT 15`, [id]),
    ])

    res.json({
      user: rows[0],
      documents: documents.rows,
      compteurs: compteurs.rows[0],
      consultations: consultations.rows,
      journal: journal.rows,
    })
  } catch (err) { next(err) }
})

module.exports = router