// ============================================================
// JOURNAL D'ACTIVITÉ
// Enregistre ce qui se passe (inscriptions, connexions, dépôts,
// actions de l'administrateur...) dans la table "journal".
// Aucune adresse IP n'est conservée.
//
// Le journal observe les requêtes de l'extérieur (voir
// middlewareJournal) : les routes existantes n'ont pas besoin d'être
// modifiées. Une erreur d'écriture dans le journal ne bloque jamais
// l'action de l'utilisateur.
// ============================================================

const db = require('../database/database')

const coupe = (valeur, n) => (valeur == null ? null : String(valeur).trim().slice(0, n) || null)
const nomComplet = (prenom, nom) => [prenom, nom].filter(Boolean).join(' ').trim()

async function journaliser({ type = 'etudiant', id = null, nom = null, action, cible = null, details = null }) {
  try {
    await db.query(
      `INSERT INTO journal (acteur_type, acteur_id, acteur_nom, action, cible, details)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [type, id, coupe(nom, 150), coupe(action, 40), coupe(cible, 200), coupe(details, 300)]
    )
  } catch (err) {
    console.error('Journal : écriture impossible :', err.message)
  }
}

const titreDocument = async (id) => {
  const { rows } = await db.query('SELECT titre FROM documents WHERE id = $1', [id])
  return rows[0] ? rows[0].titre : null
}
const nomEtudiant = async (id) => {
  const { rows } = await db.query('SELECT prenom, nom FROM users WHERE id = $1', [id])
  return rows[0] ? nomComplet(rows[0].prenom, rows[0].nom) : null
}

const etudiantSession = (req) => {
  const u = req.session && req.session.user
  return u ? { type: 'etudiant', id: u.id, nom: nomComplet(u.prenom, u.nom) } : {}
}
const adminSession = (req) => {
  const a = req.session && req.session.admin
  return a ? { type: 'admin', id: a.id, nom: a.nom } : {}
}

// Une règle = une requête qui mérite une ligne dans le journal.
//   m : méthode, re : adresse (le 1er groupe = numéro dans l'adresse),
//   ok : code de réponse attendu (sinon on n'écrit rien),
//   avant : (facultatif) cherche un libellé AVANT que la route s'exécute
//           (utile quand la route supprime ce qu'on veut nommer).
const REGLES = [
  {
    m: 'POST', re: /^\/api\/auth\/register$/, ok: 201, action: 'inscription',
    acteur: (req) => ({ type: 'etudiant', nom: nomComplet(req.body.prenom, req.body.nom) }),
    cible: (req) => [req.body.filiere, req.body.annee].filter(Boolean).join(' '),
  },
  {
    m: 'POST', re: /^\/api\/auth\/login$/, ok: 200, action: 'connexion',
    acteur: (req, corps) => corps && corps.user
      ? { type: 'etudiant', id: corps.user.id, nom: nomComplet(corps.user.prenom, corps.user.nom) } : {},
  },
  {
    m: 'POST', re: /^\/api\/documents$/, ok: 201, action: 'depot',
    acteur: etudiantSession,
    cible: (req, corps) => corps && corps.document && corps.document.titre,
  },
  {
    m: 'DELETE', re: /^\/api\/documents\/(\d+)$/, ok: 200, action: 'suppression_document',
    acteur: etudiantSession, avant: (req, id) => titreDocument(id),
  },
  {
    m: 'POST', re: /^\/api\/documents\/(\d+)\/signaler$/, ok: 201, action: 'signalement',
    acteur: etudiantSession, avant: (req, id) => titreDocument(id),
    details: (req) => req.body.motif,
  },
  {
    m: 'POST', re: /^\/api\/admin\/login$/, ok: 200, action: 'admin_connexion',
    acteur: (req, corps) => corps && corps.admin ? { type: 'admin', id: corps.admin.id, nom: corps.admin.nom } : {},
  },
  {
    m: 'PATCH', re: /^\/api\/admin\/users\/(\d+)\/statut$/, ok: 200,
    action: (req) => (req.body.statut === 'suspendu' ? 'admin_suspension' : 'admin_reactivation'),
    acteur: adminSession, avant: (req, id) => nomEtudiant(id),
  },
  {
    m: 'DELETE', re: /^\/api\/admin\/users\/(\d+)$/, ok: 200, action: 'admin_suppression_compte',
    acteur: adminSession, avant: (req, id) => nomEtudiant(id),
  },
  {
    m: 'PATCH', re: /^\/api\/admin\/documents\/(\d+)\/statut$/, ok: 200,
    action: (req) => (req.body.statut === 'masque' ? 'admin_masquage' : 'admin_republication'),
    acteur: adminSession, avant: (req, id) => titreDocument(id),
  },
  {
    m: 'DELETE', re: /^\/api\/admin\/documents\/(\d+)$/, ok: 200, action: 'admin_suppression_document',
    acteur: adminSession, avant: (req, id) => titreDocument(id),
  },
  {
    m: 'POST', re: /^\/api\/admin\/signalements\/(\d+)\/traiter$/, ok: 200, action: 'admin_signalement',
    acteur: adminSession,
    avant: async (req, id) => {
      const { rows } = await db.query(
        'SELECT d.titre FROM signalements s JOIN documents d ON d.id = s.document_id WHERE s.id = $1', [id])
      return rows[0] ? rows[0].titre : null
    },
    details: (req) => req.body.action,
  },
]

function middlewareJournal(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next()

  const chemin = req.originalUrl.split('?')[0]
  const regle = REGLES.find((r) => r.m === req.method && r.re.test(chemin))
  if (!regle) return next()

  const trouve = chemin.match(regle.re)
  const id = trouve[1] ? Number(trouve[1]) : null

  // On garde la réponse JSON pour pouvoir la relire à la fin
  const envoyerJson = res.json.bind(res)
  res.json = (corps) => { res.locals.corps = corps; return envoyerJson(corps) }

  const preparation = regle.avant
    ? Promise.resolve().then(() => regle.avant(req, id)).catch(() => null)
    : Promise.resolve(null)

  preparation.then((etiquette) => {
    res.on('finish', () => {
      if (res.statusCode !== regle.ok) return
      const acteur = regle.acteur(req, res.locals.corps) || {}
      journaliser({
        type: acteur.type || 'systeme',
        id: acteur.id || null,
        nom: acteur.nom || null,
        action: typeof regle.action === 'function' ? regle.action(req) : regle.action,
        cible: regle.cible ? regle.cible(req, res.locals.corps) || etiquette : etiquette,
        details: regle.details ? regle.details(req) : null,
      })
    })
    next()
  })
}

module.exports = { journaliser, middlewareJournal }