const { Resend } = require('resend')

// Sans clé Resend, on n'envoie rien : en développement le lien s'affiche
// dans le terminal, ce qui permet de tester sans compte e-mail.
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null
const EXPEDITEUR = process.env.EMAIL_FROM || 'EduBF ESTA <noreply@edubf.net>'

// Évite qu'un nom comme <script> soit interprété comme du HTML dans l'e-mail
const echapper = (s) => String(s).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]))

async function envoyer({ to, subject, html, lien }) {
  if (!resend) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('RESEND_API_KEY manquante')
    }
    console.log(`\n[E-MAIL NON ENVOYÉ : pas de clé Resend]\nÀ : ${to}\nObjet : ${subject}\nLien : ${lien}\n`)
    return
  }
  const { error } = await resend.emails.send({ from: EXPEDITEUR, to, subject, html })
  if (error) throw new Error(error.message)
}

// Gabarit commun aux e-mails (mêmes couleurs qu'EduBF)
function gabarit({ titre, paragraphes, lien, bouton, pied }) {
  return `
    <div style="font-family:sans-serif;max-width:500px;margin:0 auto;padding:2rem;">
      <div style="text-align:center;margin-bottom:1.5rem;">
        <span style="font-size:1.5rem;font-weight:900;color:#F59E0B;">EDUBF</span>
        <span style="font-size:1rem;font-weight:700;color:#0F172A;"> ESTA</span>
      </div>
      <h2 style="color:#0F172A;margin-bottom:0.5rem;">${titre}</h2>
      ${paragraphes.map(p => `<p style="color:#475569;">${p}</p>`).join('')}
      <div style="text-align:center;margin:2rem 0;">
        <a href="${lien}" style="background:#F59E0B;color:#0F172A;padding:0.8rem 2rem;border-radius:8px;text-decoration:none;font-weight:700;display:inline-block;">${bouton}</a>
      </div>
      <p style="color:#94A3B8;font-size:0.85rem;">${pied}</p>
      <p style="color:#94A3B8;font-size:0.8rem;word-break:break-all;">Si le bouton ne marche pas, copie ce lien dans ton navigateur : ${lien}</p>
    </div>
  `
}

async function envoyerEmailConfirmation(email, prenom, lien) {
  await envoyer({
    to: email,
    lien,
    subject: 'Confirme ton adresse e-mail · EduBF ESTA',
    html: gabarit({
      titre: 'Confirme ton adresse e-mail',
      paragraphes: [
        `Bonjour ${echapper(prenom)},`,
        'Ton compte EduBF ESTA est presque prêt. Clique sur le bouton ci-dessous pour confirmer ton adresse e-mail.',
      ],
      lien,
      bouton: 'Confirmer mon adresse',
      pied: "Ce lien expire dans 24 heures. Si tu n'as pas créé de compte, ignore cet e-mail.",
    }),
  })
}

async function envoyerEmailReset(email, prenom, lien) {
  await envoyer({
    to: email,
    lien,
    subject: 'Réinitialisation de ton mot de passe · EduBF ESTA',
    html: gabarit({
      titre: 'Réinitialisation de mot de passe',
      paragraphes: [
        `Bonjour ${echapper(prenom)},`,
        'Tu as demandé à réinitialiser ton mot de passe. Clique sur le bouton ci-dessous :',
      ],
      lien,
      bouton: 'Réinitialiser mon mot de passe',
      pied: "Ce lien expire dans 1 heure. Si tu n'as pas fait cette demande, ignore cet e-mail.",
    }),
  })
}

module.exports = { envoyerEmailConfirmation, envoyerEmailReset }