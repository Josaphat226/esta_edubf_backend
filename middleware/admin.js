const db = require('../database/database')

// Exige un administrateur connecté. On revérifie en base à chaque appel :
// si son compte admin est supprimé, il est déconnecté immédiatement.
async function requireAdmin(req, res, next) {
  try {
    if (!req.session.admin) {
      return res.status(401).json({ error: 'Accès réservé aux administrateurs.' })
    }
    const { rows } = await db.query('SELECT id FROM admins WHERE id = $1', [req.session.admin.id])
    if (!rows[0]) {
      delete req.session.admin
      return res.status(401).json({ error: 'Accès réservé aux administrateurs.' })
    }
    next()
  } catch (err) {
    next(err)
  }
}

module.exports = { requireAdmin }