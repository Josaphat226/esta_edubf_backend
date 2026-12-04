const db = require('../database/database')

// Exige un étudiant connecté ET dont le compte est toujours actif :
// un compte suspendu est déconnecté immédiatement.
async function requireAuth(req, res, next) {
  try {
    if (!req.session.user) {
      return res.status(401).json({ error: 'Non authentifié.' })
    }
    const { rows } = await db.query('SELECT statut FROM users WHERE id = $1', [req.session.user.id])
    if (!rows[0] || rows[0].statut !== 'actif') {
      return req.session.destroy(() => {
        res.status(403).json({ error: "Ton compte n'est plus actif." })
      })
    }
    next()
  } catch (err) {
    next(err)
  }
}

module.exports = { requireAuth }