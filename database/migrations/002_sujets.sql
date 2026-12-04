-- Documents envoyés par les étudiants (sujets, corrigés, cours...)
CREATE TABLE documents (
  id SERIAL PRIMARY KEY,
  titre VARCHAR(200) NOT NULL,
  type_document VARCHAR(30) NOT NULL
    CHECK (type_document IN ('sujet', 'corrige', 'cours', 'td', 'tp', 'autre')),
  matiere VARCHAR(150) NOT NULL,
  filiere VARCHAR(10) NOT NULL REFERENCES filieres(code),
  annee VARCHAR(2) NOT NULL CHECK (annee IN ('L1', 'L2', 'L3', 'M1', 'M2')),
  annee_academique VARCHAR(9),
  fichier_chemin TEXT NOT NULL,
  type_fichier VARCHAR(10) NOT NULL CHECK (type_fichier IN ('pdf', 'image')),
  taille_octets INTEGER NOT NULL,
  depose_par INTEGER REFERENCES users(id) ON DELETE SET NULL,
  statut VARCHAR(20) NOT NULL DEFAULT 'publie' CHECK (statut IN ('publie', 'masque')),
  nb_telechargements INTEGER NOT NULL DEFAULT 0,
  date_depot TIMESTAMP NOT NULL DEFAULT now()
);

CREATE INDEX idx_documents_filiere_annee ON documents (filiere, annee) WHERE statut = 'publie';

-- Signalements ("ce document pose problème")
CREATE TABLE signalements (
  id SERIAL PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  motif VARCHAR(30) NOT NULL
    CHECK (motif IN ('illisible', 'mauvais_classement', 'contenu_inapproprie', 'droit_auteur', 'autre')),
  details VARCHAR(500),
  traite BOOLEAN NOT NULL DEFAULT FALSE,
  date_signalement TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE (document_id, user_id)
);

-- Actions des étudiants (sert à limiter les téléchargements par jour)
CREATE TABLE actions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
  action VARCHAR(20) NOT NULL CHECK (action IN ('vue', 'telechargement')),
  date_action TIMESTAMP NOT NULL DEFAULT now()
);

CREATE INDEX idx_actions_user_date ON actions (user_id, action, date_action);