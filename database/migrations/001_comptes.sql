-- Filières de l'ESTA (alimente les listes déroulantes)
CREATE TABLE filieres (
  code VARCHAR(10) PRIMARY KEY,
  nom VARCHAR(150) NOT NULL,
  a_licence BOOLEAN NOT NULL DEFAULT TRUE,
  a_master BOOLEAN NOT NULL DEFAULT TRUE
);

INSERT INTO filieres (code, nom, a_licence, a_master) VALUES
  ('RIT',  'Réseaux Informatiques et Télécommunications', TRUE, TRUE),
  ('GEII', 'Génie Électrique : Électronique et Informatique Industriels', TRUE, TRUE),
  ('SIR',  'Système d''Information et Réseaux', TRUE, TRUE),
  ('ELM',  'Génie Électrique : Électromécanique', TRUE, TRUE),
  ('GBM',  'Génie Bio Médical', TRUE, TRUE),
  ('SSI',  'Sécurité des Systèmes d''Information', FALSE, TRUE);

-- Administrateurs
CREATE TABLE admins (
  id SERIAL PRIMARY KEY,
  nom VARCHAR(100) NOT NULL,
  email VARCHAR(150) NOT NULL UNIQUE,
  mot_de_passe TEXT NOT NULL,
  date_creation TIMESTAMP NOT NULL DEFAULT now()
);

-- Étudiants
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  nom VARCHAR(100) NOT NULL,
  prenom VARCHAR(100) NOT NULL,
  email VARCHAR(150) NOT NULL UNIQUE CHECK (email = lower(email)),
  mot_de_passe TEXT NOT NULL,
  matricule CHAR(5) NOT NULL UNIQUE CHECK (matricule ~ '^[0-9]{5}$'),
  filiere VARCHAR(10) NOT NULL REFERENCES filieres(code),
  annee VARCHAR(2) NOT NULL CHECK (annee IN ('L1', 'L2', 'L3', 'M1', 'M2')),
  email_verifie BOOLEAN NOT NULL DEFAULT FALSE,
  statut VARCHAR(20) NOT NULL DEFAULT 'actif' CHECK (statut IN ('actif', 'suspendu')),
  date_inscription TIMESTAMP NOT NULL DEFAULT now(),
  derniere_connexion TIMESTAMP
);

-- Liens de confirmation d'e-mail (le jeton est stocké haché, jamais en clair)
CREATE TABLE email_verifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  expire_le TIMESTAMP NOT NULL,
  utilise BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

-- Liens de réinitialisation de mot de passe
CREATE TABLE reset_tokens (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  expire_le TIMESTAMP NOT NULL,
  utilise BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);