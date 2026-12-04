/**
 * CRÉE LE DOSSIER DE STOCKAGE DES SUJETS (à lancer une seule fois)
 *
 * Usage : node creer-bucket.js
 */

require('dotenv').config()
const supabase = require('./database/supabase')

async function main() {
  const { error } = await supabase.storage.createBucket('sujets', {
    public: false, // privé : aucun fichier accessible sans adresse temporaire
    fileSizeLimit: 10 * 1024 * 1024, // 10 Mo
    allowedMimeTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
  })

  if (error && /already exists/i.test(error.message)) {
    console.log('Le dossier "sujets" existe déjà.')
    return
  }
  if (error) {
    console.error('✗ Erreur :', error.message)
    process.exit(1)
  }
  console.log('✓ Dossier de stockage "sujets" créé (privé).')
}

main()