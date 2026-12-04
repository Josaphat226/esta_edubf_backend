/**
 * CRÉE (OU MET À JOUR) UN COMPTE ADMINISTRATEUR
 *
 * Usage : node creer-admin.js
 * Le script te pose trois questions : nom, e-mail, mot de passe.
 * Le mot de passe n'apparaît pas à l'écran (des * s'affichent).
 */

require('dotenv').config()
const readline = require('readline')
const bcrypt = require('bcrypt')
const db = require('./database/database')

const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
let masquer = false

// Quand "masquer" est vrai, on affiche des * à la place de ce qui est tapé
rl._writeToOutput = function (texte) {
  if (masquer) rl.output.write(texte.includes('\n') || texte.includes('\r') ? texte : '*')
  else rl.output.write(texte)
}

function demander(question, secret = false) {
  return new Promise((resolve) => {
    rl.question(question, (reponse) => {
      masquer = false
      if (secret) process.stdout.write('\n')
      resolve(reponse.trim())
    })
    masquer = secret
  })
}

async function main() {
  console.log('\nCréation d\'un compte administrateur\n')

  const nom = await demander('Nom affiché : ')
  const email = (await demander('Adresse e-mail : ')).toLowerCase()
  const motDePasse = await demander('Mot de passe (12 caractères minimum) : ', true)
  const confirmation = await demander('Confirme le mot de passe : ', true)

  if (!nom || !/^\S+@\S+\.\S+$/.test(email)) throw new Error('Nom ou e-mail invalide.')
  if (motDePasse.length < 12 || motDePasse.length > 72) throw new Error('Le mot de passe doit faire entre 12 et 72 caractères.')
  if (motDePasse !== confirmation) throw new Error('Les deux mots de passe sont différents.')

  const hash = await bcrypt.hash(motDePasse, 12)

  const { rows } = await db.query('SELECT id FROM admins WHERE lower(email) = $1', [email])
  if (rows[0]) {
    const reponse = (await demander('Cet admin existe déjà. Remplacer son mot de passe ? (o/n) : ')).toLowerCase()
    if (reponse !== 'o') {
      console.log('Rien n\'a été modifié.')
      return
    }
    await db.query('UPDATE admins SET nom = $2, mot_de_passe = $3 WHERE id = $1', [rows[0].id, nom, hash])
    console.log(`\n✓ Mot de passe de ${email} mis à jour.`)
    return
  }

  await db.query('INSERT INTO admins (nom, email, mot_de_passe) VALUES ($1, $2, $3)', [nom, email, hash])
  console.log(`\n✓ Admin ${email} créé. Connexion sur /admin/connexion`)
}

main()
  .catch((err) => {
    console.error('\n✗ ' + err.message)
    process.exitCode = 1
  })
  .finally(async () => {
    rl.close()
    await db.end()
  })